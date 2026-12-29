import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { Duplex } from "node:stream";
import zlib from "node:zlib";
import { vi } from "vitest";
import { handlePackageJSON, handleTarball } from "@src/lib/proxyHandlers";
import type { H2ConnectionManager } from "@src/lib/h2ConnectionManager";

// Large enough that socket buffers can't swallow the body for a paused client.
const tarball = crypto.randomBytes(24 * 1024 * 1024);
const metadata = JSON.stringify({ name: "pkg", d: tarball.toString("base64") });
const gzipped = zlib.gzipSync(metadata, { level: 1 });

describe("a client that stops reading", () => {
  let dir: string;
  let proxy: http.Server;
  let port: number;
  let upstreamRequests: number;
  let status: number;

  beforeEach(async () => {
    dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "stalled-"));
    upstreamRequests = 0;
    status = 200;
    const paths = {
      dir,
      packageJSON: path.join(dir, "package.json.gzip"),
      packageMetaData: path.join(dir, "package.meta.json"),
      tarball: path.join(dir, "pkg-1.0.0.tgz"),
    };
    const manager = (body: Buffer, headers: object) =>
      ({
        request: async () => {
          upstreamRequests++;
          let offset = 0;
          const stream = new Duplex({
            read() {
              this.push(offset < body.length ? body.subarray(offset, (offset += 65536)) : null);
            },
            write: (_chunk, _encoding, callback) => callback(),
          });
          setTimeout(() => stream.emit("response", { ":status": status, ...headers }), 5);
          return stream;
        },
      }) as unknown as H2ConnectionManager;
    const files = manager(tarball, { "content-length": String(tarball.length) });
    const index = manager(gzipped, { "content-encoding": "gzip", etag: '"e"' });
    proxy = http.createServer((req, res) => {
      if (req.url === "/tarball") return void handleTarball(files, {}, paths, res);
      const gzip = String(req.headers["accept-encoding"]).includes("gzip");
      void handlePackageJSON(
        index, {}, paths, { pkgName: "pkg", tarball: null }, "http://proxy", 0, res,
        undefined, undefined, "r", undefined, undefined, undefined, gzip,
      );
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    port = (proxy.address() as AddressInfo).port;
  });

  afterEach(async () => {
    proxy.closeAllConnections();
    proxy.close();
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  });

  /** Starts a request and reads none of the response until `finish()`. */
  function stalledRequest(url: string, encoding: string) {
    const response = new Promise<http.IncomingMessage>((resolve, reject) =>
      http
        .get({ port, host: "127.0.0.1", path: url, headers: { "accept-encoding": encoding } }, resolve)
        .on("error", reject),
    );
    return async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of await response) chunks.push(chunk);
      return Buffer.concat(chunks);
    };
  }

  const cases = [
    { url: "/tarball", encoding: "identity", expected: tarball, unpack: (b: Buffer) => b },
    { url: "/meta", encoding: "identity", expected: Buffer.from(metadata), unpack: (b: Buffer) => b },
    { url: "/meta", encoding: "gzip", expected: Buffer.from(metadata), unpack: (b: Buffer) => zlib.gunzipSync(b) },
  ];

  it.each(cases)("doesn't hold up others for $url ($encoding)", async (c) => {
    const finish = stalledRequest(c.url, c.encoding);
    await vi.waitFor(() => expect(upstreamRequests).toBe(1));

    const other = await fetch(`http://127.0.0.1:${port}${c.url}`, {
      signal: AbortSignal.timeout(4000),
    });
    expect(Buffer.from(await other.arrayBuffer()).equals(c.expected)).toBe(true);
    expect(upstreamRequests).toBe(1);

    // Once it reads again, the slow client still gets every byte.
    expect(c.unpack(await finish()).equals(c.expected)).toBe(true);
    expect((await fs.promises.readdir(dir)).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  }, 15_000);

  it("finishes the cache file when the client disconnects midway", async () => {
    const socket = net.connect(port, "127.0.0.1");
    socket.pause();
    socket.write("GET /tarball HTTP/1.1\r\nHost: x\r\n\r\n");
    await vi.waitFor(() => expect(upstreamRequests).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    socket.destroy();
    await vi.waitFor(async () => expect(await fs.promises.readdir(dir)).toEqual(["pkg-1.0.0.tgz"]), 4000);
    expect((await fs.promises.readFile(path.join(dir, "pkg-1.0.0.tgz"))).equals(tarball)).toBe(true);
  });

  it("doesn't hold up others with an upstream error body", async () => {
    status = 404;
    const paused = net.connect(port, "127.0.0.1");
    paused.on("error", () => {});
    paused.pause();
    paused.write("GET /tarball HTTP/1.1\r\nHost: x\r\n\r\n");
    await vi.waitFor(() => expect(upstreamRequests).toBe(1));
    const other = await fetch(`http://127.0.0.1:${port}/tarball`, { signal: AbortSignal.timeout(4000) });
    expect(other.status).toBe(404);
    await other.body?.cancel();
    paused.destroy();
  });
});
