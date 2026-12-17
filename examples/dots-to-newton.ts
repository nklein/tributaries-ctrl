//
// This example is suitable for copy-pasting into
// the REPL.
//

const registry = new Registry(":5700")
await registry.start()

const types = ["dots", "random-walk", "one-euro/single/2", "box-remap/single/2", "newton-fractal", "plot" ]
const everyone = await registry.createInstances(types, 45)
const [ dots, random_walk, one_euro, box_remap, newton, plot ] = everyone

await box_remap.configure({ "to": { "min": [ -1, -1 ] } })
await random_walk.configure({ count: 8, step: 0.005 })
await plot.configure({ trail_s: 3 })

await Promise.all([
  one_euro.connect(dots),
  box_remap.connect(one_euro),
  newton.connect(box_remap),
  plot.connect(one_euro),
])

await Promise.all(everyone.map(x => x.configuration()))
await Promise.all(everyone.map(x => x.start()))
