/* GameController (GDD §11.3–§11.4): Attract -> Playing <-> Paused -> GameOver.
 * Fixed 16 ms model ticks, flip on pointer-down, 100 ms hit-lock FIFO, screens, DebugOverlay. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const DT = LB.FIXED_DT;

  const C = {
    state: 'attract', session: null, view: null,
    tuning: null, queue: [], lockUntil: 0, acc: 0, last: performance.now(),
    attractNext: 0, desync: 0, debug: false, showSolution: false,
    hintActive: false, fps: 60, dbgNext: 0, panelAt: 0, overT0: 0, overScore: 0, newBest: false,
    events: [],
  };

  // ---------- tuning ----------
  function loadTuning() {
    const saved = Save.get('tuning', null);
    C.tuning = Object.assign(JSON.parse(JSON.stringify(LB.DEFAULT_TUNING)), saved || {});
  }
  function saveTuning() {
    // persist only keys that differ from the defaults
    const diff = {};
    for (const k of Object.keys(C.tuning)) if (JSON.stringify(C.tuning[k]) !== JSON.stringify(LB.DEFAULT_TUNING[k])) diff[k] = C.tuning[k];
    Save.set('tuning', diff);
  }

  // ---------- states ----------
  function show(id, on) { $(id).classList.toggle('hidden', !on); }

  function startAttract() {
    C.state = 'attract';
    const s = new LB.GameSession(C.tuning, (Math.random() * 4294967296) >>> 0);
    s.start([]);
    C.session = s; C.view.bind(s);
    C.attractNext = performance.now() + 1200;
    show('screenStart', true); show('hud', false); show('screenPause', false); show('screenOver', false);
    $('bestStart').textContent = Save.get('best', 0).toLocaleString();
  }

  function startRun(seed) {
    AudioFX.unlock();
    const params = new URLSearchParams(location.search);
    if (seed === undefined && params.has('seed')) seed = +params.get('seed');
    if (seed === undefined) seed = (Date.now() ^ (Math.random() * 4294967296)) >>> 0;
    let s;
    const ev = [];
    if (params.has('log') && C.state === 'attract' && !C.replayed) {
      C.replayed = true;
      const log = params.get('log').split('_').filter(Boolean).map(x => x.split('.').map(Number));
      s = LB.replay(C.tuning, seed, log, +(params.get('end') || 0), DT);
      ev.push({ type: 'BeamChanged', path: s.path });
      for (const t of s.targets) ev.push({ type: 'TargetSpawned', target: t });
    } else {
      s = new LB.GameSession(C.tuning, seed);
      s.start(ev);
    }
    C.session = s;
    C.view.bind(s);
    C.queue = []; C.lockUntil = 0; C.acc = 0; C.desync = 0; C.scoreRevealAt = 0;
    C.state = 'playing';
    show('screenStart', false); show('screenOver', false); show('screenPause', false); show('hud', true);
    Save.set('lastSeed', s.seed);
    Save.set('gamesPlayed', Save.get('gamesPlayed', 0) + 1);
    C.hintActive = !Save.get('firstRunDone', false);
    dispatch(ev);
    updateHud(true);
  }

  function setPaused(p) {
    if (p && C.state === 'playing') {
      C.state = 'paused'; C.session.pause(true); show('screenPause', true);
    } else if (!p && C.state === 'paused') {
      C.state = 'playing'; C.session.pause(false); show('screenPause', false); C.last = performance.now();
    }
  }

  function onGameOver() {
    C.state = 'gameover';
    const score = C.session.score, best = Save.get('best', 0);
    C.newBest = score > best && score > 0;
    if (C.newBest) Save.set('best', score);
    C.overScore = score;
    C.panelAt = performance.now() + 1200;
    C.view.hintCell = null; C.view.solution = [];
  }

  function showGameOverPanel() {
    C.panelAt = 0;
    show('screenOver', true);
    C.overT0 = performance.now();
    $('overScore').textContent = '0';
    $('overBest').textContent = 'BEST ' + Save.get('best', 0).toLocaleString();
    $('newBest').classList.toggle('hidden', true);
    const st = C.session.stats;
    $('overStats').textContent = `${C.session.hitsTotal} hits · tier ${C.session.tier.index} · best chain ×${st.bestChain} · longest path ${st.longestPath}`;
    const btn = $('btnAgain');
    btn.disabled = true;
    setTimeout(() => { btn.disabled = false; }, 600);
    if (C.newBest) setTimeout(() => {
      $('newBest').classList.remove('hidden');
      C.view.confetti(); AudioFX.fanfare(); Haptics.pattern([30, 60, 30, 60, 80]);
    }, 820);
  }

  // ---------- input ----------
  function requestFlip(x, y) {
    if (C.state !== 'playing') return;
    if (C.tuning.pauseTimersDuringHit && performance.now() < C.lockUntil) return; // hit sequence playing: ignore taps
    if (performance.now() < C.lockUntil || C.queue.length) {
      if (C.queue.length < 2) C.queue.push([x, y]);
      return;
    }
    doFlip(x, y);
  }
  function doFlip(x, y) {
    const ev = [];
    C.session.flip(x, y, ev);
    dispatch(ev);
  }

  function onPointerDown(e) {
    AudioFX.unlock();
    if (C.state !== 'playing') return;
    const r = C.view.canvas.getBoundingClientRect();
    const g = C.view.toGrid(e.clientX - r.left, e.clientY - r.top);
    const cell = LB.cellPick(g.gx, g.gy, C.session.W, C.session.H, C.tuning.touchSlop);
    if (cell) { requestFlip(cell.x, cell.y); e.preventDefault(); }
  }

  // ---------- event dispatch ----------
  function dispatch(ev) {
    if (!ev.length) return;
    C.view.handle(ev);
    let boardChanged = false;
    for (const e of ev) {
      switch (e.type) {
        case 'TargetHit':
          C.lockUntil = performance.now() + (C.tuning.pauseTimersDuringHit
            ? Math.max(C.tuning.hitLockMs, C.view.hitSeq ? C.view.hitSeq.end : 0)
            : C.tuning.hitLockMs);
          // the HUD score ticks up when the pulse reaches the target, not on the tap
          C.scoreHeld = C.session.score - e.delta;
          C.scoreRevealAt = performance.now() + (C.view.hitSeq ? C.view.hitSeq.T : 0);
          if (C.hintActive) { C.hintActive = false; Save.set('firstRunDone', true); }
          boardChanged = true;
          break;
        case 'JellyFlipped': case 'TargetSpawned': case 'TargetExpired': boardChanged = true; break;
        case 'LifeLost': case 'LifeGained': updateHud(true); pulse('hearts'); break;
        case 'TierChanged': updateHud(true); break;
        case 'GameOver': onGameOver(); break;
      }
    }
    if (boardChanged) refreshHints();
    updateHud();
    if (C.state === 'playing' || C.state === 'gameover') {
      const bad = C.view.consistency();
      if (bad) { C.desync++; console.warn('view/model desync', bad, ev.map(e => e.type)); }
    }
  }

  function refreshHints() {
    const s = C.session;
    C.view.hintCell = null; C.view.solution = [];
    if (s.gameOver || !s.targets.length) return;
    const sols = (C.hintActive || C.showSolution) ? s.solutions(1) : [];
    if (C.hintActive && s.hitsTotal === 0) {
      const one = sols.filter(x => x.depth === 1)[0];
      if (one) C.view.hintCell = one.cells[0];
    }
    if (C.showSolution) {
      const cells = new Set();
      for (const x of sols) if (x.depth > 0) x.cells.forEach(c => cells.add(c));
      C.view.solution = [...cells];
    }
  }

  // ---------- HUD ----------
  let lastScore = -1;
  function updateHud(force) {
    const s = C.session;
    if (!s) return;
    const shown = performance.now() < C.scoreRevealAt ? C.scoreHeld : s.score;
    if (shown !== lastScore || force) {
      if (shown !== lastScore && lastScore >= 0 && !force) pulse('score');
      lastScore = shown;
      $('score').textContent = shown.toLocaleString();
      $('best').textContent = 'BEST ' + Math.max(Save.get('best', 0), s.score).toLocaleString();
    }
    if (force) {
      const max = s.cfg.lives;
      $('hearts').innerHTML = Array.from({ length: Math.max(max, s.lives) }, (_, k) =>
        `<span class="heart ${k < s.lives ? '' : 'lost'}">♥</span>`).join('');
      $('tierLbl').textContent = 'TIER ' + s.tier.index;
    }
  }
  function pulse(id) { const el = $(id); el.classList.remove('pulse'); void el.offsetWidth; el.classList.add('pulse'); }

  // ---------- main loop ----------
  function frame(now) {
    const dt = Math.min(now - C.last, 100);
    C.last = now;
    C.fps = C.fps * 0.95 + (1000 / Math.max(dt, 1)) * 0.05;
    const s = C.session;

    if (C.state === 'playing') {
      C.acc += dt;
      let n = 0;
      const ev = [];
      if (C.tuning.pauseTimersDuringHit && now < C.lockUntil) C.acc = 0; // timers freeze during the hit sequence
      while (C.acc >= DT && n++ < 8) { s.tick(DT, ev); C.acc -= DT; }
      if (n >= 8) C.acc = 0;
      dispatch(ev);
      if (C.queue.length && now >= C.lockUntil) {
        const [x, y] = C.queue.shift();
        doFlip(x, y);
      }
    } else if (C.state === 'attract' && now >= C.attractNext) {
      C.attractNext = now + 1200;
      const p = s.trace().jellies;
      if (p.length) {
        const i = p[Math.floor(Math.random() * p.length)];
        const ev = []; s.flip(i % s.W, (i / s.W) | 0, ev);
        // quieter attract: visuals only
        const en = AudioFX.enabled, hp = Haptics.enabled;
        AudioFX.enabled = false; Haptics.enabled = false;
        C.view.handle(ev);
        AudioFX.enabled = en; Haptics.enabled = hp;
      }
    }
    if (C.state === 'gameover' && C.panelAt && now >= C.panelAt) showGameOverPanel();
    if (C.state === 'gameover' && C.overT0) {
      const t = Math.min(1, (now - C.overT0) / 800);
      $('overScore').textContent = Math.round(C.overScore * (1 - Math.pow(1 - t, 3))).toLocaleString();
    }

    if (C.scoreRevealAt && now >= C.scoreRevealAt) { C.scoreRevealAt = 0; updateHud(); }
    C.view.update(dt);
    C.view.render();
    if (C.debug && now >= C.dbgNext) { C.dbgNext = now + 200; renderDebug(); }
    requestAnimationFrame(frame);
  }

  // ---------- debug overlay ----------
  const COLOUR_NAMES = ['White', 'Pink', 'Cyan', 'Lime', 'Amber', 'Violet'];
  function renderDebug() {
    const s = C.session;
    if (!s) return;
    const sols = s.solutions(1);
    const lines = [
      `seed ${s.seed}   hash ${s.board.hash()}`,
      `fps ${C.fps.toFixed(0)}   tick ${s.tickIndex}   t ${(s.timeMs / 1000).toFixed(1)}s`,
      `tier ${s.tier.index}  hits ${s.hitsTotal}  maxT ${s.tier.maxTargets}  flips≤${s.tier.maxFlips}  jellies ${s.board.jellyCount}/${s.tier.jellyCount}`,
      `chain ${s.chain}  flipsSinceHit ${s.flipsSinceHit}  spawnCD ${Math.max(0, s.spawnCooldownMs | 0)}ms${s.spawnFailed ? ' (retry)' : ''}`,
      `beam → socket ${s.path.exitSocket} ${COLOUR_NAMES[s.path.exitColour]}  path J=${s.path.jellies.length}`,
      ...sols.map(x => `  ◉ #${x.target.id} ${COLOUR_NAMES[x.target.colour].padEnd(6)} @${String(x.target.socket).padStart(2)}  ${(x.target.timeLeftMs / 1000).toFixed(1)}s  minFlips ${x.depth} (spawn ${x.target.spawnDepth})`),
      `desync ${C.desync}  autoHits ${s.stats.autoHits}  spawnFallbacks ${s.stats.spawnFallbacks}  spawnFails ${s.stats.spawnFails}  refillBad ${s.stats.refillBad}`,
    ];
    $('dbgText').textContent = lines.join('\n');
  }

  function toggleDebug(on) {
    C.debug = on === undefined ? !C.debug : on;
    show('debug', C.debug);
    if (C.debug) {
      $('tuningText').value = JSON.stringify(C.tuning, null, 1);
      syncToggles();
    }
  }
  function syncToggles() {
    $('optZen').checked = !!C.tuning.zenTimers;
    $('optBrush').checked = C.tuning.clearRule === 'brush';
    $('optRegen').checked = C.tuning.lifeRegenEveryHits > 0;
    $('optFour').checked = C.tuning.maxColours === 4;
    $('optBold').checked = C.view.colourBlindBold;
    $('optSolution').checked = C.showSolution;
  }
  function applyTuning(patch) {
    Object.assign(C.tuning, patch);
    saveTuning();
    $('tuningText').value = JSON.stringify(C.tuning, null, 1);
    toast('Tuning applied, restarting');
    startRun();
  }

  function replayLink() {
    const s = C.session;
    const log = s.inputLog.map(e => e.join('.')).join('_');
    const url = `${location.origin}${location.pathname}?seed=${s.seed}&log=${log}&end=${s.tickIndex}`;
    if (navigator.clipboard) navigator.clipboard.writeText(url).then(() => toast('Replay link copied'), () => prompt('Replay link', url));
    else prompt('Replay link', url);
  }

  let toastTimer = 0;
  function toast(msg) {
    const el = $('toast'); el.textContent = msg; el.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 1600);
  }

  // ---------- wiring ----------
  function wire() {
    const canvas = $('game');
    C.view = new GameView(canvas);
    window.addEventListener('resize', () => C.view.resize());
    canvas.addEventListener('pointerdown', onPointerDown, { passive: false });
    canvas.addEventListener('contextmenu', e => e.preventDefault());

    $('screenStart').addEventListener('pointerdown', (e) => { e.preventDefault(); startRun(); });
    $('btnPause').addEventListener('click', () => setPaused(true));
    $('btnResume').addEventListener('click', () => setPaused(false));
    $('btnRestart').addEventListener('click', () => startRun());
    $('btnHome').addEventListener('click', () => startAttract());
    $('btnAgain').addEventListener('click', () => startRun());
    $('btnOverHome').addEventListener('click', () => startAttract());
    const sound = $('optSound'), hap = $('optHaptics');
    sound.checked = AudioFX.enabled; hap.checked = Haptics.enabled;
    sound.addEventListener('change', () => { AudioFX.enabled = sound.checked; Save.set('sound', sound.checked); });
    hap.addEventListener('change', () => { Haptics.enabled = hap.checked; Save.set('haptics', hap.checked); });

    $('btnDebug').addEventListener('click', () => toggleDebug());
    $('btnDbgClose').addEventListener('click', () => toggleDebug(false));
    $('btnForceExpire').addEventListener('click', () => {
      const s = C.session; if (!s.targets.length || C.state !== 'playing') return;
      const ev = []; s.expire(s.targets[0], ev); dispatch(ev);
    });
    $('btnSpawnTarget').addEventListener('click', debugSpawn);
    $('btnReplay').addEventListener('click', replayLink);
    $('btnApplyTuning').addEventListener('click', () => {
      try { C.tuning = JSON.parse($('tuningText').value); saveTuning(); toast('Tuning applied, restarting'); startRun(); }
      catch (err) { toast('JSON error: ' + err.message); }
    });
    $('btnResetTuning').addEventListener('click', () => {
      Save.set('tuning', null); loadTuning(); $('tuningText').value = JSON.stringify(C.tuning, null, 1); syncToggles(); toast('Defaults restored'); startRun();
    });
    $('optZen').addEventListener('change', e => applyTuning({ zenTimers: e.target.checked }));
    $('optBrush').addEventListener('change', e => applyTuning({ clearRule: e.target.checked ? 'brush' : 'path' }));
    $('optRegen').addEventListener('change', e => applyTuning({ lifeRegenEveryHits: e.target.checked ? 15 : 0 }));
    $('optFour').addEventListener('change', e => applyTuning({ maxColours: e.target.checked ? 4 : 5 }));
    $('optBold').addEventListener('change', e => { C.view.colourBlindBold = e.target.checked; Save.set('bold', e.target.checked); });
    $('optSolution').addEventListener('change', e => { C.showSolution = e.target.checked; refreshHints(); });
    C.view.colourBlindBold = Save.get('bold', false);

    document.addEventListener('visibilitychange', () => { if (document.hidden) setPaused(true); });
    window.addEventListener('keydown', (e) => {
      const tag = (e.target && e.target.tagName) || '';
      if (tag === 'TEXTAREA' || tag === 'INPUT') return;
      const k = e.key.toLowerCase();
      if (k === 'escape' || k === 'p') { if (C.state === 'playing') setPaused(true); else if (C.state === 'paused') setPaused(false); }
      else if (k === 'r') startRun();
      else if (k === 'd') toggleDebug();
      else if (k === 't') debugSpawn();
      else if (k === 's') { C.showSolution = !C.showSolution; refreshHints(); if (C.debug) syncToggles(); }
      else if ((k === ' ' || k === 'enter') && (C.state === 'attract' || (C.state === 'gameover' && !$('btnAgain').disabled && C.overT0))) startRun();
    });
  }

  function debugSpawn() {
    const s = C.session; if (C.state !== 'playing') return;
    const ev = []; const t = s.spawnTargetNow(ev);
    if (!t) toast('No reachable socket right now');
    dispatch(ev);
  }

  loadTuning();
  wire();
  startAttract();
  requestAnimationFrame((t) => { C.last = t; frame(t); });
  window.JB = C; // console access
})();
