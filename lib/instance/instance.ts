import type { Port } from "@buf/nklein_tributaries-proto.bufbuild_es/tributaries/v1/port_pb.js";
import { CALL_TIMEOUT_MS, type RpcConnectionCache } from "../rpc/connection-cache.ts";
import { toInstanceStatus } from "../rpc/convert.ts";
import type { Bounds, FactoryDescription, InstanceStatus, PortSpec } from "../types.ts";

/** What a Factory hands an Instance when creating it. */
export interface InstanceInit {
  id: string;
  controlEndpoint: string;
  /** Empty or absent for sinks. */
  dataEndpoint?: string;
  /** The factory's description: ports, upstream bounds, and so on. */
  info: FactoryDescription;
  /** The factory's output port as it sent it, for Connect requests. */
  outputPort?: Port;
  rpc: RpcConnectionCache;
  /** Called once the instance has exited. */
  onExit: () => void;
}

/** A JSON object: an instance's configuration. */
export type Configuration = { [key: string]: unknown };

/** A running component instance made by a factory. */
export class Instance {
  readonly id: string;
  /** Name of the factory that made this instance. */
  readonly factoryName: string;
  /** Where the instance serves InstanceService. */
  readonly controlEndpoint: string;
  /** Where the instance serves its output stream; absent for sinks. */
  readonly dataEndpoint?: string;

  readonly #info: FactoryDescription;
  readonly #outputPort?: Port;
  readonly #rpc: RpcConnectionCache;
  readonly #onExit: () => void;
  #upstreams: Instance[] = [];
  #exited = false;
  /** Why the instance is gone, if not because `exit()` was called. */
  #goneBecause?: string;

  constructor(init: InstanceInit) {
    this.id = init.id;
    this.factoryName = init.info.name;
    this.controlEndpoint = init.controlEndpoint;
    if (init.dataEndpoint) this.dataEndpoint = init.dataEndpoint;
    this.#info = init.info;
    if (init.outputPort) this.#outputPort = init.outputPort;
    this.#rpc = init.rpc;
    this.#onExit = init.onExit;
  }

  /** True once `exit()` has succeeded, or its factory has unregistered. */
  get exited(): boolean {
    return this.#exited;
  }

  /** The instances this one reads from, as last set by `connect()`. */
  get upstreams(): Instance[] {
    return [...this.#upstreams];
  }

  /** Begin or resume producing frames. Does nothing if already running. */
  async start(): Promise<void> {
    await this.#control().start({ instanceId: this.id }, { timeoutMs: CALL_TIMEOUT_MS });
  }

  /** Stop producing frames, keeping internal state. */
  async pause(): Promise<void> {
    await this.#control().pause({ instanceId: this.id }, { timeoutMs: CALL_TIMEOUT_MS });
  }

  /**
   * Clear internal state, such as positions or phases, without changing
   * whether the instance is running.
   */
  async reset(): Promise<void> {
    await this.#control().reset({ instanceId: this.id }, { timeoutMs: CALL_TIMEOUT_MS });
  }

  /** What the instance reports: run state, upstreams, and output size. */
  async status(): Promise<InstanceStatus> {
    const response = await this.#control().getStatus({ instanceId: this.id }, { timeoutMs: CALL_TIMEOUT_MS });
    return toInstanceStatus(response);
  }

  /**
   * Replace the whole configuration. Settings left out return to their
   * defaults; read the current one with `configuration()`. The instance
   * checks it against its factory's schema and rejects it if it doesn't fit.
   */
  async configure(config: Configuration): Promise<void> {
    await this.#control().configure(
      { instanceId: this.id, configuration: JSON.stringify(config) },
      { timeoutMs: CALL_TIMEOUT_MS },
    );
  }

  /** The configuration in effect, with defaults filled in. */
  async configuration(): Promise<Configuration> {
    const response = await this.#control().getConfiguration(
      { instanceId: this.id },
      { timeoutMs: CALL_TIMEOUT_MS },
    );
    return JSON.parse(response.configuration) as Configuration;
  }

  /**
   * Read from these instances, replacing any earlier upstreams. An empty
   * list disconnects. Each upstream's output type must match this instance's
   * input, and the count must be within its factory's upstream bounds.
   */
  async connect(upstreams: Instance | Instance[]): Promise<void> {
    const list = Array.isArray(upstreams) ? upstreams : [upstreams];
    this.#checkConnection(list);
    await this.#control().connect(
      {
        instanceId: this.id,
        upstreams: list.map((up) => ({
          dataEndpoint: up.dataEndpoint!,
          instanceId: up.id,
          port: up.#outputPort!,
        })),
      },
      { timeoutMs: CALL_TIMEOUT_MS },
    );
    this.#upstreams = [...list];
  }

  /** Shut the instance down. Does nothing if it has already exited. */
  async exit(): Promise<void> {
    if (this.#exited) return;
    await this.#rpc
      .instance(this.controlEndpoint)
      .exit({ instanceId: this.id }, { timeoutMs: CALL_TIMEOUT_MS });
    this.#exited = true;
    this.#upstreams = [];
    this.#onExit();
  }

  /**
   * @internal Mark the instance gone without calling it, because its
   * component has gone: its factory unregistered, which a factory does only
   * after exiting its instances, or was replaced by a restarted one.
   */
  markGone(reason: string): void {
    if (this.#exited) return;
    this.#exited = true;
    this.#goneBecause = reason;
    this.#upstreams = [];
  }

  #control() {
    if (this.#exited) {
      throw new Error(`Instance ${this.id} has exited${this.#goneBecause ? `: ${this.#goneBecause}` : ""}`);
    }
    return this.#rpc.instance(this.controlEndpoint);
  }

  #checkConnection(list: Instance[]): void {
    const bounds = this.#info.upstreams;
    if (list.length < bounds.min || (bounds.max !== undefined && list.length > bounds.max)) {
      throw new Error(`${this.id} takes ${describeBounds(bounds)} upstreams, not ${list.length}`);
    }
    const seen = new Set<Instance>();
    for (const up of list) {
      if (seen.has(up)) throw new Error(`${up.id} is listed more than once`);
      seen.add(up);
      if (up.#exited) throw new Error(`${up.id} has exited`);
      const output = up.#info.output;
      if (!output || !up.dataEndpoint || !up.#outputPort) {
        throw new Error(`${up.id} has no output to connect to`);
      }
      const input = this.#info.input!; // bounds.max > 0 means there is an input
      if (output.keyKind !== input.keyKind || output.dimension !== input.dimension) {
        throw new Error(`${up.id} outputs ${describePort(output)}, but ${this.id} takes ${describePort(input)}`);
      }
    }
  }
}

function describePort(port: PortSpec): string {
  return `${port.keyKind}/${port.dimension}`;
}

function describeBounds(bounds: Bounds): string {
  if (bounds.max === bounds.min) return `exactly ${bounds.min}`;
  return bounds.max === undefined ? `at least ${bounds.min}` : `${bounds.min} to ${bounds.max}`;
}
