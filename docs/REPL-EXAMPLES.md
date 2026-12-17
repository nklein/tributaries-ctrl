# REPL examples

These use the components from
[tributaries-base-components](https://github.com/nklein/tributaries-base-components):
a random-walk source, a few adapters, a Kuramoto model, and a logging sink, plus
`dots` and `plot`, which have windows. The metronome, a sink you can see and hear, is in
[tributaries-metronome-av](https://github.com/nklein/tributaries-metronome-av). See
[CLASSES.md](CLASSES.md) for everything used here.

## Setup

You need two terminals. Start order doesn't matter, because the components keep
retrying until the registry answers.

**Terminal 1: the control plane.**

```sh
cd tributaries-ctrl
bun run repl
```

```ts
const registry = new Registry(":5700")
await registry.start()
```

**Terminal 2: the components.**

```sh
cd tributaries-base-components
uv run tributaries-base --registry localhost:5700
```

Back in the REPL, the factories should have registered:

```ts
registry
// Registry { address: '[::]:5700', isRunning: true, advertisedAs: 'your-computer', factories: [ 'random-walk@localhost:…', … ] }
registry.factories.map(f => f.name)
```

## Looking at a factory

```ts
const rw = await registry.getFactory("random-walk")
rw.info                       // ports, limits, configuration schema
rw.info.output                // { keyKind: 'single', dimension: 2, entries: { min: 0 } }
rw.info.configurationSchema   // the settings it accepts, with defaults and descriptions
```

## A pipeline: walkers, their distances, and a log

```ts
const [walk, dist, log] = await registry.createInstances(["random-walk", "distances/single/2", "log/symmetric/1"], 30)

await walk.configure({ count: 3 })
await dist.connect(walk)
await log.connect(dist)
await Promise.all([log, dist, walk].map((i) => i.start()))
```

The `30` lets `createInstances` wait up to 30 seconds for the factories to
register, in case terminal 2 isn't running yet.

The log appears in **terminal 2**, about once a second, one entry per pair of
walkers. That includes each walker paired with itself at distance 0, so that a
single walker still shows up rather than looking like nobody is there:

```
seq=31 6 entries: w1~w1=(0) w1~w2=(0.1306) w1~w3=(0.8047) w2~w2=(0) w2~w3=(0.8938) w3~w3=(0)
```

To see it more often, or to tell several logs apart:

```ts
await log.configure({ interval_s: 0.25, label: "pairs" })
```

## Things to try

**Change the configuration while running.** Pairs appear and disappear in the log:

```ts
await walk.configure({ count: 5 })
await walk.configure({ count: 2 })
```

**Remember that `configure` replaces everything.** Settings you leave out go back
to their defaults. To change one setting and keep the rest:

```ts
await walk.configure({ count: 4, churn: 0.05 })   // churn: walkers now and then replaced by new IDs
await walk.configure({ ...(await walk.configuration()), count: 6 })   // keeps churn
await walk.configuration()
```

**See a rejected configuration.** The component's message says why, and the old
configuration stays in effect:

```ts
await walk.configure({ count: -5 })
// Uncaught ConnectError: [invalid_argument] count: -5 is less than the minimum of 0
```

**Pause and resume.** The log goes quiet while the walk is paused:

```ts
await walk.pause()
await walk.start()
```

**Ask an instance how it's doing.** For the distances adapter, `entryCount` is
the number of pairs in its last frame, self-pairs included: 10 for 4 walkers, 21
for 6. Each upstream shows whether it's connected and when its last frame came,
and `subscribers` lists who is reading this instance's output:

```ts
await dist.status()
// {
//   state: 'running',
//   upstreams: [ { instanceId: 'random-walk#1', dataEndpoint: '…', port: { … },
//                  connection: 'connected', lastFrameReceived: 2026-12-11T22:40:01.250Z } ],
//   entryCount: 21,
//   subscribers: [ { instanceId: 'log/symmetric/1#3', peer: 'ipv4:127.0.0.1:52344', subscribedAt: … } ]
// }
```

Pause the walk, and `lastFrameReceived` stops changing. Exit it, and its
`connection` becomes `'connecting'`, because distances keeps trying to resubscribe.

**Start the walk over.** `reset` gives new walkers, without pausing:

```ts
await walk.reset()
```

**Try a connection that doesn't fit.** It's refused before anything is sent:

```ts
await log.connect(walk)
// Uncaught: Error: random-walk#1 outputs single/2, but log/symmetric/1#3 takes pair-symmetric/1
```

**Rewire while running.** Add a clipping step between the walk and the distances:

```ts
const clip = await registry.createInstance("rect-clip")
await clip.configure({ x_min: 0, x_max: 0.5, y_min: 0, y_max: 1 })   // the left half only
await clip.connect(walk)
await clip.start()
await dist.connect(clip)     // now only walkers in the left half are paired
dist.upstreams               // [ clip ]
```

**Log positions directly.** One factory exists per port type:

```ts
const posLog = await registry.createInstance("log/single/2")
await posLog.configure({ label: "positions" })
await posLog.connect(walk)
await posLog.start()
```

**Turn distances into weights.** `inverse-square` replaces each distance `d` with
`alpha / (epsilon² + d²)`, the sort of coupling strength a model might use, where
near neighbors count for much more than far ones. Give it its own log:

```ts
const [weights, weightLog] = await registry.createInstances(["inverse-square/symmetric/1", "log/symmetric/1"])
await weightLog.configure({ label: "weights" })
await weights.connect(dist)
await weightLog.connect(weights)
await Promise.all([weights, weightLog].map((i) => i.start()))
await weights.configuration()   // { alpha: 1, epsilon: 0.01, square: true }
```

```
weights seq=31 6 entries: w1~w1=(1e+04) w1~w2=(3.376) w1~w3=(2.177) w2~w2=(1e+04) w2~w3=(23.84) w3~w3=(1e+04)
```

Each walker paired with itself is at distance 0, so it gets the largest possible
weight, `alpha / epsilon²`. A larger `epsilon` softens the weights, because
distances smaller than `epsilon` stop counting for more:

```ts
await weights.configure({ alpha: 0.01, epsilon: 0.05 })
// weights seq=62 6 entries: w1~w1=(4) w1~w2=(0.02867) w1~w3=(0.0212) w2~w2=(4) w2~w3=(0.2321) w3~w3=(4)
```

If the input is already squared, as from `distances` with `squared: true`, add
`square: false`, and `d` is used as it is. For `asymmetric/1` input, use
`inverse-square/asymmetric/1`.

**Let the walkers fall into step.** `kuramoto` gives each walker an oscillator,
running at a slightly different frequency for each one. The weights pull them
toward each other's phase, and the nearer two walkers are, the harder they pull.
Its output is `(θ, dθ/dt)` for each walker: θ is how far it has come in radians,
and it keeps growing instead of wrapping at 2π. Connect it to the weights, and
log what it says:

```ts
const [kura, phaseLog] = await registry.createInstances(["kuramoto/symmetric/1", "log/single/2"])
await phaseLog.configure({ label: "phases" })
await kura.connect(weights)
await phaseLog.connect(kura)
await Promise.all([kura, phaseLog].map((i) => i.start()))
await kura.configuration()
// { coupling: 0.1, normalize: true, frequency_hz: 1, frequency_spread_hz: 0.1, rate_hz: 60, seed: null }
```

At first each oscillator runs at its own rate, a little either side of 2π
radians a second (`frequency_hz: 1`). Over the next few seconds the rates draw
together:

```
phases seq=1 3 entries: w1=(1.227, 5.989) w2=(5.75, 6.757) w3=(5.564, 6.899)
phases seq=122 3 entries: w1=(13.26, 6.467) w2=(19.37, 6.709) w3=(19.54, 6.47)
phases seq=243 3 entries: w1=(26.34, 6.503) w2=(32.82, 6.641) w3=(32.62, 6.502)
```

Pull harder, and they lock to one rate:

```ts
await kura.configure({ coupling: 2 })
// phases seq=790 3 entries: w1=(86.07, 6.549) w2=(92.44, 6.549) w3=(92.38, 6.549)
```

w1 looks far behind, but it's 6.37 behind w2, which is one whole cycle (2π ≈ 6.28)
plus 0.09. Take θ modulo 2π, and the three are within a tenth of a radian of
each other. Walkers that are far apart pull weakly, so they may never quite lock.

Some things to try:

- `coupling: 0` lets each oscillator run free at its own frequency.
- `frequency_spread_hz: 0` gives every oscillator the same frequency, so even a
  weak pull brings them into step.
- With `seed` set, a walker gets the same frequency and starting phase every time
  it appears. The seed takes effect at the next `kura.reset()`.
- Pause the walk. The weights stop changing, and the oscillators keep running on
  the last weights they got.

For `asymmetric/1` weights, use `kuramoto/asymmetric/1`. There, `(a, b)` is how
strongly a pulls b.

## Seeing and hearing it: the metronome

`metronome` draws an arm for each walker, at an angle that follows its θ, and
clicks each time the arm passes upright. Walkers in step click together. It
runs in a third terminal, and needs macOS:

```sh
cd tributaries-metronome-av
swift run metronome-av --registry localhost:5700
```

The first build takes a few minutes. Then connect it to the Kuramoto model from
above:

```ts
const metro = await registry.createInstance("metronome", 30)
await metro.connect(kura)
await metro.start()
```

A window opens, titled with the instance's ID, with an arm for each walker.
Arms fade in as walkers appear and out as they go. (If you rewired the distances
to the clip earlier, `await dist.connect(walk)` brings everyone back.)

Eight walkers, now and then replaced by new ones, make a good crowd:

```ts
await walk.configure({ count: 8, churn: 0.001 })
```

The coupling decides what you hear. At 1, they lock almost at once into one beat.
At 0.5 or 0.7, the walkers near each other fall into step and those far apart
don't, so you can hear which ones are close together:

```ts
await kura.configure({ coupling: 0.5 })
await kura.configure({ coupling: 0.7 })
await kura.configure({ coupling: 1 })
```

Pausing the metronome holds the arms still and silences them. Pausing the
Kuramoto model stops new phases arriving, and after half a second the arms stop
too:

```ts
await metro.pause()
await metro.start()
```

To change how it sounds:

```ts
await metro.configure({ volume: 0.3, ticks_per_cycle: 1 })   // one click per cycle, quieter
await metro.configure({ pitch_hz: 330, click_ms: 80 })        // lower and longer
await metro.configuration()
// { amplitude_deg: 30, click_ms: 80, pitch_hz: 330, ticks_per_cycle: 2, volume: 0.5 }
```

Each walker always gets the same note, so a walker that comes back sounds the
same. `metro.exit()` closes the window, and so does `registry.exit()`.

## Watching and drawing: plot and dots

`plot` draws positions as dots in a window, and `dots` is a window you draw dots in,
which then stands in for the walkers. They run in a process of their own, so start
it in another terminal:

```sh
cd tributaries-base-components
uv run tributaries-gui --registry localhost:5700
```

**Watch the walkers.** Each instance opens its own window, titled with its ID:

```ts
const plot = await registry.createInstance("plot", 30)
await plot.configure({ trail_s: 3 })   // 3 seconds of each walker's path behind it
await plot.connect(walk)
await plot.start()
```

Both windows use the unit square, the same as the walkers. The origin is at the top
left, with y going down, and the window's longer side spans 0 to 1. Resizing never
changes a dot's coordinates, only where it's drawn. Make the window narrower than
it is tall, and walkers on the right go off the edge.

The other settings are `radius_px` and `labels`. While the plot is paused, it holds
still.

**Draw your own.** In a `dots` window, click to add a dot, drag one to move it, and
right-click or Control-click one to delete it. Dots are named `d1`, `d2`, and so
on, and a name is never reused:

```ts
const dots = await registry.createInstance("dots")
await dots.start()
await plot.connect(dots)   // the plot follows your dots instead
```

**Let your dots drive everything.** Connect the distances to the dots instead of
the walk. The weights, the Kuramoto model, and the metronome then follow your dots:
drag two together, and hear them fall into step.

```ts
await dist.connect(dots)
await dist.connect(walk)   // back to the walkers
```

`dots.reset()` deletes every dot. Pausing `dots` stops its frames: the plot holds
still, but the Kuramoto model runs on with the last weights it got, so the
metronome keeps going.

## Several component processes

Start a second copy of the components in another terminal. It registers the same
factory names at a different endpoint:

```sh
uv run tributaries-base --registry localhost:5700 --only random-walk
```

```ts
registry.factories.filter(f => f.name === "random-walk").map(f => f.endpoint)
await registry.getFactory("random-walk")                    // whichever has room
await registry.getFactory("random-walk@localhost:51234")    // a specific one
```

## Cleaning up

```ts
await registry.exit()
```

That exits every instance the registry made, then shuts the registry down. To
keep the registry and remove only some instances, exit them yourself:

```ts
await Promise.all([posLog, clip].map((i) => i.exit()))
```

`registry.pause()` stops the registry listening without exiting anything, and
`registry.start()` resumes it.

Leaving the session, with `.exit`, Ctrl-D, or Ctrl-C twice, exits every registry
you made in it, and their instances with them.

Ctrl-C in any component's terminal unregisters its factories and exits its
instances, closing their windows.
The registry then counts those instances as exited too, so `registry.exit()`
doesn't try them, and calling one says its factory is no longer registered.

## Earlier results and forgotten awaits

`_1`, `_2`, and `_3` hold the values of the last three things you entered,
newest first, like `*`, `**`, and `***` in Common Lisp. A value of `undefined`
counts too, such as the value of `const x = …`, but a line that throws doesn't.
Node's own `_` is the same as `_1`.

If you forget an `await`, the REPL prints `Promise { <pending> }`, and the
promise is in `_1`:

```ts
walk.configuration()
// Promise { <pending> }
await _1
// { count: 3, churn: 0, step: 0.01, rate_hz: 30, seed: null }
```

If that call fails, the error is printed as `Uncaught (in promise) …` when it
happens, and the session carries on. `_error` holds the most recent error.

## Troubleshooting

- **The factory list stays empty.** Check that the components use the registry's
  port. If `localhost` doesn't work, try `127.0.0.1:5700`.
- **tributaries-app doesn't find the registry.** The registry must listen on every
  interface, as `":5700"` does, not `"localhost:5700"`, and the app's device must be
  on the same network. `registry.advertisement` shows what it's advertising.
- **`No factory "x" is registered`.** The error lists the names that are. Factories
  that work on any port type have the type in their name, such as `log/single/2`.
- **A call hangs, then fails after 10 seconds.** The component process probably
  stopped. Its factories stay listed until it unregisters, which happens on Ctrl-C
  but not if it crashes.
