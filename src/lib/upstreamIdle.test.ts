import fs from "node:fs";
import http from "node:http";
import http2 from "node:http2";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { vi } from "vitest";
import { H2ConnectionManager } from "@src/lib/h2ConnectionManager";
import { handlePackageJSON, handleTarball } from "@src/lib/proxyHandlers";

const IDLE_MS = 300;

// The connection stays healthy (PINGs are answered), only one stream goes quiet.
describe("upstream that goes silent on one request", () => {
  let dir: string;
  let upstream: http2.Http2Server;
  let proxy: http.Server;
  let manager: H2ConnectionManager;
  let connects: number;
  let onStream: (stream: http2.ServerHttp2Stream) => void;

  const listen = (server: http.Server | http2.Http2Server) =>
    new Promise<number>((resolve) =>
      server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)),
    );
  const get = async (kind: string) => {
    try {
      const { port } = proxy.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${port}/${kind}`, {
        signal: AbortSignal.timeout(3000),
      });
      return { status: res.status, body: await res.text(), error: "" };
    } catch (err) {
      return { status: 0, body: "", error: (err as Error).name };
    }
  };

  beforeEach(async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "upstreamidle-"));
    connects = 0;
    upstream = http2.createServer();
    upstream.on("stream", (stream: http2.ServerHttp2Stream) => {
      stream.on("error", () => {});
      onStream(stream);
    });
    const port = await listen(upstream);
    manager = new H2ConnectionManager("unused", null, {
      idleTimeoutMs: IDLE_MS,
      connect: async () => {
        connects++;
        return http2.connect(`http://127.0.0.1:${port}`);
      },
    });
    const paths = {
      dir,
      packageJSON: path.join(dir, "package.json.gzip"),
      packageMetaData: path.join(dir, "package.meta.json"),
      tarball: path.join(dir, "pkg-1.0.0.tgz"),
    };
    proxy = http.createServer((req, res) => {
      const done =
        req.url === "/tarball"
          ? handleTarball(manager, {}, paths, res)
          : handlePackageJSON(
              manager, {}, paths, { pkgName: "pkg", tarball: null }, "http://proxy", 0, res,
              undefined, undefined, "r", undefined,
            );
      void done;
    });
    await listen(proxy);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    manager.close();
    proxy.closeAllConnections();
    proxy.close();
    upstream.close();
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  });

  it.each(["meta", "tarball"])("answers 502 when no reply comes, then recovers (%s)", async (kind) => {
    onStream = () => {};
    expect((await get(kind)).status).toBe(502);

    onStream = (stream) => {
      stream.respond({ ":status": 200 });
      stream.end('{"name":"pkg"}');
    };
    expect(await get(kind)).toMatchObject({ status: 200, body: '{"name":"pkg"}' });
    // Other packages share the connection, so it must survive.
    expect(connects).toBe(1);
  });

  it.each(["meta", "tarball"])("breaks off when the body stops midway (%s)", async (kind) => {
    onStream = (stream) => {
      stream.respond({ ":status": 200 });
      stream.write('{"name":');
    };
    const { error } = await get(kind);
    expect(error).not.toBe("");
    expect(error).not.toBe("TimeoutError");
    await vi.waitFor(async () => expect(await fs.promises.readdir(dir)).toEqual([]));
  });

  it("leaves a slow but steady download alone", async () => {
    const parts = Array.from({ length: 8 }, (_, i) => `part${i};`);
    onStream = async (stream) => {
      stream.respond({ ":status": 200 });
      for (const part of parts) {
        stream.write(part);
        await new Promise((resolve) => setTimeout(resolve, IDLE_MS / 3));
      }
      stream.end();
    };
    expect(await get("tarball")).toMatchObject({ status: 200, body: parts.join("") });
  });
});
