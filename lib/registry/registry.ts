import { Factory } from "../factory/factory.ts";
import { RpcConnectionCache } from "../rpc/connection-cache.ts";
import { GrpcServer } from "../rpc/server.ts";
import { FactoryRegistrations, registryRoutes } from "./service.ts";

/** @internal What tests may swap out. Not exported from lib/index.ts. */
export interface RegistryInternals {
  registrations?: FactoryRegistrations;
  rpc?: RpcConnectionCache;
}

/**
 * The control plane's registry. Factories call it over gRPC to announce
 * themselves; callers here look up those factories and use them.
 *
 *     const registry = new Registry("localhost:5700");
 *     await registry.start();
 *     const [a, b] = await registry.getFactories(["factory-a", "factory-b@host:5701"]);
 *     ...
 *     await registry.stop();
 */
export class Registry {
  readonly #registrations: FactoryRegistrations;
  readonly #server: GrpcServer;
  readonly #rpc: RpcConnectionCache;
  /** One Factory per registration, so instance counts persist across lookups. */
  readonly #factories = new Map<string, Factory>();

  /**
   * @param address Where to listen: "host:port", ":port", or a port number.
   *   Port 0 picks a free port; read `address` after `start()` to see it.
   * @param internals For tests only: a registration store to fill directly
   *   and a connection cache with in-memory transports.
   */
  constructor(address: string | number, internals: RegistryInternals = {}) {
    this.#registrations = internals.registrations ?? new FactoryRegistrations();
    this.#rpc = internals.rpc ?? new RpcConnectionCache();
    this.#server = new GrpcServer(address, registryRoutes(this.#registrations));
  }

  /** True between a successful `start()` and the next `stop()`. */
  get isRunning(): boolean {
    return this.#server.isRunning;
  }

  /** The address being listened on, or the requested one when stopped. */
  get address(): string {
    return this.#server.address;
  }

  /**
   * Every registered factory, oldest first. Registrations survive `stop()`
   * and `start()`, because the factories behind them keep running.
   */
  get factories(): Factory[] {
    return this.#registrations.list().map((r) => this.#factoryFor(r.id));
  }

  /** Start serving RegistryService. Does nothing if already running. */
  async start(): Promise<void> {
    await this.#server.start();
  }

  /**
   * Stop serving and close connections to factories and instances. Factory
   * and Instance objects still work afterward; they reconnect when used.
   * Does nothing if not running.
   */
  async stop(): Promise<void> {
    await this.#server.stop();
    this.#rpc.close();
  }

  /**
   * Find a factory that can make another instance.
   *
   * @param spec A factory name, which matches any factory with that name, or
   *   "name@host:port" for the one at that endpoint.
   * @throws If no matching factory is registered, or every match is at its
   *   maximum number of instances.
   */
  async getFactory(spec: string): Promise<Factory> {
    const [factory] = await this.getFactories([spec]);
    return factory!;
  }

  /**
   * Find a factory for each spec (see `getFactory`). When a name appears more
   * than once, each occurrence counts as one more instance to be made, so
   * the specs are spread over factories that can make them all.
   */
  async getFactories(specs: string[]): Promise<Factory[]> {
    const planned = new Map<Factory, number>();
    const load = (f: Factory) => f.instances.length + (planned.get(f) ?? 0);
    const available = (f: Factory) => f.info.maxInstances === undefined || load(f) < f.info.maxInstances;

    return specs.map((spec) => {
      const { name, endpoint } = parseSpec(spec);
      const matches = this.factories.filter(
        (f) => f.name === name && (endpoint === undefined || f.endpoint === endpoint),
      );
      if (matches.length === 0) {
        const known = [...new Set(this.factories.map((f) => f.name))].sort();
        throw new Error(
          `No factory "${spec}" is registered. ` +
            (known.length ? `Registered: ${known.join(", ")}` : "No factories are registered."),
        );
      }

      const candidates = matches.filter(available);
      if (candidates.length === 0) {
        throw new Error(
          matches.length === 1
            ? `Factory "${spec}" already has its maximum of ${matches[0]!.info.maxInstances} instances`
            : `All ${matches.length} factories named "${name}" already have their maximum number of instances`,
        );
      }

      // Least loaded first; ties go to the earliest registered.
      const chosen = candidates.reduce((best, f) => (load(f) < load(best) ? f : best));
      planned.set(chosen, (planned.get(chosen) ?? 0) + 1);
      return chosen;
    });
  }

  /** How the REPL and console.log show a Registry. */
  [Symbol.for("nodejs.util.inspect.custom")]() {
    const factories = this.factories.map((f) => `${f.name}@${f.endpoint}`);
    // A throwaway class named Registry, so the output is labeled "Registry".
    return Object.assign(new (class Registry {})(), { address: this.address, isRunning: this.isRunning, factories });
  }

  #factoryFor(id: string): Factory {
    // Forget factories that have unregistered or been replaced.
    for (const key of this.#factories.keys()) {
      if (!this.#registrations.get(key)) this.#factories.delete(key);
    }
    let factory = this.#factories.get(id);
    if (!factory) {
      factory = new Factory(this.#registrations.get(id)!, this.#rpc, () => this.#registrations.get(id) !== undefined);
      this.#factories.set(id, factory);
    }
    return factory;
  }
}

function parseSpec(spec: string): { name: string; endpoint?: string } {
  const at = spec.lastIndexOf("@");
  return at < 0 ? { name: spec } : { name: spec.slice(0, at), endpoint: spec.slice(at + 1) };
}
