# tributaries-ctrl

The control plane for [Tributaries](https://github.com/nklein/tributaries-proto):
small, independent programs that pass streams of numbers to one another over
gRPC.

Component processes register their factories with this control plane. From here
you can find those factories, create instances, configure them, connect each one
to its upstreams, and start and stop them. For now you do that from an
interactive TypeScript session; a web interface will use the same library later.

```ts
const registry = new Registry("localhost:5700")
await registry.start()
const [walk, log] = await registry.createInstances(["random-walk", "log/single/2"], 30)
await log.connect(walk)
await Promise.all([ log.start(), walk.start() ])
```

The library hides gRPC entirely: you work with plain objects, never protobuf
messages or transports.

## Documentation

- [docs/CLASSES.md](docs/CLASSES.md): the public classes and types in `lib/`.
- [docs/REPL-EXAMPLES.md](docs/REPL-EXAMPLES.md): a walk-through in the
  interactive session, using the components from
  [tributaries-base-components](https://github.com/nklein/tributaries-base-components).
- [examples/](examples/README.md): complete demos, one per file, to paste into a
  fresh session.

## Running

Requires [Bun](https://bun.sh/).

```sh
bun install
bun run repl          # interactive session with Registry, Factory, and Instance loaded
bun test              # all tests; or test:code, test:unit, test:e2e
bun run typecheck
```

`CLAUDE.md` describes the code layout and the rules the code follows.

## License

Public domain; see [UNLICENSE.txt](UNLICENSE.txt).
