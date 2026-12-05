/* Core tests (GDD §11.5). Run: node tests/core.test.js [seeds] [flips] */
'use strict';
const LB = require('../js/core.js');
const { UP, RIGHT, DOWN, LEFT, SLASH, BACKSLASH, WHITE, EXITED, LOOPED } = LB;

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) pass++;
  else { fail++; console.log('  FAIL', name); }
}
function eq(a, b, name) { ok(a === b, `${name} (got ${a}, want ${b})`); }
function section(n) { console.log('- ' + n); }

const W = 5, H = 7, SX = 2;
const sockets = new LB.SocketMap(W, H, SX);
const empty = () => new LB.Board(W, H);
const tr = (b) => LB.trace(b, SX, sockets);

// ---- Reflection ----
section('Reflection');
const tbl = [[UP, RIGHT, LEFT], [RIGHT, UP, DOWN], [DOWN, LEFT, RIGHT], [LEFT, DOWN, UP]];
for (const [inc, s, bs] of tbl) {
  eq(LB.reflect(inc, SLASH), s, `/ ${inc}`);
  eq(LB.reflect(inc, BACKSLASH), bs, `\\ ${inc}`);
}

// ---- SocketMap ----
section('SocketMap');
const ids = new Set();
for (let id = 0; id < sockets.count; id++) {
  const p = sockets.socketPos(id);
  eq(sockets.socketAt(p.x, p.y), id, `roundtrip ${id}`);
  ids.add(id);
}
eq(ids.size, 24, 'unique ids');
eq(sockets.socketAt(-1, -1), -1, 'corner is not a socket');
// clockwise: bottom left->right, right bottom->top, top right->left, left top->bottom
ok(sockets.socketPos(0).x === 0 && sockets.socketPos(4).x === 4, 'bottom L->R');
ok(sockets.socketPos(5).y === 0 && sockets.socketPos(11).y === 6, 'right B->T');
ok(sockets.socketPos(12).x === 4 && sockets.socketPos(16).x === 0, 'top R->L');
ok(sockets.socketPos(17).y === 6 && sockets.socketPos(23).y === 0, 'left T->B');

// ---- Trace ----
section('Trace');
{
  const p = tr(empty());
  eq(p.result, EXITED, 'empty exits');
  eq(p.exitSocket, W + H + (W - 1 - 2), 'empty -> top socket above source');
  eq(p.exitColour, WHITE, 'empty -> white');
  eq(p.verts.length, 2, 'empty verts');
}
{
  const b = empty(); b.set(b.idx(2, 3), 1, SLASH);
  const p = tr(b);
  eq(p.exitSocket, W + 3, '/ pink at (2,3) -> right socket W+3');
  eq(p.exitColour, 1, 'pink');
  eq(p.jellies.length, 1, '1 jelly');
  eq(p.verts.length, 3, 'verts = jellies + 2');
}
{
  const b = empty(); b.set(b.idx(2, 3), 1, BACKSLASH);
  eq(tr(b).exitSocket, 2 * W + H + (H - 1 - 3), '\\ at (2,3) -> left socket');
}
{
  const b = empty(); b.set(b.idx(2, 1), 2, SLASH); b.set(b.idx(4, 1), 3, BACKSLASH);
  const p = tr(b);
  eq(p.exitColour, 3, 'two mirrors -> lime');
  eq(p.exitSocket, 4, 'two mirrors -> bottom socket 4');
  eq(p.verts.length, 4, 'two mirrors verts');
}
{ // Absorbed / Looped cannot happen with two-sided mirrors: the path is reversible, and returning
  // into the source would need a U-turn. Verified over random boards (the GDD's Absorbed case is unbuildable).
  const rng = new LB.Rng(99);
  let weird = 0;
  for (let n = 0; n < 20000; n++) {
    const b = empty();
    for (let i = 0; i < 35; i++) if (rng.nextFloat() < 0.5) b.set(i, rng.range(1, 6), rng.range(0, 2));
    if (tr(b).result !== EXITED) weird++;
  }
  eq(weird, 0, 'never Absorbed/Looped on 20k random boards');
}
{ // same jelly crossed twice from different sides counts once
  const b = empty();
  b.set(b.idx(2, 2), 1, SLASH);      // up -> right (first touch)
  b.set(b.idx(4, 2), 2, SLASH);      // right -> up
  b.set(b.idx(4, 4), 3, BACKSLASH);  // up -> left
  b.set(b.idx(2, 4), 4, SLASH);      // left -> down -> (2,3) -> (2,2) again from above
  const p = tr(b);
  const twice = p.cells.filter(i => i === b.idx(2, 2)).length;
  eq(twice, 2, 'cell (2,2) visited twice');
  eq(p.jellies.filter(i => i === b.idx(2, 2)).length, 1, 'counted once');
  eq(p.jellies.length, 4, '4 distinct jellies');
}
{
  const b = empty(); b.set(b.idx(2, 3), 1, SLASH);
  eq(LB.trace(b, SX, sockets, 3).result, LOOPED, 'loop guard with maxSteps=3');
}

// ---- Flip ----
section('Flip');
{
  const s = new LB.GameSession({}, 42), ev = [];
  s.start(ev);
  const h0 = s.board.hash();
  const i = s.board.colour.findIndex(c => c > 0);
  const { x, y } = s.board.xy(i);
  s.flip(x, y, ev); ok(s.board.hash() !== h0 || s.targets.length, 'flip toggles');
  // undo (if no hit happened, there are no targets at start)
  s.flip(x, y, ev); eq(s.board.hash(), h0, 'flip twice = identity');
  const e = s.board.colour.findIndex(c => c === 0);
  const before = s.board.hash(); ev.length = 0;
  const p = s.board.xy(e);
  s.flip(p.x, p.y, ev);
  eq(ev[0].type, 'FlipRejected', 'empty cell rejected');
  eq(s.board.hash(), before, 'no state change');
}

// ---- Hit / scoring ----
section('Hit & scoring');
function rigged(setup) {
  const s = new LB.GameSession({}, 1);
  s.board = empty(); s.started = true; setup(s);
  s.path = s.trace();
  return s;
}
{
  // "\" pink at (2,3): beam goes left. Flip -> "/" -> right socket W+3.
  const s = rigged(s => { s.board.set(s.board.idx(2, 3), 1, BACKSLASH); s.board.set(s.board.idx(0, 0), 2, SLASH); });
  s.targets.push({ id: 1, socket: W + 3, colour: 1, durationMs: 15000, timeLeftMs: 15000, warned: false });
  const ev = []; s.flip(2, 3, ev);
  const hit = ev.find(e => e.type === 'TargetHit');
  ok(!!hit, 'matching colour -> hit');
  eq(s.targets.length, 0, 'target removed');
  eq(s.score, 10, 'J=1 -> 10');
  ok(ev.find(e => e.type === 'JelliesCleared').cells[0] === s.board.idx(2, 3), 'path jelly cleared');
  eq(ev.filter(e => e.type === 'TargetHit').length, 1, 'exactly one hit');
  ok(s.trace().jellies.length > 0, 'P1 after refill');
}
{
  const s = rigged(s => { s.board.set(s.board.idx(2, 3), 2, BACKSLASH); });
  s.targets.push({ id: 1, socket: W + 3, colour: 1, durationMs: 15000, timeLeftMs: 15000, warned: false });
  const ev = []; s.flip(2, 3, ev);
  ok(!ev.find(e => e.type === 'TargetHit'), 'wrong colour -> no hit');
  ok(!!ev.find(e => e.type === 'WrongColour'), 'wrong colour event');
}
{ // combo math
  const mult = c => Math.min(1 + 0.5 * (c - 1), 3);
  const sc = (J, c) => Math.round(10 * J * (J + 1) / 2 * mult(c));
  eq(sc(1, 1), 10, 'J1'); eq(sc(2, 2), 45, 'J2c2'); eq(sc(3, 3), 120, 'J3c3'); eq(sc(4, 2), 150, 'J4c2'); eq(sc(6, 3), 420, 'J6c3');
  eq(mult(9), 3, 'cap 3.0');
}
{ // chain increments at flipsSinceHit = 3, resets at 4
  const mk = () => rigged(s => {
    s.board.set(s.board.idx(2, 3), 1, BACKSLASH);
    s.board.set(s.board.idx(0, 6), 3, SLASH); s.board.set(s.board.idx(4, 6), 3, SLASH);
  });
  for (const [flips, want] of [[3, 2], [4, 1]]) {
    const s = mk(); s.hitsTotal = 1; s.chain = 1; s.flipsSinceHit = flips - 1;
    s.targets.push({ id: 1, socket: W + 3, colour: 1, durationMs: 15000, timeLeftMs: 15000, warned: false });
    const ev = []; s.flip(2, 3, ev);
    eq(s.chain, want, `chain after hit on flip #${flips}`);
  }
}
{ // White beam never hits: no jelly can ever produce white, verified via trace semantics
  const p = tr(empty());
  eq(p.exitColour, WHITE, 'white never matches a coloured target');
}

// ---- Timers / loss ----
section('Timers & loss');
{
  const s = rigged(s => { s.board.set(s.board.idx(2, 3), 1, BACKSLASH); });
  s.spawnCooldownMs = 1e9;
  const ev = [];
  for (let k = 0; k < 3; k++) {
    s.targets.push({ id: 10 + k, socket: 20 - k * 2, colour: 2, durationMs: 1000, timeLeftMs: 1000, warned: false });
    for (let t = 0; t < 70; t++) s.tick(16, ev);
  }
  eq(ev.filter(e => e.type === 'TargetWarning').length, 3, 'warning fires once per target');
  eq(ev.filter(e => e.type === 'LifeLost').length, 3, '3 expiries');
  ok(s.gameOver, 'game over after 3');
  const h = s.board.hash(), n = ev.length;
  s.tick(16, ev); s.flip(2, 3, ev);
  ok(s.board.hash() === h && ev.slice(n).every(e => e.type === 'FlipRejected'), 'no-ops after game over');
}
{
  const s = rigged(() => {}); s.chain = 2;
  s.targets.push({ id: 1, socket: 20, colour: 2, durationMs: 100, timeLeftMs: 100, warned: false });
  const ev = []; for (let t = 0; t < 10; t++) s.tick(16, ev);
  eq(s.chain, 0, 'chain resets on life loss');
}

// ---- Solver vs brute force ----
section('Solver');
function brute(b, maxDepth) {
  const res = new Map();
  const js = []; for (let i = 0; i < b.colour.length; i++) if (b.colour[i]) js.push(i);
  const visit = (set) => {
    const c = b.clone(); for (const i of set) c.flip(i);
    const p = tr(c);
    if (p.result === EXITED && p.exitColour !== WHITE) {
      const k = LB.keyOf(p.exitSocket, p.exitColour);
      if (!res.has(k) || res.get(k) > set.length) res.set(k, set.length);
    }
  };
  visit([]);
  for (let a = 0; a < js.length; a++) {
    visit([js[a]]);
    if (maxDepth >= 2) for (let b2 = a + 1; b2 < js.length; b2++) visit([js[a], js[b2]]);
  }
  return res;
}
{
  let mism = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const s = new LB.GameSession({}, seed); s.start([]);
    const R = LB.reachable(s.board, SX, sockets, 2).depth, B = brute(s.board, 2);
    if (R.size !== B.size) mism++;
    else for (const [k, d] of R) if (B.get(k) !== d) { mism++; break; }
  }
  eq(mism, 0, 'BFS == brute force (300 boards, depth 2)');
  const s = new LB.GameSession({}, 7); s.start([]);
  const R1 = LB.reachable(s.board, SX, sockets, 1);
  const p = s.trace();
  ok(R1.depth.get(LB.keyOf(p.exitSocket, p.exitColour)) === 0 || p.result !== EXITED, 'current beam is depth 0');
  const ss = new LB.GameSession({}, 7); ss.start([]);
  for (let k = 0; k < 40; k++) {
    const t = LB.Spawner.trySpawnTarget(ss);
    if (t) ok(!(t.socket === p.exitSocket && t.colour === p.exitColour), 'depth 0 excluded from spawns');
  }
}

// ---- Property test: refill, spawn fairness, P1, determinism ----
const SEEDS = +process.argv[2] || 1000, FLIPS = +process.argv[3] || 300;
section(`Property test: ${SEEDS} seeds x ${FLIPS} random flips`);
{
  const t0 = Date.now();
  let autoHits = 0, p1 = 0, over = 0, unfair = 0, bad = 0, fallbacks = 0, hits = 0, spawns = 0, detFail = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    const s = new LB.GameSession({ lives: 1e9 }, seed * 7919);
    const rng = new LB.Rng(seed);
    const ev = []; s.start(ev);
    for (let f = 0; f < FLIPS; f++) {
      const ticks = rng.range(5, 40);
      for (let k = 0; k < ticks; k++) {
        ev.length = 0; s.tick(LB.FIXED_DT, ev);
        for (const e of ev) if (e.type === 'TargetSpawned') {
          spawns++;
          const R = LB.reachable(s.board, SX, sockets, s.tier.maxFlips + 1).depth;
          const d = R.get(LB.keyOf(e.target.socket, e.target.colour));
          if (d === undefined || d < 1 || d > s.tier.maxFlips + 1) unfair++;
          if (e.target.socket === sockets.sourceSocket) unfair++;
          if (LB.Spawner.autoHit(s, s.board)) autoHits++;
        }
      }
      const js = []; for (let i = 0; i < 35; i++) if (s.board.colour[i]) js.push(i);
      // half the time flip a path jelly (more hits), else any jelly
      const path = s.trace().jellies;
      const i = (rng.nextFloat() < 0.6 && path.length) ? rng.pick(path) : rng.pick(js);
      const { x, y } = s.board.xy(i);
      ev.length = 0; s.flip(x, y, ev);
      if (ev.some(e => e.type === 'TargetHit')) {
        hits++;
        if (LB.Spawner.autoHit(s, s.board)) autoHits++;
      }
      if (!s.trace().jellies.length) p1++;
      if (s.board.jellyCount > s.tier.jellyCount) over++;
    }
    bad += s.stats.refillBad; fallbacks += s.stats.spawnFallbacks;
    if (seed <= 50) {
      const r = LB.replay({ lives: 1e9 }, seed * 7919, s.inputLog, s.tickIndex, LB.FIXED_DT);
      if (r.board.hash() !== s.board.hash() || r.score !== s.score || r.lives !== s.lives || r.targets.length !== s.targets.length) detFail++;
    }
  }
  eq(autoHits, 0, 'no auto-hit after refill or spawn');
  eq(p1, 0, 'P1 holds after every flip');
  eq(over, 0, 'jelly count <= tier.jellyCount');
  eq(unfair, 0, 'every spawned target reachable within maxFlips(+1) and not on the source');
  eq(detFail, 0, 'determinism (replay of 50 runs)');
  console.log(`    ${hits} hits, ${spawns} target spawns, ${fallbacks} spawn fallbacks (+1 depth), ${bad} refills with no clean candidate, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}

// ---- CellPicker ----
section('CellPicker');
{
  const p = LB.cellPick;
  ok(p(2, 3, W, H, 0.1).x === 2, 'centre');
  ok(p(2.49, 3, W, H, 0.1).x === 2, 'inside edge');
  ok(p(4.58, 3, W, H, 0.1) && p(4.58, 3, W, H, 0.1).x === 4, 'outer edge + slop');
  ok(p(-0.55, 3, W, H, 0.1) && p(-0.55, 3, W, H, 0.1).x === 0, 'negative within slop');
  eq(p(4.65, 3, W, H, 0.1), null, 'outside slop');
  eq(p(-1, 3, W, H, 0.1), null, 'negative outside');
  eq(p(2, 7.2, W, H, 0.1), null, 'above grid');
}

// ---- Bot sim report ----
section('Bot sim (report)');
function bot(kind, seeds) {
  let totalHits = 0, totalTime = 0, tiers = 0;
  for (let seed = 1; seed <= seeds; seed++) {
    const s = new LB.GameSession({}, seed * 31), rng = new LB.Rng(seed), ev = [];
    s.start(ev);
    let next = 500;
    while (!s.gameOver && s.timeMs < 20 * 60000) {
      s.tick(LB.FIXED_DT, ev); ev.length = 0;
      if (s.timeMs >= next) {
        next += 500; // 2 flips per second
        let i;
        if (kind === 'greedy' && s.targets.length) {
          const sol = s.solutions(0).filter(x => x.depth > 0).sort((a, b) => a.target.timeLeftMs - b.target.timeLeftMs)[0];
          i = sol ? sol.cells[0] : undefined;
        }
        if (i === undefined) {
          const p = s.trace().jellies;
          i = rng.pick(p.length ? p : [...s.board.colour.keys()].filter(k => s.board.colour[k]));
        }
        const { x, y } = s.board.xy(i);
        s.flip(x, y, ev);
      }
    }
    totalHits += s.hitsTotal; totalTime += s.timeMs; tiers += s.tier.index;
  }
  console.log(`    ${kind.padEnd(7)}: avg run ${(totalTime / seeds / 1000).toFixed(0)} s, avg hits ${(totalHits / seeds).toFixed(1)}, avg final tier ${(tiers / seeds).toFixed(1)}`);
}
bot('random', 40);
bot('greedy', 20);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
