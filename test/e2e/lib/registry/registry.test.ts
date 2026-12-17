// The registry's own gRPC server, over real loopback gRPC. Factories in any
// language reach the registry this way, so these tests use the network on
// purpose, with a raw gRPC client as a factory would.
import { afterEach, describe, expect, test } from "bun:test";
import { Code, ConnectError, createClient } from "@connectrpc/connect";
import { createGrpcTransport } from "@connectrpc/connect-node";
import type { MessageInitShape } from "@bufbuild/protobuf";
import type { FactoryInfoSchema } from "@buf/nklein_tributaries-proto.bufbuild_es/tributaries/v1/factory_pb.js";
import { KeyKind } from "@buf/nklein_tributaries-proto.bufbuild_es/tributaries/v1/port_pb.js";
import { RegistryService } from "@buf/nklein_tributaries-proto.bufbuild_es/tributaries/v1/registry_pb.js";
import { createServer, type AddressInfo, type Server } from "node:net";
import { Registry } from "../../../../lib/registry/registry.ts";

type Info = MessageInitShape<typeof FactoryInfoSchema>;

const camera: Info = { name: "camera", output: { type: { keyKind: KeyKind.SINGLE, dimension: 2 } } };

let registries: Registry[] = [];
afterEach(async () => {
  for (const registry of registries) await registry.exit();
  registries = [];
});

async function startRegistry(): Promise<Registry> {
  const registry = new Registry("127.0.0.1:0", { advertise: false });
  await registry.start();
  registries.push(registry);
  return registry;
}

/** Another program holding a port: a plain TCP server at "host:port". */
async function listenOn(address: string): Promise<Server> {
  const at = address.lastIndexOf(":");
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number(address.slice(at + 1)), address.slice(0, at), () => resolve());
  });
  return server;
}

/** A raw gRPC client for the registry, as a factory in any language would use. */
function registryClient(registry: Registry) {
  return createClient(RegistryService, createGrpcTransport({ baseUrl: `http://${registry.address}` }));
}

/** The call's error code, or undefined if it succeeded. Awaits with .catch
 * rather than expect().rejects; see CLAUDE.md. */
async function codeOf(call: Promise<unknown>): Promise<Code | undefined> {
  return call.then(
    () => undefined,
    (e) => ConnectError.from(e).code,
  );
}

describe("lifecycle", () => {
  test("starts, reports its address, and pauses", async () => {
    const registry = new Registry("127.0.0.1:0", { advertise: false });
    registries.push(registry);
    expect(registry.isRunning).toBe(false);
    await registry.start();
    expect(registry.isRunning).toBe(true);
    expect(registry.address).toMatch(/^127\.0\.0\.1:\d+$/);
    expect(registry.address).not.toBe("127.0.0.1:0");
    await registry.pause();
    expect(registry.isRunning).toBe(false);
  });

  test("start and pause are idempotent", async () => {
    const registry = await startRegistry();
    const address = registry.address;
    await registry.start();
    expect(registry.address).toBe(address);
    await registry.pause();
    await registry.pause();
  });

  test("pause does not hang on open connections, and registrations survive it", async () => {
    const registry = await startRegistry();
    await registryClient(registry).registerFactory({ info: camera, factoryEndpoint: "components:7000" });
    const started = Date.now();
    await registry.pause();
    expect(Date.now() - started).toBeLessThan(1000);
    expect(registry.factories).toHaveLength(1);

    await registry.start();
    expect(registry.factories).toHaveLength(1);
  });

  test("starts again on the same port it was given", async () => {
    const registry = await startRegistry(); // port 0: the system picks one
    const address = registry.address;
    const client = registryClient(registry);
    await client.registerFactory({ info: camera, factoryEndpoint: "components:7000" });

    await registry.pause();
    expect(registry.address).toBe(address);
    await registry.start();
    expect(registry.address).toBe(address);
    // A component that registered before can still reach it at the same address.
    const response = await client.registerFactory({ info: camera, factoryEndpoint: "components:7001" });
    expect(response.factoryId).toBeTruthy();
    expect(registry.factories).toHaveLength(2);
  });

  test("if its port was taken while paused, start explains, and works once the port is free", async () => {
    const registry = await startRegistry();
    await registryClient(registry).registerFactory({ info: camera, factoryEndpoint: "components:7000" });
    const address = registry.address;
    await registry.pause();

    const squatter = await listenOn(address);
    const error = await registry.start().catch((e: Error) => e.message);
    expect(error).toContain(`${address}, where this registry was listening, has been taken by another program`);
    expect(registry.isRunning).toBe(false);
    expect(registry.factories).toHaveLength(1);

    await new Promise((resolve) => squatter.close(resolve));
    await registry.start();
    expect(registry.address).toBe(address);
  });

  test("a port that's taken from the start is reported plainly", async () => {
    const squatter = await listenOn("127.0.0.1:0");
    const { port } = squatter.address() as AddressInfo;
    const registry = new Registry(`127.0.0.1:${port}`, { advertise: false });
    registries.push(registry);
    try {
      const error = await registry.start().catch((e: Error) => e.message);
      expect(error).toBe(
        `Can't start: 127.0.0.1:${port} is already in use. Stop whatever is using it, or make a Registry with another port.`,
      );
    } finally {
      await new Promise((resolve) => squatter.close(resolve));
    }
  });

  test("exit stops serving, forgets registrations, and is final", async () => {
    const registry = await startRegistry();
    const client = registryClient(registry);
    await client.registerFactory({ info: camera, factoryEndpoint: "components:7000" });

    await registry.exit();
    expect(registry.exited).toBe(true);
    expect(registry.isRunning).toBe(false);
    expect(registry.factories).toEqual([]);
    expect(await codeOf(client.registerFactory({ info: camera, factoryEndpoint: "components:7000" }))).toBe(
      Code.Unavailable,
    );

    await registry.exit(); // does nothing
    const restart = await registry.start().catch((e: Error) => e.message);
    expect(restart).toMatch(/has exited/);
  });
});

describe("RegisterFactory and UnregisterFactory", () => {
  test("registered factories appear as plain descriptions", async () => {
    const registry = await startRegistry();
    await registryClient(registry).registerFactory({
      factoryEndpoint: "components:7000",
      info: {
        name: "lorenz",
        description: "Lorenz model",
        input: { type: { keyKind: KeyKind.SINGLE, dimension: 3 } },
        output: { type: { keyKind: KeyKind.SINGLE, dimension: 3 } },
        configurationSchema: '{"type":"object"}',
      },
    });
    const [factory] = registry.factories;
    expect(factory).toMatchObject({ name: "lorenz", endpoint: "components:7000" });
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
    const client = registryClient(registry);
    const { factoryId } = await client.registerFactory({ info: camera, factoryEndpoint: "components:7000" });
    expect(registry.factories).toHaveLength(1);
    await client.unregisterFactory({ factoryId });
    expect(registry.factories).toHaveLength(0);
  });

  test("registering again with the same name and endpoint replaces the old entry", async () => {
    const registry = await startRegistry();
    const client = registryClient(registry);
    const first = await client.registerFactory({ info: camera, factoryEndpoint: "components:7000" });
    const second = await client.registerFactory({ info: camera, factoryEndpoint: "components:7000" });
    await client.registerFactory({ info: camera, factoryEndpoint: "components:7001" });

    expect(second.factoryId).not.toBe(first.factoryId);
    expect(registry.factories.map((f) => f.endpoint).sort()).toEqual(["components:7000", "components:7001"]);
  });

  test("rejects registrations that break the proto's validation rules", async () => {
    const registry = await startRegistry();
    const client = registryClient(registry);
    const attempt = (info: Info, factoryEndpoint = "components:7000") =>
      codeOf(client.registerFactory({ info, factoryEndpoint }));

    expect(await attempt({ name: "" })).toBe(Code.InvalidArgument);
    expect(await attempt({ name: "x", maxInstances: 0 })).toBe(Code.InvalidArgument);
    expect(await attempt({ name: "x", input: { type: { keyKind: KeyKind.SINGLE, dimension: 17 } } })).toBe(
      Code.InvalidArgument,
    );
    expect(await attempt({ name: "x", configurationSchema: "{" })).toBe(Code.InvalidArgument);
    expect(await attempt({ name: "x" }, "")).toBe(Code.InvalidArgument);
    expect(registry.factories).toHaveLength(0);

    expect(await codeOf(client.unregisterFactory({ factoryId: "nope" }))).toBe(Code.NotFound);
  });
});
