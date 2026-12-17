// Advertising on the network, with a fake publisher: no multicast. The registry
// that drives it, with a real server, is in test/e2e/lib/registry/advertise.test.ts.
import { describe, expect, test } from "bun:test";
import {
  Advertising,
  defaultServiceName,
  isLoopbackOnly,
  txtRecord,
} from "../../../../lib/registry/advertise.ts";
import { FakeAdvertiser } from "../../../support/fake-advertiser.ts";

describe("txtRecord", () => {
  test("always says the protocol, which nothing overrides", () => {
    expect(txtRecord({})).toEqual({ proto: "tributaries.v1" });
    expect(txtRecord({ txt: { proto: "other", room: "B12" }, description: "Joyful Math" })).toEqual({
      room: "B12",
      description: "Joyful Math",
      proto: "tributaries.v1",
    });
  });
});

describe("isLoopbackOnly", () => {
  test("is true only for addresses nothing else can reach", () => {
    for (const host of ["localhost", "127.0.0.1", "127.1.2.3", "::1", "[::1]"]) expect(isLoopbackOnly(host)).toBe(true);
    for (const host of ["", "::", "0.0.0.0", "192.168.1.5", "studio.local"]) expect(isLoopbackOnly(host)).toBe(false);
  });
});

describe("Advertising", () => {
  test("publishes once started, and withdraws once stopped", async () => {
    const fake = new FakeAdvertiser();
    const advertising = new Advertising({ name: "studio", description: "Joyful Math" }, () => fake);
    expect(advertising.current).toBeUndefined();

    advertising.started("", 5700);
    const ad = { name: "studio", port: 5700, txt: { description: "Joyful Math", proto: "tributaries.v1" } };
    expect(fake.live).toEqual([ad]);
    expect(advertising.current).toEqual(ad);

    advertising.started("", 5700); // already up: no second one
    expect(fake.published).toHaveLength(1);

    await advertising.stopped();
    expect(fake.live).toEqual([]);
    expect(advertising.current).toBeUndefined();
    await advertising.stopped(); // nothing up: nothing to do

    advertising.started("", 5700); // a restart publishes again
    expect(fake.live).toEqual([ad]);
  });

  test("names it after this computer by default", () => {
    const fake = new FakeAdvertiser();
    new Advertising({}, () => fake).started("", 5700);
    expect(fake.published[0]!.name).toBe(defaultServiceName());
    expect(defaultServiceName()).not.toEndWith(".local");
  });

  test("publishes nothing when told not to, or when only this computer can reach it", () => {
    const fake = new FakeAdvertiser();
    new Advertising({ advertise: false }, () => fake).started("", 5700);
    new Advertising({}, () => fake).started("localhost", 5700);
    new Advertising({}, () => fake).started("127.0.0.1", 5700);
    expect(fake.published).toEqual([]);
  });

  test("says why when only this computer can reach it, once, but not when told not to", () => {
    const fake = new FakeAdvertiser();
    new Advertising({ advertise: false }, () => fake).started("localhost", 5700);
    expect(fake.skips).toEqual([]);
    const advertising = new Advertising({}, () => fake);
    advertising.started("localhost", 5700);
    advertising.started("localhost", 5700); // started again after a pause
    expect(fake.skips).toHaveLength(1);
    expect(fake.skips[0]).toContain("localhost only");
    expect(fake.skips[0]).toContain('":5700"');
  });
});
