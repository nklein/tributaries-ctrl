import { CALL_TIMEOUT_MS, type RpcConnectionCache } from "../rpc/connection-cache.ts";

/** What a Factory hands an Instance when creating it. */
export interface InstanceInit {
  id: string;
  factoryName: string;
  controlEndpoint: string;
  /** Empty or absent for sinks. */
  dataEndpoint?: string;
  rpc: RpcConnectionCache;
  /** Called once the instance has exited. */
  onExit: () => void;
}

/** A running component instance made by a factory. */
export class Instance {
  readonly id: string;
  /** Name of the factory that made this instance. */
  readonly factoryName: string;
  /** Where the instance serves InstanceService. */
  readonly controlEndpoint: string;
  /** Where the instance serves its output stream; absent for sinks. */
  readonly dataEndpoint?: string;

  readonly #rpc: RpcConnectionCache;
  readonly #onExit: () => void;
  #exited = false;

  constructor(init: InstanceInit) {
    this.id = init.id;
    this.factoryName = init.factoryName;
    this.controlEndpoint = init.controlEndpoint;
    if (init.dataEndpoint) this.dataEndpoint = init.dataEndpoint;
    this.#rpc = init.rpc;
    this.#onExit = init.onExit;
  }

  /** True once `exit()` has succeeded. */
  get exited(): boolean {
    return this.#exited;
  }

  /** Shut the instance down. Does nothing if it has already exited. */
  async exit(): Promise<void> {
    if (this.#exited) return;
    await this.#rpc
      .instance(this.controlEndpoint)
      .exit({ instanceId: this.id }, { timeoutMs: CALL_TIMEOUT_MS });
    this.#exited = true;
    this.#onExit();
  }
}
