/* HapticsService + SaveSystem (GDD §11.3). Haptics use navigator.vibrate (Android browsers only). */
(function () {
  'use strict';
  const canVibrate = typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';

  const Save = {
    get(key, def) {
      try { const v = localStorage.getItem('lb.' + key); return v === null ? def : JSON.parse(v); }
      catch (e) { return def; }
    },
    set(key, val) { try { localStorage.setItem('lb.' + key, JSON.stringify(val)); } catch (e) { /* private mode */ } },
  };

  const Haptics = {
    enabled: Save.get('haptics', true),
    vib(p) { if (this.enabled && canVibrate) { try { navigator.vibrate(p); } catch (e) { /* ignore */ } } },
    light() { this.vib(10); },
    medium() { this.vib(20); },
    heavy(ms) { this.vib(ms || 40); },
    pattern(arr) { this.vib(arr); },
  };

  window.Save = Save;
  window.Haptics = Haptics;
})();
