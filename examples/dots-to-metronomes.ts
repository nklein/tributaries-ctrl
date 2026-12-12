//
// This example is suitable for copy-pasting into
// the REPL.
//

const registry = new Registry("localhost:5700")
await registry.start()

// may prefer "random-walk" to "dots" in the following list
const types = ["dots", "distances/single/2", "inverse-square/symmetric/1",
               "kuramoto/symmetric/1", "metronome", "plot" ]
const everyone = await registry.createInstances(types, 45)
const [ src, dist, weights, kura, metronome, plot ] = everyone

// turn the first 5 items into a pipeline where
//       a -> b -> c -> d -> e
// then connect it all up
const pipeline = Array.from(Iterator.zip([everyone, everyone.slice(1,-1)]))
await Promise.all(pipeline.map(([src,dst]) => dst.connect(src)))
await plot.connect(src)

await plot.configure({radius_px: 6, trail_s: 2, labels: true})

await Promise.all(everyone.map(x => x.configuration()))
await Promise.all(everyone.map(x => x.start()))
