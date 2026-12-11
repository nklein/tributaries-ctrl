import { CALL_TIMEOUT_MS, type RpcConnectionCache } from "../rpc/connection-cache.ts";
import type { FactoryRegistration } from "../registry/service.ts";
import { Instance } from "../instance/instance.ts";
import type { FactoryDescription } from "../types.ts";

/** A registered factory, ready to make instances. Get one from a Registry. */
export class Factory {
  /** Registration ID the registry assigned. */
  readonly id: string;
  readonly name: string;
  /** Where the factory serves FactoryService. */
  readonly endpoint: string;
  /** What the factory makes. */
  readonly info: FactoryDescription;
  readonly registeredAt: Date;

  readonly #registration: FactoryRegistration;
  readonly #rpc: RpcConnectionCache;
  readonly #isRegistered: () => boolean;
  readonly #onInstanceExit: () => void;
  readonly #instances = new Set<Instance>();

  /** @internal Use Registry.getFactory() or Registry.getFactories(). */
  constructor(
    registration: FactoryRegistration,
    rpc: RpcConnectionCache,
    isRegistered: () => boolean,
    onInstanceExit: () => void = () => {},
  ) {
    this.id = registration.id;
    this.name = registration.info.name;
    this.endpoint = registration.endpoint;
    this.info = registration.info;
    this.registeredAt = registration.registeredAt;
    this.#registration = registration;
    this.#rpc = rpc;
    this.#isRegistered = isRegistered;
    this.#onInstanceExit = onInstanceExit;
  }

  /** Instances made through this object that haven't exited. */
  get instances(): Instance[] {
    return [...this.#instances];
  }

  /** True if this factory may make another instance. */
  get hasCapacity(): boolean {
    return this.info.maxInstances === undefined || this.#instances.size < this.info.maxInstances;
  }

  /** Ask the factory to make a new instance. */
  async createInstance(): Promise<Instance> {
    if (!this.#isRegistered()) {
      throw new Error(`Factory "${this.name}" at ${this.endpoint} is no longer registered`);
    }
    if (!this.hasCapacity) {
      throw new Error(
        `Factory "${this.name}" at ${this.endpoint} already has its maximum of ${this.info.maxInstances} instances`,
      );
    }

    const response = await this.#rpc
      .factory(this.endpoint)
      .createInstance({ factoryName: this.name }, { timeoutMs: CALL_TIMEOUT_MS });

    const instance: Instance = new Instance({
      id: response.instanceId,
      controlEndpoint: response.controlEndpoint,
      dataEndpoint: response.dataEndpoint,
      info: this.info,
      ...(this.#registration.outputPort && { outputPort: this.#registration.outputPort }),
      rpc: this.#rpc,
      onExit: () => {
        this.#instances.delete(instance);
        this.#onInstanceExit();
      },
    });
    this.#instances.add(instance);
    return instance;
  }
}
