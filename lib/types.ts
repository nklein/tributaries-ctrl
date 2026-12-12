// Plain types for the public lib/ API. Nothing here is a protobuf message,
// so values print readably in a REPL and serialize directly to JSON.

/** How entries on a port are keyed. See KeyKind in port.proto. */
export type KeyKind = "single" | "pair-symmetric" | "pair-asymmetric";

/** A count range. `max` is absent when unbounded. */
export interface Bounds {
  min: number;
  max?: number;
}

/** One side of a component: the entries it takes or makes. */
export interface PortSpec {
  keyKind: KeyKind;
  /** Values per entry, 1 through 16. */
  dimension: number;
  /** How many entries per frame the port handles. */
  entries: Bounds;
}

/** A JSON Schema document. */
export type JsonSchema = { [key: string]: unknown } | boolean;

/** An instance's run state. "unknown" if the component didn't say. */
export type RunState = "paused" | "running" | "exiting" | "unknown";

/**
 * Whether an instance's subscription to an upstream is open. "connecting"
 * includes waiting to retry after a failure. "unknown" if the component didn't say.
 */
export type ConnectionState = "connected" | "connecting" | "unknown";

/** One upstream, as an instance reports it. */
export interface UpstreamStatus {
  /** The upstream instance's ID. */
  instanceId: string;
  /** Where the instance reads the upstream's output. */
  dataEndpoint: string;
  /** The upstream's output port, if the instance reported a readable one. */
  port?: PortSpec;
  connection: ConnectionState;
  /** When the latest frame from this upstream arrived; absent if none has. */
  lastFrameReceived?: Date;
}

/** One open stream of an instance's output. */
export interface Subscriber {
  /** The subscribing instance's ID; absent if the subscriber didn't give one. */
  instanceId?: string;
  /** The subscriber's network address, as the instance sees it. */
  peer: string;
  subscribedAt?: Date;
}

/** What an instance reports about itself. */
export interface InstanceStatus {
  state: RunState;
  upstreams: UpstreamStatus[];
  /** Entries in the instance's most recent output frame. */
  entryCount: number;
  /** Who is reading the instance's output right now, oldest first. */
  subscribers: Subscriber[];
}

/** What a factory makes, with the protocol's defaults already applied. */
export interface FactoryDescription {
  name: string;
  description: string;
  /** Absent when unbounded. */
  maxInstances?: number;
  /** Absent for sources. */
  input?: PortSpec;
  /** Absent for sinks. */
  output?: PortSpec;
  /** How many upstream instances an instance may connect to. */
  upstreams: Bounds;
  /** Schema for the instance configuration, if the factory publishes one. */
  configurationSchema?: JsonSchema;
}
