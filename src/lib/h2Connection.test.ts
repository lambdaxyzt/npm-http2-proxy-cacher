import net, { type AddressInfo } from "node:net";
import { vi } from "vitest";
import { connectViaSocks } from "@src/lib/h2Connection";
import { H2ConnectionManager } from "@src/lib/h2ConnectionManager";

const TIMEOUT_MS = 300;

describe("connecting to a host that accepts and then goes silent", () => {
  let server: net.Server;
  let sockets: net.Socket[];
  let onData: (socket: net.Socket, data: Buffer) => void;
  let port: number;

  beforeEach(async () => {
    sockets = [];
    onData = () => {};
    server = net.createServer((socket) => {
      sockets.push(socket);
      socket.on("error", () => {});
      socket.on("data", (data) => onData(socket, data as Buffer));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterEach(() => {
    sockets.forEach((socket) => socket.destroy());
    server.close();
  });

  /** The rejection message, or "hung" if nothing happened well past the limit. */
  const failure = (attempt: Promise<unknown>) =>
    Promise.race([
      attempt.then(
        () => "connected",
        (err: Error) => err.message,
      ),
      new Promise<string>((resolve) => setTimeout(resolve, 2000, "hung")),
    ]);
  const closed = () => vi.waitFor(() => expect(sockets.every((s) => s.destroyed)).toBe(true));

  it("gives up on the TLS handshake and closes the socket", async () => {
    expect(await failure(connectViaSocks(`https://127.0.0.1:${port}`, null, TIMEOUT_MS))).toMatch(
      /timed out/,
    );
    await closed();
  });

  it("gives up on the TLS handshake through a SOCKS proxy", async () => {
    // Accepts the tunnel straight away, as xray does, then never relays a byte.
    let step = 0;
    onData = (socket) => {
      step++;
      if (step === 1) socket.write(Buffer.from([5, 0]));
      if (step === 2) socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 80]));
    };
    const proxy = { host: "127.0.0.1", port };
    const message = await failure(connectViaSocks("https://example.test", proxy, TIMEOUT_MS));
    expect(message).toMatch(/example\.test:443 via SOCKS .*timed out/);
    expect(step).toBeGreaterThan(2);
    await closed();
  });

  it("gives up on a SOCKS proxy that never answers", async () => {
    const proxy = { host: "127.0.0.1", port };
    expect(await failure(connectViaSocks("https://example.test", proxy, TIMEOUT_MS))).toMatch(
      /timed out/i,
    );
    await closed();
  });

  it("lets the next request open a new connection", async () => {
    const manager = new H2ConnectionManager(`https://127.0.0.1:${port}`, null, {
      connectTimeoutMs: TIMEOUT_MS,
    });
    const both = [manager.request({}), manager.request({})].map(failure);
    for (const message of await Promise.all(both)) expect(message).toMatch(/timed out/);
    expect(sockets).toHaveLength(1);

    expect(await failure(manager.request({}))).toMatch(/timed out/);
    expect(sockets).toHaveLength(2);
  });
});
