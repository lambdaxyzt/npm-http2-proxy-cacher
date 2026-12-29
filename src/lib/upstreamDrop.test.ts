import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import http2 from "node:http2";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { Duplex } from "node:stream";
import zlib from "node:zlib";
import { handlePackageJSON, handleTarball } from "@src/lib/proxyHandlers";
import { vi } from "vitest";
import type { H2ConnectionManager } from "@src/lib/h2ConnectionManager";

// A real HTTP/2 upstream, because a dropped session closes a real Http2Stream
// with only `close` (no `end`, no `error`), which plain streams don't imitate.
describe("upstream dropped mid-download", () => {
  const metadata = JSON.stringify({ name: "pkg", d: crypto.randomBytes(1_500_000).toString("hex") });
  const gzipped = zlib.gzipSync(metadata);
  let dir: string;
  let paths: { dir: string; packageJSON: string; packageMetaData: string; tarball: string };
  let upstream: http2.Http2Server;
  let proxy: http.Server;
  let session: http2.ClientHttp2Session | undefined;
  let onStream: (stream: http2.ServerHttp2Stream) => void;
  let onRequest: ((stream: http2.ClientHttp2Stream) => void) | undefined;
  let fakeRequest: (() => Duplex) | undefined;
  let etag: string | undefined;

  const listen = (server: http.Server | http2.Http2Server) =>
    new Promise<number>((resolve) =>
      server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)),
    );
  const get = (kind: "meta" | "tarball") =>
    fetch(`http://127.0.0.1:${(proxy.address() as AddressInfo).port}/${kind}`, {
      signal: AbortSignal.timeout(2000),
    });
  /** "ok" with the body, or how the request failed; "TimeoutError" means it hung. */
  const outcome = async (kind: "meta" | "tarball") => {
    try {
      const res = await get(kind);
      return { status: res.status, body: Buffer.from(await res.arrayBuffer()), error: "" };
    } catch (err) {
      return { status: 0, body: Buffer.alloc(0), error: (err as Error).name };
    }
  };
  const files = async () => (await fs.promises.readdir(dir)).sort();

  beforeEach(async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "upstreamdrop-"));
    paths = {
      dir,
      packageJSON: path.join(dir, "package.json.gzip"),
      packageMetaData: path.join(dir, "package.meta.json"),
      tarball: path.join(dir, "pkg-1.0.0.tgz"),
    };
    etag = undefined;
    fakeRequest = undefined;
    onRequest = undefined;
    upstream = http2.createServer();
    upstream.on("sessionError", () => {});
    upstream.on("stream", (stream: http2.ServerHttp2Stream) => {
      stream.on("error", () => {});
      onStream(stream);
    });
    const port = await listen(upstream);
    const manager = {
      request: async (headers: http2.OutgoingHttpHeaders) => {
        if (fakeRequest) return fakeRequest();
        if (!session || session.destroyed) {
          session = http2.connect(`http://127.0.0.1:${port}`);
          session.on("error", () => {});
        }
        const stream = session.request(headers);
        onRequest?.(stream);
        return stream;
      },
    } as unknown as H2ConnectionManager;
    proxy = http.createServer((req, res) => {
      if (req.url === "/tarball") return void handleTarball(manager, {}, paths, res);
      const parsed = { pkgName: "pkg", tarball: null };
      void handlePackageJSON(
        manager, {}, paths, parsed, "http://proxy", 0, res, etag, undefined, "r", undefined,
      );
    });
    await listen(proxy);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    session?.destroy();
    session = undefined;
    proxy.closeAllConnections();
    proxy.close();
    upstream.close();
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  });

  const respond = (stream: http2.ServerHttp2Stream, body: Buffer, headers = {}) => {
    stream.respond({ ":status": 200, ...headers });
    stream.end(body);
  };
  /**
   * Sends everything but the end, and kills the session while the proxy is
   * caching the body and still has received bytes queued: the case in which
   * the stream's consumers get neither `end` nor `error`.
   */
  const dropMidway = (body: Buffer, headers = {}) => {
    onStream = (stream) => {
      stream.respond({ ":status": 200, ...headers });
      stream.write(body.subarray(0, body.length - 1));
    };
    onRequest = (stream) => {
      const poll = () => {
        if (stream.destroyed) return;
        const caching = fs.readdirSync(dir).some((f) => f.endsWith(".tmp"));
        if (caching && stream.readableLength > 0) session!.destroy();
        else setImmediate(poll);
      };
      poll();
    };
  };

  it("fails the metadata request, cleans up, and lets the next one succeed", async () => {
    dropMidway(gzipped, { "content-encoding": "gzip" });
    const [leader, follower] = await Promise.all([outcome("meta"), outcome("meta")]);
    expect(leader.error).not.toBe("TimeoutError");
    expect(follower.error).not.toBe("TimeoutError");
    await vi.waitFor(async () => expect(await files()).toEqual([]));

    onRequest = undefined;
    onStream = (stream) => respond(stream, gzipped, { "content-encoding": "gzip" });
    const retry = await outcome("meta");
    expect(retry.status).toBe(200);
    expect(retry.body.toString()).toBe(metadata);
  });

  it("fails the tarball request, cleans up, and lets the next one succeed", async () => {
    const headers = { "content-length": gzipped.length };
    dropMidway(gzipped, headers);
    const [leader, follower] = await Promise.all([outcome("tarball"), outcome("tarball")]);
    expect(leader.error).not.toBe("TimeoutError");
    expect(follower.error).not.toBe("TimeoutError");
    await vi.waitFor(async () => expect(await files()).toEqual([]));

    onRequest = undefined;
    onStream = (stream) => respond(stream, gzipped, headers);
    const retry = await outcome("tarball");
    expect(retry.status).toBe(200);
    expect(retry.body.equals(gzipped)).toBe(true);
  });

  it("never caches a tarball shorter than its content-length", async () => {
    // Node may also report a cut-off body as a normal `end`.
    fakeRequest = () => {
      const stream = new Duplex({ read() {}, write: (_c, _e, cb) => cb() });
      setTimeout(() => {
        stream.emit("response", { ":status": 200, "content-length": "100" });
        stream.push(Buffer.alloc(40));
        stream.push(null);
      }, 5);
      return stream;
    };
    await outcome("tarball");
    await vi.waitFor(async () => expect(await files()).toEqual([]));
  });

  it("still serves the whole cached body on a 304", async () => {
    await fs.promises.writeFile(paths.packageJSON, gzipped);
    etag = '"e"';
    onStream = (stream) => stream.respond({ ":status": 304 }, { endStream: true });
    const res = await outcome("meta");
    expect(res.status).toBe(200);
    expect(res.body.toString()).toBe(metadata);
  });
});
