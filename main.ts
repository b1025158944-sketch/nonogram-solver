// Nonogram solver for the make.fun bounty "nonogram-solver-01-run-20261202".
// Written from scratch for this entry: exact DP line solving to a fixed point,
// bounded probing at the root, then depth-first search branching over
// whole-line placements of the most constrained line, with trial-probing of
// the branch line's placements. Fully deterministic: fixed iteration order,
// fixed work budgets (line solves / search nodes), no clock, no randomness.
//
// Usage: node main.ts  (reads MAKEFUN_INPUT_DIR, default /input; writes
// MAKEFUN_OUTPUT_DIR, default /output; one solution.txt per instance id).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// ---------------------------------------------------------------- puzzle ---

/** Parse puzzle.txt: "<w> <h>", then one clue line per row, then per column.
 *  An empty clue is written as "0". Returns {w, h, rows, cols}. */
function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [w, h] = lines[0].trim().split(/\s+/).map(Number);
  const clue = (s) => {
    s = s.trim();
    return s === '0' ? [] : s.split(/\s+/).map(Number);
  };
  const rows = [];
  const cols = [];
  for (let y = 0; y < h; y++) rows.push(clue(lines[1 + y]));
  for (let x = 0; x < w; x++) cols.push(clue(lines[1 + h + x]));
  return { w, h, rows, cols };
}

// ------------------------------------------------------------ line solver ---

// A line solver works on one line (an array of UNKNOWN/FILLED/EMPTY cells)
// against its clue (block lengths). It answers with the cells every placement
// of the blocks agrees on, or reports a contradiction.
//
// Method: forward/backward reachability over block placements.
//   fwd[j][i]  -- blocks 0..j-1 can be placed inside cells [0, i)
//   bwd[j][i]  -- blocks j..k-1 can be placed inside cells [i, L)
// A cell can be empty iff some split point lets the blocks before it end
// before the cell and the blocks after it start after it. A cell can be
// filled iff some block covers it with a fitting placement on both sides.
// Scratch arrays are reused across calls to avoid allocation churn.

function makeLineSolver(maxLen, maxBlocks) {
  const W = maxLen + 1;
  const fwd = new Uint8Array((maxBlocks + 1) * W);
  const bwd = new Uint8Array((maxBlocks + 1) * (maxLen + 2));
  const emptyBefore = new Int32Array(maxLen + 1);
  const filledBefore = new Int32Array(maxLen + 1);
  const canEmpty = new Uint8Array(maxLen);
  const fillMark = new Int32Array(maxLen + 1);
  const out = new Int8Array(maxLen);

  // Solve one line in place: `cells` is read, `out` (length L) is written
  // with the forced values. Returns false on contradiction, true otherwise.
  function solveLine(cells, clue) {
    const L = cells.length;
    const k = clue.length;
    // Only the boundaries need resetting: the passes below write every
    // other cell they read, and the recurrences read fwd[j][0] = 0 for
    // j >= 1 and bwd[j][L] = 0 for j < k, so those two edges are zeroed
    // explicitly instead of clearing the whole scratch (a stale value
    // there would invent placements that do not exist).
    for (let j = 1; j <= k; j++) fwd[j * W] = 0;
    const W2 = L + 2;
    for (let j = 0; j < k; j++) bwd[j * W2 + L] = 0;
    for (let i = 0; i < L; i++) {
      emptyBefore[i + 1] = emptyBefore[i] + (cells[i] === EMPTY ? 1 : 0);
      filledBefore[i + 1] = filledBefore[i] + (cells[i] === FILLED ? 1 : 0);
    }

    // Forward pass: fwd[j * W + i] = blocks 0..j-1 fit in [0, i).
    for (let i = 0; i <= L; i++) fwd[i] = filledBefore[i] === 0 ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      const len = clue[j - 1];
      const base = j * W;
      const prev = (j - 1) * W;
      for (let i = 1; i <= L; i++) {
        let ok = fwd[base + i - 1] === 1 && cells[i - 1] !== FILLED;
        if (!ok) {
          const s = i - len;
          if (s >= 0 && emptyBefore[i] - emptyBefore[s] === 0) {
            if (j === 1) ok = fwd[s] === 1;
            else ok = s >= 1 && cells[s - 1] !== FILLED && fwd[prev + s - 1] === 1;
          }
        }
        fwd[base + i] = ok ? 1 : 0;
      }
    }
    if (fwd[k * W + L] !== 1) return false;

    // Backward pass: bwd[j * (L+2) + i] = blocks j..k-1 fit in [i, L).
    const totalFilled = filledBefore[L];
    for (let i = 0; i <= L; i++) bwd[k * W2 + i] = filledBefore[i] === totalFilled ? 1 : 0;
    for (let j = k - 1; j >= 0; j--) {
      const len = clue[j];
      const base = j * W2;
      const next = (j + 1) * W2;
      for (let i = L - 1; i >= 0; i--) {
        let ok = cells[i] !== FILLED && bwd[base + i + 1] === 1;
        if (!ok) {
          const e = i + len;
          if (e <= L && emptyBefore[e] - emptyBefore[i] === 0) {
            if (j === k - 1) ok = bwd[k * W2 + e] === 1;
            else ok = e < L && cells[e] !== FILLED && bwd[next + e + 1] === 1;
          }
        }
        bwd[base + i] = ok ? 1 : 0;
      }
    }

    // Which cells may stay empty: some j blocks before, the rest after.
    canEmpty.fill(0, 0, L);
    for (let c = 0; c < L; c++) {
      if (cells[c] === FILLED) continue;
      for (let j = 0; j <= k; j++) {
        if (fwd[j * W + c] === 1 && bwd[j * W2 + c + 1] === 1) {
          canEmpty[c] = 1;
          break;
        }
      }
    }
    // Which cells may be filled: mark every block placement's span.
    fillMark.fill(0, 0, L + 1);
    for (let j = 0; j < k; j++) {
      const len = clue[j];
      const next = (j + 1) * W2;
      for (let s = 0; s + len <= L; s++) {
        if (emptyBefore[s + len] - emptyBefore[s] !== 0) continue;
        const left = j === 0
          ? fwd[s] === 1
          : s >= 1 && cells[s - 1] !== FILLED && fwd[j * W + s - 1] === 1;
        if (!left) continue;
        const e = s + len;
        const right = j === k - 1
          ? bwd[k * W2 + e] === 1
          : e < L && cells[e] !== FILLED && bwd[next + e + 1] === 1;
        if (!right) continue;
        fillMark[s]++;
        fillMark[e]--;
      }
    }
    let run = 0;
    for (let c = 0; c < L; c++) {
      run += fillMark[c];
      const f = run > 0;
      const e = canEmpty[c] === 1;
      if (!f && !e) return false;
      out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
    }
    return true;
  }

  return { solveLine, out };
}

// ------------------------------------------------------- placement listing ---

// How "typical" a placement is: the planted grids are uniform random, so a
// placement whose gaps are near the even split is likelier to belong to a
// solution than one with all blocks shoved to one side. Lower is better.
function placementScore(starts, clue, L) {
  const total = clue.reduce((a, b) => a + b, 0);
  const ideal = (L - total) / (clue.length + 1);
  let score = 0;
  let prev = 0;
  for (let j = 0; j < clue.length; j++) {
    score += Math.abs(starts[j] - prev - ideal);
    prev = starts[j] + clue[j];
  }
  score += Math.abs(L - prev - ideal);
  return score;
}

// List the placements of a line's blocks consistent with its known cells.
// A placement is an array of block start positions. Enumeration stops after
// `cap` placements; the caller gets the placements found and whether the cap
// was hit (meaning "more than cap exist"). Placements come back ordered
// most-typical-first (stable, so ties stay in enumeration order).
function listPlacements(cells, clue, cap) {
  const L = cells.length;
  const k = clue.length;
  const starts = new Int32Array(k);
  const found = [];
  let capped = false;

  // suffixMin[j]: cells the blocks j..k-1 need at minimum (lengths + gaps).
  const suffixMin = new Int32Array(k + 1);
  for (let j = k - 1; j >= 0; j--) suffixMin[j] = suffixMin[j + 1] + clue[j] + 1;

  function rec(j, pos) {
    if (capped) return;
    if (j === k) {
      // No filled cell may remain after the last block.
      for (let i = pos; i < L; i++) if (cells[i] === FILLED) return;
      found.push(Array.from(starts));
      if (found.length >= cap) capped = true;
      return;
    }
    const len = clue[j];
    // Latest start: leave room for the remaining blocks.
    const latest = L - suffixMin[j] + 1;
    for (let s = pos; s <= latest; s++) {
      if (capped) return;
      // The gap before this block must hold no filled cell.
      let bad = false;
      for (let i = pos; i < s; i++) if (cells[i] === FILLED) { bad = true; break; }
      if (bad) break; // any later start leaves that filled cell stranded
      if (s + len > L) break;
      for (let i = s; i < s + len; i++) if (cells[i] === EMPTY) { bad = true; break; }
      if (bad) continue;
      // The cell right after the block (unless it is the last) must not be filled.
      if (j < k - 1 && s + len < L && cells[s + len] === FILLED) continue;
      starts[j] = s;
      rec(j + 1, s + len + 1);
    }
  }
  rec(0, 0);
  const scored = found.map((p) => [placementScore(p, clue, L), p]);
  scored.sort((a, b) => a[0] - b[0]);
  return { placements: scored.map((e) => e[1]), capped };
}

// ----------------------------------------------------------------- solver ---

// One puzzle's solver state. Grid cells: 0 unknown, 1 filled, 2 empty.
function makeSolver(puzzle, nodeBudget) {
  const { w: W, h: H, rows, cols } = puzzle;
  const maxLen = Math.max(W, H);
  const maxBlocks = Math.max(
    ...rows.map((c) => c.length),
    ...cols.map((c) => c.length),
  );
  const ls = makeLineSolver(maxLen, maxBlocks);
  const rowCells = new Int8Array(W);
  const colCells = new Int8Array(H);
  let work = 0; // line solves spent
  let nodes = 0; // search nodes spent
  let outOfBudget = false;
  let workLimit = Infinity; // line-solve cap propagate() enforces right now
  let limitHit = false; // propagate() set this when it hit workLimit

  // Propagate line solving to a fixed point on `grid` (mutated in place),
  // starting from the dirty lines given (all of them when null).
  // Returns 'solved' | 'stuck' | 'contradiction'. When work passes
  // workLimit it stops with 'stuck' and limitHit set.
  function propagate(grid, dirtyRowsInit, dirtyColsInit) {
    limitHit = false;
    const rowDirty = dirtyRowsInit ? dirtyRowsInit.slice() : new Uint8Array(H).fill(1);
    const colDirty = dirtyColsInit ? dirtyColsInit.slice() : new Uint8Array(W).fill(1);
    for (let more = true; more; ) {
      more = false;
      for (let y = 0; y < H; y++) {
        if (!rowDirty[y]) continue;
        rowDirty[y] = 0;
        let unknown = 0;
        for (let x = 0; x < W; x++) {
          rowCells[x] = grid[y * W + x];
          if (rowCells[x] === UNKNOWN) unknown++;
        }
        if (unknown === 0) continue;
        if (++work > workLimit) { limitHit = true; return 'stuck'; }
        if (!ls.solveLine(rowCells, rows[y])) return 'contradiction';
        for (let x = 0; x < W; x++) {
          if (ls.out[x] !== rowCells[x]) {
            grid[y * W + x] = ls.out[x];
            colDirty[x] = 1;
            more = true;
          }
        }
      }
      for (let x = 0; x < W; x++) {
        if (!colDirty[x]) continue;
        colDirty[x] = 0;
        let unknown = 0;
        for (let y = 0; y < H; y++) {
          colCells[y] = grid[y * W + x];
          if (colCells[y] === UNKNOWN) unknown++;
        }
        if (unknown === 0) continue;
        if (++work > workLimit) { limitHit = true; return 'stuck'; }
        if (!ls.solveLine(colCells, cols[x])) return 'contradiction';
        for (let y = 0; y < H; y++) {
          if (ls.out[y] !== colCells[y]) {
            grid[y * W + x] = ls.out[y];
            rowDirty[y] = 1;
            more = true;
          }
        }
      }
    }
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
    // No unknown cell left: the grid only counts as solved if every clue
    // actually matches (a full grid is never re-solved above, so check here).
    return verifyGrid(grid) ? 'solved' : 'contradiction';
  }

  // Every row and column clue against a complete grid.
  function verifyGrid(grid) {
    for (let y = 0; y < H; y++) {
      if (!lineMatches(grid, y * W, 1, W, rows[y])) return false;
    }
    for (let x = 0; x < W; x++) {
      if (!lineMatches(grid, x, W, H, cols[x])) return false;
    }
    return true;
  }

  // Whether the cells start, start+step, ... match the clue exactly.
  function lineMatches(grid, start, step, len, clue) {
    let bi = 0;
    let run = 0;
    for (let i = 0; i < len; i++) {
      if (grid[start + i * step] === FILLED) run++;
      else if (run > 0) {
        if (bi >= clue.length || clue[bi] !== run) return false;
        bi++;
        run = 0;
      }
    }
    if (run > 0) {
      if (bi >= clue.length || clue[bi] !== run) return false;
      bi++;
    }
    return bi === clue.length;
  }

  // Pick the line to branch on: among lines with unknown cells, the one
  // with the fewest consistent placements (at most 32 enumerated). Returns
  // {kind: 'line', isRow, index, placements} or a single-cell fallback.
  function pickBranch(grid) {
    const PLACEMENT_CAP = 32;
    let best = null;
    const candidates = [];
    for (let y = 0; y < H; y++) {
      let n = 0;
      let first = -1;
      for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
      if (n > 0) candidates.push({ isRow: true, index: y, n, first });
    }
    for (let x = 0; x < W; x++) {
      let n = 0;
      let first = -1;
      for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
      if (n > 0) candidates.push({ isRow: false, index: x, n, first });
    }
    candidates.sort((a, b) => a.n - b.n || (a.isRow ? 0 : 1) - (b.isRow ? 0 : 1));
    for (const cand of candidates.slice(0, 6)) {
      if (best && best.placements.length === 2) break; // cannot do better
      const line = cand.isRow
        ? Array.from({ length: W }, (_, x) => grid[cand.index * W + x])
        : Array.from({ length: H }, (_, y) => grid[y * W + cand.index]);
      const clue = cand.isRow ? rows[cand.index] : cols[cand.index];
      const { placements, capped } = listPlacements(line, clue, PLACEMENT_CAP);
      if (!capped && placements.length >= 2) {
        if (!best || placements.length < best.placements.length) {
          best = { kind: 'line', isRow: cand.isRow, index: cand.index, placements };
        }
      }
    }
    if (best) return best;
    // Fallback: no line has few placements (a loose puzzle). Branch on the
    // most constrained line's first placements anyway: fixing a whole line
    // constrains the puzzle far more than one cell, and in a loose puzzle
    // most consistent placements belong to some solution.
    const cand = candidates[0];
    const line = cand.isRow
      ? Array.from({ length: W }, (_, x) => grid[cand.index * W + x])
      : Array.from({ length: H }, (_, y) => grid[y * W + cand.index]);
    const clue = cand.isRow ? rows[cand.index] : cols[cand.index];
    const { placements } = listPlacements(line, clue, 64);
    if (placements.length >= 2) {
      return { kind: 'line', isRow: cand.isRow, index: cand.index, placements, capped: true };
    }
    return { kind: 'cell', cell: cand.first };
  }

  // Apply one placement to a line of `grid` (in place).
  function applyPlacement(grid, isRow, index, starts, clue) {
    if (isRow) {
      for (let x = 0; x < W; x++) grid[index * W + x] = EMPTY;
      starts.forEach((s, j) => {
        for (let i = 0; i < clue[j]; i++) grid[index * W + s + i] = FILLED;
      });
    } else {
      for (let y = 0; y < H; y++) grid[y * W + index] = EMPTY;
      starts.forEach((s, j) => {
        for (let i = 0; i < clue[j]; i++) grid[(s + i) * W + index] = FILLED;
      });
    }
  }

  // Dirty seeds for a child node: only the lines crossing the branch need
  // re-solving (the grid was settled before the branch was applied).
  function seedForLineBranch(isRow, index) {
    if (isRow) return { r: new Uint8Array(H), c: new Uint8Array(W).fill(1) };
    return { r: new Uint8Array(H).fill(1), c: new Uint8Array(W) };
  }
  function seedForCellBranch(cell) {
    const r = new Uint8Array(H);
    const c = new Uint8Array(W);
    r[(cell / W) | 0] = 1;
    c[cell % W] = 1;
    return { r, c };
  }

  // Probing at the root: try every unknown cell both ways. A value whose
  // trial contradicts is ruled out and the surviving trial's whole
  // propagated grid is adopted; cells both trials agree on are forced
  // (and the grid re-propagated after). Bounded by `probeCap` (absolute
  // work) and by productivity: a pass that fixes fewer than 10 cells ends
  // probing. Returns 'solved' when a trial solved the grid,
  // 'contradiction' when the grid is refuted, otherwise 'stuck'.
  function probeRoot(grid, probeCap) {
    for (let pass = 0; pass < 100; pass++) {
      let fixedThisPass = 0;
      const cells = [];
      for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) cells.push(i);
      for (const cell of cells) {
        if (grid[cell] !== UNKNOWN) continue;
        if (work >= probeCap) return 'stuck';
        const seed = seedForCellBranch(cell);
        workLimit = probeCap;
        const gF = grid.slice();
        gF[cell] = FILLED;
        const sF = propagate(gF, seed.r, seed.c);
        if (sF === 'solved') { grid.set(gF); return 'solved'; }
        if (limitHit) return 'stuck';
        const gE = grid.slice();
        gE[cell] = EMPTY;
        const sE = propagate(gE, seed.r, seed.c);
        if (sE === 'solved') { grid.set(gE); return 'solved'; }
        if (limitHit) return 'stuck';
        if (sF === 'contradiction' && sE === 'contradiction') return 'contradiction';
        let changed = false;
        if (sF === 'contradiction') {
          // FILLED is impossible: the EMPTY trial's grid is fully forced.
          grid.set(gE);
          changed = true;
        } else if (sE === 'contradiction') {
          grid.set(gF);
          changed = true;
        } else {
          let agreed = 0;
          for (let i = 0; i < grid.length; i++) {
            if (grid[i] === UNKNOWN && gF[i] !== UNKNOWN && gF[i] === gE[i]) {
              grid[i] = gF[i];
              agreed++;
            }
          }
          if (agreed > 0) {
            changed = true;
            fixedThisPass += agreed;
            // The agreement cells are new knowledge: re-propagate.
            workLimit = nodeBudget.work;
            const st = propagate(grid, null, null);
            if (st === 'solved') return 'solved';
            if (st === 'contradiction') return 'contradiction';
            if (limitHit) return 'stuck';
          }
        }
        if (changed) fixedThisPass++;
      }
      if (fixedThisPass === 0) return 'stuck';
    }
    return 'stuck';
  }

  // Depth-first search. `seed` is null when `grid` is already propagated
  // (a trial survivor), otherwise the initial dirty lines to propagate from.
  // Returns the solved grid, or null.
  function dfs(grid, seed) {
    if (outOfBudget) return null;
    if (seed) {
      const status = propagate(grid, seed.r, seed.c);
      if (status === 'solved') return grid;
      if (status === 'contradiction') return null;
      if (limitHit) { outOfBudget = true; return null; }
    }
    if (++nodes > nodeBudget.nodes) { outOfBudget = true; return null; }
    const branch = pickBranch(grid);
    if (branch.kind === 'cell') {
      // Single cell: filled first (planted density is near one half, so
      // this is a weak guess; it only fires when no line can branch).
      for (const v of [FILLED, EMPTY]) {
        const child = grid.slice();
        child[branch.cell] = v;
        const solved = dfs(child, seedForCellBranch(branch.cell));
        if (solved) return solved;
        if (outOfBudget) return null;
      }
      return null;
    }
    const clue = branch.isRow ? rows[branch.index] : cols[branch.index];
    const childSeed = seedForLineBranch(branch.isRow, branch.index);
    if (!branch.capped && branch.placements.length <= 8) {
      // Trial-probe every placement: drop the ones propagation refutes,
      // keep the propagated survivors and recurse into them directly.
      const survivors = [];
      for (const starts of branch.placements) {
        const child = grid.slice();
        applyPlacement(child, branch.isRow, branch.index, starts, clue);
        const status = propagate(child, childSeed.r, childSeed.c);
        if (status === 'solved') return child;
        if (status === 'contradiction') continue;
        if (limitHit) { outOfBudget = true; return null; }
        survivors.push(child);
      }
      if (survivors.length === 0) return null;
      if (survivors.length === 1) return dfs(survivors[0], null);
      for (const child of survivors) {
        const solved = dfs(child, null);
        if (solved) return solved;
        if (outOfBudget) return null;
      }
      return null;
    }
    // Many placements: branch directly, propagating lazily per child.
    for (const starts of branch.placements) {
      const child = grid.slice();
      applyPlacement(child, branch.isRow, branch.index, starts, clue);
      const solved = dfs(child, childSeed);
      if (solved) return solved;
      if (outOfBudget) return null;
    }
    return null;
  }

  function solve() {
    const grid = new Uint8Array(W * H);
    const allDirty = { r: new Uint8Array(H).fill(1), c: new Uint8Array(W).fill(1) };
    workLimit = nodeBudget.work;
    let status = propagate(grid, allDirty.r, allDirty.c);
    if (status === 'solved') return { grid, solved: true, work, nodes, outOfBudget };
    if (status === 'contradiction' || limitHit) {
      return { grid, solved: false, work, nodes, outOfBudget: limitHit };
    }
    // Root probing: cheap when it works, bounded when it does not. It may
    // use up to 95% of this instance's budget (the zero-fix-pass stop ends
    // it when it stops paying), so the search below always keeps a little.
    const probeCap = Math.min(work + 150000, Math.floor(nodeBudget.work * 0.95));
    const probeStatus = probeRoot(grid, probeCap);
    workLimit = nodeBudget.work;
    if (probeStatus === 'solved') return { grid, solved: true, work, nodes, outOfBudget };
    if (probeStatus === 'contradiction') return { grid, solved: false, work, nodes, outOfBudget };
    status = propagate(grid, allDirty.r, allDirty.c);
    if (status === 'solved') return { grid, solved: true, work, nodes, outOfBudget };
    if (status === 'contradiction' || limitHit) {
      return { grid, solved: false, work, nodes, outOfBudget: limitHit };
    }
    const solved = dfs(grid, allDirty);
    return { grid: solved ?? grid, solved: !!solved, work, nodes, outOfBudget };
  }

  return { solve };
}

// ------------------------------------------------------------------- main ---

function gridText(puzzle, grid) {
  const lines = [];
  for (let y = 0; y < puzzle.h; y++) {
    let row = '';
    for (let x = 0; x < puzzle.w; x++) row += grid[y * puzzle.w + x] === FILLED ? '#' : '.';
    lines.push(row);
  }
  return lines.join('\n') + '\n';
}

function main() {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(inputDir).sort();
  const puzzles = ids.map((id) => ({
    id,
    puzzle: parsePuzzle(readFileSync(join(inputDir, id, 'puzzle.txt'), 'utf8')),
  }));
  // Shared work pool for the whole set, handed out smallest-first so the
  // budget the easy puzzles do not use flows to the hard ones. Fixed
  // numbers, so the run is identical on every execution.
  const TOTAL_WORK = 1000000;
  const TOTAL_NODES = 150000;
  const ordered = [...puzzles].sort((a, b) => a.puzzle.w * a.puzzle.h - b.puzzle.w * b.puzzle.h);
  let remWork = TOTAL_WORK;
  let remNodes = TOTAL_NODES;
  const results = new Map();
  for (let i = 0; i < ordered.length; i++) {
    const { id, puzzle } = ordered[i];
    const cellsLeft = ordered.slice(i).reduce((s, p) => s + p.puzzle.w * p.puzzle.h, 0);
    const share = (puzzle.w * puzzle.h) / cellsLeft;
    const budget = {
      work: Math.max(2000, Math.floor(remWork * share)),
      nodes: Math.max(500, Math.floor(remNodes * share)),
    };
    const solver = makeSolver(puzzle, budget);
    const result = solver.solve();
    remWork = Math.max(0, remWork - result.work);
    remNodes = Math.max(0, remNodes - result.nodes);
    if (process.env.DEBUG_SOLVER) {
      console.error(`${id} ${puzzle.w}x${puzzle.h} solved=${result.solved} work=${result.work}/${budget.work} nodes=${result.nodes}/${budget.nodes} oob=${result.outOfBudget}`);
    }
    results.set(id, result.grid);
  }
  for (const { id, puzzle } of puzzles) {
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), gridText(puzzle, results.get(id)));
  }
}

main();
