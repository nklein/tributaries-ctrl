import { createClient, type Client } from "@connectrpc/connect";
import { createGrpcTransport, Http2SessionManager } from "@connectrpc/connect-node";
import { FactoryService } from "@buf/nklein_tributaries-proto.bufbuild_es/tributaries/v1/factory_pb.js";
import { InstanceService } from "@buf/nklein_tributaries-proto.bufbuild_es/tributaries/v1/instance_pb.js";

/** How long a call to a factory or instance may take before it fails. */
export const CALL_TIMEOUT_MS = 10_000;

export type FactoryClient = Client<typeof FactoryService>;
export type InstanceClient = Client<typeof InstanceService>;

/**
 * One HTTP/2 connection per endpoint, kept and reused for every call to the
 * factories and instances there. The Registry owns one, shares it with its
 * Factory and Instance objects, and closes it when it stops.
 */
export class RpcConnectionCache {
  readonly #connections = new Map<string, Http2SessionManager>();

  /** A client for the FactoryService at `endpoint`, on its cached connection. */
  factory(endpoint: string): FactoryClient {
    return createClient(FactoryService, this.#transport(endpoint));
  }

  /** A client for the InstanceService at `endpoint`, on its cached connection. */
  instance(endpoint: string): InstanceClient {
    return createClient(InstanceService, this.#transport(endpoint));
  }

  /** Close every connection. Later calls open new ones. */
  close(): void {
    for (const connection of this.#connections.values()) connection.abort();
    this.#connections.clear();
  }

  #transport(endpoint: string) {
    const baseUrl = `http://${endpoint}`;
    let sessionManager = this.#connections.get(endpoint);
    if (!sessionManager) {
      sessionManager = new Http2SessionManager(baseUrl);
      this.#connections.set(endpoint, sessionManager);
    }
    return createGrpcTransport({ baseUrl, sessionManager });
  }
}
