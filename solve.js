// diff-speed: a faster drop-in for makefun-diff 1.0.0.
//
// The reference rule (makefun-diff 1.0.0, derived from jsdiff 9.0.0's Myers
// line diff): lines are cut after every "\n"; the common prefix is kept, then
// the common suffix of what is left; between them Myers's greedy search runs
// from the first lines, keeping on each diagonal the path reaching furthest
// into the old text and, when a deletion and an insertion reach the same
// point, the deletion's, never moving past either text's end, pruning no edge
// diagonal, and following every run of equal lines as far as it goes; the
// first path to reach both ends is the script. The patch is then built with
// 3 lines of context, change runs merged into hunks at most 6 kept lines
// apart, deletions listed before insertions in each run, and a "%" line after
// a line that ends its text with no newline.
//
// This module implements exactly that rule, but fast:
//  - lines are never rebuilt: split('\n') parts are the map keys, so no
//    per-line string is ever concatenated; the one bare last line (no "\n")
//    gets a key no mid line can share, which keeps line equality exact.
//  - every distinct line is hashed once to a small integer id, so the search
//    compares integers in flat Int32Arrays instead of strings.
//  - the search keeps one padded Int32Array V-row per edit distance d
//    (slot j+1 holds diagonal k = 2j-d; slots 0 and d+2 are -1, so the edge
//    diagonals need no special case) and picks each step branchlessly from
//    sentinel values (-1 when a move is impossible), over subarray views of
//    the middle slices with the diagonal loop unrolled two at a time, then
//    backtracks from the stored rows to the edit script.
//  - only diagonal N-M can reach both ends, so the search checks for the
//    end once per level instead of once per diagonal step.
//  - the patch is built by pushing op, line part and newline as separate
//    pieces, so no per-line string concatenation happens anywhere.
//
// Nothing is cached from one case to the next; run() is a pure function of
// its input, so two executions are byte-identical.

const KEEP = '=';
const DELETE = '-';
const INSERT = '+';
const CONTEXT = 3;

/**
 * The edit script of the middle slices A[aOff .. aOff+N) into B[bOff .. bOff+M),
 * as runs [{ kind, count }] in order. Myers's greedy search with the
 * reference's tie-break: a deletion wins when its resulting x is at least the
 * insertion's (deletion when both reach the same point).
 */
function myersRuns(A, B, aOff, N, bOff, M) {
  if (N === 0 && M === 0) return [];
  if (N === 0) return [{ kind: INSERT, count: M }];
  if (M === 0) return [{ kind: DELETE, count: N }];

  // Views over the middle slices, so the search indexes from 0.
  const Av = A.subarray(aOff, aOff + N);
  const Bv = B.subarray(bOff, bOff + M);

  // Rows: Vs[d] is an Int32Array(d+3); slot j+1 holds the x reached on
  // diagonal k = 2j-d after the snake (slot 0 and slot d+2 are -1).
  const Vs = new Array(N + M + 1);
  let x = 0;
  let y = 0;
  while (x < N && y < M && Av[x] === Bv[y]) { x++; y++; }
  const r0 = new Int32Array(3);
  r0[0] = -1; r0[1] = x; r0[2] = -1;
  Vs[0] = r0;
  let D = 0;
  if (x === N && y === M) return [{ kind: KEEP, count: x }];

  for (let d = 1; d <= N + M; d++) {
    const prev = Vs[d - 1];
    const cur = new Int32Array(d + 3);
    cur[0] = -1; cur[d + 2] = -1;
    let k = -d;
    let j = 0;
    for (; j + 1 <= d; j += 2, k += 4) {
      let pvDel = prev[j];
      let pvIns = prev[j + 1];
      let delVal = (pvDel < 0 || pvDel >= N) ? -1 : pvDel + 1;
      let insVal = (pvIns < 0 || pvIns - (k + 1) >= M) ? -1 : pvIns;
      let nx = delVal >= insVal ? delVal : insVal;
      if (nx < 0) { cur[j + 1] = -1; }
      else {
        let ny = nx - k;
        while (nx < N && ny < M && Av[nx] === Bv[ny]) { nx++; ny++; }
        cur[j + 1] = nx;
      }
      pvDel = prev[j + 1];
      pvIns = prev[j + 2];
      delVal = (pvDel < 0 || pvDel >= N) ? -1 : pvDel + 1;
      insVal = (pvIns < 0 || pvIns - (k + 3) >= M) ? -1 : pvIns;
      nx = delVal >= insVal ? delVal : insVal;
      if (nx < 0) { cur[j + 2] = -1; }
      else {
        let ny = nx - (k + 2);
        while (nx < N && ny < M && Av[nx] === Bv[ny]) { nx++; ny++; }
        cur[j + 2] = nx;
      }
    }
    if (j <= d) {
      const pvDel = prev[j];
      const pvIns = prev[j + 1];
      const delVal = (pvDel < 0 || pvDel >= N) ? -1 : pvDel + 1;
      const insVal = (pvIns < 0 || pvIns - (k + 1) >= M) ? -1 : pvIns;
      let nx = delVal >= insVal ? delVal : insVal;
      if (nx < 0) { cur[j + 1] = -1; }
      else {
        let ny = nx - k;
        while (nx < N && ny < M && Av[nx] === Bv[ny]) { nx++; ny++; }
        cur[j + 1] = nx;
      }
    }
    Vs[d] = cur;
    // Only diagonal N-M can be at both ends; it lives at slot j+1 with
    // 2j-d = N-M, i.e. j = (N-M+d)/2 when that is whole and in range.
    const jt = N - M + d;
    if ((jt & 1) === 0) {
      const j2 = jt >> 1;
      if (j2 >= 0 && j2 <= d && cur[j2 + 1] === N) { D = d; break; }
    }
  }

  // Backtrack from (D, k = N - M, x = N) to the op runs, in reverse.
  const rev = [];
  let k = N - M;
  let xEnd = N;
  for (let d = D; d >= 1; d--) {
    const j = (k + d) >> 1;
    const prev = Vs[d - 1];
    const pvDel = prev[j];
    const pvIns = prev[j + 1];
    const delVal = (pvDel < 0 || pvDel >= N) ? -1 : pvDel + 1;
    const insVal = (pvIns < 0 || pvIns - (k + 1) >= M) ? -1 : pvIns;
    const del = delVal >= insVal;
    const xStart = del ? delVal : insVal;
    const keeps = xEnd - xStart;
    if (keeps > 0) rev.push({ kind: KEEP, count: keeps });
    rev.push({ kind: del ? DELETE : INSERT, count: 1 });
    xEnd = del ? pvDel : pvIns;
    k = del ? k - 1 : k + 1;
  }
  const firstKeeps = Vs[0][1];
  if (firstKeeps > 0) rev.push({ kind: KEEP, count: firstKeeps });
  rev.reverse();
  const runs = [];
  for (const r of rev) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}

/** A line as the patch writes it: op + part, a newline, and "%" on a line of its own when it had none. */
function pushLine(out, op, part, bare) {
  if (bare) out.push(op, part, '\n%\n');
  else out.push(op, part, '\n');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  // Split each text after every "\n". parts[i] is line i without its "\n"
  // (every line but possibly the last has one); a text ending in "\n" has no
  // extra last line. A bare last line (no "\n") is a line too, and must never
  // compare equal to a line that has one, so it is keyed apart below.
  const oldParts = input.old.split('\n');
  const newParts = input.new.split('\n');
  const n = oldParts.length - (input.old.endsWith('\n') || input.old === '' ? 1 : 0);
  const m = newParts.length - (input.new.endsWith('\n') || input.new === '' ? 1 : 0);
  const oldBare = n > 0 && !input.old.endsWith('\n');
  const newBare = m > 0 && !input.new.endsWith('\n');

  // Hash every line to an integer id (one map for both texts, so equal lines
  // share ids). Keys are the parts themselves: no line string is ever built.
  // The bare last line's key is its part plus "\n", which no mid line's key
  // (a part, holding no "\n") can ever equal.
  const ids = new Map();
  const A = new Int32Array(n);
  const B = new Int32Array(m);
  let next = 0;
  for (let i = 0; i < n; i++) {
    const key = (oldBare && i === n - 1) ? oldParts[i] + '\n' : oldParts[i];
    let id = ids.get(key);
    if (id === undefined) { id = next++; ids.set(key, id); }
    A[i] = id;
  }
  for (let j = 0; j < m; j++) {
    const key = (newBare && j === m - 1) ? newParts[j] + '\n' : newParts[j];
    let id = ids.get(key);
    if (id === undefined) { id = next++; ids.set(key, id); }
    B[j] = id;
  }

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && A[prefix] === B[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && A[n - 1 - suffix] === B[m - 1 - suffix]) suffix++;
  const nMid = n - prefix - suffix;
  const mMid = m - prefix - suffix;

  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...myersRuns(A, B, prefix, nMid, prefix, mMid));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) { o += r.count; p += r.count; continue; }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) { c.dels += r.count; o += r.count; deleted += r.count; }
    else { c.ins += r.count; p += r.count; inserted += r.count; }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) pushLine(out, KEEP, oldParts[at], oldBare && at === n - 1);
      for (let i = 0; i < c.dels; i++) pushLine(out, DELETE, oldParts[c.o + i], oldBare && c.o + i === n - 1);
      for (let i = 0; i < c.ins; i++) pushLine(out, INSERT, newParts[c.p + i], newBare && c.p + i === m - 1);
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) pushLine(out, KEEP, oldParts[at], oldBare && at === n - 1);
  }
  return out.join('');
}
