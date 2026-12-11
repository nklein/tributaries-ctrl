import { randomUUID } from "node:crypto";
import { Code, ConnectError, type ConnectRouter } from "@connectrpc/connect";
import { createValidator } from "@bufbuild/protovalidate";
import {
  RegisterFactoryRequestSchema,
  RegistryService,
} from "@buf/nklein_tributaries-proto.bufbuild_es/tributaries/v1/registry_pb.js";
import type { Port } from "@buf/nklein_tributaries-proto.bufbuild_es/tributaries/v1/port_pb.js";
import { toFactoryDescription } from "../rpc/convert.ts";
import type { FactoryDescription } from "../types.ts";

/** A factory that has announced itself to the registry. */
export interface FactoryRegistration {
  /** ID the registry assigned; the factory uses it to unregister. */
  readonly id: string;
  /** gRPC target serving FactoryService for this factory. */
  readonly endpoint: string;
  /** What the factory makes, as it described itself when registering. */
  readonly info: FactoryDescription;
  readonly registeredAt: Date;
  /**
   * The output port exactly as the factory sent it. Connect requests pass it
   * back to downstream instances, so lib/ never converts a port back to
   * protobuf.
   */
  readonly outputPort?: Port;
}

/**
 * The registry's record of registered factories. Kept apart from the network
 * server so the same records can back a CLI session and a web server.
 */
export class FactoryRegistrations {
  readonly #byId = new Map<string, FactoryRegistration>();
  readonly #listeners = new Set<() => void>();

  /** Call `listener` after every add, remove, or clear. Returns a function that stops it. */
  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #changed(): void {
    for (const listener of this.#listeners) listener();
  }

  /** Every registration, oldest first. */
  list(): FactoryRegistration[] {
    return [...this.#byId.values()];
  }

  get(id: string): FactoryRegistration | undefined {
    return this.#byId.get(id);
  }

  get size(): number {
    return this.#byId.size;
  }

  /**
   * Record a factory. A factory that registers again with the same name and
   * endpoint (for example, after restarting) replaces its old registration.
   */
  add(info: FactoryDescription, endpoint: string, outputPort?: Port): FactoryRegistration {
    for (const existing of this.#byId.values()) {
      if (existing.endpoint === endpoint && existing.info.name === info.name) {
        this.#byId.delete(existing.id);
      }
    }
    const registration: FactoryRegistration = {
      id: randomUUID(),
      endpoint,
      info,
      registeredAt: new Date(),
      ...(outputPort && { outputPort }),
    };
    this.#byId.set(registration.id, registration);
    this.#changed();
    return registration;
  }

  /** Remove a registration. Returns false if the ID was unknown. */
  remove(id: string): boolean {
    const removed = this.#byId.delete(id);
    if (removed) this.#changed();
    return removed;
  }

  clear(): void {
    this.#byId.clear();
    this.#changed();
  }
}

const validator = createValidator();

/**
 * Connect routes implementing RegistryService on top of `registrations`.
 * Mount them in any Connect server (gRPC, gRPC-Web, or Connect protocol).
 */
export function registryRoutes(registrations: FactoryRegistrations) {
  return (router: ConnectRouter) => {
    router.service(RegistryService, {
      registerFactory(req) {
        // Enforce the buf.validate rules written in the .proto files.
        const result = validator.validate(RegisterFactoryRequestSchema, req);
        if (result.kind !== "valid") {
          const detail = result.kind === "invalid" ? result.violations.map(String).join("; ") : result.error.message;
          throw new ConnectError(detail, Code.InvalidArgument);
        }
        if (!req.info) {
          throw new ConnectError("info is required", Code.InvalidArgument);
        }
        if (req.factoryEndpoint === "") {
          throw new ConnectError("factory_endpoint is required", Code.InvalidArgument);
        }

        let description: FactoryDescription;
        try {
          description = toFactoryDescription(req.info);
        } catch (e) {
          throw new ConnectError(`info.${(e as Error).message}`, Code.InvalidArgument);
        }
        const registration = registrations.add(description, req.factoryEndpoint, req.info.output);
        return { factoryId: registration.id };
      },

      unregisterFactory(req) {
        if (!registrations.remove(req.factoryId)) {
          throw new ConnectError(`no factory with ID "${req.factoryId}"`, Code.NotFound);
        }
        return {};
      },
    });
  };
}
