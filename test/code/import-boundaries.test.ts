// Enforces CLAUDE.md: code in cli/ and web/ never imports gRPC or protobuf
// packages, and reaches into lib/ only through lib/index.ts.
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..", "..");
const FRONT_ENDS = ["cli", "web"];
const FORBIDDEN_PACKAGES = /^@(buf|bufbuild|connectrpc)\//;
const LIB_ENTRY = join(ROOT, "lib", "index.ts");

function* sourceFiles(dir: string) {
  if (!existsSync(join(ROOT, dir))) return;
  for (const file of new Bun.Glob(`${dir}/**/*.{ts,tsx,js,mjs}`).scanSync(ROOT)) yield file;
}

test("cli/ and web/ import only lib/index.ts, their own directory, and non-RPC packages", async () => {
  const transpiler = new Bun.Transpiler({ loader: "tsx" });
  const problems: string[] = [];

  for (const frontEnd of FRONT_ENDS) {
    const ownDir = join(ROOT, frontEnd);
    for (const file of sourceFiles(frontEnd)) {
      const source = await Bun.file(join(ROOT, file)).text();
      for (const { path: spec } of transpiler.scanImports(source)) {
        if (FORBIDDEN_PACKAGES.test(spec)) {
          problems.push(`${file}: imports ${spec}`);
          continue;
        }
        if (!spec.startsWith(".")) continue;
        const target = resolve(dirname(join(ROOT, file)), spec);
        const insideOwn = !relative(ownDir, target).startsWith("..");
        const isLibEntry = target === LIB_ENTRY || target === join(ROOT, "lib", "index") || target === join(ROOT, "lib");
        if (!insideOwn && !isLibEntry) problems.push(`${file}: imports ${spec}`);
      }
    }
  }

  expect(problems).toEqual([]);
});
