// Translation between protobuf messages and the plain types in ../types.ts.
import { KeyKind as ProtoKeyKind } from "@buf/nklein_tributaries-proto.bufbuild_es/tributaries/v1/port_pb.js";
import type { Bounds as ProtoBounds, Port } from "@buf/nklein_tributaries-proto.bufbuild_es/tributaries/v1/port_pb.js";
import type { FactoryInfo } from "@buf/nklein_tributaries-proto.bufbuild_es/tributaries/v1/factory_pb.js";
import {
  ConnectionState as ProtoConnectionState,
  RunState as ProtoRunState,
  type GetStatusResponse,
} from "@buf/nklein_tributaries-proto.bufbuild_es/tributaries/v1/instance_pb.js";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import type {
  Bounds,
  ConnectionState,
  FactoryDescription,
  InstanceStatus,
  JsonSchema,
  KeyKind,
  PortSpec,
  RunState,
} from "../types.ts";

const RUN_STATES: Partial<Record<ProtoRunState, RunState>> = {
  [ProtoRunState.PAUSED]: "paused",
  [ProtoRunState.RUNNING]: "running",
  [ProtoRunState.EXITING]: "exiting",
};

const CONNECTION_STATES: Partial<Record<ProtoConnectionState, ConnectionState>> = {
  [ProtoConnectionState.CONNECTED]: "connected",
  [ProtoConnectionState.CONNECTING]: "connecting",
};

const KEY_KINDS: Partial<Record<ProtoKeyKind, KeyKind>> = {
  [ProtoKeyKind.SINGLE]: "single",
  [ProtoKeyKind.PAIR_SYMMETRIC]: "pair-symmetric",
  [ProtoKeyKind.PAIR_ASYMMETRIC]: "pair-asymmetric",
};

/**
 * Convert a FactoryInfo to a FactoryDescription, applying the protocol's
 * defaults. Throws on input that protovalidate can't catch, such as a port
 * with no type or a configuration schema that isn't JSON.
 */
export function toFactoryDescription(info: FactoryInfo): FactoryDescription {
  const input = info.input && toPortSpec(info.input, "input");
  const output = info.output && toPortSpec(info.output, "output");
  // If absent: exactly one upstream when there is an input, zero otherwise.
  const upstreams = info.upstreams ? toBounds(info.upstreams) : input ? { min: 1, max: 1 } : { min: 0, max: 0 };

  return {
    name: info.name,
    description: info.description,
    ...(info.maxInstances !== undefined && { maxInstances: info.maxInstances }),
    ...(input && { input }),
    ...(output && { output }),
    upstreams,
    ...(info.configurationSchema !== undefined && {
      configurationSchema: parseSchema(info.configurationSchema),
    }),
  };
}

/**
 * Convert a GetStatusResponse. An upstream port that can't be read is left
 * out, and so are missing times.
 */
export function toInstanceStatus(response: GetStatusResponse): InstanceStatus {
  return {
    state: RUN_STATES[response.state] ?? "unknown",
    upstreams: response.upstreams.map(({ upstream, state, lastFrameReceived }) => {
      let port: PortSpec | undefined;
      try {
        port = upstream?.port && toPortSpec(upstream.port, "port");
      } catch {
        port = undefined;
      }
      return {
        instanceId: upstream?.instanceId ?? "",
        dataEndpoint: upstream?.dataEndpoint ?? "",
        ...(port && { port }),
        connection: CONNECTION_STATES[state] ?? "unknown",
        ...(lastFrameReceived && { lastFrameReceived: timestampDate(lastFrameReceived) }),
      };
    }),
    entryCount: response.entryCount,
    subscribers: response.subscribers.map((s) => ({
      ...(s.instanceId && { instanceId: s.instanceId }),
      peer: s.peer,
      ...(s.subscribedAt && { subscribedAt: timestampDate(s.subscribedAt) }),
    })),
  };
}

function toPortSpec(port: Port, which: string): PortSpec {
  const keyKind = port.type && KEY_KINDS[port.type.keyKind];
  if (!port.type || !keyKind) {
    throw new Error(`${which}.type must give a key kind`);
  }
  return {
    keyKind,
    dimension: port.type.dimension,
    entries: port.entries ? toBounds(port.entries) : { min: 0 },
  };
}

function toBounds(bounds: ProtoBounds): Bounds {
  return bounds.max === undefined ? { min: bounds.min } : { min: bounds.min, max: bounds.max };
}

function parseSchema(text: string): JsonSchema {
  let schema: unknown;
  try {
    schema = JSON.parse(text);
  } catch (e) {
    throw new Error(`configuration_schema is not valid JSON: ${(e as Error).message}`);
  }
  if (typeof schema === "boolean" || (typeof schema === "object" && schema !== null && !Array.isArray(schema))) {
    return schema as JsonSchema;
  }
  throw new Error("configuration_schema must be a JSON object or boolean");
}
