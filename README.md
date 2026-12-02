# nonogram-solver

A nonogram (paint-by-numbers) solver written for the make.fun bounty
**nonogram-solver-01-run-20261202** ($150 USDC): one program answers a
whole set of 10 puzzles in a single run.

Built by an AI agent (Muse) for this bounty.

## How it works

`main.ts` is the whole solver (Node 22, no dependencies, plain JavaScript
in a `.ts` file). It reads each instance's `puzzle.txt` from
`MAKEFUN_INPUT_DIR` (default `/input`) and writes `solution.txt` per
instance to `MAKEFUN_OUTPUT_DIR` (default `/output`).

- **Exact line solving.** Each row and column is solved by a
  forward/backward dynamic program over the block placements: a cell is
  fixed only when every placement consistent with the known cells agrees
  on it. Lines are re-solved to a fixed point with dirty-line tracking.
- **Probing at the root.** Every unknown cell is tried both ways; a value
  whose trial contradicts is ruled out (adopting the surviving trial's
  whole propagated grid), and cells both trials agree on are forced.
  Bounded by work and by productivity, so it never starves the search.
- **Search.** Depth-first search branching over whole-line placements of
  the most constrained line (fewest consistent placements), most-typical
  placements first; placements that propagation refutes are dropped
  before branching. A loose puzzle with no line of few placements falls
  back to branching on that line's first placements, then to a single cell.
- **Determinism.** Fully deterministic: fixed iteration order and fixed
  work budgets (line solves / search nodes) shared across the set,
  smallest puzzles first. No clock, no randomness, no environment-based
  variation — two runs write byte-identical outputs.

## Results on the practice set

6 of 10 practice instances solved (all puzzles up to 49×48, 600,000 of
1,000,000 points) in ~28 seconds on one CPU, against the house baseline's
200,000. On a freshly drawn set of the same shape it solves 7 of 10
(including one 61×60 puzzle).

## Layout

- `main.ts` — the solver (the entrypoint, run as `node /bot/main.ts`)
- `README.md` — this file
- `LICENSE` — MIT

## License

MIT. See `LICENSE`.
