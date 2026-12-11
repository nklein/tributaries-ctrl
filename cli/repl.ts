// An interactive TypeScript session with the control-plane library loaded.
// Run with `bun run repl`.
//
// `bun repl` understands TypeScript but can't preload modules, and node:repl
// can preload but only understands JavaScript. So this starts node:repl and
// strips TypeScript from each input before the REPL's own evaluator runs it,
// which keeps top-level await and multi-line input working.
import * as repl from "node:repl";
import { join } from "node:path";
import * as lib from "../lib/index.ts";

const HISTORY_FILE = join(import.meta.dir, "..", ".repl_history");

/** Everything available by name in the session. */
const sessionGlobals = {
  Registry: lib.Registry,
  Factory: lib.Factory,
  Instance: lib.Instance,
};

const transpiler = new Bun.Transpiler({ loader: "ts", trimUnusedImports: false });

console.log(`Tributaries control plane. Available: ${Object.keys(sessionGlobals).join(", ")}`);
console.log(`Example:
  const registry = new Registry("localhost:5700")
  await registry.start()
  registry.factories
`);

const server = repl.start({ prompt: "tributaries> " });
Object.assign(server.context, sessionGlobals);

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
  evaluate.call(this, js, context, file, callback);
};
// node:repl calls server.eval for each input, so replacing it is enough.
(server as { eval: repl.REPLEval }).eval = evalTypeScript;

server.setupHistory(HISTORY_FILE, (err) => {
  if (err) console.error(`History unavailable: ${err.message}`);
});
