[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/yannyonn94/diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/yannyonn94/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

# Fast Myers diff — a faster drop-in for makefun-diff 1.0.0

A drop-in replacement for make.fun's own makefun-diff 1.0.0 that returns
exactly the same patch on every input, but runs about 2.6x faster than the
house baseline on the practice set (median CPU, net of the null-entry
control: ~0.79 s vs ~2.06 s over the 4 practice cases).

## How it is faster

- Every distinct line is hashed once to a small integer id, so the whole
  Myers search compares integers in flat `Int32Array`s instead of strings.
- The search keeps one padded `Int32Array` V-row per edit distance `d`
  (slot `j+1` holds diagonal `k = 2j-d`; the edge slots are `-1`, so the
  edge diagonals need no special case) and picks each step branchlessly
  from sentinel values, over subarray views of the middle slices, with the
  diagonal loop unrolled two at a time.
- Only diagonal `N-M` can reach both ends, so the end is checked once per
  level instead of once per diagonal step.
- Lines are never rebuilt: `split('\n')` parts are the map keys, and the
  patch is built by pushing op, line part and newline as separate pieces.

The edit script is exactly the reference's: the common prefix, then the
common suffix, then Myers's greedy search with the deletion winning ties,
no edge pruning, and every equal run followed as far as it goes.

## Files

- `solve.js` — `run(input)` returns makefun-diff 1.0.0's patch for
  `{ old, new }`, as one JSON string.
- `main.ts` — the harness driver: reads `/input/cases.json`, answers each
  case with `run`, writes `/output/answers.json`.
- `package.json` — `{"type": "module"}`.

## Verification

- 3,255 checks against the reference `diffPatch`, 0 mismatches: the 4
  practice cases, 24 full-size cases drawn from the kit's own generator
  with fresh seeds, 26 hand-built edge cases (empty texts, bare last
  lines, CRLF mixes, repeated lines, swaps, rotations), 3,000 tiny
  random fuzz cases and 200 medium fuzz cases with repeats and moves.
- `grade-local --driver process` on the practice set: 4/4 cases pass.
- Deterministic: two executions write byte-identical `answers.json`.
- Entry size: the six shipped files total 15,801 bytes, far under the
  1 MiB repository cap.
