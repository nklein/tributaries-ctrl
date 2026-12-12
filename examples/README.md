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
