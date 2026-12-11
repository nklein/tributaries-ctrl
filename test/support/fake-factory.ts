// A stand-in factory process for tests. Like a real component, it serves
// FactoryService and InstanceService and registers itself over gRPC.
import { Code, ConnectError, createClient } from "@connectrpc/connect";
import { createGrpcTransport } from "@connectrpc/connect-node";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { FactoryInfoSchema, FactoryService } from "@buf/nklein_tributaries-proto.bufbuild_es/tributaries/v1/factory_pb.js";
import { InstanceService } from "@buf/nklein_tributaries-proto.bufbuild_es/tributaries/v1/instance_pb.js";
import { RegistryService } from "@buf/nklein_tributaries-proto.bufbuild_es/tributaries/v1/registry_pb.js";
import { GrpcServer } from "../../lib/rpc/server.ts";

export type FakeFactoryInfo = MessageInitShape<typeof FactoryInfoSchema>;

export class FakeFactoryProcess {
  readonly #infos: FakeFactoryInfo[];
  readonly #server: GrpcServer;
  /** Live instance IDs, mapped to the factory name that made them. */
  readonly live = new Map<string, string>();
  #next = 0;

  /** Serve the given factories, all on one endpoint. */
  constructor(infos: FakeFactoryInfo[]) {
    this.#infos = infos;
    this.#server = new GrpcServer("127.0.0.1:0", (router) => {
      router.service(FactoryService, {
        describe: (req) => ({ info: this.#find(req.factoryName) }),
        createInstance: (req) => {
          this.#find(req.factoryName);
          const instanceId = `${req.factoryName}-${++this.#next}`;
          this.live.set(instanceId, req.factoryName);
          return { instanceId, controlEndpoint: this.endpoint, dataEndpoint: this.endpoint };
        },
      });
      router.service(InstanceService, {
        exit: (req) => {
          if (!this.live.delete(req.instanceId)) {
            throw new ConnectError(`no instance ${req.instanceId}`, Code.NotFound);
          }
          return {};
        },
      });
    });
  }

  get endpoint(): string {
    return this.#server.address;
  }

  /** Start serving and register every factory. Returns their registration IDs. */
  async start(registryAddress: string): Promise<string[]> {
    await this.#server.start();
    const registry = createClient(
      RegistryService,
      createGrpcTransport({ baseUrl: `http://${registryAddress}` }),
    );
    const ids: string[] = [];
    for (const info of this.#infos) {
      const { factoryId } = await registry.registerFactory({ info, factoryEndpoint: this.endpoint });
      ids.push(factoryId);
    }
    return ids;
  }

  async stop(): Promise<void> {
    await this.#server.stop();
  }

  #find(name: string): FakeFactoryInfo {
    const info = this.#infos.find((i) => i.name === name);
    if (!info) throw new ConnectError(`no factory named ${name}`, Code.NotFound);
    return info;
  }
}
