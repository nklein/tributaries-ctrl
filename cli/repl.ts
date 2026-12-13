// An interactive TypeScript session with the control-plane library loaded.
// Run with `bun run repl`.
//
// `bun repl` understands TypeScript but can't preload modules, and node:repl
// can preload but only understands JavaScript. So this starts node:repl and
// strips TypeScript from each input before the REPL's own evaluator runs it,
// which keeps top-level await and multi-line input working.
//
// It also adds two things for interactive use:
// - `_1`, `_2`, and `_3` hold the last three results, like `*`, `**`, and `***`
//   in Common Lisp. (Node's own `_` holds only the last one, and `__` is taken.)
// - A promise that rejects with nothing waiting for it, such as a call whose
//   `await` was forgotten, is printed like any other error instead of ending
//   the session.
// - Leaving the session (`.exit`, or Ctrl-D, or Ctrl-C twice) exits every
//   registry made in it that hasn't exited, and with them their instances.
//   Otherwise a running registry's server would keep the process alive.
import * as repl from "node:repl";
import { join } from "node:path";
import { inspect } from "node:util";
import * as lib from "../lib/index.ts";

const HISTORY_FILE = join(import.meta.dir, "..", ".repl_history");

/** Every Registry made in the session, so that leaving can exit them. */
const registries = new Set<lib.Registry>();

/** `Registry`, but remembering each one made. Its instances are ordinary
 * Registry objects, so they print and `instanceof` as usual. */
const Registry = new Proxy(lib.Registry, {
  construct(target, args, newTarget) {
    const registry = Reflect.construct(target, args, newTarget) as lib.Registry;
    registries.add(registry);
    return registry;
  },
});

/** Everything available by name in the session. */
const sessionGlobals = {
  Registry,
  Factory: lib.Factory,
  Instance: lib.Instance,
};

/** How many earlier results the session keeps, as `_1` through `_N`. */
const RESULT_HISTORY = 3;

const transpiler = new Bun.Transpiler({
  loader: "ts",
  trimUnusedImports: false,
  // Otherwise an expression typed on its own, such as `[1, 2]`, is dropped as unused.
  deadCodeElimination: false,
});

console.log(`Tributaries control plane. Available: ${Object.keys(sessionGlobals).join(", ")}`);
console.log(`Example:
  const registry = new Registry("localhost:5700")
  await registry.start()
  registry.factories
_1, _2, and _3 are the last three results; \`await _1\` finishes a call you forgot to await.
`);

const server = repl.start({ prompt: "tributaries> " });
Object.assign(server.context, sessionGlobals);

/** Shift a result into `_1`, moving older ones along to `_2` and `_3`. */
function remember(result: unknown): void {
  const context = server.context as Record<string, unknown>;
  for (let n = RESULT_HISTORY; n > 1; n--) context[`_${n}`] = context[`_${n - 1}`];
  context._1 = result;
}

/** Print an error that no input is waiting for, then give the prompt back. */
function reportStray(kind: string, error: unknown): void {
  (server as { lastError?: unknown }).lastError = error;
  server.output.write(`\n${kind} ${inspect(error, { colors: server.useColors })}\n`);
  server.displayPrompt(true);
}
process.on("unhandledRejection", (reason) => reportStray("Uncaught (in promise)", reason));
process.on("uncaughtException", (error) => reportStray("Uncaught", error));

const evaluate = server.eval;
const evalTypeScript: repl.REPLEval = function (code, context, file, callback) {
  let js: string;
  try {
    js = transpiler.transformSync(code);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    // Input that stops mid-statement: ask for more lines.
    if (message.includes("end of file")) return callback(new repl.Recoverable(new SyntaxError(message)), undefined);
    return callback(new SyntaxError(message), undefined);
  }
  evaluate.call(this, js, context, file, (err, result) => {
    if (!err) remember(result);
    callback(err, result);
  });
};
// node:repl calls server.eval for each input, so replacing it is enough.
(server as { eval: repl.REPLEval }).eval = evalTypeScript;

server.on("exit", async () => {
  const running = [...registries].filter((r) => !r.exited);
  if (running.length > 0) {
    console.log(`Exiting ${running.length === 1 ? "the registry" : `${running.length} registries`} and their instances...`);
    const results = await Promise.allSettled(running.map((r) => r.exit()));
    for (const result of results) {
      if (result.status === "rejected") console.error(result.reason instanceof Error ? result.reason.message : result.reason);
    }
  }
  process.exit(0);
});

server.setupHistory(HISTORY_FILE, (err) => {
  if (err) console.error(`History unavailable: ${err.message}`);
});
