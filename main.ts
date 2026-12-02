// Rubik's Cube solver for make.fun's "Build the best Rubik's Cube solver" bounty.
//
// Kociemba two-phase algorithm, implemented from scratch in this session:
// cubie model, twist/flip/slice + corner/edge permutation coordinates, pruning
// tables built at startup by breadth-first search, and a node-count-limited
// depth-first search that first finds any solution (<= 22 moves) and then
// keeps trying shorter total lengths while its node budget lasts.
//
// Deterministic by construction: the search is limited by node counts, never
// by the wall clock, so two runs on the same input write identical bytes.
// No dependencies, no network, no files read besides the input cubes.
//
// Usage (as the bounty runs it): node main.ts
//   reads  $MAKEFUN_INPUT_DIR/iNNN/cube.txt  (default /input)
//   writes $MAKEFUN_OUTPUT_DIR/iNNN/solution.txt (default /output)
// Scoring: 200 + 800 * min(1, par/moves)^2 per solved cube, par = scramble - 2.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// Faces U R F D L B = 0..5. A move is face*3 + power: 0 = quarter turn
// clockwise (as seen looking at the face), 1 = half turn, 2 = counter-quarter.
// Corners URF UFL ULB UBR DFR DLF DBL DRB = 0..7; edges
// UR UF UL UB DR DF DL DB FR FL BL BR = 0..11.
const FACES = 'URFDLB';
const MOVE_NAME = [];
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) MOVE_NAME.push(FACES[f] + ['', '2', "'"][p]);

// The six quarter turns as cubie maps (Kociemba's definitions, the same ones
// the bounty checker uses: newCubie[to] takes oldCubie[map[to]]).
// cp/co for corners, ep/eo for edges.
const CP = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const CO = [
  [0, 0, 0, 0, 0, 0, 0, 0], // U
  [2, 0, 0, 1, 1, 0, 0, 2], // R
  [1, 2, 0, 0, 2, 1, 0, 0], // F
  [0, 0, 0, 0, 0, 0, 0, 0], // D
  [0, 1, 2, 0, 0, 2, 1, 0], // L
  [0, 0, 1, 2, 0, 0, 2, 1], // B
];
const EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], // U
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], // R
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], // F
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], // D
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], // L
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], // B
];
const EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // U
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // R
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0], // F
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // D
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // L
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1], // B
];

// Facelet positions (0-based) of each corner / edge in Kociemba's 54-letter
// string (faces U R F D L B, nine facelets each, row by row). The three
// facelets of a corner are listed in the order U/D, then the other two.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// A cubie state: cp/co (8 corners), ep/eo (12 edges). Identity by default.
function makeCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

// Apply one quarter turn of face f to the cubie state, in place.
function quarterTurn(c, f) {
  const p = CP[f], o = CO[f], q = EP[f], r = EO[f];
  const cp = c.cp, co = c.co, ep = c.ep, eo = c.eo;
  const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
  for (let i = 0; i < 8; i++) { ncp[i] = cp[p[i]]; nco[i] = (co[p[i]] + o[i]) % 3; }
  for (let i = 0; i < 12; i++) { nep[i] = ep[q[i]]; neo[i] = (eo[q[i]] + r[i]) % 2; }
  c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
}

// Apply move m (0..17) to the cubie state, in place.
function applyMove(c, m) {
  const f = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) quarterTurn(c, f);
}

function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// Facelet string -> cubie state, or null when the string names no cube.
function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = makeCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

// ------------------------------------------------------------ coordinates
// twist: corner orientation as a base-3 number over co[0..6] (0..2186).
// flip:  edge orientation as a base-2 number over eo[0..10] (0..2047).
// slice: combinatorial index of the positions of the 4 middle-slice edges
//        (ep values 8..11) among the 12 edge slots (0..494). Solved = 494.
// cp:    corner permutation index (0..40319, factorial number system).
// epUD:  permutation index of the 8 U/D-layer edges (0..40319).
// sp:    permutation index of the 4 slice edges (0..23).
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push(new Array(13).fill(0));
  BINOM[n][0] = 1;
  for (let k = 1; k <= n; k++) BINOM[n][k] = BINOM[n - 1][k - 1] + BINOM[n - 1][k];
}
const Cnk = (n, k) => (k < 0 || k > n || n < 0 ? 0 : BINOM[n][k]);

function twistOf(co) { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + co[i]; return t; }
function flipOf(eo) { let f = 0; for (let i = 0; i < 11; i++) f = f * 2 + eo[i]; return f; }
function sliceOf(ep) {
  let idx = 0, j = 0;
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) { idx += Cnk(i, j + 1); j++; }
  return idx;
}
function permIndex(p) {
  const n = p.length;
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx = idx * (n - i) + c;
  }
  return idx;
}
function permFromIndex(idx, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = fact(n - 1 - i);
    const c = (idx / f) | 0;
    idx -= c * f;
    p[i] = avail.splice(c, 1)[0];
  }
  return p;
}
const FACT = [1];
for (let i = 1; i <= 12; i++) FACT.push(FACT[i - 1] * i);
function fact(n) { return FACT[n]; }

function coFromTwist(t) {
  const co = new Array(8).fill(0);
  let sum = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; sum += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function eoFromFlip(f) {
  const eo = new Array(12).fill(0);
  let sum = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = f % 2; sum += eo[i]; f = (f / 2) | 0; }
  eo[11] = sum % 2;
  return eo;
}
function epFromSlice(s) {
  // Recover the sorted positions of the 4 slice edges from the index.
  const pos = new Array(4);
  let rest = s;
  for (let j = 3; j >= 0; j--) {
    let p = 11;
    while (Cnk(p, j + 1) > rest) p--;
    pos[j] = p;
    rest -= Cnk(p, j + 1);
  }
  const ep = new Array(12);
  let sliceEdge = 8, other = 0;
  for (let i = 0; i < 12; i++) {
    if (pos.includes(i)) ep[i] = sliceEdge++;
    else ep[i] = other++;
  }
  return ep;
}

// ------------------------------------------------------------ move tables
// twistMove[t*18+m], flipMove[f*18+m], sliceMove[s*18+m]: the coordinate
// after move m. cpMove[p*10+k], epMove[p*10+k], spMove[s*10+k]: phase-2
// coordinates after the k-th phase-2 move. Built by applying each move to a
// representative cubie of the coordinate and reading the result back.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U U2 U' D D2 D' R2 L2 F2 B2
const SLICE_SOLVED = 494;

let twistMove, flipMove, sliceMove, cpMove, epMove, spMove;

function buildMoveTables() {
  twistMove = new Int32Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const c = makeCube();
    c.co = coFromTwist(t);
    for (let m = 0; m < 18; m++) {
      const d = { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
      applyMove(d, m);
      twistMove[t * 18 + m] = twistOf(d.co);
    }
  }
  flipMove = new Int32Array(2048 * 18);
  for (let f = 0; f < 2048; f++) {
    const c = makeCube();
    c.eo = eoFromFlip(f);
    for (let m = 0; m < 18; m++) {
      const d = { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
      applyMove(d, m);
      flipMove[f * 18 + m] = flipOf(d.eo);
    }
  }
  sliceMove = new Int32Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    const c = makeCube();
    c.ep = epFromSlice(s);
    for (let m = 0; m < 18; m++) {
      const d = { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
      applyMove(d, m);
      sliceMove[s * 18 + m] = sliceOf(d.ep);
    }
  }
  cpMove = new Int32Array(40320 * 10);
  for (let p = 0; p < 40320; p++) {
    const c = makeCube();
    c.cp = permFromIndex(p, 8);
    for (let k = 0; k < 10; k++) {
      const d = { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
      applyMove(d, P2_MOVES[k]);
      cpMove[p * 10 + k] = permIndex(d.cp);
    }
  }
  epMove = new Int32Array(40320 * 10);
  for (let p = 0; p < 40320; p++) {
    const c = makeCube();
    const ud = permFromIndex(p, 8);
    for (let i = 0; i < 8; i++) c.ep[i] = ud[i];
    for (let k = 0; k < 10; k++) {
      const d = { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
      applyMove(d, P2_MOVES[k]);
      epMove[p * 10 + k] = permIndex(d.ep.slice(0, 8));
    }
  }
  spMove = new Int32Array(24 * 10);
  for (let p = 0; p < 24; p++) {
    const c = makeCube();
    const sp = permFromIndex(p, 4);
    for (let i = 0; i < 4; i++) c.ep[8 + i] = 8 + sp[i];
    for (let k = 0; k < 10; k++) {
      const d = { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
      applyMove(d, P2_MOVES[k]);
      spMove[p * 10 + k] = permIndex(d.ep.slice(8, 12).map((x) => x - 8));
    }
  }
}

// --------------------------------------------------------- pruning tables
// twistSlicePrun[tw*495+sl], flipSlicePrun[fl*495+sl]: lower bounds on the
// moves still needed to finish phase 1. cpSlicePrun[cp*24+sp],
// epSlicePrun[ep*24+sp]: the same for phase 2. Breadth-first search from
// the solved coordinate, -1 = unvisited.
function buildPruning(moveA, sizeA, moveB, sizeB, nMoves, rootA, rootB) {
  const n = sizeA * sizeB;
  const dist = new Int8Array(n).fill(-1);
  const queue = new Int32Array(n);
  let head = 0, tail = 0;
  const root = rootA * sizeB + rootB;
  dist[root] = 0;
  queue[tail++] = root;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / sizeB) | 0;
    const b = cur % sizeB;
    const d = dist[cur];
    for (let m = 0; m < nMoves; m++) {
      const nxt = moveA[a * nMoves + m] * sizeB + moveB[b * nMoves + m];
      if (dist[nxt] < 0) {
        dist[nxt] = d + 1;
        queue[tail++] = nxt;
      }
    }
  }
  return dist;
}

let twistSlicePrun, flipSlicePrun, cpSlicePrun, epSlicePrun;

function buildPruningTables() {
  twistSlicePrun = buildPruning(twistMove, 2187, sliceMove, 495, 18, 0, SLICE_SOLVED);
  flipSlicePrun = buildPruning(flipMove, 2048, sliceMove, 495, 18, 0, SLICE_SOLVED);
  cpSlicePrun = buildPruning(cpMove, 40320, spMove, 24, 10, 0, 0);
  epSlicePrun = buildPruning(epMove, 40320, spMove, 24, 10, 0, 0);
}

// ---------------------------------------------------------------- search
// Two-phase search in the standard iterative-deepening structure: phase 1
// enumerates its depth d1 from 0 upward, and for every phase-1 solution
// phase 2 enumerates its depth d2 from its lower bound upward, accepting
// only totals strictly shorter than the best so far. The search counts
// nodes, never the clock, so two runs on the same input write identical
// bytes.
//
// Moves allowed after a move of face `last` (6 = none yet): every face
// except `last` itself and its opposite in the reverse order (U then D is
// allowed, D then U is not; R then L, F then B likewise) — opposite faces
// commute, so one order suffices and no solution is lost.
const NEXT1 = [];
const NEXT2 = [];
for (let last = 0; last < 7; last++) {
  const n1 = [];
  for (let face = 0; face < 6; face++) {
    if (last !== 6 && (face === last || face === last - 3)) continue;
    for (let p = 0; p < 3; p++) n1.push(face * 3 + p);
  }
  NEXT1.push(n1);
  NEXT2.push(P2_MOVES.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3)));
}
// Index of each move inside P2_MOVES (for the 10-move phase-2 tables).
const P2_INDEX = new Array(18).fill(-1);
for (let k = 0; k < 10; k++) P2_INDEX[P2_MOVES[k]] = k;
// Whether a move is itself a phase-2 move.
const IS_P2 = new Array(18).fill(false);
for (const m of P2_MOVES) IS_P2[m] = true;

let nodes = 0; // search nodes spent (deterministic counter)
let nodeLimit = 0; // nodes may not pass this inside one attempt
let stopSearch = false;
let bestMoves = null; // best solution (move numbers) for the current cube
let bestLen = Infinity;
let ATT_LIMIT = 22; // longest total accepted by this attempt
let ATT_FIRST = true; // stop at the first solution found
const path = new Int8Array(64);

// The cube being solved, for replaying a phase-1 prefix into phase-2 coords.
let CUBE0 = null;
let TW0 = 0, FL0 = 0, SL0 = 0;

const dist1 = (tw, fl, sl) => {
  const a = twistSlicePrun[tw * 495 + sl];
  const b = flipSlicePrun[fl * 495 + sl];
  return a > b ? a : b;
};
const dist2 = (cp, ep, sp) => {
  const a = cpSlicePrun[cp * 24 + sp];
  const b = epSlicePrun[ep * 24 + sp];
  return a > b ? a : b;
};

// Phase-2 search: solve (cp, ep, sp) in exactly `togo` moves (a solution
// shorter than togo is found by the caller trying smaller depths first).
// path[depth..] receives the moves. Returns true when solved.
function phase2(depth, togo, cp, ep, sp, last) {
  if (++nodes > nodeLimit) { stopSearch = true; return false; }
  if (togo === 0) return cp === 0 && ep === 0 && sp === 0;
  if (dist2(cp, ep, sp) > togo) return false;
  const next = NEXT2[last];
  for (let k = 0; k < next.length; k++) {
    const m = next[k];
    path[depth] = m;
    const ki = P2_INDEX[m];
    if (phase2(depth + 1, togo - 1, cpMove[cp * 10 + ki], epMove[ep * 10 + ki], spMove[sp * 10 + ki], (m / 3) | 0)) return true;
    if (stopSearch) return false;
  }
  return false;
}

// Try phase 2 from the state the current phase-1 prefix (path[0..d1-1])
// reaches, with phase-2 depths from its lower bound upward, accepting only
// totals below bestLen and within ATT_LIMIT. Records a better solution.
function startPhase2(d1) {
  const c = makeCube();
  c.cp = CUBE0.cp.slice(); c.co = CUBE0.co.slice(); c.ep = CUBE0.ep.slice(); c.eo = CUBE0.eo.slice();
  for (let i = 0; i < d1; i++) applyMove(c, path[i]);
  const cp = permIndex(c.cp);
  const ep = permIndex(c.ep.slice(0, 8));
  const sp = permIndex(c.ep.slice(8, 12).map((x) => x - 8));
  const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
  const d2min = dist2(cp, ep, sp);
  for (let d2 = d2min; d1 + d2 < bestLen && d1 + d2 <= ATT_LIMIT; d2++) {
    if (phase2(d1, d2, cp, ep, sp, last)) {
      bestMoves = Array.from(path.subarray(0, d1 + d2));
      bestLen = d1 + d2;
      if (ATT_FIRST) stopSearch = true;
      return;
    }
    if (stopSearch) return;
  }
}

// Phase-1 search: prefixes of exactly `togo` moves left (depth used so far
// is `depth`). At togo 0 a solved prefix starts phase 2, unless its last
// move is itself a phase-2 move — that prefix's state was already covered
// one move shorter, and cannot lead to a strictly shorter total.
function phase1(depth, togo, tw, fl, sl, last) {
  if (++nodes > nodeLimit) { stopSearch = true; return; }
  if (togo === 0) {
    if (tw === 0 && fl === 0 && sl === SLICE_SOLVED && (depth === 0 || !IS_P2[path[depth - 1]])) startPhase2(depth);
    return;
  }
  if (dist1(tw, fl, sl) > togo) return;
  const next = NEXT1[last];
  for (let k = 0; k < next.length; k++) {
    const m = next[k];
    path[depth] = m;
    phase1(depth + 1, togo - 1, twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m], (m / 3) | 0);
    if (stopSearch) return;
  }
}

// One attempt: phase-1 depths from 0 upward while a shorter total is still
// possible, within the node cap. `first` stops at the first solution;
// otherwise every phase-1 prefix is enumerated until the cap is spent,
// keeping the shortest total found.
function attempt(maxLength, first, cap) {
  ATT_LIMIT = maxLength;
  ATT_FIRST = first;
  stopSearch = false;
  nodeLimit = nodes + cap;
  for (let d1 = 0; d1 < bestLen && d1 <= ATT_LIMIT && !stopSearch; d1++) {
    phase1(0, d1, TW0, FL0, SL0, 6);
  }
  return bestMoves;
}

// Solve one cube with a node allowance. First find any solution (at most
// 22 moves, then 23, 24 as fallbacks), then spend the rest of the allowance
// enumerating shorter ones.
function solveCube(cube, allowance) {
  CUBE0 = cube;
  TW0 = twistOf(cube.co);
  FL0 = flipOf(cube.eo);
  SL0 = sliceOf(cube.ep);
  bestMoves = null;
  bestLen = Infinity;
  const startNodes = nodes;
  const remaining = () => allowance - (nodes - startNodes);
  attempt(22, true, Math.min(allowance, 2000000));
  if (!bestMoves && remaining() > 0) attempt(23, true, remaining());
  if (!bestMoves && remaining() > 0) attempt(24, true, remaining());
  if (bestMoves && remaining() > 0) attempt(22, false, remaining());
  return bestMoves;
}

// ---------------------------------------------------------------- main
// Node budget for the whole set (10 cubes), shared deterministically:
// each cube gets an equal share of what is left. Overridable for local
// calibration; the grader runs with the default.
const TOTAL_NODES = Math.max(1, parseInt(process.env.MAKEFUN_NODE_BUDGET || '150000000', 10));

function main() {
  const t0 = Date.now();
  buildMoveTables();
  buildPruningTables();
  if (process.env.MAKEFUN_DEBUG) console.error(`tables built in ${Date.now() - t0}ms`);
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(I).sort();
  let remaining = TOTAL_NODES;
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const alloc = Math.max(1, Math.floor(remaining / (ids.length - i)));
    const before = nodes;
    let solution = '';
    try {
      const cube = cubeFromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
      if (cube !== null) {
        const moves = solveCube(cube, alloc);
        if (moves) solution = moves.map((m) => MOVE_NAME[m]).join(' ');
      }
    } catch (e) {
      if (process.env.MAKEFUN_DEBUG) console.error(`${id}: ${e}`);
    }
    remaining -= nodes - before;
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), solution + '\n');
    if (process.env.MAKEFUN_DEBUG) {
      console.error(`${id}: ${solution === '' ? '(none)' : solution.split(' ').length + ' moves'} nodes=${nodes} remaining=${remaining}`);
    }
  }
  if (process.env.MAKEFUN_DEBUG) console.error(`total ${Date.now() - t0}ms, nodes=${nodes}`);
}

if (process.argv[1] !== undefined && process.argv[1].endsWith('main.ts')) main();
export { makeCube, cubeFromFacelets, applyMove, isSolved, twistOf, flipOf, sliceOf, permIndex, permFromIndex, coFromTwist, eoFromFlip, epFromSlice, buildMoveTables, buildPruningTables, SLICE_SOLVED, twistMove, flipMove, sliceMove, cpMove, epMove, spMove, twistSlicePrun, flipSlicePrun, cpSlicePrun, epSlicePrun };
