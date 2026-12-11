# tributaries-ctrl

The control plane for Tributaries. It serves the registry that component factories
register with, and lets you create, configure, connect, and run instances of those
components. The protocol lives in `../tributaries-proto` and is installed from the
Buf Schema Registry as `@buf/nklein_tributaries-proto.bufbuild_es`. Read its
`README.md` for what the services do.

Use `bun`, not `npm` or `node`: `bun install`, `bun test`, `bun run typecheck`, and
`bun run repl` for the interactive session.

## Layout

```
lib/                  shared code for the CLI and the web server
  index.ts            the public API; cli/ and web/ import from here
  types.ts            plain types (FactoryDescription, PortSpec, ...)
  registry/           Registry: serves RegistryService, looks up factories
  factory/            Factory: makes instances
  instance/           Instance: controls one running component
  rpc/                everything gRPC: server, clients, protobuf <-> plain conversion
cli/                  the interactive TypeScript session
  repl.ts             starts it; `sessionGlobals` lists what's available by name
  util/               helpers that make lib/ and JS pleasant to use interactively
web/                  (later) the web server
test/                 all tests, mirroring the tree above
  lib/registry/       tests for lib/registry/, and so on
  support/            test-only helpers, such as a fake factory process
  import-boundaries.test.ts
```

Keep tests out of `lib/`, `cli/`, and `web/`. A test for `lib/x/y.ts` goes in
`test/lib/x/y.test.ts`.

## Rules

### cli/ and web/ never see gRPC or protobuf

Code in `cli/` and `web/` imports only from:

- `lib/`, through `lib/index.ts`,
- its own directory, and
- npm packages other than `@buf/*`, `@bufbuild/*`, and `@connectrpc/*`.

`test/import-boundaries.test.ts` checks this.

### lib/'s public API is plain TypeScript

Everything exported from `lib/index.ts` takes and returns plain values: objects,
string unions instead of protobuf enums, parsed JSON instead of JSON strings,
`undefined` instead of protobuf "unset". Callers never make transports, clients, or
request messages. Converting to and from protobuf happens in `lib/rpc/`.

Protocol defaults are applied when converting, so callers don't need to know them:
for example, a missing `upstreams` becomes `{ min: 1, max: 1 }` when there is an
input.

If keeping a type plain would mean translating in both directions, or writing a
lot of translation code, stop and ask Patrick before going on.

### Built for interactive use

- Put the data callers want to read in public `readonly` fields. The REPL prints
  own fields but not getters, so keep internal state in `#private` fields.
- `start()`/`stop()` and the like do nothing when the object is already in that
  state, rather than throwing.
- Error messages say what to do or what exists, such as listing the registered
  factory names when a lookup fails.
- When you add something to `lib/index.ts` that's meant for interactive use, add it
  to `sessionGlobals` in `cli/repl.ts` too.
- `cli/repl.ts` runs node:repl and strips TypeScript from each input with
  `Bun.Transpiler`, because `bun repl` can't preload modules. Test REPL changes
  in a real terminal: with piped input, `await` doesn't hold back the next line.
- Calls to factories and instances time out (`CALL_TIMEOUT_MS` in `lib/rpc/connection-cache.ts`)
  rather than hanging the session.

### Factory lookup

`Registry.getFactories(specs)` takes names or `"name@host:port"`. A bare name
returns any registered factory with that name that still has room under its
`maxInstances`, preferring the least loaded one. It's an error only when no
factory matches or every match is full. The registry counts only the instances
it created and that haven't exited.
