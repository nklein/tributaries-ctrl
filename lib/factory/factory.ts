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
  readonly #onCapacityChange: (cause: "exit" | "failed-create") => void;
  readonly #instances = new Set<Instance>();
  /** createInstance() calls still waiting for the component to answer. */
  #creating = 0;

  /** @internal Use Registry.getFactory() or Registry.getFactories(). */
  constructor(
    registration: FactoryRegistration,
    rpc: RpcConnectionCache,
    isRegistered: () => boolean,
    onCapacityChange: (cause: "exit" | "failed-create") => void = () => {},
  ) {
    this.id = registration.id;
    this.name = registration.info.name;
    this.endpoint = registration.endpoint;
    this.info = registration.info;
    this.registeredAt = registration.registeredAt;
    this.#registration = registration;
    this.#rpc = rpc;
    this.#isRegistered = isRegistered;
    this.#onCapacityChange = onCapacityChange;
  }

  /** Instances made through this object that haven't exited. */
  get instances(): Instance[] {
    return [...this.#instances];
  }

  /**
   * @internal Instances that count against `maxInstances`: those made through
   * this object that haven't exited, plus those still being made.
   */
  get load(): number {
    return this.#instances.size + this.#creating;
  }

  /** True if this factory may make another instance. */
  get hasCapacity(): boolean {
    return this.info.maxInstances === undefined || this.load < this.info.maxInstances;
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

    // Hold the slot while waiting, so parallel calls can't all pass the check above.
    this.#creating++;
    let response;
    try {
      response = await this.#rpc
        .factory(this.endpoint)
        .createInstance({ factoryName: this.name }, { timeoutMs: CALL_TIMEOUT_MS });
    } catch (e) {
      this.#creating--;
      this.#onCapacityChange("failed-create");
      throw e;
    }
    this.#creating--;

    const instance: Instance = new Instance({
      id: response.instanceId,
      controlEndpoint: response.controlEndpoint,
      dataEndpoint: response.dataEndpoint,
      info: this.info,
      ...(this.#registration.outputPort && { outputPort: this.#registration.outputPort }),
      rpc: this.#rpc,
      onExit: () => {
        this.#instances.delete(instance);
        this.#onCapacityChange("exit");
      },
    });
    this.#instances.add(instance);
    return instance;
  }
}
