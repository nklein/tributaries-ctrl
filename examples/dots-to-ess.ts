//
// Evolutionarily stable strategies: each dot in the dots window is a species,
// with traits that depend on where the dot is. The ess window shows its
// creatures, and the graphs show each species' population.
//
// This example is suitable for copy-pasting into
// the REPL.
//

const registry = new Registry("localhost:5700")
await registry.start()

// may prefer "random-walk" to "dots" in the following list
const types = ["dots", "proximity-weights/6", "ess", "timeseries/single/1", "pie/single/1"]
const everyone = await registry.createInstances(types, 90)
const [ src, traits, ess, graph, pie ] = everyone

await traits.connect(src)
await ess.connect(traits)
await graph.connect(ess)
await pie.connect(ess)

// The six trait points are hidden: proximity-weights scatters them over the
// window unless given `points`. Smaller tau lets a dot get closer to one trait.
await traits.configure({
  tau: 0.02,
  points: [
    [ 0.0, 0.0 ],
    [ 0.5, 0.0 ],
    [ 0.0, 0.5 ],
    [ 0.5, 1.0 ],
    [ 1.0, 0.5 ],
    [ 0.0, 1.0 ]
  ]
})
await ess.configure({time_scale: 0.5, founders: 50})
await graph.configure({window_s: 120, y_min: 0})

await Promise.all(everyone.map(x => x.configuration()))
await Promise.all(everyone.map(x => x.start()))
