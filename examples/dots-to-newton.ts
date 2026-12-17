//
// This example is suitable for copy-pasting into
// the REPL.
//

const registry = new Registry("localhost:5700")
await registry.start()

const types = ["dots", "one-euro/single/2", "box-remap/single/2", "newton-fractal", "plot" ]
const everyone = await registry.createInstances(types, 45)
const [ src, one_euro, box_remap, newton, plot ] = everyone

await box_remap.configure({ "to": { "min": [ -1, -1 ] } })

await Promise.all([
  one_euro.connect(src),
  box_remap.connect(one_euro),
  newton.connect(box_remap),
  plot.connect(one_euro),
])

await Promise.all(everyone.map(x => x.configuration()))
await Promise.all(everyone.map(x => x.start()))
