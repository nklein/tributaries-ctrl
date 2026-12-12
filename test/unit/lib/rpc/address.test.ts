import { describe, expect, test } from "bun:test";
import { parseListenAddress } from "../../../../lib/rpc/address.ts";

describe("parseListenAddress", () => {
  test.each([
    ["localhost:5700", { host: "localhost", port: 5700 }],
    [":5700", { host: "", port: 5700 }],
    ["[::1]:5700", { host: "::1", port: 5700 }],
    [5700, { host: "", port: 5700 }],
  ] as const)("%p", (input, expected) => {
    expect(parseListenAddress(input)).toEqual(expected);
  });

  test.each(["localhost", "host:99999", "a:b:1"])("rejects %p", (input) => {
    expect(() => parseListenAddress(input)).toThrow();
  });
});
