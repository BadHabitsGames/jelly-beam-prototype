/* Jelly Beam: Core (GDD §2–§7, §11.3). Pure logic, no DOM.
 * Works as a classic <script> (window.LB) and in Node (module.exports). */
(function (root) {
  'use strict';

  // ---------- Directions & reflection (§2.1, §2.3) ----------
  const UP = 0, RIGHT = 1, DOWN = 2, LEFT = 3;
  const DX = [0, 1, 0, -1];
  const DY = [1, 0, -1, 0];
  const SLASH = 0, BACKSLASH = 1;
  // REFLECT[orient][incomingDir]
  const REFLECT = [
    [RIGHT, UP, LEFT, DOWN],  // "/"  : (dx,dy) -> (dy,dx)
    [LEFT, DOWN, RIGHT, UP],  // "\"  : (dx,dy) -> (-dy,-dx)
  ];
  const WHITE = 0;
  const EXITED = 'Exited', ABSORBED = 'Absorbed', LOOPED = 'Looped';

  function reflect(dir, orient) { return REFLECT[orient][dir]; }

  // ---------- RNG (§6.1) ----------
  // xoshiro128** seeded via splitmix32 (32-bit friendly stand-in for Pcg32).
  function rotl(x, k) { return (x << k) | (x >>> (32 - k)); }
  class Rng {
    constructor(seed) {
      let s = seed >>> 0;
      const sm = () => {
        s = (s + 0x9E3779B9) >>> 0;
        let z = s;
        z = Math.imul(z ^ (z >>> 16), 0x85EBCA6B);
        z = Math.imul(z ^ (z >>> 13), 0xC2B2AE35);
        return (z ^ (z >>> 16)) >>> 0;
      };
      this.a = sm(); this.b = sm(); this.c = sm(); this.d = sm();
      if (!(this.a | this.b | this.c | this.d)) this.a = 1;
    }
    nextUInt() {
      const r = Math.imul(rotl(Math.imul(this.b, 5), 7), 9) >>> 0;
      const t = this.b << 9;
      this.c ^= this.a; this.d ^= this.b; this.b ^= this.c; this.a ^= this.d;
      this.c ^= t; this.d = rotl(this.d, 11);
      return r;
    }
    nextFloat() { return this.nextUInt() / 4294967296; }
    range(min, maxExcl) { return min + Math.floor(this.nextFloat() * (maxExcl - min)); }
    pick(arr) { return arr[this.range(0, arr.length)]; }
    shuffle(arr) {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = this.range(0, i + 1);
        const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
      }
      return arr;
    }
  }

  // ---------- Sockets (§2.1) ----------
  class SocketMap {
    constructor(W, H, sourceX) {
      this.W = W; this.H = H;
      this.count = 2 * W + 2 * H;
      this.sourceSocket = sourceX;
    }
    socketAt(x, y) {
      const W = this.W, H = this.H;
      if (y === -1 && x >= 0 && x < W) return x;
      if (x === W && y >= 0 && y < H) return W + y;
      if (y === H && x >= 0 && x < W) return W + H + (W - 1 - x);
      if (x === -1 && y >= 0 && y < H) return 2 * W + H + (H - 1 - y);
      return -1;
    }
    socketPos(id) {
      const W = this.W, H = this.H;
      if (id < W) return { x: id, y: -1 };
      if (id < W + H) return { x: W, y: id - W };
      if (id < 2 * W + H) return { x: W - 1 - (id - W - H), y: H };
      return { x: -1, y: H - 1 - (id - 2 * W - H) };
    }
    /** Direction pointing out of the grid at this socket. */
    outward(id) {
      const W = this.W, H = this.H;
      if (id < W) return DOWN;
      if (id < W + H) return RIGHT;
      if (id < 2 * W + H) return UP;
      return LEFT;
    }
    ringDist(a, b) {
      const d = Math.abs(a - b) % this.count;
      return Math.min(d, this.count - d);
    }
  }

  // ---------- Board (§2.2) ----------
  // colour[i] 0 = empty, 1..5 = mirror jelly of that colour. orient[i] 0 "/" 1 "\".
  class Board {
    constructor(W, H) {
      this.W = W; this.H = H;
      this.colour = new Uint8Array(W * H);
      this.orient = new Uint8Array(W * H);
    }
    idx(x, y) { return y * this.W + x; }
    xy(i) { return { x: i % this.W, y: (i / this.W) | 0 }; }
    inGrid(x, y) { return x >= 0 && y >= 0 && x < this.W && y < this.H; }
    has(i) { return this.colour[i] !== 0; }
    set(i, colour, orient) { this.colour[i] = colour; this.orient[i] = orient; }
    clear(i) { this.colour[i] = 0; this.orient[i] = 0; }
    flip(i) { if (!this.colour[i]) return false; this.orient[i] ^= 1; return true; }
    clone() { const b = new Board(this.W, this.H); b.copyFrom(this); return b; }
    copyFrom(o) { this.colour.set(o.colour); this.orient.set(o.orient); }
    get jellyCount() { let n = 0; for (let i = 0; i < this.colour.length; i++) if (this.colour[i]) n++; return n; }
    emptyCells() { const r = []; for (let i = 0; i < this.colour.length; i++) if (!this.colour[i]) r.push(i); return r; }
    hash() { // FNV-1a 32
      let h = 0x811C9DC5;
      for (let i = 0; i < this.colour.length; i++) {
        h = Math.imul(h ^ this.colour[i], 0x01000193);
        h = Math.imul(h ^ this.orient[i], 0x01000193);
      }
      return (h >>> 0).toString(16).padStart(8, '0');
    }
  }

  // ---------- Beam tracing (§3) ----------
  /** verts[k] = {x,y,c}; segment k goes verts[k] -> verts[k+1] coloured verts[k].c.
   *  jellies = distinct jelly cell indices in first-touch order; cells = every cell visited. */
  function trace(b, sourceX, sockets, maxStepsOverride) {
    const W = b.W, H = b.H;
    let x = sourceX, y = 0, dir = UP, colour = WHITE;
    const verts = [{ x: sourceX, y: -1, c: WHITE }];
    const jellies = [], cells = [];
    const visited = new Uint8Array(W * H * 4);
    const maxSteps = maxStepsOverride || (4 * W * H + 1);
    let steps = 0, result, exitSocket = -1;
    for (;;) {
      if (x < 0 || y < 0 || x >= W || y >= H) {
        verts.push({ x, y, c: colour });
        exitSocket = sockets.socketAt(x, y);
        result = (x === sourceX && y === -1) ? ABSORBED : EXITED;
        break;
      }
      const i = y * W + x, k = i * 4 + dir;
      if (visited[k] || steps >= maxSteps) {
        result = LOOPED; exitSocket = -1;
        verts.push({ x, y, c: colour });
        break;
      }
      visited[k] = 1; steps++;
      cells.push(i);
      const c = b.colour[i];
      if (c) {
        colour = c;
        if (jellies.indexOf(i) < 0) jellies.push(i);
        dir = REFLECT[b.orient[i]][dir];
        verts.push({ x, y, c: colour });
      }
      x += DX[dir]; y += DY[dir];
    }
    return { verts, jellies, cells, exitSocket, exitColour: colour, result };
  }

  // ---------- Solver (§6.4) ----------
  const keyOf = (socket, colour) => socket * 8 + colour;
  /** BFS over flip sets. Returns { depth: Map(key -> min flips), sets: Map(key -> cells to flip), traces }. */
  function reachable(b, sourceX, sockets, maxDepth) {
    const depth = new Map(), sets = new Map();
    const scratch = b.clone();
    const queue = [[]];
    const seen = new Set(['']);
    let head = 0, traces = 0;
    while (head < queue.length) {
      const set = queue[head++];
      const d = set.length;
      for (const i of set) scratch.orient[i] ^= 1;
      const p = trace(scratch, sourceX, sockets); traces++;
      for (const i of set) scratch.orient[i] ^= 1;
      if (p.result === EXITED && p.exitColour !== WHITE) {
        const key = keyOf(p.exitSocket, p.exitColour);
        if (!depth.has(key)) { depth.set(key, d); sets.set(key, set); }
      }
      if (d < maxDepth) {
        for (const c of p.jellies) {
          if (set.indexOf(c) >= 0) continue; // removing a flip = a shallower, already-seen set
          const next = set.concat([c]).sort((u, v) => u - v);
          const k = next.join(',');
          if (!seen.has(k)) { seen.add(k); queue.push(next); }
        }
      }
    }
    return { depth, sets, traces };
  }

  function cellPick(gx, gy, W, H, slop) { // §4.2
    // nearest cell, clamped into the grid so the slop gives fat-finger tolerance at the outer edge
    const cx = Math.min(W - 1, Math.max(0, Math.round(gx)));
    const cy = Math.min(H - 1, Math.max(0, Math.round(gy)));
    if (Math.abs(gx - cx) > 0.5 + slop || Math.abs(gy - cy) > 0.5 + slop) return null;
    return { x: cx, y: cy };
  }

  // ---------- Tuning (§12) ----------
  const DEFAULT_TUNING = {
    gridW: 5, gridH: 7, sourceX: 2,
    lives: 3, lifeRegenEveryHits: 0,
    comboWindowFlips: 3, comboStep: 0.5, comboCap: 3.0, scoreUnit: 10,
    hitLockMs: 100, touchSlop: 0.10,
    firstTargetDelayMs: 600, targetSpawnGapMs: 2000, spawnDelayAfterHitMs: 500,
    spawnDelayAfterExpiryMs: 1000, spawnRetryMs: 250,
    warnMinMs: 3000, warnFraction: 0.25,
    refillAttempts: 8, neededColourBias: 0.4, initialBoardMinReachable: 3,
    tiers: [
      { minHits: 0,  maxTargets: 1, targetTimeMs: 15000, colours: 3, maxFlips: 1, preferDeepChance: 0.0, jellyCount: 12 },
      { minHits: 6,  maxTargets: 2, targetTimeMs: 14000, colours: 3, maxFlips: 2, preferDeepChance: 0.3, jellyCount: 13 },
      { minHits: 15, maxTargets: 2, targetTimeMs: 12000, colours: 4, maxFlips: 2, preferDeepChance: 0.5, jellyCount: 14 },
      { minHits: 30, maxTargets: 3, targetTimeMs: 11000, colours: 4, maxFlips: 2, preferDeepChance: 0.6, jellyCount: 15 },
      { minHits: 50, maxTargets: 3, targetTimeMs: 10000, colours: 5, maxFlips: 2, preferDeepChance: 0.7, jellyCount: 15 },
    ],
    lastTierTimeStepMs: 500, lastTierTimeStepHits: 10, lastTierTimeFloorMs: 7000,
    // Hit presentation (view + controller only; never affects the model)
    hitPulseCellsPerSec: 9,      // completion pulse speed along the beam
    hitPulseMinMs: 450, hitPulseMaxMs: 1100,
    popDelayMs: 200,             // pause between target burst and the first jelly pop
    popStaggerMs: 90,            // gap between jelly pops (path order)
    spawnStaggerMs: 45,
    pauseTimersDuringHit: true,  // target timers freeze and taps are ignored while the sequence plays
    // Open-question switches (§14)
    clearRule: 'path',   // Q3: 'path' = pop every jelly on the path, 'brush' = only the last (colouring) jelly
    maxColours: 5,       // Q8: cap palette size
    zenTimers: false,    // Q2: target timers run only for zenWindowMs after each flip
    zenWindowMs: 2500,
  };

  function tierFor(cfg, hits) {
    let idx = 0;
    for (let i = 0; i < cfg.tiers.length; i++) if (hits >= cfg.tiers[i].minHits) idx = i;
    const d = cfg.tiers[idx];
    let time = d.targetTimeMs;
    if (idx === cfg.tiers.length - 1 && cfg.lastTierTimeStepMs > 0) {
      time = Math.max(cfg.lastTierTimeFloorMs,
        time - cfg.lastTierTimeStepMs * Math.floor((hits - d.minHits) / cfg.lastTierTimeStepHits));
    }
    return {
      index: idx + 1, minHits: d.minHits, maxTargets: d.maxTargets, targetTimeMs: time,
      colours: Math.max(2, Math.min(d.colours, cfg.maxColours)), maxFlips: d.maxFlips,
      preferDeepChance: d.preferDeepChance, jellyCount: d.jellyCount,
    };
  }
  const palette = (tier) => { const p = []; for (let c = 1; c <= tier.colours; c++) p.push(c); return p; };

  // ---------- Spawner (§6.2–§6.4) ----------
  const Spawner = {
    autoHit(s, b) {
      const p = trace(b, s.sourceX, s.sockets);
      if (p.result !== EXITED) return false;
      for (const t of s.targets) if (t.socket === p.exitSocket && t.colour === p.exitColour) return true;
      return false;
    },

    pickColour(s) {
      const pal = palette(s.tier);
      if (s.targets.length && s.rng.nextFloat() < s.cfg.neededColourBias) {
        const live = s.targets.map(t => t.colour).filter(c => pal.indexOf(c) >= 0);
        if (live.length) return s.rng.pick(live);
      }
      return s.rng.pick(pal);
    },

    /** If the path touches no jelly, place one in the source column. Returns the spawn or null. */
    ensurePathHasJelly(s, b) {
      const p = trace(b, s.sourceX, s.sockets);
      if (p.jellies.length) return null;
      const pal = palette(s.tier);
      const rows = s.rng.shuffle([...Array(b.H).keys()]);
      for (const y of rows) {
        const i = b.idx(s.sourceX, y);
        if (b.colour[i]) continue;
        const combos = [];
        for (const o of [SLASH, BACKSLASH]) for (const c of pal) combos.push([c, o]);
        s.rng.shuffle(combos);
        for (const [c, o] of combos) {
          b.set(i, c, o);
          if (!this.autoHit(s, b)) return { i, colour: c, orient: o };
          b.clear(i);
        }
      }
      s.stats.ensureFailures++;
      return null;
    },

    fillInitial(s) {
      const b = s.board, pal = palette(s.tier);
      const n = Math.min(s.tier.jellyCount, b.W * b.H);
      for (let attempt = 0; attempt < 50; attempt++) {
        b.colour.fill(0); b.orient.fill(0);
        const cells = s.rng.shuffle([...Array(b.W * b.H).keys()]).slice(0, n);
        for (const i of cells) b.set(i, s.rng.pick(pal), s.rng.range(0, 2));
        const p = trace(b, s.sourceX, s.sockets);
        if (!p.jellies.length) continue;
        const R = reachable(b, s.sourceX, s.sockets, 1);
        let within1 = 0;
        for (const d of R.depth.values()) if (d <= 1) within1++;
        if (within1 >= s.cfg.initialBoardMinReachable) return;
      }
      // fallback: make room in case the board is full, then guarantee P1
      if (!trace(b, s.sourceX, s.sockets).jellies.length) {
        const occupied = []; for (let i = 0; i < b.colour.length; i++) if (b.colour[i]) occupied.push(i);
        if (occupied.length >= n) b.clear(s.rng.pick(occupied));
        this.ensurePathHasJelly(s, b);
      }
    },

    countReachableTargets(s, b) {
      if (!s.targets.length) return 0;
      const R = reachable(b, s.sourceX, s.sockets, s.tier.maxFlips);
      let n = 0;
      for (const t of s.targets) {
        const d = R.depth.get(keyOf(t.socket, t.colour));
        if (d !== undefined && d >= 1) n++;
      }
      return n;
    },

    /** §6.3. Mutates s.board, returns the spawns [{i, colour, orient}] in placement order. */
    refillAfterHit(s) {
      const need = s.tier.jellyCount - s.board.jellyCount;
      let best = null, bestScore = -2, bestSpawns = [];
      for (let attempt = 0; attempt < s.cfg.refillAttempts; attempt++) {
        const cand = s.board.clone();
        const spawns = [];
        for (let k = 0; k < need; k++) {
          const empties = cand.emptyCells();
          if (!empties.length) break;
          let placed = false;
          for (let r = 0; r < 7 && !placed; r++) { // first try + 6 retries
            const i = s.rng.pick(empties), c = this.pickColour(s), o = s.rng.range(0, 2);
            cand.set(i, c, o);
            if (!this.autoHit(s, cand)) { spawns.push({ i, colour: c, orient: o }); placed = true; }
            else cand.clear(i);
          }
          if (!placed) { // a jelly off the beam never changes the beam
            const on = new Set(trace(cand, s.sourceX, s.sockets).cells);
            const off = empties.filter(i => !on.has(i));
            if (off.length) {
              const i = s.rng.pick(off), c = this.pickColour(s), o = s.rng.range(0, 2);
              cand.set(i, c, o); spawns.push({ i, colour: c, orient: o });
            }
          }
        }
        // P1: if the path is empty, make room (every jelly is off-path then) and add one in the source column
        if (!trace(cand, s.sourceX, s.sockets).jellies.length) {
          if (cand.jellyCount >= s.tier.jellyCount && spawns.length) {
            const drop = spawns.pop(); cand.clear(drop.i);
          }
          const e = this.ensurePathHasJelly(s, cand);
          if (e) spawns.push(e);
        }
        // The clear itself may have left the beam resting on a matching target: redirect it.
        if (this.autoHit(s, cand)) this.fixAutoHit(s, cand, spawns);
        const bad = this.autoHit(s, cand) || !trace(cand, s.sourceX, s.sockets).jellies.length;
        const score = bad ? -1 : this.countReachableTargets(s, cand);
        if (score > bestScore) { best = cand; bestScore = score; bestSpawns = spawns; }
        if (!bad && score === s.targets.length) break;
      }
      if (bestScore < 0) s.stats.refillBad++;
      s.board.copyFrom(best);
      return bestSpawns;
    },

    fixAutoHit(s, b, spawns) {
      const pal = palette(s.tier);
      const p = trace(b, s.sourceX, s.sockets);
      if (b.jellyCount >= s.tier.jellyCount) {
        // swap: drop one of our own fresh spawns that is off the path to make room
        const on = new Set(p.cells);
        const k = spawns.findIndex(sp => !on.has(sp.i));
        if (k < 0) return false;
        b.clear(spawns[k].i); spawns.splice(k, 1);
      }
      for (const i of p.cells) {
        if (b.colour[i]) continue;
        for (const o of [SLASH, BACKSLASH]) for (const c of pal) {
          b.set(i, c, o);
          if (!this.autoHit(s, b)) { spawns.push({ i, colour: c, orient: o }); return true; }
          b.clear(i);
        }
      }
      return false;
    },

    /** §6.4. Returns the new target or null. */
    trySpawnTarget(s) {
      const tier = s.tier;
      const used = new Set(s.targets.map(t => t.socket));
      const collect = (R, adjacency) => {
        const out = [];
        for (const [key, d] of R.depth) {
          if (d < 1) continue;
          const socket = key >> 3, colour = key & 7;
          if (socket === s.sockets.sourceSocket || used.has(socket) || colour > tier.colours) continue;
          if (adjacency && s.targets.some(t => s.sockets.ringDist(t.socket, socket) <= 1)) continue;
          out.push({ socket, colour, d });
        }
        out.sort((a, b2) => a.socket - b2.socket || a.colour - b2.colour); // determinism
        return out;
      };
      let depthUsed = tier.maxFlips;
      let R = reachable(s.board, s.sourceX, s.sockets, depthUsed);
      let cands = collect(R, true);
      if (!cands.length) cands = collect(R, false);
      if (!cands.length) {
        depthUsed = tier.maxFlips + 1;
        R = reachable(s.board, s.sourceX, s.sockets, depthUsed);
        cands = collect(R, true);
        if (!cands.length) cands = collect(R, false);
        if (cands.length) s.stats.spawnFallbacks++;
      }
      if (!cands.length) { s.stats.spawnFails++; return null; }
      if (s.rng.nextFloat() < tier.preferDeepChance) {
        const deep = cands.filter(c => c.d === depthUsed);
        if (deep.length) cands = deep;
      }
      const shown = new Set(s.targets.map(t => t.colour));
      let total = 0;
      const w = cands.map(c => { const v = shown.has(c.colour) ? 1 : 2; total += v; return v; });
      let r = s.rng.nextFloat() * total, pick = cands[cands.length - 1];
      for (let k = 0; k < cands.length; k++) { r -= w[k]; if (r < 0) { pick = cands[k]; break; } }
      return {
        id: s.nextTargetId++, socket: pick.socket, colour: pick.colour,
        durationMs: tier.targetTimeMs, timeLeftMs: tier.targetTimeMs, warned: false, spawnDepth: pick.d,
      };
    },
  };

  // ---------- Session (§5) ----------
  class GameSession {
    constructor(tuning, seed) {
      const cfg = this.cfg = Object.assign({}, DEFAULT_TUNING, tuning || {});
      this.seed = seed >>> 0;
      this.rng = new Rng(this.seed);
      this.W = cfg.gridW; this.H = cfg.gridH; this.sourceX = cfg.sourceX;
      this.sockets = new SocketMap(this.W, this.H, this.sourceX);
      this.board = new Board(this.W, this.H);
      this.path = null;
      this.targets = [];
      this.nextTargetId = 1;
      this.score = 0; this.lives = cfg.lives; this.chain = 0;
      this.hitsTotal = 0; this.flipsSinceHit = 0; this.flipsTotal = 0;
      this.tier = tierFor(cfg, 0);
      this.gameOver = false; this.paused = false; this.started = false;
      this.spawnCooldownMs = cfg.firstTargetDelayMs; this.spawnFailed = false;
      this.tickIndex = 0; this.msSinceFlip = 1e9; this.timeMs = 0;
      this.inputLog = [];
      this.stats = { autoHits: 0, spawnFallbacks: 0, spawnFails: 0, refillBad: 0, ensureFailures: 0, bestChain: 0, longestPath: 0 };
    }

    trace(b) { return trace(b || this.board, this.sourceX, this.sockets); }
    targetAt(socket) { for (const t of this.targets) if (t.socket === socket) return t; return null; }
    warnThresholdMs(t) { return Math.max(this.cfg.warnMinMs, this.cfg.warnFraction * t.durationMs); }

    start(ev) {
      Spawner.fillInitial(this);
      this.path = this.trace();
      this.started = true;
      ev.push({ type: 'Started' });
      ev.push({ type: 'BeamChanged', path: this.path, exitChanged: true });
    }

    pause(p) { this.paused = !!p; }

    flip(x, y, ev) {
      if (this.gameOver || this.paused || !this.board.inGrid(x, y) || !this.board.colour[this.board.idx(x, y)]) {
        ev.push({ type: 'FlipRejected', x, y });
        return;
      }
      const i = this.board.idx(x, y);
      this.inputLog.push([this.tickIndex, x, y]);
      const prev = this.path;
      const prevMatch = prev.result === EXITED ? this.targetAt(prev.exitSocket) : null;
      this.board.flip(i);
      this.flipsSinceHit++; this.flipsTotal++; this.msSinceFlip = 0;
      ev.push({ type: 'JellyFlipped', x, y, i, orient: this.board.orient[i] });
      const path = this.path = this.trace();
      ev.push({ type: 'BeamChanged', path, exitChanged: path.exitSocket !== prev.exitSocket || path.exitColour !== prev.exitColour });
      if (this.spawnFailed) this.spawnCooldownMs = Math.min(this.spawnCooldownMs, 0);

      if (path.result !== EXITED) return;
      const t = this.targetAt(path.exitSocket);
      if (!t) return;
      if (t.colour !== path.exitColour) { ev.push({ type: 'WrongColour', target: t }); return; }
      if (prevMatch === t && prev.exitColour === t.colour) { // beam was already resting on it: never award (§5.1)
        this.stats.autoHits++;
        return;
      }
      // ---- hit ----
      const J = path.jellies.length;
      this.chain = (this.hitsTotal > 0 && this.flipsSinceHit <= this.cfg.comboWindowFlips) ? this.chain + 1 : 1;
      const mult = Math.min(1 + this.cfg.comboStep * (this.chain - 1), this.cfg.comboCap);
      const delta = Math.round(this.cfg.scoreUnit * J * (J + 1) / 2 * mult);
      this.score += delta;
      this.stats.bestChain = Math.max(this.stats.bestChain, this.chain);
      this.stats.longestPath = Math.max(this.stats.longestPath, J);
      this.targets.splice(this.targets.indexOf(t), 1);
      ev.push({ type: 'TargetHit', target: t, path, J, delta, chain: this.chain, mult });
      const cleared = this.cfg.clearRule === 'brush'
        ? [path.verts[path.verts.length - 2]].map(v => this.board.idx(v.x, v.y))
        : path.jellies.slice();
      for (const c of cleared) this.board.clear(c);
      ev.push({ type: 'JelliesCleared', cells: cleared });
      this.hitsTotal++; this.flipsSinceHit = 0;
      const nt = tierFor(this.cfg, this.hitsTotal);
      const tierUp = nt.index !== this.tier.index;
      this.tier = nt;
      if (tierUp) ev.push({ type: 'TierChanged', tier: nt });
      if (this.cfg.lifeRegenEveryHits > 0 && this.hitsTotal % this.cfg.lifeRegenEveryHits === 0 && this.lives < this.cfg.lives) {
        this.lives++; ev.push({ type: 'LifeGained', lives: this.lives });
      }
      const spawns = Spawner.refillAfterHit(this);
      const clearedSet = new Set(cleared);
      for (const sp of spawns) ev.push({ type: 'JellySpawned', i: sp.i, colour: sp.colour, orient: sp.orient, wasCleared: clearedSet.has(sp.i) });
      this.path = this.trace();
      ev.push({ type: 'BeamChanged', path: this.path, afterHit: true, exitChanged: true });
      if (Spawner.autoHit(this, this.board)) this.stats.autoHits++;
      this.spawnCooldownMs = Math.max(this.spawnCooldownMs, this.cfg.spawnDelayAfterHitMs);
    }

    tick(dt, ev) {
      if (this.gameOver || this.paused || !this.started) return;
      dt = Math.min(dt, 100);
      this.tickIndex++; this.timeMs += dt; this.msSinceFlip += dt;
      const timersRun = !this.cfg.zenTimers || this.msSinceFlip <= this.cfg.zenWindowMs;
      for (const t of this.targets.slice()) {
        if (timersRun) t.timeLeftMs -= dt;
        if (!t.warned && t.timeLeftMs <= this.warnThresholdMs(t)) { t.warned = true; ev.push({ type: 'TargetWarning', target: t }); }
        if (t.timeLeftMs <= 0) {
          this.expire(t, ev);
          if (this.gameOver) return;
        }
      }
      if (this.targets.length < this.tier.maxTargets) {
        this.spawnCooldownMs -= dt;
        if (this.spawnCooldownMs <= 0) this.spawnTargetNow(ev);
      }
    }

    expire(t, ev) {
      this.targets.splice(this.targets.indexOf(t), 1);
      this.lives--; this.chain = 0;
      ev.push({ type: 'TargetExpired', target: t });
      ev.push({ type: 'LifeLost', lives: this.lives });
      if (this.lives <= 0) { this.gameOver = true; ev.push({ type: 'GameOver', score: this.score }); return; }
      this.spawnCooldownMs = Math.max(this.spawnCooldownMs, this.cfg.spawnDelayAfterExpiryMs);
    }

    spawnTargetNow(ev) {
      const t = Spawner.trySpawnTarget(this);
      if (t) {
        this.targets.push(t);
        this.spawnCooldownMs = this.cfg.targetSpawnGapMs; this.spawnFailed = false;
        ev.push({ type: 'TargetSpawned', target: t });
      } else {
        this.spawnCooldownMs = this.cfg.spawnRetryMs; this.spawnFailed = true;
      }
      return t;
    }

    /** Debug: min flips + which cells to flip, per live target. */
    solutions(extraDepth) {
      const R = reachable(this.board, this.sourceX, this.sockets, this.tier.maxFlips + (extraDepth || 1));
      return this.targets.map(t => {
        const key = keyOf(t.socket, t.colour);
        return { target: t, depth: R.depth.has(key) ? R.depth.get(key) : -1, cells: R.sets.get(key) || [] };
      });
    }
  }

  /** Replays a run: same seed + same log -> same state (§5.5 determinism contract). */
  function replay(tuning, seed, log, endTick, dtMs) {
    const s = new GameSession(tuning, seed), ev = [];
    s.start(ev);
    for (const [ti, x, y] of log) {
      while (s.tickIndex < ti && !s.gameOver) s.tick(dtMs, ev);
      s.flip(x, y, ev);
    }
    while (s.tickIndex < endTick && !s.gameOver) s.tick(dtMs, ev);
    return s;
  }

  const LB = {
    UP, RIGHT, DOWN, LEFT, DX, DY, SLASH, BACKSLASH, WHITE, EXITED, ABSORBED, LOOPED,
    reflect, Rng, SocketMap, Board, trace, reachable, keyOf, cellPick,
    DEFAULT_TUNING, tierFor, palette, Spawner, GameSession, replay,
    FIXED_DT: 16,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = LB;
  else root.LB = LB;
})(typeof window !== 'undefined' ? window : globalThis);
