// Unit tests of factory lookup and instance creation. Factories are in-memory
// fakes and the registry is never started: no network. The registry's own
// gRPC server is tested in test/e2e/lib/registry/registry.test.ts.
import { describe, expect, test } from "bun:test";
import { KeyKind } from "@buf/nklein_tributaries-proto.bufbuild_es/tributaries/v1/port_pb.js";
import { Code, ConnectError } from "@connectrpc/connect";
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

describe("Factory.createInstance", () => {
  test("parallel calls can't take more slots than the factory has", async () => {
    const host = new FakeHost("components:7000", [source("camera", 1)]);
    const { registry } = inMemoryRegistry([host]);
    host.createDelayMs = 30;
    const factory = await registry.getFactory("camera");

    const results = await Promise.allSettled([factory.createInstance(), factory.createInstance()]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(host.createCalls).toBe(1);
    expect(host.live.size).toBe(1);
  });

  test("a failed call gives its slot back", async () => {
    const host = new FakeHost("components:7000", [source("camera", 1)]);
    const { registry } = inMemoryRegistry([host]);
    const factory = await registry.getFactory("camera");

    host.createFailure = new ConnectError("disk full", Code.Internal);
    await expect(factory.createInstance()).rejects.toThrow(/disk full/);
    expect(factory.hasCapacity).toBe(true);
    host.createFailure = undefined;
    expect((await factory.createInstance()).factoryName).toBe("camera");
  });
});

describe("createInstances", () => {
  test("makes one instance per spec, in order, including repeats", async () => {
    const host = new FakeHost("components:7000", [source("a"), source("b")]);
    const { registry } = inMemoryRegistry([host]);

    const instances = await registry.createInstances(["a", "b", "a"]);
    expect(instances.map((i) => i.factoryName)).toEqual(["a", "b", "a"]);
    expect(new Set(instances.map((i) => i.id)).size).toBe(3);
    expect(host.live.size).toBe(3);
  });

  test("spreads repeats over factories with room", async () => {
    const first = new FakeHost("first:7000", [source("a", 1)]);
    const second = new FakeHost("second:7000", [source("a", 1)]);
    const { registry } = inMemoryRegistry([first, second]);

    await registry.createInstances(["a", "a"]);
    expect([first.live.size, second.live.size]).toEqual([1, 1]);
  });

  test("createInstance makes one", async () => {
    const host = new FakeHost("components:7000", [source("a")]);
    const { registry } = inMemoryRegistry([host]);
    expect((await registry.createInstance("a")).factoryName).toBe("a");
  });

  test("all or nothing: without room for every one, makes none", async () => {
    const host = new FakeHost("components:7000", [source("a", 1)]);
    const { registry } = inMemoryRegistry([host]);

    await expect(registry.createInstances(["a", "a"])).rejects.toThrow(/maximum of 1/);
    expect(host.createCalls).toBe(0);
  });

  test("all or nothing: exits the ones it made when another fails", async () => {
    const good = new FakeHost("good:7000", [source("a")]);
    const bad = new FakeHost("bad:7000", [source("b")]);
    const { registry } = inMemoryRegistry([good, bad]);
    bad.createFailure = new ConnectError("out of memory", Code.Internal);

    await expect(registry.createInstances(["a", "b", "a"])).rejects.toThrow(/out of memory/);
    expect(good.createCalls).toBe(2);
    expect(good.live.size).toBe(0);
    expect((await registry.getFactory("a")).instances).toEqual([]);
  });

  test("when a component says it's full, tries another factory with that name", async () => {
    const busy = new FakeHost("busy:7000", [source("a", 1)]);
    const idle = new FakeHost("idle:7000", [source("a", 1)]);
    const { registry } = inMemoryRegistry([busy, idle]);
    busy.occupy("a"); // an instance the registry didn't make

    // Both look empty to the registry, so it asks busy first: ties go to the earliest registered.
    const [instance] = await registry.createInstances(["a"]);
    expect(busy.createCalls).toBe(1);
    expect(instance!.controlEndpoint).toBe("idle:7000");
  });

  test("a component that says it's full is reported", async () => {
    const host = new FakeHost("components:7000", [source("a", 1)]);
    const { registry } = inMemoryRegistry([host]);
    host.occupy("a");

    await expect(registry.createInstance("a")).rejects.toThrow(
      'Factory "a" at components:7000 is full: a already has its maximum of 1 instances',
    );
  });

  test("while waiting, doesn't keep asking a component that said it's full", async () => {
    const host = new FakeHost("components:7000", [source("a", 1)]);
    const { registry } = inMemoryRegistry([host]);
    host.occupy("a");

    await expect(registry.createInstance("a", 0.2)).rejects.toThrow(/^After 0.2 s: Factory "a" .* is full/);
    expect(host.createCalls).toBe(1);
  });

  test("with a timeout, waits for room", async () => {
    const host = new FakeHost("components:7000", [source("a", 1)]);
    const { registry } = inMemoryRegistry([host]);
    const first = await registry.createInstance("a");

    setTimeout(() => first.exit(), 50);
    const second = await registry.createInstance("a", 30);
    expect(host.live.has(second.id)).toBe(true);
    expect(host.live.has(first.id)).toBe(false);
  });

  test("parallel calls with a timeout take turns", async () => {
    const host = new FakeHost("components:7000", [source("a", 1)]);
    const { registry } = inMemoryRegistry([host]);
    host.createDelayMs = 20;

    const both = [registry.createInstance("a", 30), registry.createInstance("a", 30)];
    const winner = await Promise.race(both);
    expect(host.live.size).toBe(1);
    await winner.exit();
    const all = await Promise.all(both);
    expect(all.filter((i) => !i.exited)).toHaveLength(1);
    expect(host.live.size).toBe(1);
  });

  test("with a timeout, waits for a factory to register", async () => {
    const host = new FakeHost("late:7000", [source("a"), source("b")]);
    const { registry, registrations } = inMemoryRegistry([host]);
    const [, b] = registrations.list();
    registrations.remove(b!.id);

    let callsBeforeB = -1;
    setTimeout(() => {
      callsBeforeB = host.createCalls;
      registrations.add(toFactoryDescription(host.infos[1]!), host.endpoint);
    }, 50);
    const instances = await registry.createInstances(["a", "b"], 30);
    expect(callsBeforeB).toBe(0); // no "a" was made while waiting for "b"
    expect(instances.map((i) => i.factoryName)).toEqual(["a", "b"]);
  });

  test("with a timeout, makes nothing if a factory never registers", async () => {
    const host = new FakeHost("late:7000", [source("a"), source("b")]);
    const { registry, registrations } = inMemoryRegistry([host]);
    const [, b] = registrations.list();
    registrations.remove(b!.id);

    await expect(registry.createInstances(["a", "b"], 0.1)).rejects.toThrow(/^After 0.1 s: No factory "b"/);
    expect(host.createCalls).toBe(0);
  });
});

describe("when a factory unregisters", () => {
  test("its instances are gone, and calling them says why", async () => {
    const host = new FakeHost("components:7000", [source("a"), source("b")]);
    const { registry, registrations } = inMemoryRegistry([host]);
    const [a, b] = await registry.createInstances(["a", "b"]);

    registrations.remove(registry.factories.find((f) => f.name === "a")!.id);

    expect(a!.exited).toBe(true);
    expect(b!.exited).toBe(false);
    await expect(a!.start()).rejects.toThrow(
      `Instance ${a!.id} has exited: its factory, a at components:7000, is no longer registered`,
    );
    await a!.exit(); // does nothing
  });

  test("registry.exit() doesn't try to exit them", async () => {
    const host = new FakeHost("components:7000", [source("a"), source("b")]);
    const { registry, registrations } = inMemoryRegistry([host]);
    const [a, b] = await registry.createInstances(["a", "b"]);
    registrations.remove(registry.factories.find((f) => f.name === "a")!.id);

    await registry.exit(); // no complaint about a
    expect(b!.exited).toBe(true);
    expect([...host.live.keys()]).toEqual([a!.id]); // never asked to exit
  });

  test("so do those of a factory that registered again", async () => {
    const host = new FakeHost("components:7000", [source("a")]);
    const { registry, registrations } = inMemoryRegistry([host]);
    const old = await registry.createInstance("a");

    registrations.add(registry.factories[0]!.info, host.endpoint, host.infos[0]!.output);

    expect(old.exited).toBe(true);
    const fresh = await registry.createInstance("a");
    expect(fresh.exited).toBe(false);
  });

  test("an instance it was still making is refused", async () => {
    const host = new FakeHost("components:7000", [source("a")]);
    host.createDelayMs = 50;
    const { registry, registrations } = inMemoryRegistry([host]);
    const making = registry.createInstance("a").catch((e: Error) => e.message);
    await Bun.sleep(10);

    registrations.remove(registry.factories[0]!.id);

    expect(await making).toBe('Factory "a" at components:7000 unregistered while making an instance');
  });
});

describe("exit", () => {
  test("exits every instance the registry made and forgets its factories", async () => {
    const first = new FakeHost("first:7000", [source("a"), source("b")]);
    const second = new FakeHost("second:7000", [source("a")]);
    const { registry } = inMemoryRegistry([first, second]);
    const instances = await registry.createInstances(["a", "b", "a"]);
    const outsider = first.occupy("a"); // made elsewhere: left alone

    await registry.exit();
    expect(instances.every((i) => i.exited)).toBe(true);
    expect([...first.live.keys()]).toEqual([outsider]);
    expect(second.live.size).toBe(0);
    expect(registry.factories).toEqual([]);
  });

  test("afterward, everything but exit throws", async () => {
    const host = new FakeHost("components:7000", [source("a")]);
    const { registry } = inMemoryRegistry([host]);
    const factory = await registry.getFactory("a");
    await registry.exit();

    await registry.exit(); // does nothing
    await expect(registry.start()).rejects.toThrow(/has exited/);
    await expect(registry.pause()).rejects.toThrow(/has exited/);
    await expect(registry.getFactory("a")).rejects.toThrow(/has exited/);
    await expect(registry.createInstances(["a"])).rejects.toThrow(/has exited/);
    await expect(factory.createInstance()).rejects.toThrow(/no longer registered/);
  });

  test("waiting lookups fail at once", async () => {
    const host = new FakeHost("components:7000", [source("a")]);
    const { registry } = inMemoryRegistry([host]);

    const waiting = [
      registry.getFactory("missing", 30).catch((e: Error) => e.message),
      registry.createInstances(["a", "missing"], 30).catch((e: Error) => e.message),
    ];
    await Bun.sleep(20);
    const started = Date.now();
    await registry.exit();
    expect(await Promise.all(waiting)).toEqual([expect.stringMatching(/has exited/), expect.stringMatching(/has exited/)]);
    expect(Date.now() - started).toBeLessThan(100);
    expect(host.createCalls).toBe(0);
  });

  test("an instance made while exiting is exited too", async () => {
    const host = new FakeHost("components:7000", [source("a")]);
    const { registry } = inMemoryRegistry([host]);
    host.createDelayMs = 50;

    const making = registry.createInstance("a").catch((e: Error) => e.message);
    await Bun.sleep(10);
    await registry.exit();
    expect(await making).toMatch(/has exited/);
    expect(host.live.size).toBe(0);
  });

  test("says which instances it couldn't exit, after exiting anyway", async () => {
    const good = new FakeHost("good:7000", [source("a")]);
    const gone = new FakeHost("gone:7000", [source("b")]);
    const { registry } = inMemoryRegistry([good, gone]);
    const [a, b] = await registry.createInstances(["a", "b"]);
    gone.live.clear(); // its process restarted: the instance no longer exists

    const error = await registry.exit().catch((e: Error) => e.message);
    expect(error).toContain("may still be running");
    expect(error).toContain(b!.id);
    expect(error).not.toContain(a!.id);
    expect(registry.exited).toBe(true);
    expect(good.live.size).toBe(0);
  });
});
