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
  registry/           Registry: serves RegistryService, looks up factories,
                      and advertises itself by DNS-SD (advertise.ts)
  factory/            Factory: makes instances
  instance/           Instance: controls one running component
  rpc/                everything gRPC: server, clients, protobuf <-> plain conversion
cli/                  the interactive TypeScript session
  repl.ts             starts it; `sessionGlobals` lists what's available by name
  util/               helpers that make lib/ and JS pleasant to use interactively
web/                  (later) the web server
test/
  code/               checks on the source itself, such as import boundaries
  unit/               no network and no particular files on disk
    lib/registry/     tests for lib/registry/, and so on, mirroring the tree above
  e2e/                everything else, such as real gRPC over loopback
    lib/registry/     the registry's own gRPC server
  support/            test helpers shared by all three: in-memory fake factories
```

Use `bun test`, or one kind at a time: `bun run test:code`, `bun run test:unit`,
`bun run test:e2e`.

## Tests

Keep tests out of `lib/`, `cli/`, and `web/`. Put each test in the kind it is:

- **`test/code/`**: checks on the source, such as `import-boundaries.test.ts`.
- **`test/unit/`**: tests that use no network and need no particular files on disk.
  A unit test for `lib/x/y.ts` goes in `test/unit/lib/x/y.test.ts`. For
  anything about factories and instances, use `test/support/fake-factory.ts`:
  `FakeHost` serves FactoryService and InstanceService as connect-es routes, and
  `inMemoryRegistry()` builds a `Registry` that reaches them through
  `createRouterTransport` and is never started.
- **`test/e2e/`**: everything else, mirroring the source tree the same way. For
  now, that's the registry's own server over real loopback gRPC, which other
  languages' factories call.

In e2e tests, don't use `expect(promise).rejects` on an RPC; await it with
`.catch()` (as `codeOf` in `test/e2e/lib/registry/registry.test.ts` does). With
Bun 1.4.4 and connect-es 2.4, `.rejects` on an RPC sent over an HTTP/2 connection
that an earlier call already used hangs or fails with "Premature close". The cause
is not known: `.rejects` works with bare `node:http2`, on a fresh connection, in
memory, and for promises that reject locally.

## Rules

### cli/ and web/ never see gRPC or protobuf

Code in `cli/` and `web/` imports only from:

- `lib/`, through `lib/index.ts`,
- its own directory, and
- npm packages other than `@buf/*`, `@bufbuild/*`, and `@connectrpc/*`.

`test/code/import-boundaries.test.ts` checks this.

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

So far that has been avoided. `Connect` needs each upstream's output port as a
protobuf `Port`; rather than converting `PortSpec` back, the registry keeps the
factory's original `output` message (`FactoryRegistration.outputPort`), and
`Instance.connect` sends it back unchanged.

### Built for interactive use

- Put the data callers want to read in public `readonly` fields. The REPL prints
  own fields but not getters, so keep internal state in `#private` fields.
- `start()`/`pause()` and the like do nothing when the object is already in that
  state, rather than throwing. `Registry` and `Instance` both use `start()`,
  `pause()`, and `exit()`: pausing can be undone, exiting can't, and after
  `exit()` every other method throws.
- Error messages say what to do or what exists, such as listing the registered
  factory names when a lookup fails.
- When you add something to `lib/index.ts` that's meant for interactive use, add it
  to `sessionGlobals` in `cli/repl.ts` too.
- `cli/repl.ts` runs node:repl and strips TypeScript from each input with
  `Bun.Transpiler`, because `bun repl` can't preload modules. Test REPL changes
  in a real terminal: with piped input, `await` doesn't hold back the next line.
- Calls to factories and instances time out (`CALL_TIMEOUT_MS` in `lib/rpc/connection-cache.ts`)
  rather than hanging the session.

### Advertising

While running, a `Registry` publishes a `_tributaries._tcp` DNS-SD service, so that
tributaries-app finds it with no address typed in. Its TXT record always has
`proto=tributaries.v1`. It runs the OS's publisher as a child process for as long
as the advertisement is up: `dns-sd -R` on macOS, `avahi-publish-service` on Linux.
The pure-JavaScript bonjour-service package doesn't work under Bun 1.4.4: every
multicast send fails with `EHOSTUNREACH`. A registry listening only on loopback
doesn't advertise, since nothing else could reach it, and says so once on the
console (through `Advertiser.skipped`), suggesting `":5700"`. Tests listen on
127.0.0.1 with `{ advertise: false }`, which skips it silently. Tests that need it pass a `FakeAdvertiser`
(`test/support/fake-advertiser.ts`) as `internals.advertiser`.

### Factory lookup

`Registry.getFactories(specs)` takes names or `"name@host:port"`. A bare name
returns any registered factory with that name that still has room under its
`maxInstances`, preferring the least loaded one. It's an error only when no
factory matches or every match is full. The registry counts only the instances
it created and that haven't exited.

When a factory unregisters, or registers again at the same endpoint, its
instances are gone too: a factory unregisters only after exiting them, and one
that registers again has restarted. The registry drops that `Factory`, which marks
its instances exited without calling them (`Instance.markGone`), so their methods
say why and `registry.exit()` doesn't try them.

Given a timeout in seconds (default 0), `getFactory` and `getFactories` wait until
every spec can be met, waking whenever registrations change or one of the
registry's instances exits.

`Registry.createInstances(specs, timeout)` finds factories and makes instances in
one step, so that no free slot is lost between the two:

- `Factory` counts creations still in flight against `maxInstances`.
- A component's `RESOURCE_EXHAUSTED` means it's full, perhaps with instances made
  elsewhere. That factory is skipped until a registration changes or an instance
  exits.
- It's all or nothing: on failure, it exits the instances it made.

