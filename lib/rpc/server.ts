import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";
import type { ConnectRouter } from "@connectrpc/connect";
import { connectNodeAdapter } from "@connectrpc/connect-node";
import { formatAddress, parseListenAddress, type ListenAddress } from "./address.ts";

/** How long `stop()` lets in-flight calls finish before dropping connections. */
const STOP_GRACE_MS = 5000;

/** Thrown by `GrpcServer.start()` when its port is taken. */
export class AddressInUseError extends Error {
  readonly code = "EADDRINUSE";
  /** True if this server had been listening on the port before, and lost it. */
  readonly reused: boolean;

  constructor(address: string, reused: boolean) {
    super(`${address} is already in use`);
    this.name = "AddressInUseError";
    this.reused = reused;
  }
}

/**
 * An HTTP/2 server for Connect routes. It speaks gRPC, which is what
 * components in other languages use, as well as gRPC-Web and Connect.
 */
export class GrpcServer {
  /**
   * Where to listen. When asked for port 0, the port it gets the first time
   * replaces the 0, so it listens on the same port every time it starts, and
   * clients that learned the address can keep using it.
   */
  #listen: ListenAddress;
  #hasListened = false;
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

  /** The address being listened on; when stopped, where it will listen next. */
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

    const { host, port } = this.#listen;
    await new Promise<void>((resolve, reject) => {
      const onError = (e: NodeJS.ErrnoException) => {
        reject(e.code === "EADDRINUSE" ? new AddressInUseError(this.address, this.#hasListened) : e);
      };
      server.once("error", onError);
      const onListening = () => {
        server.off("error", onError);
        resolve();
      };
      if (host === "") server.listen(port, onListening);
      else server.listen(port, host, onListening);
    });

    const bound = server.address() as AddressInfo;
    this.#boundAddress = formatAddress(host || bound.address, bound.port);
    this.#listen = { host, port: bound.port };
    this.#hasListened = true;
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
