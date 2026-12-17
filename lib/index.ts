// The public API for cli/ and the web server. Nothing exported here exposes
// protobuf messages, gRPC clients, or transports.
export { Registry } from "./registry/registry.ts";
export type { Advertisement, RegistryOptions } from "./registry/advertise.ts";
export { Factory } from "./factory/factory.ts";
export { Instance, type Configuration } from "./instance/instance.ts";
export type {
  Bounds,
  ConnectionState,
  FactoryDescription,
  InstanceStatus,
  JsonSchema,
  KeyKind,
  PortSpec,
  RunState,
  Subscriber,
  UpstreamStatus,
} from "./types.ts";
