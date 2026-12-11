import { afterEach, describe, expect, test } from "bun:test";
import { Code, ConnectError, createClient } from "@connectrpc/connect";
import { createGrpcTransport } from "@connectrpc/connect-node";
import { KeyKind } from "@buf/nklein_tributaries-proto.bufbuild_es/tributaries/v1/port_pb.js";
import { RegistryService } from "@buf/nklein_tributaries-proto.bufbuild_es/tributaries/v1/registry_pb.js";
import { FakeFactoryProcess, type FakeFactoryInfo } from "../../support/fake-factory.ts";
import { Registry } from "../../../lib/registry/registry.ts";

/** A raw gRPC client for the registry, as a factory in any language would use. */
function registryClient(registry: Registry) {
  return createClient(RegistryService, createGrpcTransport({ baseUrl: `http://${registry.address}` }));
}

const source = (name: string, maxInstances?: number): FakeFactoryInfo => ({
  name,
  maxInstances,
  output: { type: { keyKind: KeyKind.SINGLE, dimension: 2 } },
});

let cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
});

async function startRegistry(): Promise<Registry> {
  const registry = new Registry("127.0.0.1:0");
  await registry.start();
  cleanups.push(() => registry.stop());
  return registry;
}

async function startFactories(registry: Registry, infos: FakeFactoryInfo[]): Promise<FakeFactoryProcess> {
  const process = new FakeFactoryProcess(infos);
  await process.start(registry.address);
  cleanups.push(() => process.stop());
  return process;
}

describe("Registry lifecycle", () => {
  test("starts, reports its address, and stops", async () => {
    const registry = new Registry("127.0.0.1:0");
    expect(registry.isRunning).toBe(false);
    await registry.start();
    expect(registry.isRunning).toBe(true);
    expect(registry.address).toMatch(/^127\.0\.0\.1:\d+$/);
    expect(registry.address).not.toBe("127.0.0.1:0");
    await registry.stop();
    expect(registry.isRunning).toBe(false);
  });

  test("start and stop are idempotent", async () => {
    const registry = await startRegistry();
    const address = registry.address;
    await registry.start();
    expect(registry.address).toBe(address);
    await registry.stop();
    await registry.stop();
  });

  test("stop does not hang on open connections, and registrations survive it", async () => {
    const registry = await startRegistry();
    await startFactories(registry, [source("camera")]);
    const started = Date.now();
    await registry.stop();
    expect(Date.now() - started).toBeLessThan(1000);
    expect(registry.factories).toHaveLength(1);
  });
});

describe("Factory registration", () => {
  test("registered factories appear as plain descriptions", async () => {
    const registry = await startRegistry();
    const fake = await startFactories(registry, [
      {
        name: "lorenz",
        description: "Lorenz model",
        input: { type: { keyKind: KeyKind.SINGLE, dimension: 3 } },
        output: { type: { keyKind: KeyKind.SINGLE, dimension: 3 } },
        configurationSchema: '{"type":"object"}',
      },
    ]);
    const [factory] = registry.factories;
    expect(factory).toMatchObject({ name: "lorenz", endpoint: fake.endpoint });
    expect(factory!.info).toStrictEqual({
      name: "lorenz",
      description: "Lorenz model",
      input: { keyKind: "single", dimension: 3, entries: { min: 0 } },
      output: { keyKind: "single", dimension: 3, entries: { min: 0 } },
      upstreams: { min: 1, max: 1 },
      configurationSchema: { type: "object" },
    });
  });

  test("factories can unregister", async () => {
    const registry = await startRegistry();
    await startFactories(registry, [source("camera")]);
    expect(registry.factories).toHaveLength(1);
    await registryClient(registry).unregisterFactory({ factoryId: registry.factories[0]!.id });
    expect(registry.factories).toHaveLength(0);
  });

  test("re-registering the same name and endpoint replaces the old entry", async () => {
    const registry = await startRegistry();
    const fake = await startFactories(registry, [source("camera")]);
    const old = registry.factories[0]!;
    await fake.start(registry.address); // registers again
    expect(registry.factories).toHaveLength(1);
    expect(registry.factories[0]!.id).not.toBe(old.id);
    await expect(old.createInstance()).rejects.toThrow(/no longer registered/);
  });

  test("rejects registrations that break the proto's validation rules", async () => {
    const registry = await startRegistry();
    const client = registryClient(registry);
    const attempt = (info: FakeFactoryInfo, factoryEndpoint = "localhost:6000") =>
      client.registerFactory({ info, factoryEndpoint }).then(
        () => undefined,
        (e) => ConnectError.from(e),
      );

    expect(await attempt({ name: "" })).toMatchObject({ code: Code.InvalidArgument });
    expect(await attempt({ name: "x", maxInstances: 0 })).toMatchObject({ code: Code.InvalidArgument });
    expect(
      await attempt({ name: "x", input: { type: { keyKind: KeyKind.SINGLE, dimension: 17 } } }),
    ).toMatchObject({ code: Code.InvalidArgument });
    expect(await attempt({ name: "x", configurationSchema: "{" })).toMatchObject({ code: Code.InvalidArgument });
    expect(await attempt({ name: "x" }, "")).toMatchObject({ code: Code.InvalidArgument });
    expect(registry.factories).toHaveLength(0);

    const unknown = await client.unregisterFactory({ factoryId: "nope" }).catch((e) => ConnectError.from(e));
    expect(unknown).toMatchObject({ code: Code.NotFound });
  });
});

describe("getFactories", () => {
  test("finds factories by name and creates instances through them", async () => {
    const registry = await startRegistry();
    const fake = await startFactories(registry, [source("factory-a"), source("factory-b")]);

    const [a, b] = await registry.getFactories(["factory-a", "factory-b"]);
    expect(a!.name).toBe("factory-a");
    expect(b!.name).toBe("factory-b");

    const instance = await a!.createInstance();
    expect(instance).toMatchObject({
      factoryName: "factory-a",
      controlEndpoint: fake.endpoint,
      dataEndpoint: fake.endpoint,
    });
    expect(fake.live.has(instance.id)).toBe(true);
    expect(a!.instances).toEqual([instance]);

    await instance.exit();
    expect(instance.exited).toBe(true);
    expect(fake.live.size).toBe(0);
    expect(a!.instances).toEqual([]);
  });

  test("name@endpoint picks a specific factory", async () => {
    const registry = await startRegistry();
    await startFactories(registry, [source("camera")]);
    const second = await startFactories(registry, [source("camera")]);

    const factory = await registry.getFactory(`camera@${second.endpoint}`);
    expect(factory.endpoint).toBe(second.endpoint);
  });

  test("a bare name skips factories that are at their maximum", async () => {
    const registry = await startRegistry();
    const first = await startFactories(registry, [source("camera", 1)]);
    const second = await startFactories(registry, [source("camera", 1)]);

    const f1 = await registry.getFactory("camera");
    await f1.createInstance();
    const f2 = await registry.getFactory("camera");
    expect([f1.endpoint, f2.endpoint].sort()).toEqual([first.endpoint, second.endpoint].sort());
    await f2.createInstance();

    await expect(registry.getFactory("camera")).rejects.toThrow(/All 2 factories named "camera"/);
    await expect(f1.createInstance()).rejects.toThrow(/maximum of 1/);
  });

  test("repeated names in one call are spread over factories with room", async () => {
    const registry = await startRegistry();
    await startFactories(registry, [source("camera", 1)]);
    await startFactories(registry, [source("camera", 1)]);

    const [x, y] = await registry.getFactories(["camera", "camera"]);
    expect(x!.endpoint).not.toBe(y!.endpoint);
    await expect(registry.getFactories(["camera", "camera", "camera"])).rejects.toThrow(/maximum/);
  });

  test("an exited instance frees a slot", async () => {
    const registry = await startRegistry();
    await startFactories(registry, [source("camera", 1)]);
    const factory = await registry.getFactory("camera");
    const instance = await factory.createInstance();
    await expect(registry.getFactory("camera")).rejects.toThrow(/maximum of 1/);
    await instance.exit();
    expect(await registry.getFactory("camera")).toBe(factory);
  });

  test("unknown names give an error listing what is registered", async () => {
    const registry = await startRegistry();
    await expect(registry.getFactory("camera")).rejects.toThrow(/No factories are registered/);
    await startFactories(registry, [source("lorenz"), source("camera")]);
    await expect(registry.getFactory("kuramoto")).rejects.toThrow(/Registered: camera, lorenz/);
    await expect(registry.getFactory("camera@elsewhere:1")).rejects.toThrow(/No factory "camera@elsewhere:1"/);
  });
});
