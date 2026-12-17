# Examples

Each file here sets up one demo from start to finish. Paste it into a fresh
`bun run repl`, with the components it uses already running.

## dots-to-metronomes.ts

Coupled metronomes, coupled more strongly the closer their dots are in the **dots**
window.

```mermaid
flowchart LR
  dots --> |"(x, y)"| distances
  distances --> |"d"| inv["inverse-square"]
  inv --> |"α/(d²+ε²)"| kuramoto
  kuramoto --> |"(θ, dθ/dt)"| metronome
  dots --> |"(x, y)"| plot
```

## dots-to-ess.ts

Evolutionarily stable strategies. Each dot in the **dots** window is a species, and
where it stands sets the species' six traits, by how near it is to six hidden points.
The **ess** window shows each species' creatures in the dot's color, and the
**timeseries** and **pie** windows show their populations. Some places hold steady,
some only work together with other dots, and some die out. A species that dies out
stays dead: delete its dot and add a new one to try again.

```mermaid
flowchart LR
  dots --> |"(x, y)"| prox["proximity-weights/6"]
  prox --> |"6 trait weights"| ess
  ess --> |"population"| ts["timeseries"]
  ess --> |"population"| pie
```

`ess` comes from [tributaries-ess](https://github.com/nklein/tributaries-ess).

## dots-to-newton.ts

A live Newton fractal. Each dot in the **dots** window is a root of the polynomial,
and each root's basin is in its dot's color. Dragging a dot morphs the picture.
**one-euro** smooths the dots' motion, and **box-remap** maps the dots' unit square
onto the [−1, 1]² that **newton-fractal** expects. The **plot** window shows the
smoothed positions.

```mermaid
flowchart LR
  dots --> |"(x, y)"| euro["one-euro"]
  euro --> |"smoothed (x, y)"| remap["box-remap"]
  remap --> |"(x, y) in [−1, 1]²"| newton["newton-fractal"]
  euro --> |"smoothed (x, y)"| plot
```

`newton-fractal` comes from [tributaries-newton](https://github.com/nklein/tributaries-newton).
