// Unit tests: factories and instances are in-memory fakes; no network.
import { beforeEach, describe, expect, test } from "bun:test";
import { KeyKind } from "@buf/nklein_tributaries-proto.bufbuild_es/tributaries/v1/port_pb.js";
import type { Registry } from "../../../../lib/registry/registry.ts";
import type { Instance } from "../../../../lib/instance/instance.ts";
import { FakeHost, REJECTED_SETTING, inMemoryRegistry } from "../../../support/fake-factory.ts";

const single2 = { type: { keyKind: KeyKind.SINGLE, dimension: 2 }, entries: { min: 0, max: 50 } };
const symmetric1 = { type: { keyKind: KeyKind.PAIR_SYMMETRIC, dimension: 1 } };

let host: FakeHost;
let registry: Registry;

beforeEach(() => {
  host = new FakeHost("components:7000", [
    { name: "walk", output: single2 },
    { name: "distances", input: single2, output: symmetric1 },
    { name: "log-pairs", input: symmetric1 },
    { name: "merge", input: single2, output: single2, upstreams: { min: 0, max: 3 } },
  ]);
  ({ registry } = inMemoryRegistry([host]));
});

async function make(name: string): Promise<Instance> {
  return (await registry.getFactory(name)).createInstance();
}

const remote = (instance: Instance) => host.live.get(instance.id)!;

describe("start and pause", () => {
  test("change the instance's run state", async () => {
    const walk = await make("walk");
    expect(remote(walk).state).toBe("paused");
    await walk.start();
    expect(remote(walk).state).toBe("running");
    await walk.pause();
    expect(remote(walk).state).toBe("paused");
  });

  test("refuse once the instance has exited", async () => {
    const walk = await make("walk");
    await walk.exit();
    await expect(walk.start()).rejects.toThrow(/has exited/);
  });
});

describe("reset", () => {
  test("reaches the instance without changing its run state", async () => {
    const walk = await make("walk");
    await walk.start();
    await walk.reset();
    expect(remote(walk).resets).toBe(1);
    expect(remote(walk).state).toBe("running");
  });
});

describe("status", () => {
  test("reports run state, upstreams with plain ports, and entry count", async () => {
    const walk = await make("walk");
    const distances = await make("distances");
    await distances.connect(walk);
    await distances.start();
    remote(distances).entryCount = 3;

    expect(await distances.status()).toEqual({
      state: "running",
      upstreams: [
        {
          instanceId: walk.id,
          dataEndpoint: walk.dataEndpoint!,
          port: { keyKind: "single", dimension: 2, entries: { min: 0, max: 50 } },
          connection: "connected",
        },
      ],
      entryCount: 3,
      subscribers: [],
    });
    expect(await walk.status()).toEqual({ state: "paused", upstreams: [], entryCount: 0, subscribers: [] });
  });

  test("refuses once the instance has exited", async () => {
    const walk = await make("walk");
    await walk.exit();
    await expect(walk.status()).rejects.toThrow(/has exited/);
    await expect(walk.reset()).rejects.toThrow(/has exited/);
  });
});

describe("configure", () => {
  test("sends an object and reads back the configuration in effect", async () => {
    const walk = await make("walk");
    expect(await walk.configuration()).toEqual({ defaulted: true });
    await walk.configure({ count: 3, nested: { step: 0.5 } });
    expect(await walk.configuration()).toEqual({ defaulted: true, count: 3, nested: { step: 0.5 } });
  });

  test("a rejected configuration says why and leaves the old one", async () => {
    const walk = await make("walk");
    await walk.configure({ count: 3 });
    await expect(walk.configure({ [REJECTED_SETTING]: 1 })).rejects.toThrow(/invalid_argument.*not allowed/);
    expect(await walk.configuration()).toEqual({ defaulted: true, count: 3 });
  });
});

describe("connect", () => {
  test("sends each upstream's data endpoint, ID, and output port", async () => {
    const walk = await make("walk");
    const distances = await make("distances");
    await distances.connect(walk);

    const [upstream] = remote(distances).upstreams;
    expect(upstream).toMatchObject({
      dataEndpoint: walk.dataEndpoint,
      instanceId: walk.id,
      port: { type: { keyKind: KeyKind.SINGLE, dimension: 2 }, entries: { min: 0, max: 50 } },
    });
    expect(distances.upstreams).toEqual([walk]);
  });

  test("replaces earlier upstreams, and an empty list disconnects", async () => {
    const [a, b, c] = [await make("walk"), await make("walk"), await make("walk")];
    const merge = await make("merge");
    await merge.connect([a, b]);
    expect(remote(merge).upstreams.map((u) => u.instanceId)).toEqual([a.id, b.id]);
    await merge.connect([c]);
    expect(remote(merge).upstreams.map((u) => u.instanceId)).toEqual([c.id]);
    await merge.connect([]);
    expect(remote(merge).upstreams).toEqual([]);
    expect(merge.upstreams).toEqual([]);
  });

  test("chains through several instances", async () => {
    const walk = await make("walk");
    const distances = await make("distances");
    const log = await make("log-pairs");
    await distances.connect(walk);
    await log.connect(distances);
    expect(remote(log).upstreams[0]!.port?.type?.keyKind).toBe(KeyKind.PAIR_SYMMETRIC);
  });

  describe("refuses, without calling the instance,", () => {
    test("a type mismatch", async () => {
      const walk = await make("walk");
      const log = await make("log-pairs");
      await expect(log.connect(walk)).rejects.toThrow(/outputs single\/2, but .* takes pair-symmetric\/1/);
      expect(remote(log).connectCalls).toBe(0);
    });

    test("the wrong number of upstreams", async () => {
      const [a, b] = [await make("walk"), await make("walk")];
      const distances = await make("distances");
      await expect(distances.connect([a, b])).rejects.toThrow(/takes exactly 1 upstreams, not 2/);
      await expect(distances.connect([])).rejects.toThrow(/exactly 1/);
      const walk = await make("walk");
      await expect(walk.connect(a)).rejects.toThrow(/takes exactly 0/);
      expect(remote(distances).connectCalls).toBe(0);
    });

    test("an upstream with no output", async () => {
      const sink = await make("log-pairs");
      expect(sink.dataEndpoint).toBeUndefined();
      const merge = await make("merge");
      await expect(merge.connect(sink)).rejects.toThrow(/has no output/);
      expect(remote(merge).connectCalls).toBe(0);
    });

    test("an exited upstream, or the same upstream twice", async () => {
      const [a, b] = [await make("walk"), await make("walk")];
      const merge = await make("merge");
      await b.exit();
      await expect(merge.connect([a, b])).rejects.toThrow(/has exited/);
      await expect(merge.connect([a, a])).rejects.toThrow(/more than once/);
      expect(remote(merge).connectCalls).toBe(0);
    });
  });
});
