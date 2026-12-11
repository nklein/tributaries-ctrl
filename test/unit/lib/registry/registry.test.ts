// Unit tests of factory lookup and instance creation. Factories are in-memory
// fakes and the registry is never started: no network. The registry's own
// gRPC server is tested in test/e2e/lib/registry/registry.test.ts.
import { describe, expect, test } from "bun:test";
import { KeyKind } from "@buf/nklein_tributaries-proto.bufbuild_es/tributaries/v1/port_pb.js";
import { toFactoryDescription } from "../../../../lib/rpc/convert.ts";
import { FakeHost, inMemoryRegistry, type FakeFactoryInfo } from "../../../support/fake-factory.ts";

const source = (name: string, maxInstances?: number): FakeFactoryInfo => ({
  name,
  ...(maxInstances !== undefined && { maxInstances }),
  output: { type: { keyKind: KeyKind.SINGLE, dimension: 2 } },
});

describe("getFactories", () => {
  test("finds factories by name and creates instances through them", async () => {
    const host = new FakeHost("components:7000", [source("factory-a"), source("factory-b")]);
    const { registry } = inMemoryRegistry([host]);

    const [a, b] = await registry.getFactories(["factory-a", "factory-b"]);
    expect(a!.name).toBe("factory-a");
    expect(b!.name).toBe("factory-b");

    const instance = await a!.createInstance();
    expect(instance).toMatchObject({
      factoryName: "factory-a",
      controlEndpoint: host.endpoint,
      dataEndpoint: host.endpoint,
    });
    expect(host.live.has(instance.id)).toBe(true);
    expect(a!.instances).toEqual([instance]);

    await instance.exit();
    expect(instance.exited).toBe(true);
    expect(host.live.size).toBe(0);
    expect(a!.instances).toEqual([]);
  });

  test("name@endpoint picks a specific factory", async () => {
    const first = new FakeHost("first:7000", [source("camera")]);
    const second = new FakeHost("second:7000", [source("camera")]);
    const { registry } = inMemoryRegistry([first, second]);

    const factory = await registry.getFactory("camera@second:7000");
    expect(factory.endpoint).toBe("second:7000");
  });

  test("a bare name skips factories that are at their maximum", async () => {
    const first = new FakeHost("first:7000", [source("camera", 1)]);
    const second = new FakeHost("second:7000", [source("camera", 1)]);
    const { registry } = inMemoryRegistry([first, second]);

    const f1 = await registry.getFactory("camera");
    await f1.createInstance();
    const f2 = await registry.getFactory("camera");
    expect([f1.endpoint, f2.endpoint].sort()).toEqual(["first:7000", "second:7000"]);
    await f2.createInstance();

    await expect(registry.getFactory("camera")).rejects.toThrow(/All 2 factories named "camera"/);
    await expect(f1.createInstance()).rejects.toThrow(/maximum of 1/);
  });

  test("repeated names in one call are spread over factories with room", async () => {
    const { registry } = inMemoryRegistry([
      new FakeHost("first:7000", [source("camera", 1)]),
      new FakeHost("second:7000", [source("camera", 1)]),
    ]);

    const [x, y] = await registry.getFactories(["camera", "camera"]);
    expect(x!.endpoint).not.toBe(y!.endpoint);
    await expect(registry.getFactories(["camera", "camera", "camera"])).rejects.toThrow(/maximum/);
  });

  test("an exited instance frees a slot", async () => {
    const { registry } = inMemoryRegistry([new FakeHost("components:7000", [source("camera", 1)])]);
    const factory = await registry.getFactory("camera");
    const instance = await factory.createInstance();
    await expect(registry.getFactory("camera")).rejects.toThrow(/maximum of 1/);
    await instance.exit();
    expect(await registry.getFactory("camera")).toBe(factory);
  });

  test("unknown names give an error listing what is registered", async () => {
    const empty = inMemoryRegistry([]).registry;
    await expect(empty.getFactory("camera")).rejects.toThrow(/No factories are registered/);

    const { registry } = inMemoryRegistry([new FakeHost("components:7000", [source("lorenz"), source("camera")])]);
    await expect(registry.getFactory("kuramoto")).rejects.toThrow(/Registered: camera, lorenz/);
    await expect(registry.getFactory("camera@elsewhere:1")).rejects.toThrow(/No factory "camera@elsewhere:1"/);
  });

  test("a factory that registered again replaces the old one", async () => {
    const host = new FakeHost("components:7000", [source("camera")]);
    const { registry, registrations } = inMemoryRegistry([host]);
    const old = await registry.getFactory("camera");

    registrations.add(registry.factories[0]!.info, host.endpoint, host.infos[0]!.output);

    expect(registry.factories).toHaveLength(1);
    expect(registry.factories[0]!.id).not.toBe(old.id);
    await expect(old.createInstance()).rejects.toThrow(/no longer registered/);
  });
});

describe("getFactories with a timeout", () => {
  // A host the registry can reach whose factory hasn't registered yet.
  function lateHost(name: string) {
    const host = new FakeHost("late:7000", [source(name)]);
    const setup = inMemoryRegistry([host]);
    setup.registrations.clear();
    const register = () => setup.registrations.add(toFactoryDescription(host.infos[0]!), host.endpoint);
    return { ...setup, register };
  }

  test("by default, fails at once when the factory isn't there", async () => {
    const { registry } = lateHost("camera");
    const started = Date.now();
    await expect(registry.getFactory("camera")).rejects.toThrow(/^No factory "camera" is registered/);
    expect(Date.now() - started).toBeLessThan(50);
  });

  test("returns at once when the factory is already there", async () => {
    const host = new FakeHost("components:7000", [source("camera")]);
    const { registry } = inMemoryRegistry([host]);
    const started = Date.now();
    expect((await registry.getFactory("camera", 30)).name).toBe("camera");
    expect(Date.now() - started).toBeLessThan(50);
  });

  test("returns as soon as the factory registers", async () => {
    const { registry, register } = lateHost("camera");
    const started = Date.now();
    setTimeout(register, 50);
    const [camera] = await registry.getFactories(["camera"], 30);
    expect(camera!.name).toBe("camera");
    expect(Date.now() - started).toBeLessThan(1000);
  });

  test("waits for every spec, not just the first", async () => {
    const host = new FakeHost("components:7000", [source("camera")]);
    const { registry, registrations } = inMemoryRegistry([host]);
    const later = new FakeHost("components:7000", [source("lens")]);
    setTimeout(() => registrations.add(toFactoryDescription(later.infos[0]!), later.endpoint), 50);
    const names = (await registry.getFactories(["camera", "lens"], 30)).map((f) => f.name);
    expect(names).toEqual(["camera", "lens"]);
  });

  test("waits for a full factory to have room", async () => {
    const host = new FakeHost("components:7000", [source("camera", 1)]);
    const { registry } = inMemoryRegistry([host]);
    const instance = await (await registry.getFactory("camera")).createInstance();

    setTimeout(() => instance.exit(), 50);
    const factory = await registry.getFactory("camera", 30);
    expect(factory.hasCapacity).toBe(true);
  });

  test("gives up after the timeout, saying how long it waited", async () => {
    const { registry } = lateHost("camera");
    const started = Date.now();
    const error = await registry.getFactory("camera", 0.1).catch((e: Error) => e);
    expect(Date.now() - started).toBeGreaterThanOrEqual(95);
    expect((error as Error).message).toBe(
      'After 0.1 s: No factory "camera" is registered. No factories are registered.' +
        " The registry isn't running, so no factory can register.",
    );
  });

  test("refuses a negative timeout", async () => {
    const { registry } = lateHost("camera");
    await expect(registry.getFactory("camera", -1)).rejects.toThrow(/0 or more/);
  });
});
