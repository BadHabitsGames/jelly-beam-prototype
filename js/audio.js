/* AudioManager: procedural placeholder SFX (GDD §8 sound column). WebAudio, no assets. */
(function () {
  'use strict';
  // Pentatonic per colour id: C, E, G, A, C' (index 0 = white)
  const PENTA = [440, 523.25, 659.25, 783.99, 880.0, 1046.5];
  const STEPS = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66, 1318.5, 1568.0];
  const db = (d) => Math.pow(10, d / 20);

  const Audio = {
    ctx: null, master: null, enabled: window.Save ? Save.get('sound', true) : true,
    noiseBuf: null,

    unlock() {
      if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.55;
      const comp = this.ctx.createDynamicsCompressor();
      this.master.connect(comp); comp.connect(this.ctx.destination);
      const len = this.ctx.sampleRate * 1;
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    },
    ok() { return this.enabled && this.ctx && this.ctx.state === 'running'; },

    tone({ f = 440, f2 = null, type = 'sine', dur = 0.15, vol = -6, at = 0, attack = 0.005, filter = null }) {
      if (!this.ok()) return;
      const c = this.ctx, t = c.currentTime + at;
      const o = c.createOscillator(), g = c.createGain();
      o.type = type; o.frequency.setValueAtTime(f, t);
      if (f2) o.frequency.exponentialRampToValueAtTime(Math.max(20, f2), t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(db(vol), t + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      let node = o;
      if (filter) { const fl = c.createBiquadFilter(); fl.type = filter.type; fl.frequency.value = filter.f; node.connect(fl); node = fl; }
      node.connect(g); g.connect(this.master);
      o.start(t); o.stop(t + dur + 0.02);
    },
    noise({ dur = 0.2, vol = -12, at = 0, type = 'bandpass', f = 1000, f2 = null, q = 1 }) {
      if (!this.ok()) return;
      const c = this.ctx, t = c.currentTime + at;
      const s = c.createBufferSource(); s.buffer = this.noiseBuf;
      const fl = c.createBiquadFilter(); fl.type = type; fl.Q.value = q;
      fl.frequency.setValueAtTime(f, t);
      if (f2) fl.frequency.exponentialRampToValueAtTime(f2, t + dur);
      const g = c.createGain();
      g.gain.setValueAtTime(db(vol), t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      s.connect(fl); fl.connect(g); g.connect(this.master);
      s.start(t, Math.random() * 0.5); s.stop(t + dur + 0.02);
    },
    jit(f) { return f * (1 + (Math.random() * 0.04 - 0.02)); },

    // ---- events ----
    flip(colour) { const f = this.jit(PENTA[colour] || 440); this.tone({ f: f * 0.75, f2: f * 1.25, dur: 0.12, vol: -9, type: 'sine' }); },
    zzt() { this.noise({ dur: 0.06, vol: -24, f: 3500, q: 4 }); this.tone({ f: 120, type: 'sawtooth', dur: 0.05, vol: -30 }); },
    thud() { this.tone({ f: 140, f2: 70, dur: 0.12, vol: -16 }); },
    chime(colour) {
      const f = (PENTA[colour] || 880) * 2;
      this.tone({ f, dur: 0.7, vol: -8, type: 'sine' });
      this.tone({ f: f * 2.01, dur: 0.45, vol: -18, type: 'sine' });
      this.tone({ f: f * 1.5, dur: 0.5, vol: -16, type: 'triangle', at: 0.05 });
    },
    pop(step, atMs) {
      const f = STEPS[Math.min(step, STEPS.length - 1)];
      this.tone({ f: f * 0.8, f2: f * 1.3, dur: 0.09, vol: -11, type: 'triangle', at: atMs / 1000 });
      this.noise({ dur: 0.05, vol: -24, f: 2500, q: 2, at: atMs / 1000 });
    },
    whoosh(chain) {
      const semis = Math.pow(2, (chain - 2) / 12);
      this.noise({ dur: 0.35, vol: -14, f: 400 * semis, f2: 3000 * semis, q: 1.5 });
    },
    plip(atMs) { this.tone({ f: this.jit(1800), f2: 2400, dur: 0.05, vol: -20, at: atMs / 1000 }); },
    targetSpawn(colour) {
      const f = PENTA[colour] || 660;
      this.tone({ f, dur: 0.18, vol: -16, type: 'triangle' });
      this.tone({ f: f * 1.5, dur: 0.25, vol: -16, type: 'triangle', at: 0.09 });
    },
    tick() { this.tone({ f: 2000, dur: 0.025, vol: -22, type: 'square' }); },
    crack() {
      this.noise({ dur: 0.25, vol: -8, type: 'highpass', f: 2500, q: 0.7 });
      this.tone({ f: 110, f2: 45, dur: 0.3, vol: -6 });
    },
    arpeggio() { [0, 1, 2, 3, 4].forEach((k, i) => this.tone({ f: STEPS[k + 2], dur: 0.2, vol: -12, type: 'triangle', at: i * 0.07 })); },
    powerDown() { this.tone({ f: 600, f2: 40, dur: 0.9, vol: -8, type: 'sawtooth', filter: { type: 'lowpass', f: 1500 } }); },
    fanfare() {
      [[523.25, 0], [659.25, 0.1], [783.99, 0.2], [1046.5, 0.32]].forEach(([f, at]) => this.tone({ f, dur: at > 0.3 ? 0.6 : 0.16, vol: -10, type: 'triangle', at }));
    },
    lifeGain() { this.tone({ f: 660, f2: 990, dur: 0.25, vol: -12, type: 'triangle' }); },
  };

  window.AudioFX = Audio;
})();
