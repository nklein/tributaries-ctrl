import { Factory } from "../factory/factory.ts";
import type { Instance } from "../instance/instance.ts";
import { componentMessage, isResourceExhausted } from "../rpc/errors.ts";
import { RpcConnectionCache } from "../rpc/connection-cache.ts";
import { AddressInUseError, GrpcServer } from "../rpc/server.ts";
import { parseListenAddress } from "../rpc/address.ts";
import { Advertising, systemAdvertiser, type Advertisement, type Advertiser, type RegistryOptions } from "./advertise.ts";
import { FactoryRegistrations, registryRoutes } from "./service.ts";

/** @internal What tests may swap out. Not exported from lib/index.ts. */
export interface RegistryInternals {
  registrations?: FactoryRegistrations;
  rpc?: RpcConnectionCache;
  /** Publishes the DNS-SD advertisement; a fake, so tests need no multicast. */
  advertiser?: Advertiser;
}

/**
 * The control plane's registry. Factories call it over gRPC to announce
 * themselves; callers here look up those factories and use them.
 *
 *     const registry = new Registry(":5700");
 *     await registry.start();
 *     const [a, b] = await registry.createInstances(["factory-a", "factory-b@host:5701"]);
 *     ...
 *     await registry.exit();
 *
 * Like an Instance, it can be started and paused any number of times, and
 * exits once, for good.
 *
 * While running, it advertises itself on the local network by DNS-SD, as a
 * `_tributaries._tcp` service, so that apps such as tributaries-app find it
 * with no address typed in. A registry that listens only on loopback, such as
 * "localhost:5700", doesn't, since nothing else could reach it.
 */
export class Registry {
  readonly #registrations: FactoryRegistrations;
  readonly #server: GrpcServer;
  readonly #rpc: RpcConnectionCache;
  readonly #advertising: Advertising;
  /** One Factory per registration, so instance counts persist across lookups. */
  readonly #factories = new Map<string, Factory>();
  /** Lookups waiting for a factory; told when registrations change or an instance exits. */
  readonly #waiting = new Set<() => void>();
  /**
   * Counts registration changes and instance exits: the changes that can
   * give a component that refused for being full room for another instance.
   */
  #roomChanges = 0;
  #exited = false;

  /**
   * @param address Where to listen: "host:port", ":port", or a port number.
   *   Port 0 picks a free port; read `address` after `start()` to see it.
   * @param options How it advertises itself on the network: whether to, and
   *   its name, description, and other TXT entries.
   * @param internals For tests only: a registration store to fill directly,
   *   a connection cache with in-memory transports, and a fake advertiser.
   */
  constructor(address: string | number, options: RegistryOptions = {}, internals: RegistryInternals = {}) {
    this.#registrations = internals.registrations ?? new FactoryRegistrations();
    this.#rpc = internals.rpc ?? new RpcConnectionCache();
    const advertiser = internals.advertiser;
    this.#advertising = new Advertising({ ...options }, () => advertiser ?? systemAdvertiser());
    this.#server = new GrpcServer(address, registryRoutes(this.#registrations));
    this.#registrations.onChange(() => {
      this.#forgetUnregistered();
      this.#roomChanges++;
      this.#wakeWaiting();
    });
  }

  /** True between a successful `start()` and the next `pause()` or `exit()`. */
  get isRunning(): boolean {
    return this.#server.isRunning;
  }

  /** True once `exit()` has been called. Every other method then throws. */
  get exited(): boolean {
    return this.#exited;
  }

  /** The address being listened on; when not running, where `start()` will listen. */
  get address(): string {
    return this.#server.address;
  }

  /** What it's advertising on the network now, if anything: its name, port, and TXT record. */
  get advertisement(): Advertisement | undefined {
    return this.#advertising.current;
  }

  /**
   * Every registered factory, oldest first. Registrations survive `pause()`
   * and `start()`, because the factories behind them keep running. Empty
   * after `exit()`.
   */
  get factories(): Factory[] {
    return this.#registrations.list().map((r) => this.#factoryFor(r.id));
  }

  /**
   * Start serving RegistryService, and advertising it on the network. Does
   * nothing if already running.
   *
   * It listens on the same port every time, including a port picked for it
   * when it was given port 0, because components keep calling the address
   * they registered with.
   *
   * @throws If the port is taken, saying by whom it's needed. The registry
   *   stays paused, with its registrations, so `start()` can be tried again.
   */
  async start(): Promise<void> {
    this.#checkNotExited();
    try {
      await this.#server.start();
      const { host, port } = parseListenAddress(this.#server.address);
      this.#advertising.started(host, port);
    } catch (e) {
      if (!(e instanceof AddressInUseError)) throw e;
      throw new Error(
        e.reused
          ? `Can't start: ${this.address}, where this registry was listening, has been taken by another program. ` +
              `Components registered here still call that address, so stop whatever is using it and call start() ` +
              `again, or exit() this registry and make a new one.`
          : `Can't start: ${this.address} is already in use. Stop whatever is using it, or make a Registry with ` +
              `another port.`,
      );
    }
  }

  /**
   * Stop advertising and serving, freeing the port, and close connections to factories and
   * instances. Registrations are kept, and Factory and Instance objects still
   * work; they reconnect when used. `start()` picks up where it left off.
   * Does nothing if not running.
   */
  async pause(): Promise<void> {
    this.#checkNotExited();
    await this.#advertising.stopped();
    await this.#server.stop();
    this.#rpc.close();
  }

  /**
   * Shut down for good: stop serving, exit every instance this registry
   * made, close connections, and forget every registration. Lookups that are
   * waiting fail. Does nothing if already exited.
   *
   * @throws After finishing, if some instances couldn't be told to exit,
   *   such as when their component process has gone away. The registry has
   *   exited regardless.
   */
  async exit(): Promise<void> {
    if (this.#exited) return;
    this.#exited = true;
    await this.#advertising.stopped();
    await this.#server.stop();

    const instances = [...this.#factories.values()].flatMap((f) => f.instances);
    const results = await Promise.allSettled(instances.map((i) => i.exit()));
    this.#rpc.close();
    // Factories first, so that clearing the registrations doesn't mark the
    // instances that wouldn't exit as gone.
    this.#factories.clear();
    this.#registrations.clear(); // also wakes waiting lookups, which then fail

    const failed = results.flatMap((r, k) =>
      r.status === "rejected" ? [`${instances[k]!.id}: ${componentMessage(r.reason)}`] : [],
    );
    if (failed.length > 0) {
      throw new Error(`The registry has exited, but these instances may still be running:\n  ${failed.join("\n  ")}`);
    }
  }

  #checkNotExited(): void {
    if (this.#exited) throw new Error("This registry has exited. Make a new Registry to start again.");
  }

  /**
   * Find a factory that can make another instance.
   *
   * @param spec A factory name, which matches any factory with that name, or
   *   "name@host:port" for the one at that endpoint.
   * @param timeoutSeconds How long to wait when no matching factory can make
   *   another instance yet: for one to register, or for one of a full
   *   factory's instances to exit. 0, the default, doesn't wait.
   * @throws If no matching factory is registered, or every match is at its
   *   maximum number of instances, once the time is up.
   */
  async getFactory(spec: string, timeoutSeconds = 0): Promise<Factory> {
    const [factory] = await this.getFactories([spec], timeoutSeconds);
    return factory!;
  }

  /**
   * Find a factory for each spec (see `getFactory`). When a name appears more
   * than once, each occurrence counts as one more instance to be made, so
   * the specs are spread over factories that can make them all.
   *
   * @param timeoutSeconds How long to wait until every spec can be met. It
   *   returns as soon as they can. 0, the default, doesn't wait.
   */
  async getFactories(specs: string[], timeoutSeconds = 0): Promise<Factory[]> {
    const deadline = deadlineFor(timeoutSeconds);
    for (;;) {
      this.#checkNotExited();
      const found = this.#findFactories(specs);
      if (!(found instanceof Error)) return found;
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw this.#gaveUp(found, timeoutSeconds);
      await this.#nextChange(remaining);
    }
  }

  /**
   * Make an instance from a factory named by `spec` (see `getFactory`).
   * Same as `createInstances([spec], timeoutSeconds)`.
   */
  async createInstance(spec: string, timeoutSeconds = 0): Promise<Instance> {
    const [instance] = await this.createInstances([spec], timeoutSeconds);
    return instance!;
  }

  /**
   * Make one instance for each spec, in the same order. A name listed twice
   * makes two instances, from the same factory or from two with that name.
   *
   * If a component refuses because it's already full (it may be running
   * instances this registry didn't make), another factory with that name is
   * tried, or, with a timeout, it waits for room.
   *
   * All or nothing: if any instance can't be made, the ones already made are
   * exited before it throws.
   *
   * @param timeoutSeconds How long to wait for factories with room to make
   *   them all. 0, the default, doesn't wait.
   */
  async createInstances(specs: string[], timeoutSeconds = 0): Promise<Instance[]> {
    const deadline = deadlineFor(timeoutSeconds);
    const made: (Instance | undefined)[] = specs.map(() => undefined);
    // Factories whose components said they were full, with what they said.
    // Forgotten once something happens that could make room.
    const refused = new Map<Factory, string>();
    let refusedAsOf = this.#roomChanges;

    try {
      for (;;) {
        this.#checkNotExited();
        const todo = specs.flatMap((_, i) => (made[i] ? [] : [i]));
        if (todo.length === 0) return made as Instance[];

        if (refusedAsOf !== this.#roomChanges) {
          refused.clear();
          refusedAsOf = this.#roomChanges;
        }
        const found = this.#findFactories(
          todo.map((i) => specs[i]!),
          refused,
        );
        if (found instanceof Error) {
          const remaining = deadline - Date.now();
          if (remaining <= 0) throw this.#gaveUp(found, timeoutSeconds);
          await this.#nextChange(remaining);
          continue;
        }

        // Make them in parallel. Each factory counts its own pending creations,
        // so the slots #findFactories chose stay ours until the replies come.
        const results = await Promise.allSettled(found.map((f) => f.createInstance()));
        let failure: unknown;
        results.forEach((result, k) => {
          if (result.status === "fulfilled") made[todo[k]!] = result.value;
          else if (isResourceExhausted(result.reason)) refused.set(found[k]!, componentMessage(result.reason));
          else failure ??= result.reason;
        });
        if (failure !== undefined) throw failure;
        // Go round again for any that were refused.
      }
    } catch (e) {
      await Promise.allSettled(made.map((instance) => instance?.exit()));
      throw e;
    }
  }

  /** The error to throw when a lookup can't be met in time. */
  #gaveUp(error: Error, timeoutSeconds: number): Error {
    if (timeoutSeconds === 0) return error;
    let message = `After ${timeoutSeconds} s: ${error.message}`;
    if (!this.isRunning) {
      message += `${message.endsWith(".") ? "" : "."} The registry isn't running, so no factory can register.`;
    }
    return new Error(message);
  }

  /** Resolve after the next change that could help a waiting lookup, or after `ms`. */
  #nextChange(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        this.#waiting.delete(wake);
        resolve();
      };
      // setTimeout can't wait longer than about 24.8 days; check again then.
      const timer = setTimeout(wake, Math.min(ms, 2 ** 31 - 1));
      this.#waiting.add(wake);
    });
  }

  #wakeWaiting(): void {
    for (const wake of [...this.#waiting]) wake();
  }

  /**
   * The factories for `specs`, or the error explaining the first that can't
   * be met. Factories in `refused` are skipped.
   */
  #findFactories(specs: string[], refused: Map<Factory, string> = new Map()): Factory[] | Error {
    const planned = new Map<Factory, number>();
    const load = (f: Factory) => f.load + (planned.get(f) ?? 0);
    const available = (f: Factory) =>
      !refused.has(f) && (f.info.maxInstances === undefined || load(f) < f.info.maxInstances);

    const found: Factory[] = [];
    for (const spec of specs) {
      const { name, endpoint } = parseSpec(spec);
      const matches = this.factories.filter(
        (f) => f.name === name && (endpoint === undefined || f.endpoint === endpoint),
      );
      if (matches.length === 0) {
        const known = [...new Set(this.factories.map((f) => f.name))].sort();
        return new Error(
          `No factory "${spec}" is registered. ` +
            (known.length ? `Registered: ${known.join(", ")}` : "No factories are registered."),
        );
      }

      const candidates = matches.filter(available);
      const refusal = matches.find((f) => refused.has(f));
      if (candidates.length === 0 && refusal) {
        return new Error(`Factory "${name}" at ${refusal.endpoint} is full: ${refused.get(refusal)}`);
      }
      if (candidates.length === 0) {
        return new Error(
          matches.length === 1
            ? `Factory "${spec}" already has its maximum of ${matches[0]!.info.maxInstances} instances`
            : `All ${matches.length} factories named "${name}" already have their maximum number of instances`,
        );
      }

      // Least loaded first; ties go to the earliest registered.
      const chosen = candidates.reduce((best, f) => (load(f) < load(best) ? f : best));
      planned.set(chosen, (planned.get(chosen) ?? 0) + 1);
      found.push(chosen);
    }
    return found;
  }

  /** How the REPL and console.log show a Registry. */
  [Symbol.for("nodejs.util.inspect.custom")]() {
    const factories = this.factories.map((f) => `${f.name}@${f.endpoint}`);
    // A throwaway class named Registry, so the output is labeled "Registry".
    const shown = this.#exited
      ? { address: this.address, exited: true }
      : { address: this.address, isRunning: this.isRunning, advertisedAs: this.advertisement?.name, factories };
    return Object.assign(new (class Registry {})(), shown);
  }

  /**
   * Forget factories that have unregistered or been replaced, and their
   * instances: those components have gone, so there's nothing to exit.
   */
  #forgetUnregistered(): void {
    for (const [id, factory] of this.#factories) {
      if (!this.#registrations.get(id)) {
        factory.forget();
        this.#factories.delete(id);
      }
    }
  }

  #factoryFor(id: string): Factory {
    let factory = this.#factories.get(id);
    if (!factory) {
      factory = new Factory(
        this.#registrations.get(id)!,
        this.#rpc,
        () => this.#registrations.get(id) !== undefined,
        (cause) => {
          // A failed creation frees a slot only in our count, not in the component.
          if (cause === "exit") this.#roomChanges++;
          this.#wakeWaiting();
        },
      );
      this.#factories.set(id, factory);
    }
    return factory;
  }
}

/** When a wait of `timeoutSeconds` from now ends. */
function deadlineFor(timeoutSeconds: number): number {
  if (!(timeoutSeconds >= 0)) {
    throw new Error(`timeoutSeconds must be 0 or more, not ${timeoutSeconds}`);
  }
  return Date.now() + timeoutSeconds * 1000;
}

function parseSpec(spec: string): { name: string; endpoint?: string } {
  const at = spec.lastIndexOf("@");
  return at < 0 ? { name: spec } : { name: spec.slice(0, at), endpoint: spec.slice(at + 1) };
}
