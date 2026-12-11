import { describe, expect, test } from "bun:test";
import { create } from "@bufbuild/protobuf";
import { FactoryInfoSchema } from "@buf/nklein_tributaries-proto.bufbuild_es/tributaries/v1/factory_pb.js";
import { KeyKind } from "@buf/nklein_tributaries-proto.bufbuild_es/tributaries/v1/port_pb.js";
import {
  GetStatusResponseSchema,
  RunState,
} from "@buf/nklein_tributaries-proto.bufbuild_es/tributaries/v1/instance_pb.js";
import { toFactoryDescription, toInstanceStatus } from "../../../../lib/rpc/convert.ts";

describe("toFactoryDescription", () => {
  test("gives a plain object with readable key kinds", () => {
    const info = create(FactoryInfoSchema, {
      name: "distances",
      description: "pairwise distances",
      maxInstances: 3,
      input: { type: { keyKind: KeyKind.SINGLE, dimension: 2 }, entries: { min: 0, max: 50 } },
      output: { type: { keyKind: KeyKind.PAIR_SYMMETRIC, dimension: 1 } },
      configurationSchema: '{"type":"object"}',
    });
    expect(toFactoryDescription(info)).toStrictEqual({
      name: "distances",
      description: "pairwise distances",
      maxInstances: 3,
      input: { keyKind: "single", dimension: 2, entries: { min: 0, max: 50 } },
      output: { keyKind: "pair-symmetric", dimension: 1, entries: { min: 0 } },
      upstreams: { min: 1, max: 1 },
      configurationSchema: { type: "object" },
    });
  });

  test("a source with no upstreams given takes zero; unbounded fields are left out", () => {
    const info = create(FactoryInfoSchema, {
      name: "camera",
      output: { type: { keyKind: KeyKind.SINGLE, dimension: 2 } },
    });
    expect(toFactoryDescription(info)).toStrictEqual({
      name: "camera",
      description: "",
      output: { keyKind: "single", dimension: 2, entries: { min: 0 } },
      upstreams: { min: 0, max: 0 },
    });
  });

  test("explicit upstream bounds are kept", () => {
    const info = create(FactoryInfoSchema, {
      name: "collator",
      input: { type: { keyKind: KeyKind.SINGLE, dimension: 2 } },
      upstreams: { min: 2 },
    });
    expect(toFactoryDescription(info).upstreams).toStrictEqual({ min: 2 });
  });

  test("rejects a schema that isn't JSON", () => {
    const info = create(FactoryInfoSchema, { name: "x", configurationSchema: "{nope" });
    expect(() => toFactoryDescription(info)).toThrow(/not valid JSON/);
  });

  test("rejects a port with no type", () => {
    const info = create(FactoryInfoSchema, { name: "x", input: {} });
    expect(() => toFactoryDescription(info)).toThrow(/input.type/);
  });
});

describe("toInstanceStatus", () => {
  test("gives readable run states and plain upstream ports", () => {
    const response = create(GetStatusResponseSchema, {
      state: RunState.EXITING,
      entryCount: 4,
      upstreams: [
        {
          instanceId: "walk#1",
          dataEndpoint: "components:7000",
          port: { type: { keyKind: KeyKind.SINGLE, dimension: 2 } },
        },
      ],
    });
    expect(toInstanceStatus(response)).toStrictEqual({
      state: "exiting",
      entryCount: 4,
      upstreams: [
        {
          instanceId: "walk#1",
          dataEndpoint: "components:7000",
          port: { keyKind: "single", dimension: 2, entries: { min: 0 } },
        },
      ],
    });
  });

  test("an unspecified state is unknown, and an unreadable port is left out", () => {
    const response = create(GetStatusResponseSchema, {
      upstreams: [{ instanceId: "x", dataEndpoint: "e:1", port: {} }],
    });
    expect(toInstanceStatus(response)).toStrictEqual({
      state: "unknown",
      entryCount: 0,
      upstreams: [{ instanceId: "x", dataEndpoint: "e:1" }],
    });
  });
});
