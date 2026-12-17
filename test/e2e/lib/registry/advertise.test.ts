// A real registry, listening on every interface, advertising through a fake
// publisher: the advertisement follows start(), pause(), and exit().
import { afterEach, expect, test } from "bun:test";
import { Registry } from "../../../../lib/registry/registry.ts";
import { FakeAdvertiser } from "../../../support/fake-advertiser.ts";

let registries: Registry[] = [];
afterEach(async () => {
  for (const registry of registries) await registry.exit();
  registries = [];
});

function registry(address: string, options = {}) {
  const advertiser = new FakeAdvertiser();
  const r = new Registry(address, { name: "test plane", ...options }, { advertiser });
  registries.push(r);
  return { registry: r, advertiser };
}

test("advertises while running, at the port it listens on", async () => {
  const { registry: r, advertiser } = registry(":0", { description: "A test", txt: { room: "B12" } });
  expect(advertiser.live).toEqual([]);

  await r.start();
  const port = Number(r.address.slice(r.address.lastIndexOf(":") + 1));
  const ad = { name: "test plane", port, txt: { room: "B12", description: "A test", proto: "tributaries.v1" } };
  expect(advertiser.live).toEqual([ad]);
  expect(r.advertisement).toEqual(ad);

  await r.pause();
  expect(advertiser.live).toEqual([]);
  expect(r.advertisement).toBeUndefined();

  await r.start();
  expect(advertiser.live).toEqual([ad]);

  await r.exit();
  expect(advertiser.live).toEqual([]);
});

test("doesn't advertise when told not to, or when listening only on loopback", async () => {
  const off = registry(":0", { advertise: false });
  const local = registry("127.0.0.1:0");
  await off.registry.start();
  await local.registry.start();
  expect([...off.advertiser.published, ...local.advertiser.published]).toEqual([]);
});
