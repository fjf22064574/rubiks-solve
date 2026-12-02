# Rubik's Cube solver — make.fun bounty entry

A 3×3×3 Rubik's Cube solver written for make.fun's
["Build the best Rubik's Cube solver, 29 November 2026"](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
bounty ($175 in USDC).

## Method

Herbert Kociemba's two-phase algorithm, implemented from scratch in a
single dependency-free TypeScript file (`main.ts`, Node 22):

- Cubie model with twist / flip / slice coordinates for phase 1 and
  corner-permutation / U-D edge-permutation / slice-permutation coordinates
  for phase 2; all move and pruning tables are built at startup by
  breadth-first search.
- Phase 1 by iterative deepening over its depth; for every phase-1 solution,
  phase 2 by iterative deepening over its depth, accepting only totals
  strictly shorter than the best so far.
- The search is limited by node counts, never by the wall clock, so two
  runs on the same input write identical bytes (deterministic, as the
  bounty requires).

## Run

```sh
node main.ts
```

It reads `$MAKEFUN_INPUT_DIR/iNNN/cube.txt` (default `/input`) and writes
`$MAKEFUN_OUTPUT_DIR/iNNN/solution.txt` (default `/output`) — one
whitespace-separated move string per cube, half-turn metric.

## Local result (practice set, 10 cubes)

Score **653,831** / 1,000,000 (house baseline two-phase 1.0.0: 564,967),
solutions of 16–20 moves, in about 7 seconds — inside the 60-second
budget for the whole set.

## License

MIT.
