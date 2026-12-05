/* GameView: BoardView / JellyView / BeamView / TargetView / FeedbackController (GDD §8, §9, §11.3).
 * Canvas 2D stand-in for the URP scene. Driven only by session events; it never mutates the model. */
(function () {
  'use strict';
  const { DX, DY } = LB;

  // ---------- palette (§9.1) ----------
  const HEX = ['#F4F7FF', '#FF3D8B', '#2EE6FF', '#9BFF3A', '#FFB020', '#B266FF'];
  const rgbOf = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  const RGB = HEX.map(rgbOf);
  const TILE = rgbOf('#1E1A45'), RIM = rgbOf('#2E2866'), SOCKET = rgbOf('#2A2560'), RED = rgbOf('#FF3B3B');
  const SHAPES = [null, 'circle', 'triangle', 'square', 'diamond', 'star'];
  const css = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
  const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const WHITE = [255, 255, 255], BLACK = [0, 0, 0];
  const desat = (c, k) => { const l = c[0] * 0.299 + c[1] * 0.587 + c[2] * 0.114; return mix(c, [l, l, l], k); };
  const FONT = "ui-rounded, 'Nunito', 'Varela Round', 'Arial Rounded MT Bold', system-ui, sans-serif";

  // ---------- easing ----------
  const clamp01 = (t) => t < 0 ? 0 : t > 1 ? 1 : t;
  const outQuad = (t) => 1 - (1 - t) * (1 - t);
  const outCubic = (t) => 1 - Math.pow(1 - t, 3);
  const outBack = (t, s = 1.70158) => { const c3 = s + 1; return 1 + c3 * Math.pow(t - 1, 3) + s * Math.pow(t - 1, 2); };
  const inBack = (t, s = 1.70158) => (s + 1) * t * t * t - s * t * t;

  // ---------- glow sprites ----------
  const glowCache = new Map();
  function glowSprite(rgb) {
    const k = rgb.join(',');
    if (glowCache.has(k)) return glowCache.get(k);
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext('2d');
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, css(rgb, 1)); gr.addColorStop(0.25, css(rgb, 0.55)); gr.addColorStop(1, css(rgb, 0));
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    glowCache.set(k, c);
    return c;
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.arcTo(x + w, y, x + w, y + r, r);
    ctx.lineTo(x + w, y + h - r); ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
    ctx.lineTo(x + r, y + h); ctx.arcTo(x, y + h, x, y + h - r, r);
    ctx.lineTo(x, y + r); ctx.arcTo(x, y, x + r, y, r); ctx.closePath();
  }

  function shapePath(ctx, shape, r) {
    ctx.beginPath();
    switch (shape) {
      case 'circle': ctx.arc(0, 0, r, 0, Math.PI * 2); break;
      case 'triangle': ctx.moveTo(0, -r * 1.1); ctx.lineTo(r * 1.0, r * 0.7); ctx.lineTo(-r * 1.0, r * 0.7); ctx.closePath(); break;
      case 'square': ctx.rect(-r * 0.85, -r * 0.85, r * 1.7, r * 1.7); break;
      case 'diamond': ctx.moveTo(0, -r * 1.15); ctx.lineTo(r * 0.85, 0); ctx.lineTo(0, r * 1.15); ctx.lineTo(-r * 0.85, 0); ctx.closePath(); break;
      case 'star':
        for (let k = 0; k < 10; k++) {
          const a = -Math.PI / 2 + k * Math.PI / 5, rr = k % 2 ? r * 0.48 : r * 1.15;
          if (k === 0) ctx.moveTo(Math.cos(a) * rr, Math.sin(a) * rr); else ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
        }
        ctx.closePath(); break;
    }
  }

  class GameView {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.now = performance.now();
      this.session = null;
      this.jelly = [];          // cell -> live sprite
      this.popping = [];
      this.targets = new Map(); // target id -> view
      this.particles = [];
      this.popups = [];
      this.timers = [];
      this.tiles = [];
      this.beam = null; this.beamSegKeys = new Set(); this.beamFlash = [];
      this.frozen = null; this.pendingBeam = null;
      this.shake = { amp: 0, t0: 0, dur: 1 };
      this.bloomT0 = -1e9; this.redT0 = -1e9; this.banner = null; this.shimmerT0 = -1e9;
      this.gameOverT0 = null;
      this.hintCell = null; this.solution = [];
      this.sparkAcc = 0;
      this.colourBlindBold = false;
      this.lastHitJ = 0; this.spawnIdx = 0; this.hitSeq = null;
      this.stars = Array.from({ length: 90 }, () => ({ x: Math.random(), y: Math.random(), r: Math.random() * 1.4 + 0.4, p: Math.random() * 6.28 }));
      this.resize();
    }

    // ---------- layout (§9.5) ----------
    resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const r = this.canvas.getBoundingClientRect();
      this.w = r.width; this.h = r.height; this.dpr = dpr;
      this.canvas.width = Math.round(r.width * dpr); this.canvas.height = Math.round(r.height * dpr);
      this.layout();
    }
    layout() {
      const W = this.session ? this.session.W : 5, H = this.session ? this.session.H : 7;
      const bw = W + 2.6, bh = H + 2.6;
      this.cell = Math.min(this.w / bw, (this.h * 0.64) / bh);
      const cx = this.w / 2, cy = this.h * 0.56;
      this.ox = cx - (W - 1) / 2 * this.cell;
      this.oy = cy + (H - 1) / 2 * this.cell;
    }
    cellPos(x, y) { return { x: this.ox + x * this.cell, y: this.oy - y * this.cell }; }
    socketPos(id) {
      const s = this.session.sockets, p = s.socketPos(id), d = s.outward(id);
      return this.cellPos(p.x - DX[d] + DX[d] * 0.85, p.y - DY[d] + DY[d] * 0.85);
    }
    vertPos(v) {
      const s = this.session;
      if (s.board.inGrid(v.x, v.y)) return this.cellPos(v.x, v.y);
      const id = s.sockets.socketAt(v.x, v.y);
      return id >= 0 ? this.socketPos(id) : this.cellPos(v.x, v.y);
    }
    toGrid(px, py) { return { gx: (px - this.ox) / this.cell, gy: (this.oy - py) / this.cell }; }

    // ---------- binding ----------
    bind(session) {
      this.session = session;
      this.layout();
      this.jelly = []; this.popping = []; this.targets.clear();
      this.particles.length = 0; this.popups.length = 0; this.timers.length = 0;
      this.frozen = null; this.pendingBeam = null; this.beam = null; this.beamSegKeys = new Set();
      this.gameOverT0 = null; this.hintCell = null; this.solution = []; this.banner = null;
      this.tiles = Array.from({ length: session.W * session.H }, () => ({ ripple: -1e9 }));
      const b = session.board;
      for (let i = 0; i < b.colour.length; i++) if (b.colour[i]) this.jelly[i] = this.makeJelly(i, b.colour[i], b.orient[i], this.now + 60 + i * 12);
      if (session.path) this.setBeam(session.path, false);
    }

    makeJelly(i, colour, orient, spawnAt) {
      const a = orient ? 135 : 45;
      return {
        i, colour, orient, angle: a, from: a, to: a, flipT0: -1e9,
        ex: 0, ey: 0, vx: 0, vy: 0, spawnAt, spawned: false, popAt: null,
      };
    }
    impulse(j, k = 1) { j.ex = -0.15 * k; j.ey = 0.15 * k; j.vx = 0; j.vy = 0; }
    later(ms, fn) { this.timers.push({ at: this.now + ms, fn }); }

    // ---------- events ----------
    handle(events) {
      const A = window.AudioFX, Hp = window.Haptics, s = this.session;
      for (const e of events) {
        switch (e.type) {
          case 'Started': break;
          case 'JellyFlipped': {
            const j = this.jelly[e.i];
            if (!j) break;
            j.orient = e.orient;
            j.from = j.angle; j.to += 90; j.flipT0 = this.now; // retarget, never queue
            this.impulse(j);
            const p = this.cellPos(e.x, e.y);
            this.burst(p.x, p.y, RGB[j.colour], 4, 1.6, 300, 0);
            A.flip(j.colour); Hp.light();
            break;
          }
          case 'FlipRejected':
            if (s.board.inGrid(e.x, e.y)) this.tiles[s.board.idx(e.x, e.y)].ripple = this.now;
            break;
          case 'BeamChanged':
            if (e.afterHit) { this.pendingBeam = e.path; }
            else {
              if (this.frozen) { this.frozen = null; this.pendingBeam = null; }
              this.setBeam(e.path, true);
              if (e.exitChanged) A.zzt();
            }
            break;
          case 'WrongColour': {
            const tv = this.targets.get(e.target.id);
            if (tv) tv.shakeT0 = this.now;
            const p = this.socketPos(e.target.socket);
            this.burst(p.x, p.y, [120, 120, 140], 6, 1.2, 250, 0);
            A.thud();
            break;
          }
          case 'TargetHit': {
            const cfg = s.cfg, J = e.J, path = e.path;
            // distance along the beam (in cells) at every vertex
            const pts = path.verts.map(v => this.vertPos(v));
            const cum = [0];
            for (let k = 1; k < pts.length; k++) cum.push(cum[k - 1] + Math.hypot(pts[k].x - pts[k - 1].x, pts[k].y - pts[k - 1].y) / this.cell);
            const len = cum[cum.length - 1];
            const T = Math.max(cfg.hitPulseMinMs, Math.min(cfg.hitPulseMaxMs, len / cfg.hitPulseCellsPerSec * 1000));
            const popStart = T + cfg.popDelayMs;
            this.hitSeq = { t0: this.now, T, popStart, J, path, pts, cum, len,
              end: popStart + cfg.popStaggerMs * Math.max(0, J - 1) + 260 };
            this.lastHitJ = J; this.spawnIdx = 0;
            this.frozen = { path, until: this.now + popStart + cfg.popStaggerMs * Math.max(0, J - 1) + 60 };
            this.setBeam(path, false);
            // each jelly bumps as the pulse passes through it
            const at = (d) => T * Math.pow(d / len, 1 / 1.25); // inverse of the pulse easing
            path.verts.forEach((v, k) => {
              if (k === 0 || k === path.verts.length - 1) return;
              const j = this.jelly[s.board.idx(v.x, v.y)];
              const p = pts[k], col = RGB[v.c];
              this.later(at(cum[k]), () => {
                if (j) this.impulse(j, 0.8);
                this.burst(p.x, p.y, mix(col, WHITE, 0.4), 6, 1.8, 300, 0);
                A.pop(Math.min(k - 1, 8), 0);
              });
            });
            // target swells while the pulse approaches, bursts on arrival
            const tv = this.targets.get(e.target.id);
            if (tv) { tv.state = 'hit'; tv.stateT0 = this.now + T - 80; }
            const p = this.socketPos(e.target.socket), col = RGB[e.target.colour];
            const label = e.chain >= 2 ? `×${e.mult.toFixed(1).replace(/\.0$/, '')}` : '';
            this.later(T, () => {
              this.burst(p.x, p.y, col, 24, 3.4, 650, 2, 'shard');
              this.ring(p.x, p.y, col, 1.3);
              this.bloomT0 = this.now;
              this.shakeIt(0.06, 140);
              A.chime(e.target.colour); Hp.medium();
              this.popups.push({ x: p.x, y: p.y, text: `+${e.delta}`, sub: label, col, t0: this.now });
              if (e.chain >= 2) A.whoosh(e.chain);
              if (e.chain >= 3) Hp.pattern([10, 40, 10]);
            });
            break;
          }
          case 'JelliesCleared':
            e.cells.forEach((c, k) => {
              const j = this.jelly[c];
              if (!j) return;
              this.jelly[c] = undefined;
              const delay = this.hitSeq.popStart + s.cfg.popStaggerMs * k;
              j.popAt = this.now + delay;
              this.popping.push(j);
              this.later(delay, () => {
                const p = this.cellPos(c % s.W, (c / s.W) | 0);
                this.burst(p.x, p.y, RGB[j.colour], 10, 3.5, 500, 4);
                if (k < 4) Hp.light();
              });
              A.pop(k, delay);
            });
            break;
          case 'JellySpawned': {
            const hs = this.hitSeq;
            const base = e.wasCleared ? hs.popStart + s.cfg.popStaggerMs * hs.J : hs.popStart;
            const delay = base + s.cfg.spawnStaggerMs * this.spawnIdx++;
            const j = this.makeJelly(e.i, e.colour, e.orient, this.now + delay);
            this.jelly[e.i] = j;
            const p = this.cellPos(e.i % s.W, (e.i / s.W) | 0);
            this.later(delay, () => this.burst(p.x, p.y, WHITE, 5, 1.2, 350, 0));
            A.plip(delay);
            break;
          }
          case 'TargetSpawned': {
            this.targets.set(e.target.id, { t: e.target, state: 'spawn', stateT0: this.now, shakeT0: -1e9, lastSec: Math.ceil(e.target.timeLeftMs / 1000) });
            const p = this.socketPos(e.target.socket);
            this.ring(p.x, p.y, RGB[e.target.colour], 0.6);
            A.targetSpawn(e.target.colour);
            break;
          }
          case 'TargetWarning': Hp.light(); break;
          case 'TargetExpired': {
            const tv = this.targets.get(e.target.id);
            if (tv) { tv.state = 'expire'; tv.stateT0 = this.now; }
            const p = this.socketPos(e.target.socket);
            this.burst(p.x, p.y, [150, 150, 165], 14, 2.4, 500, 3, 'shard');
            this.redT0 = this.now;
            A.crack(); Hp.heavy(40);
            break;
          }
          case 'TierChanged':
            this.banner = { text: 'LEVEL UP', sub: `TIER ${e.tier.index}`, t0: this.now };
            this.shimmerT0 = this.now;
            A.arpeggio(); Hp.pattern([20, 60, 20]);
            break;
          case 'LifeGained': A.lifeGain(); break;
          case 'GameOver':
            this.gameOverT0 = this.now;
            A.powerDown(); Hp.heavy(60);
            break;
        }
      }
    }

    setBeam(path, flash) {
      const keys = new Set();
      const flashes = [];
      for (let k = 0; k < path.verts.length - 1; k++) {
        const a = path.verts[k], b = path.verts[k + 1];
        const key = `${a.x},${a.y},${b.x},${b.y},${a.c}`;
        keys.add(key);
        flashes.push(flash && !this.beamSegKeys.has(key) ? this.now : -1e9);
      }
      this.beam = path; this.beamSegKeys = keys; this.beamFlash = flashes;
    }

    // ---------- FX helpers ----------
    burst(x, y, col, n, speed, life, gravity, kind = 'dot') {
      const c = this.cell;
      for (let k = 0; k < n; k++) {
        if (this.particles.length > 700) this.particles.shift();
        const a = Math.random() * Math.PI * 2, v = (0.4 + Math.random() * 0.6) * speed * c;
        this.particles.push({
          x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - (gravity ? 0.6 * c : 0), g: gravity * c,
          life, t0: this.now, size: (kind === 'shard' ? 0.07 : 0.045 + Math.random() * 0.04) * c,
          col, kind, rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 12,
        });
      }
    }
    ring(x, y, col, scale = 1) { this.particles.push({ x, y, vx: 0, vy: 0, g: 0, life: 380, t0: this.now, size: 0.9 * scale * this.cell, col, kind: 'ring' }); }
    shakeIt(u, ms) { this.shake = { amp: u * this.cell, t0: this.now, dur: ms }; }

    // ---------- per-frame ----------
    update(dt) {
      this.now += dt;
      const now = this.now, s = this.session;
      // timers
      if (this.timers.length) {
        const due = this.timers.filter(t => t.at <= now);
        if (due.length) { this.timers = this.timers.filter(t => t.at > now); due.forEach(t => t.fn()); }
      }
      if (this.frozen && now >= this.frozen.until) {
        this.frozen = null;
        if (this.pendingBeam) { this.setBeam(this.pendingBeam, true); this.pendingBeam = null; }
      }
      // jellies: spring + spawn jiggle
      const sec = Math.min(dt, 50) / 1000, k = 400, d = 14;
      const step = (j) => {
        if (!j.spawned && now >= j.spawnAt + 220) { j.spawned = true; this.impulse(j, 0.7); }
        j.vx += (-k * j.ex - d * j.vx) * sec; j.ex += j.vx * sec;
        j.vy += (-k * j.ey - d * j.vy) * sec; j.ey += j.vy * sec;
        const t = clamp01((now - j.flipT0) / 140);
        j.angle = t >= 1 ? j.to : j.from + (j.to - j.from) * outBack(t, 2.0);
      };
      for (const j of this.jelly) if (j) step(j);
      this.popping = this.popping.filter(j => now < j.popAt + 60);
      // targets: warning ticks + cleanup
      for (const [id, tv] of this.targets) {
        if (tv.state === 'hit' && now - tv.stateT0 > 130) this.targets.delete(id);
        else if (tv.state === 'expire' && now - tv.stateT0 > 260) this.targets.delete(id);
        else if (tv.state !== 'hit' && tv.state !== 'expire' && s && !s.gameOver && !s.paused) {
          const sc = Math.ceil(tv.t.timeLeftMs / 1000);
          if (tv.t.warned && sc < tv.lastSec) window.AudioFX.tick();
          tv.lastSec = sc;
          if (tv.t.warned && Math.random() < dt / 120) {
            const p = this.socketPos(tv.t.socket);
            this.burst(p.x, p.y, RED, 1, 0.5, 600, -0.4);
          }
        }
      }
      // exit spark (25/s)
      if (this.beam && !this.gameOverT0) {
        this.sparkAcc += dt * 0.025;
        const end = this.beam.verts[this.beam.verts.length - 1];
        while (this.sparkAcc >= 1) {
          this.sparkAcc -= 1;
          const p = this.vertPos(end);
          this.burst(p.x, p.y, RGB[this.beam.exitColour], 1, 1.4, 250, 0);
        }
      }
      // particles
      this.particles = this.particles.filter(p => now - p.t0 < p.life);
      for (const p of this.particles) { p.vy += p.g * sec; p.x += p.vx * sec; p.y += p.vy * sec; if (p.rot !== undefined) p.rot += (p.vr || 0) * sec; }
      this.popups = this.popups.filter(p => now - p.t0 < 800);
    }

    // ---------- render ----------
    render() {
      const ctx = this.ctx, now = this.now, s = this.session, c = this.cell;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      // background
      const bg = ctx.createLinearGradient(0, 0, 0, this.h);
      bg.addColorStop(0, '#17123A'); bg.addColorStop(1, '#06050F');
      ctx.fillStyle = bg; ctx.fillRect(0, 0, this.w, this.h);
      for (const st of this.stars) {
        ctx.fillStyle = `rgba(184,180,224,${0.12 + 0.13 * (0.5 + 0.5 * Math.sin(now / 900 + st.p))})`;
        ctx.fillRect(st.x * this.w, st.y * this.h, st.r, st.r);
      }
      if (!s) return;

      // shake
      ctx.save();
      const sk = this.shake, st = clamp01((now - sk.t0) / sk.dur);
      if (st < 1) { const a = sk.amp * (1 - st); ctx.translate((Math.random() * 2 - 1) * a, (Math.random() * 2 - 1) * a); }

      const goT = this.gameOverT0 ? now - this.gameOverT0 : -1;
      const desatK = goT >= 0 ? 0.8 * clamp01(goT / 600) : 0;

      this.drawTiles(ctx, desatK);
      this.drawSockets(ctx);
      this.drawSource(ctx, goT);

      // jelly glow (additive, under the bodies)
      ctx.globalCompositeOperation = 'lighter';
      const allJ = this.jelly.filter(Boolean).concat(this.popping);
      for (const j of allJ) {
        const sc = this.jellyScale(j); if (sc <= 0) continue;
        const p = this.cellPos(j.i % s.W, (j.i / s.W) | 0), r = c * 0.75 * sc;
        ctx.globalAlpha = 0.28 * (1 - desatK);
        ctx.drawImage(glowSprite(RGB[j.colour]), p.x - r, p.y - r, 2 * r, 2 * r);
      }
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      for (const j of allJ) this.drawJelly(ctx, j, desatK, goT);

      // beam
      let inten = 1, beamPath = this.beam;
      if (this.frozen) {
        beamPath = this.frozen.path;
        const el = now - this.hitSeq.t0, T = this.hitSeq.T;
        inten = el < T ? 1.35 : 2.6 - 1.3 * clamp01((el - T) / 400);
      }
      if (goT >= 0) inten = goT < 800 ? (Math.floor(goT / 133) % 2 ? 0.15 : 1) * (1 - goT / 800) : 0;
      if (beamPath && inten > 0) this.drawBeam(ctx, beamPath, inten);

      if (this.frozen && goT < 0) this.drawPulse(ctx);
      this.drawTargets(ctx);
      this.drawHint(ctx);
      this.drawParticles(ctx);
      this.drawPopups(ctx);
      ctx.restore();

      // screen effects
      const bl = clamp01((now - this.bloomT0) / 150);
      if (bl < 1) {
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = `rgba(255,255,255,${0.10 * (1 - bl)})`; ctx.fillRect(0, 0, this.w, this.h);
        ctx.globalCompositeOperation = 'source-over';
      }
      const rv = (now - this.redT0) / 300;
      const redA = rv < 1 ? 0.35 * (rv < 0.5 ? rv * 2 : (1 - rv) * 2) : 0;
      const vg = ctx.createRadialGradient(this.w / 2, this.h / 2, Math.min(this.w, this.h) * 0.35, this.w / 2, this.h / 2, Math.max(this.w, this.h) * 0.75);
      vg.addColorStop(0, 'rgba(6,5,15,0)');
      vg.addColorStop(1, redA > 0 ? `rgba(255,59,59,${0.25 + redA})` : 'rgba(6,5,15,0.55)');
      ctx.fillStyle = vg; ctx.fillRect(0, 0, this.w, this.h);
      this.drawBanner(ctx);
    }

    jellyScale(j) {
      const now = this.now;
      if (now < j.spawnAt) return 0;
      let sc = j.spawned ? 1 : outBack(clamp01((now - j.spawnAt) / 220));
      if (j.popAt !== null && now >= j.popAt) {
        const t = (now - j.popAt) / 50;
        if (t >= 1) return 0;
        sc *= 1 + 0.25 * outQuad(t);
      }
      return sc;
    }

    drawTiles(ctx, desatK) {
      const s = this.session, c = this.cell, now = this.now, sz = c * 0.94;
      const src = this.cellPos(s.sourceX, -1);
      for (let i = 0; i < s.W * s.H; i++) {
        const x = i % s.W, y = (i / s.W) | 0, p = this.cellPos(x, y);
        const j = this.jelly[i];
        let col = TILE;
        if (j && now >= j.spawnAt) col = mix(TILE, RGB[j.colour], 0.15);
        let scale = 1;
        const rp = (now - this.tiles[i].ripple) / 180;
        if (rp < 1) { scale = 1 - 0.06 * Math.sin(rp * Math.PI); col = mix(col, WHITE, 0.12 * (1 - rp)); }
        const dist = Math.hypot(p.x - src.x, p.y - src.y) / c;
        const sh = (now - this.shimmerT0 - dist * 45) / 250;
        if (sh > 0 && sh < 1) col = mix(col, WHITE, 0.25 * Math.sin(sh * Math.PI));
        if (desatK) col = desat(col, desatK);
        const w = sz * scale;
        roundRect(ctx, p.x - w / 2, p.y - w / 2, w, w, c * 0.14);
        ctx.fillStyle = css(col); ctx.fill();
        ctx.lineWidth = Math.max(1, c * 0.025); ctx.strokeStyle = css(RIM); ctx.stroke();
      }
    }

    drawSockets(ctx) {
      const s = this.session, c = this.cell;
      ctx.fillStyle = css(SOCKET);
      for (let id = 0; id < s.sockets.count; id++) {
        if (id === s.sockets.sourceSocket) continue;
        const p = this.socketPos(id), d = s.sockets.outward(id), horiz = d === LB.UP || d === LB.DOWN;
        const w = horiz ? c * 0.26 : c * 0.09, h = horiz ? c * 0.09 : c * 0.26;
        roundRect(ctx, p.x - w / 2, p.y - h / 2, w, h, c * 0.04); ctx.fill();
      }
    }

    drawSource(ctx, goT) {
      const s = this.session, c = this.cell, p = this.socketPos(s.sockets.sourceSocket);
      const dim = goT >= 0 ? 1 - 0.75 * clamp01(goT / 800) : 1;
      const pulse = 1 + 0.05 * Math.sin(this.now / 300);
      ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = 0.6 * dim;
      const r = c * 0.9 * pulse;
      ctx.drawImage(glowSprite(WHITE), p.x - r, p.y - r, 2 * r, 2 * r);
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      // faceted crystal (flat shaded hexagon)
      const R = c * 0.27;
      const pts = []; for (let k = 0; k < 6; k++) { const a = Math.PI / 6 + k * Math.PI / 3; pts.push([p.x + Math.cos(a) * R, p.y + Math.sin(a) * R * 1.15]); }
      const shades = [0.95, 0.8, 0.65, 0.75, 0.9, 1.0];
      for (let k = 0; k < 6; k++) {
        const a = pts[k], b = pts[(k + 1) % 6], v = 255 * shades[k] * dim;
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.closePath();
        ctx.fillStyle = `rgb(${v * 0.96 | 0},${v * 0.97 | 0},${v | 0})`; ctx.fill();
      }
    }

    drawJelly(ctx, j, desatK, goT) {
      const sc = this.jellyScale(j); if (sc <= 0) return;
      const s = this.session, c = this.cell, p = this.cellPos(j.i % s.W, (j.i / s.W) | 0);
      let col = RGB[j.colour];
      if (desatK) col = desat(col, desatK);
      const droop = goT >= 0 ? 1 - 0.15 * clamp01(goT / 600) : 1;
      const L = 1.05 * c, Wd = 0.34 * c;
      ctx.save();
      ctx.translate(p.x, p.y + (1 - droop) * c * 0.2);
      ctx.scale(1, droop);
      ctx.rotate(-j.angle * Math.PI / 180);
      ctx.scale(sc * (1 + j.ex), sc * (1 + j.ey));
      roundRect(ctx, -L / 2, -Wd / 2, L, Wd, Wd / 2);
      const g = ctx.createLinearGradient(0, -Wd / 2, 0, Wd / 2);
      g.addColorStop(0, css(mix(col, WHITE, 0.45)));
      g.addColorStop(0.45, css(col));
      g.addColorStop(1, css(mix(col, BLACK, 0.35)));
      ctx.fillStyle = g; ctx.fill();
      ctx.lineWidth = Math.max(1, c * 0.02); ctx.strokeStyle = css(mix(col, BLACK, 0.5), 0.8); ctx.stroke();
      // gloss
      roundRect(ctx, -L / 2 + Wd * 0.45, -Wd * 0.36, L - Wd * 0.9, Wd * 0.22, Wd * 0.11);
      ctx.fillStyle = 'rgba(255,255,255,0.5)'; ctx.fill();
      ctx.restore();
      // icon (upright)
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.scale(sc, sc);
      shapePath(ctx, SHAPES[j.colour], c * (this.colourBlindBold ? 0.13 : 0.09));
      ctx.fillStyle = 'rgba(255,255,255,0.7)'; ctx.fill();
      ctx.restore();
    }

    drawBeam(ctx, path, inten) {
      const c = this.cell, now = this.now;
      const pts = path.verts.map(v => this.vertPos(v));
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      for (let k = 0; k < pts.length - 1; k++) {
        const a = pts[k], b = pts[k + 1], col = RGB[path.verts[k].c];
        const fl = (now - (this.beamFlash[k] || -1e9)) / 80;
        const f = inten * (fl < 1 ? 1 + 0.8 * (1 - outQuad(fl)) : 1);
        const seg = () => { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); };
        ctx.setLineDash([]);
        ctx.strokeStyle = css(col, Math.min(1, 0.08 * f)); ctx.lineWidth = c * 0.62; seg();
        ctx.strokeStyle = css(col, Math.min(1, 0.30 * f)); ctx.lineWidth = c * 0.34; seg();
        // flowing shimmer (scrolling texture stand-in)
        ctx.setLineDash([c * 0.18, c * 0.32]); ctx.lineDashOffset = -now / 1000 * 2 * c;
        ctx.strokeStyle = css(mix(col, WHITE, 0.3), Math.min(1, 0.35 * f)); ctx.lineWidth = c * 0.17; seg();
        ctx.setLineDash([]);
        ctx.strokeStyle = css(mix(col, WHITE, 0.6), Math.min(1, 0.95 * f)); ctx.lineWidth = c * 0.10; seg();
        if (f > 1.3) { ctx.strokeStyle = css(WHITE, Math.min(1, 0.35 * (f - 1))); ctx.lineWidth = c * 0.05; seg(); }
      }
      // end glow
      const e = pts[pts.length - 1], r = c * 0.45;
      ctx.globalAlpha = Math.min(1, 0.6 * inten);
      ctx.drawImage(glowSprite(RGB[path.exitColour]), e.x - r, e.y - r, 2 * r, 2 * r);
      ctx.restore();
    }

    /** Completion pulse: a bright packet of light travelling source -> target along the frozen beam. */
    drawPulse(ctx) {
      const hs = this.hitSeq; if (!hs) return;
      const el = this.now - hs.t0;
      if (el > hs.T + 60) return;
      const c = this.cell, t = clamp01(el / hs.T);
      const head = hs.len * Math.pow(t, 1.25); // eases in: accelerates into the target
      const at = (d) => {
        d = Math.max(0, Math.min(hs.len, d));
        let k = 0;
        while (k < hs.cum.length - 2 && hs.cum[k + 1] < d) k++;
        const seg = hs.cum[k + 1] - hs.cum[k] || 1, u = (d - hs.cum[k]) / seg;
        const a = hs.pts[k], b = hs.pts[k + 1];
        return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, col: RGB[hs.path.verts[k].c] };
      };
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      // lit trail behind the head: the part of the beam the pulse already crossed glows brighter
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      for (let k = 0; k < hs.pts.length - 1 && hs.cum[k] < head; k++) {
        const a = hs.pts[k], e = at(Math.min(head, hs.cum[k + 1]));
        ctx.strokeStyle = css(mix(RGB[hs.path.verts[k].c], WHITE, 0.5), 0.55);
        ctx.lineWidth = c * 0.16;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(e.x, e.y); ctx.stroke();
      }
      // comet tail
      for (let n = 10; n >= 0; n--) {
        const p = at(head - n * 0.12), r = c * (0.55 - n * 0.04);
        ctx.globalAlpha = 0.9 * (1 - n / 11);
        ctx.drawImage(glowSprite(mix(p.col, WHITE, 0.35)), p.x - r, p.y - r, 2 * r, 2 * r);
      }
      // head
      const p = at(head);
      ctx.globalAlpha = 1;
      ctx.drawImage(glowSprite(WHITE), p.x - c * 0.35, p.y - c * 0.35, c * 0.7, c * 0.7);
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath(); ctx.arc(p.x, p.y, c * 0.09, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }

    drawTargets(ctx) {
      const c = this.cell, now = this.now, s = this.session;
      for (const tv of this.targets.values()) {
        const t = tv.t, p = this.socketPos(t.socket), col = RGB[t.colour];
        const age = now - tv.stateT0;
        let scale = 1, alpha = 1;
        if (tv.state === 'spawn') { scale = outBack(clamp01(age / 250)); if (age > 300) tv.state = 'alive'; }
        if (tv.state === 'hit') { scale = age < 0 ? 1 + 0.06 * Math.sin(now / 60) : age < 80 ? 1 + 0.3 * outQuad(age / 80) : 1.3 * (1 - clamp01((age - 80) / 50)); }
        if (tv.state === 'expire') { scale = 1 - inBack(clamp01(age / 200)); alpha = 0.8; }
        const frac = clamp01(t.timeLeftMs / t.durationMs);
        const warnThr = s.warnThresholdMs(t);
        const warnK = t.warned && tv.state !== 'hit' ? clamp01(1 - t.timeLeftMs / warnThr) : 0;
        if (t.warned && tv.state === 'alive') scale *= 1 + 0.12 * (0.5 + 0.5 * Math.sin(now / 1000 * Math.PI * 4));
        const sk = (now - tv.shakeT0) / 120;
        const ox = sk < 1 ? Math.sin(sk * Math.PI * 4) * 0.05 * c : 0;
        if (scale <= 0) continue;
        ctx.save();
        ctx.translate(p.x + ox, p.y); ctx.scale(scale, scale); ctx.globalAlpha = alpha;
        // glow
        ctx.globalCompositeOperation = 'lighter';
        const gr = c * 0.8;
        ctx.globalAlpha = 0.55 * alpha;
        ctx.drawImage(glowSprite(col), -gr, -gr, 2 * gr, 2 * gr);
        ctx.globalAlpha = alpha; ctx.globalCompositeOperation = 'source-over';
        // disc
        const R = c * 0.36;
        const dg = ctx.createRadialGradient(-R * 0.3, -R * 0.3, R * 0.1, 0, 0, R);
        dg.addColorStop(0, css(mix(col, WHITE, 0.5))); dg.addColorStop(1, css(col));
        ctx.beginPath(); ctx.arc(0, 0, R, 0, Math.PI * 2); ctx.fillStyle = dg; ctx.fill();
        shapePath(ctx, SHAPES[t.colour], c * (this.colourBlindBold ? 0.16 : 0.13));
        ctx.fillStyle = 'rgba(255,255,255,0.92)'; ctx.fill();
        // countdown ring
        const fill = tv.state === 'spawn' ? Math.min(frac, clamp01(age / 300)) : frac;
        const rr = c * 0.46;
        ctx.lineWidth = c * 0.07; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.arc(0, 0, rr, 0, Math.PI * 2); ctx.strokeStyle = 'rgba(255,255,255,0.10)'; ctx.stroke();
        if (fill > 0) {
          ctx.beginPath(); ctx.arc(0, 0, rr, -Math.PI / 2, -Math.PI / 2 + fill * Math.PI * 2);
          ctx.strokeStyle = css(mix(col, RED, warnK)); ctx.stroke();
        }
        ctx.restore();
      }
    }

    drawHint(ctx) {
      const c = this.cell, now = this.now, s = this.session;
      for (const i of this.solution) {
        const p = this.cellPos(i % s.W, (i / s.W) | 0);
        ctx.setLineDash([c * 0.08, c * 0.06]); ctx.lineDashOffset = -now / 40;
        ctx.strokeStyle = 'rgba(255,255,255,0.8)'; ctx.lineWidth = c * 0.04;
        ctx.beginPath(); ctx.arc(p.x, p.y, c * 0.5, 0, Math.PI * 2); ctx.stroke();
        ctx.setLineDash([]);
      }
      if (this.hintCell === null) return;
      const p = this.cellPos(this.hintCell % s.W, (this.hintCell / s.W) | 0);
      const ph = (now % 1100) / 1100;
      ctx.strokeStyle = `rgba(255,255,255,${0.7 * (1 - ph)})`; ctx.lineWidth = c * 0.05;
      ctx.beginPath(); ctx.arc(p.x, p.y, c * (0.3 + 0.35 * ph), 0, Math.PI * 2); ctx.stroke();
      const bob = Math.sin(now / 180) * c * 0.06;
      ctx.font = `${Math.round(c * 0.6)}px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('👆', p.x + c * 0.18, p.y + c * 0.55 + bob);
      ctx.font = `700 ${Math.round(c * 0.3)}px ${FONT}`; ctx.fillStyle = 'rgba(255,255,255,0.9)';
      ctx.fillText('Tap a jelly to flip it', this.w / 2, this.oy + c * 2.15);
    }

    drawParticles(ctx) {
      const now = this.now;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (const p of this.particles) {
        const t = (now - p.t0) / p.life, a = 1 - t;
        if (p.kind === 'ring') {
          ctx.strokeStyle = css(p.col, 0.8 * a); ctx.lineWidth = this.cell * 0.06 * a + 1;
          ctx.beginPath(); ctx.arc(p.x, p.y, p.size * (0.3 + 0.9 * outCubic(t)), 0, Math.PI * 2); ctx.stroke();
        } else if (p.kind === 'shard') {
          ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
          ctx.fillStyle = css(p.col, a);
          ctx.beginPath(); ctx.moveTo(0, -p.size * 1.4); ctx.lineTo(p.size, p.size); ctx.lineTo(-p.size, p.size * 0.6); ctx.closePath(); ctx.fill();
          ctx.restore();
        } else {
          ctx.fillStyle = css(p.col, a);
          ctx.beginPath(); ctx.arc(p.x, p.y, p.size * (0.5 + 0.5 * a), 0, Math.PI * 2); ctx.fill();
        }
      }
      ctx.restore();
    }

    drawPopups(ctx) {
      const c = this.cell, now = this.now;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      for (const p of this.popups) {
        const t = (now - p.t0) / 700;
        const y = p.y - outCubic(clamp01(t)) * 0.8 * c;
        const sc = t < 0.15 ? 1.3 - 0.3 * (t / 0.15) : 1;
        const a = t > 0.714 ? clamp01((1 - t) / 0.286) : 1;
        // keep the popup inside the screen
        const x = Math.min(this.w - c * 0.9, Math.max(c * 0.9, p.x));
        ctx.globalAlpha = a;
        ctx.font = `800 ${Math.round(c * 0.42 * sc)}px ${FONT}`;
        ctx.lineWidth = c * 0.08; ctx.strokeStyle = 'rgba(6,5,15,0.85)'; ctx.strokeText(p.text, x, y);
        ctx.fillStyle = '#FFFFFF'; ctx.fillText(p.text, x, y);
        if (p.sub) {
          ctx.font = `800 ${Math.round(c * 0.3 * sc)}px ${FONT}`;
          ctx.strokeText(p.sub, x, y + c * 0.38); ctx.fillStyle = css(mix(p.col, WHITE, 0.3)); ctx.fillText(p.sub, x, y + c * 0.38);
        }
      }
      ctx.globalAlpha = 1;
    }

    drawBanner(ctx) {
      if (!this.banner) return;
      const t = (this.now - this.banner.t0) / 900;
      if (t >= 1) { this.banner = null; return; }
      const c = this.cell;
      const xIn = t < 0.25 ? 1 - outBack(t / 0.25) : t > 0.75 ? -inBack((t - 0.75) / 0.25) : 0;
      const x = this.w / 2 + xIn * this.w, y = this.h * 0.19;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = `900 ${Math.round(c * 0.62)}px ${FONT}`;
      ctx.lineWidth = c * 0.1; ctx.strokeStyle = 'rgba(6,5,15,0.9)'; ctx.strokeText(this.banner.text, x, y);
      const g = ctx.createLinearGradient(x - c * 2, 0, x + c * 2, 0);
      [1, 2, 3, 4, 5].forEach((k, i) => g.addColorStop(i / 4, HEX[k]));
      ctx.fillStyle = g; ctx.fillText(this.banner.text, x, y);
      ctx.font = `700 ${Math.round(c * 0.28)}px ${FONT}`; ctx.fillStyle = '#B8B4E0';
      ctx.fillText(this.banner.sub, x, y + c * 0.55);
    }

    confetti() {
      for (let k = 0; k < 70; k++) {
        const col = RGB[1 + (k % 5)];
        this.particles.push({
          x: Math.random() * this.w, y: -10 - Math.random() * this.h * 0.2,
          vx: (Math.random() - 0.5) * this.cell, vy: (0.5 + Math.random()) * this.cell * 2, g: this.cell * 1.5,
          life: 2200, t0: this.now, size: this.cell * 0.08, col, kind: 'shard', rot: Math.random() * 6, vr: (Math.random() - 0.5) * 10,
        });
      }
    }

    /** Dev assertion (§11.4): every live jelly sprite matches the model. Returns mismatch count. */
    consistency() {
      const b = this.session.board;
      let bad = 0;
      for (let i = 0; i < b.colour.length; i++) {
        const j = this.jelly[i];
        if (b.colour[i]) { if (!j || j.colour !== b.colour[i] || j.orient !== b.orient[i]) bad++; }
        else if (j) bad++;
      }
      const live = new Set(this.session.targets.map(t => t.id));
      for (const [id, tv] of this.targets) if (tv.state !== 'hit' && tv.state !== 'expire' && !live.has(id)) bad++;
      for (const id of live) if (!this.targets.has(id)) bad++;
      return bad;
    }
  }

  window.GameView = GameView;
  window.LB_HEX = HEX;
})();
