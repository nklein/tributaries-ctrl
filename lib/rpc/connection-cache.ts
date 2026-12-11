import { createClient, type Client, type Transport } from "@connectrpc/connect";
import { createGrpcTransport, Http2SessionManager } from "@connectrpc/connect-node";
import { FactoryService } from "@buf/nklein_tributaries-proto.bufbuild_es/tributaries/v1/factory_pb.js";
import { InstanceService } from "@buf/nklein_tributaries-proto.bufbuild_es/tributaries/v1/instance_pb.js";

/** How long a call to a factory or instance may take before it fails. */
export const CALL_TIMEOUT_MS = 10_000;

export type FactoryClient = Client<typeof FactoryService>;
export type InstanceClient = Client<typeof InstanceService>;

/** Makes the transport for one endpoint. Tests pass in-memory transports. */
export type TransportFactory = (endpoint: string) => Transport;

interface Connection {
  transport: Transport;
  /** Only for real HTTP/2 connections. */
  sessionManager?: Http2SessionManager;
}

/**
 * One connection per endpoint, kept and reused for every call to the
 * factories and instances there. The Registry owns one, shares it with its
 * Factory and Instance objects, and closes it when it stops.
 */
export class RpcConnectionCache {
  readonly #connections = new Map<string, Connection>();
  readonly #makeTransport: TransportFactory | undefined;

  /**
   * @param makeTransport How to reach an endpoint. Defaults to gRPC over
   *   HTTP/2; tests pass connect-es's in-memory `createRouterTransport`.
   */
  constructor(makeTransport?: TransportFactory) {
    this.#makeTransport = makeTransport;
  }

  /** A client for the FactoryService at `endpoint`, on its cached connection. */
  factory(endpoint: string): FactoryClient {
    return createClient(FactoryService, this.#connection(endpoint).transport);
  }

  /** A client for the InstanceService at `endpoint`, on its cached connection. */
  instance(endpoint: string): InstanceClient {
    return createClient(InstanceService, this.#connection(endpoint).transport);
  }

  /** Close every connection. Later calls open new ones. */
  close(): void {
    for (const connection of this.#connections.values()) connection.sessionManager?.abort();
    this.#connections.clear();
  }

  #connection(endpoint: string): Connection {
    let connection = this.#connections.get(endpoint);
    if (!connection) {
      if (this.#makeTransport) {
        connection = { transport: this.#makeTransport(endpoint) };
      } else {
        const baseUrl = `http://${endpoint}`;
        const sessionManager = new Http2SessionManager(baseUrl);
        connection = { transport: createGrpcTransport({ baseUrl, sessionManager }), sessionManager };
      }
      this.#connections.set(endpoint, connection);
    }
    return connection;
  }
}
