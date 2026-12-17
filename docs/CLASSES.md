# Classes and types

Everything here is exported from `lib/index.ts`. In the interactive session
(`bun run repl`), `Registry`, `Factory`, and `Instance` are already loaded.

You only construct a `Registry` yourself. You get `Factory` and `Instance`
objects from the registry, or `Instance` objects from a factory.

All methods that talk to a component return promises. Those calls give up after
10 seconds rather than hang.

## Errors

- **Mistakes caught before any call** throw a plain `Error` whose message says
  what's wrong, such as `random-walk#1 outputs single/2, but log/symmetric/1#3
  takes pair-symmetric/1`.
- **Errors reported by a component** are `ConnectError`s, a kind of `Error`
  whose message has the gRPC status in brackets followed by the component's own
  message, such as `[invalid_argument] count: -5 is less than the minimum of 0`.

## Registry

The control plane's registry. Component processes call it to register their
factories; you call it to find them.

### `new Registry(address, options?)`

`address` is where to listen: `"host:port"`, `":port"` (all interfaces),
`"[::1]:port"`, or a port number. Port 0 picks a free port. Use `":5700"` for
components on other devices, such as tributaries-app on an iPad; components on
this computer can still reach it as `localhost:5700`.

While running, the registry advertises itself on the local network by DNS-SD, as a
`_tributaries._tcp` service, so apps find it without an address typed in. `options`
says how:

| Option | Default | |
|---|---|---|
| `advertise` | `true` | `false` turns advertising off. |
| `name` | this computer's host name | The service name apps list. |
| `description` | none | Free text in the TXT record, such as `"Joyful Math, Northern Commons"`. |
| `txt` | none | More TXT key/value pairs. |

The TXT record always has `proto=tributaries.v1`. A registry listening only on
loopback, such as `"localhost:5700"`, never advertises, since nothing else could
reach it. On macOS it publishes with `dns-sd`, and on Linux with
`avahi-publish-service` (from avahi-utils); elsewhere, it warns and doesn't.

```ts
const registry = new Registry(":5700", { description: "Joyful Math, Northern Commons" })
```

### Properties

| Property | Type | |
|---|---|---|
| `address` | `string` | Where it's listening, with the real port once started. When not running, where `start()` will listen. |
| `isRunning` | `boolean` | True between `start()` and `pause()` or `exit()`. |
| `exited` | `boolean` | True once `exit()` has been called. |
| `advertisement` | `Advertisement \| undefined` | What it's advertising now: `name`, `port`, and `txt`. Undefined while not running or not advertising. |
| `factories` | `Factory[]` | Every registered factory, oldest first. Empty after `exit()`. |

Registrations survive `pause()` and `start()`, because the component processes
behind them keep running. When a factory registers again with the same name and
endpoint, for example after its process restarts, the new registration replaces
the old one.

Like an `Instance`, a registry can be started and paused any number of times,
and exits once, for good. After `exit()`, every other method throws.

### `await registry.start()`

Start listening for factories, and advertising on the network. Does nothing if
already running.

It listens on the same port every time. That includes a port picked for it when
it was made with port 0: after a `pause()`, `start()` asks for that same port
again, because components keep calling the address they registered with.

If the port is in use, it throws and stays paused, with its registrations, so
you can free the port and call `start()` again. The message says whether the
port was taken from the start or by another program while the registry was
paused.

### `await registry.pause()`

Stop advertising and listening, freeing the port, and close the connections to
components.
Registrations are kept, and `Factory` and `Instance` objects keep working; they
reconnect when used. `start()` picks up where it left off. Does nothing if not
running.

### `await registry.exit()`

Shut down for good. It:

1. stops advertising and listening;
2. exits every instance this registry made;
3. closes connections to components;
4. forgets every registration.

Lookups still waiting for a factory fail straight away. Instances made some
other way are left alone. Does nothing if the registry has already exited.

Instances whose factory has unregistered are already gone, so it doesn't try
them. If some instances couldn't be told to exit, for example because their
component process crashed, it throws once it's done, listing them. The registry has
exited either way.

### `await registry.getFactory(spec, timeoutSeconds = 0)`

Find a factory that can make another instance. `spec` is either:

- a name, such as `"random-walk"`: any registered factory with that name that
  hasn't reached its `maxInstances`, preferring the one with the fewest
  instances; or
- `"name@host:port"`: the factory with that name at that endpoint.

If there's no such factory yet, it waits up to `timeoutSeconds` for one, and
returns as soon as there is. It counts both a matching factory registering and an
instance of a full one exiting, since either gives it a factory with room. The
default, 0, doesn't wait.

Throws, once the time is up, if no registered factory matches, listing the names
that are registered, or if every match is already at its maximum. After a wait,
the message starts with how long it waited, such as `After 30 s: …`.

```ts
const walkF = await registry.getFactory("random-walk", 30)   // wait up to 30 s for it to register
```

### `await registry.getFactories(specs, timeoutSeconds = 0)`

`getFactory` for each spec in a list, returning the factories in the same order.
When a name appears more than once, each one counts as another instance to be
made, so they're spread over factories with room for all of them. With a timeout,
it waits until it can find factories for every spec.

```ts
const [a, b] = await registry.getFactories(["random-walk", "log/single/2@localhost:6001"])
```

### `await registry.createInstances(specs, timeoutSeconds = 0)`

Make one instance for each spec, returned in the same order. Specs are the same
as for `getFactory`. A name listed twice makes two instances:

```ts
const [walk, log, walk2] = await registry.createInstances(["random-walk", "log/single/2", "random-walk"], 30)
```

Prefer this to `getFactories` followed by `createInstance` on each factory. A
factory's free slot isn't held between finding the factory and making the
instance, so something else can take it in between. This method finds the
factories and makes the instances in one step. It also handles a component that
refuses because it's already full, for example with instances the registry
didn't make: it tries another factory with that name, or waits for room.

With a timeout, it waits until it can make them all, just as `getFactories`
does.

It's all or nothing. If any instance can't be made, it exits the ones it already
made, then throws.

### `await registry.createInstance(spec, timeoutSeconds = 0)`

`createInstances([spec], timeoutSeconds)` for a single instance.

## Factory

A registered factory. Get one from `registry.factories`, `getFactory`, or
`getFactories`.

### Properties

| Property | Type | |
|---|---|---|
| `name` | `string` | Such as `"random-walk"` or `"log/single/2"`. |
| `endpoint` | `string` | The component process, `"host:port"`. |
| `info` | `FactoryDescription` | What it makes: ports, limits, configuration schema. |
| `id` | `string` | The ID the registry assigned when it registered. |
| `registeredAt` | `Date` | When it registered. |
| `instances` | `Instance[]` | Instances made through this factory that haven't exited. |
| `hasCapacity` | `boolean` | False once it has `info.maxInstances` live instances. |

The instance count only includes instances made through this control plane.

### `await factory.createInstance()`

Make a new instance. It starts paused. Throws if the factory is no longer
registered or already has its maximum number of instances. Instances still being
made count toward that maximum, so parallel calls can't make too many. To have
the registry pick the factory, use `registry.createInstance()`.

## Instance

A component instance. Get one from `factory.createInstance()`.

### Properties

| Property | Type | |
|---|---|---|
| `id` | `string` | Such as `"random-walk#3"`; chosen by the component. |
| `factoryName` | `string` | The factory that made it. |
| `controlEndpoint` | `string` | Where it takes control calls. |
| `dataEndpoint` | `string \| undefined` | Where it serves its output; absent for sinks. |
| `upstreams` | `Instance[]` | What it reads from, as last set by `connect()`. |
| `exited` | `boolean` | True once `exit()` has succeeded, or its factory has unregistered. |

After `exit()`, every other method throws.

A factory unregisters only after exiting its instances, as on Ctrl-C, so when one
unregisters, the registry treats its instances as exited too, without calling
them. The same goes for a factory replaced by one that registered again at the
same endpoint, which means its process restarted. Their methods then throw,
saying the factory is no longer registered.

### `await instance.start()` and `await instance.pause()`

Begin or resume producing frames, or stop producing them while keeping internal
state. Starting a running instance or pausing a paused one does nothing.

### `await instance.configure(config)`

Replace the **whole** configuration with `config`, a plain object. Settings you
leave out return to their defaults, so to change one setting, start from the
current configuration:

```ts
await walk.configure({ ...(await walk.configuration()), count: 5 })
```

The component checks `config` against its factory's schema
(`factory.info.configurationSchema`). If it doesn't fit, the call throws and the
old configuration stays in effect. A running instance applies the new
configuration without stopping.

### `await instance.configuration()`

The configuration in effect, with defaults filled in.

### `await instance.reset()`

Clear internal state, such as a random walk's positions or an oscillator's
phases, without changing whether the instance is running.

### `await instance.status()`

What the instance reports about itself, as an `InstanceStatus`: its run state;
its upstreams, with whether each is connected and when its last frame arrived;
how many entries its last output frame had; and who is subscribed to its output.

```ts
await dist.status()
// { state: 'running',
//   upstreams: [ { instanceId: 'random-walk#1', dataEndpoint: '…', port: { … },
//                  connection: 'connected', lastFrameReceived: 2026-12-11T22:40:01.250Z } ],
//   entryCount: 6,
//   subscribers: [ { instanceId: 'log/symmetric/1#3', peer: 'ipv4:127.0.0.1:52344', subscribedAt: … } ] }
```

### `await instance.connect(upstreams)`

Read from `upstreams`, a single `Instance` or an array, replacing any earlier
upstreams. An empty array disconnects. Works while running.

Before calling the component, it checks that:

- each upstream's output type matches this instance's input type;
- the number of upstreams is within `info.upstreams` for this instance's factory
  (usually exactly one);
- no upstream has exited, lacks an output, or appears twice.

### `await instance.exit()`

Shut the instance down. Does nothing if it has already exited. Exiting frees its
slot under the factory's `maxInstances`.

## Types

### `FactoryDescription`

What a factory makes, with the protocol's defaults filled in.

| Field | Type | |
|---|---|---|
| `name` | `string` | |
| `description` | `string` | |
| `maxInstances` | `number?` | Absent when unlimited. |
| `input` | `PortSpec?` | Absent for sources. |
| `output` | `PortSpec?` | Absent for sinks. |
| `upstreams` | `Bounds` | How many upstreams an instance takes. |
| `configurationSchema` | `JsonSchema?` | The configuration's JSON Schema, if published. |

### `PortSpec`

One side of a component.

| Field | Type | |
|---|---|---|
| `keyKind` | `KeyKind` | How entries are keyed. |
| `dimension` | `number` | Values per entry, 1 through 16. |
| `entries` | `Bounds` | How many entries per frame it handles. |

### `KeyKind`

`"single"` (one ID per entry, such as a person), `"pair-symmetric"` (an
unordered pair of IDs, such as a distance), or `"pair-asymmetric"` (an ordered
pair, such as one person's influence on another).

### `Bounds`

`{ min: number, max?: number }`: a count range. `max` is absent when unbounded.

### `InstanceStatus`

What `instance.status()` returns.

| Field | Type | |
|---|---|---|
| `state` | `RunState` | |
| `upstreams` | `UpstreamStatus[]` | What the instance reads from, as it reports it. |
| `entryCount` | `number` | Entries in its last output frame; 0 for sinks. |
| `subscribers` | `Subscriber[]` | Who is reading its output right now, oldest first; empty for sinks. |

### `RunState`

`"paused"`, `"running"`, `"exiting"`, or `"unknown"` if the component didn't say.

### `UpstreamStatus`

| Field | Type | |
|---|---|---|
| `instanceId` | `string` | The upstream instance's ID. |
| `dataEndpoint` | `string` | Where its output is read from. |
| `port` | `PortSpec?` | Its output port; absent if the instance didn't report a readable one. |
| `connection` | `ConnectionState` | Whether the subscription to it is open. |
| `lastFrameReceived` | `Date?` | When its latest frame arrived; absent if none has. |

An upstream can be `"connected"` with no `lastFrameReceived`, for example when
it's paused and hasn't sent anything yet.

### `ConnectionState`

`"connected"` (subscribed, with the stream open), `"connecting"` (not subscribed:
trying, or waiting to retry after a failure), or `"unknown"` if the component
didn't say.

### `Subscriber`

One open stream of an instance's output.

| Field | Type | |
|---|---|---|
| `instanceId` | `string?` | The subscribing instance; absent if the subscriber didn't say, such as a debugging tool. |
| `peer` | `string` | Its network address as the instance sees it, such as `"ipv4:127.0.0.1:52344"`. |
| `subscribedAt` | `Date?` | When the stream opened. |

### `Configuration`

`{ [key: string]: unknown }`: an instance's configuration, a JSON object.

### `JsonSchema`

A JSON Schema document: an object, or `true` / `false`.
