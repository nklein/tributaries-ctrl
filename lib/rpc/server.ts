import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";
import type { ConnectRouter } from "@connectrpc/connect";
import { connectNodeAdapter } from "@connectrpc/connect-node";
import { formatAddress, parseListenAddress, type ListenAddress } from "./address.ts";

/** How long `stop()` lets in-flight calls finish before dropping connections. */
const STOP_GRACE_MS = 5000;

/**
 * An HTTP/2 server for Connect routes. It speaks gRPC, which is what
 * components in other languages use, as well as gRPC-Web and Connect.
 */
export class GrpcServer {
  readonly #listen: ListenAddress;
  readonly #routes: (router: ConnectRouter) => void;
  #server: http2.Http2Server | undefined;
  readonly #sessions = new Set<http2.ServerHttp2Session>();
  #boundAddress: string | undefined;

  constructor(address: string | number, routes: (router: ConnectRouter) => void) {
    this.#listen = parseListenAddress(address);
    this.#routes = routes;
  }

  get isRunning(): boolean {
    return this.#server !== undefined;
  }

  /** The address being listened on, or the requested one when stopped. */
  get address(): string {
    return this.#boundAddress ?? formatAddress(this.#listen.host, this.#listen.port);
  }

  /** Start listening. Does nothing if already running. */
  async start(): Promise<void> {
    if (this.#server) return;

    const server = http2.createServer(connectNodeAdapter({ routes: this.#routes }));
    server.on("session", (session) => {
      this.#sessions.add(session);
      session.once("close", () => this.#sessions.delete(session));
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      const { host, port } = this.#listen;
      const onListening = () => {
        server.off("error", reject);
        resolve();
      };
      if (host === "") server.listen(port, onListening);
      else server.listen(port, host, onListening);
    });

    const bound = server.address() as AddressInfo;
    this.#boundAddress = formatAddress(this.#listen.host || bound.address, bound.port);
    this.#server = server;
  }

  /**
   * Stop listening. In-flight calls get a few seconds to finish; then any
   * remaining connections are dropped. Does nothing if not running.
   */
  async stop(): Promise<void> {
    const server = this.#server;
    if (!server) return;
    this.#server = undefined;
    this.#boundAddress = undefined;

    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    // Clients hold HTTP/2 sessions open, so close them or server.close() waits forever.
    for (const session of this.#sessions) session.close();

    const timer = setTimeout(() => {
      for (const session of this.#sessions) session.destroy();
    }, STOP_GRACE_MS);
    try {
      await closed;
    } finally {
      clearTimeout(timer);
      this.#sessions.clear();
    }
  }
}
