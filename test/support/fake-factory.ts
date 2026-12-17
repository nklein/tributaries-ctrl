// In-memory stand-ins for component processes. Each FakeHost serves
// FactoryService and InstanceService as connect-es routes, reached through
// createRouterTransport: no sockets, no HTTP/2. Each instance records the
// calls it gets, for tests to check.
import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { Code, ConnectError, createRouterTransport, type ConnectRouter } from "@connectrpc/connect";
import {
  FactoryInfoSchema,
  FactoryService,
  type FactoryInfo,
} from "@buf/nklein_tributaries-proto.bufbuild_es/tributaries/v1/factory_pb.js";
import {
  ConnectionState,
  InstanceService,
  RunState,
  type Upstream,
} from "@buf/nklein_tributaries-proto.bufbuild_es/tributaries/v1/instance_pb.js";
import { Registry } from "../../lib/registry/registry.ts";
import { FactoryRegistrations } from "../../lib/registry/service.ts";
import { RpcConnectionCache } from "../../lib/rpc/connection-cache.ts";
import { toFactoryDescription } from "../../lib/rpc/convert.ts";

export type FakeFactoryInfo = MessageInitShape<typeof FactoryInfoSchema>;

export interface FakeInstance {
  factoryName: string;
  state: "paused" | "running";
  configuration: Record<string, unknown>;
  upstreams: Upstream[];
  connectCalls: number;
  resets: number;
  /** Reported by GetStatus; tests may set it. */
  entryCount: number;
}

/** Configuration containing this key is rejected, as a schema failure would be. */
export const REJECTED_SETTING = "rejectMe";

/** One component process: several factories behind one endpoint. */
export class FakeHost {
  readonly endpoint: string;
  readonly infos: FactoryInfo[];
  /** Live instances by ID. */
  readonly live = new Map<string, FakeInstance>();
  /** How long CreateInstance takes to answer; tests may set it. */
  createDelayMs = 0;
  /** If set, CreateInstance fails with this; tests may set it. */
  createFailure: ConnectError | undefined;
  /** How many CreateInstance calls have arrived. */
  createCalls = 0;
  #next = 0;

  constructor(endpoint: string, infos: FakeFactoryInfo[]) {
    this.endpoint = endpoint;
    this.infos = infos.map((info) => create(FactoryInfoSchema, info));
  }

  /**
   * Make an instance the registry doesn't know about, as another control
   * plane might, so it takes one of the factory's slots. Returns its ID.
   */
  occupy(factoryName: string): string {
    const instanceId = `${factoryName}-${++this.#next}`;
    this.live.set(instanceId, {
      factoryName,
      state: "paused",
      configuration: { defaulted: true },
      upstreams: [],
      connectCalls: 0,
      resets: 0,
      entryCount: 0,
    });
    return instanceId;
  }

  readonly routes = (router: ConnectRouter): void => {
    router.service(FactoryService, {
      describe: (req) => ({ info: this.#find(req.factoryName) }),
      createInstance: async (req) => {
        const info = this.#find(req.factoryName);
        this.createCalls++;
        if (this.createDelayMs > 0) await Bun.sleep(this.createDelayMs);
        if (this.createFailure) throw this.createFailure;
        const live = [...this.live.values()].filter((i) => i.factoryName === req.factoryName).length;
        if (info.maxInstances !== undefined && live >= info.maxInstances) {
          throw new ConnectError(
            `${req.factoryName} already has its maximum of ${info.maxInstances} instances`,
            Code.ResourceExhausted,
          );
        }
        const instanceId = this.occupy(req.factoryName);
        return {
          instanceId,
          controlEndpoint: this.endpoint,
          dataEndpoint: info.output ? this.endpoint : "",
        };
      },
    });
    router.service(InstanceService, {
      start: (req) => {
        this.#instance(req.instanceId).state = "running";
        return {};
      },
      pause: (req) => {
        this.#instance(req.instanceId).state = "paused";
        return {};
      },
      reset: (req) => {
        this.#instance(req.instanceId).resets++;
        return {};
      },
      getStatus: (req) => {
        const instance = this.#instance(req.instanceId);
        return {
          state: instance.state === "running" ? RunState.RUNNING : RunState.PAUSED,
          // The fake reports every upstream as connected and has no subscribers.
          upstreams: instance.upstreams.map((upstream) => ({ upstream, state: ConnectionState.CONNECTED })),
          entryCount: instance.entryCount,
        };
      },
      configure: (req) => {
        const instance = this.#instance(req.instanceId);
        let config: Record<string, unknown>;
        try {
          config = JSON.parse(req.configuration);
        } catch {
          throw new ConnectError("configuration is not valid JSON", Code.InvalidArgument);
        }
        if (REJECTED_SETTING in config) {
          throw new ConnectError(`${REJECTED_SETTING}: not allowed`, Code.InvalidArgument);
        }
        instance.configuration = { defaulted: true, ...config };
        return {};
      },
      getConfiguration: (req) => ({
        configuration: JSON.stringify(this.#instance(req.instanceId).configuration),
      }),
      connect: (req) => {
        const instance = this.#instance(req.instanceId);
        instance.upstreams = req.upstreams;
        instance.connectCalls++;
        return {};
      },
      exit: (req) => {
        this.#instance(req.instanceId);
        this.live.delete(req.instanceId);
        return {};
      },
    });
  };

  #find(name: string): FactoryInfo {
    const info = this.infos.find((i) => i.name === name);
    if (!info) throw new ConnectError(`no factory named ${name}`, Code.NotFound);
    return info;
  }

  #instance(id: string): FakeInstance {
    const instance = this.live.get(id);
    if (!instance) throw new ConnectError(`no instance ${id}`, Code.NotFound);
    return instance;
  }
}

/**
 * A Registry whose factories are these fakes, reached in memory. Nothing
 * listens on a port: the registrations are added directly, as if each fake
 * had called RegisterFactory. The registry is never started.
 */
export function inMemoryRegistry(hosts: FakeHost[]): { registry: Registry; registrations: FactoryRegistrations } {
  const registrations = new FactoryRegistrations();
  for (const host of hosts) {
    for (const info of host.infos) {
      registrations.add(toFactoryDescription(info), host.endpoint, info.output);
    }
  }
  const rpc = new RpcConnectionCache((endpoint) => {
    const host = hosts.find((h) => h.endpoint === endpoint);
    if (!host) throw new ConnectError(`nothing at ${endpoint}`, Code.Unavailable);
    return createRouterTransport(host.routes);
  });
  return { registry: new Registry("127.0.0.1:0", {}, { registrations, rpc }), registrations };
}
