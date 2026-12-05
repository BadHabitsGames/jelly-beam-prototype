# Jelly Beam: JavaScript prototype

A browser prototype of `../light_beam_gdd.md` (MVP scope, milestones M1–M5). It has no dependencies and no build step: plain JS, Canvas 2D and WebAudio. Each file is a classic script, so the game opens straight from disk.

## Run
- **Desktop:** open `index.html` in a browser. Double-clicking works. The layout is a portrait 9:16 column.
- **Phone (touch + haptics):** serve the folder (`npx serve .` or `python -m http.server`) and open it from the phone on the same network.
- **Tests:** `node tests/core.test.js [seeds] [flips]`. The defaults are 1000 × 300, which takes about 3 s. These are the GDD §11.5 Core tests plus the bot-sim report.

## Controls
| Input | Action |
|---|---|
| Tap / click a jelly | Flips it (`/` ↔ `\`) on pointer-down |
| `P` / `Esc` | Pause / resume |
| `R` | Restart |
| `D` | Debug overlay |
| `T` | Spawn a target now (debug) |
| `S` | Show solution: highlights the jellies to flip |
| `Space` / `Enter` | Start / play again |

## Structure (mirrors GDD §11.3)
| File | GDD counterpart |
|---|---|
| `js/core.js` | Core asm: `Rng`, `SocketMap`, `Board`, `trace` (§3), `reachable` solver (§6.4), `Spawner` (`fillInitial`, `refillAfterHit`, `ensurePathHasJelly`, `trySpawnTarget`), `tierFor` (§7), `GameSession` (`start` / `flip` / `tick` → event list, §5), `replay`, `cellPick` (§4.2). It has no DOM access and also runs in Node. |
| `js/view.js` | `BoardView` / `JellyView` / `BeamView` / `TargetView` / `FeedbackController` in one `GameView`. It is driven only by session events and implements every row of the §8 juice table: flip with OutBack tween and jiggle spring, beam re-route flash, hit freeze, chain pops, staggered spawns, countdown rings, warning pulse, life-lost vignette, tier-up banner and shimmer, game-over desaturate and droop, and confetti. |
| `js/audio.js` | `AudioManager`: procedural placeholder SFX, including a bloop pitched per colour on a pentatonic scale, ascending pops, chimes, a whoosh that rises with the chain, ticks, crack, arpeggio, power-down and fanfare |
| `js/platform.js` | `HapticsService` (`navigator.vibrate`, Android browsers only) and `SaveSystem` (localStorage, keys `lb.*`) |
| `js/main.js` | `GameController` (attract → playing ↔ paused → game over). It runs fixed 16 ms model ticks, applies a 100 ms hit-lock with a 2-entry FIFO, shows the first-run hint, asserts view/model consistency after every dispatch, and handles the screens and the `DebugOverlay`. |

## Prototype extras
- **Debug overlay (`D` / DBG button):** shows seed, hash, FPS, tier, chain, spawn cooldown, the current beam exit, and each target's current MinFlips next to its MinFlips at spawn. It also shows counters for desyncs, auto-hits and spawn fallbacks, plus buttons for spawn target, force expire and copy replay link. There is a **live tuning JSON editor** (all §12 values). Changes apply on restart and persist.
- **Open-question toggles (§14):** zen timers (Q2), clear only the brush jelly (Q3), +1 heart every 15 hits (Q1), cap the palette at 4 colours (Q8). There is also a bold colour-blind icon option.
- **Replay links:** `index.html?seed=123&log=tick.x.y_…&end=N` rebuilds a run exactly, per the §5.5 determinism contract. `?seed=123` alone always starts the same board.

## Test results
All 135 checks pass. The property test runs 1000 seeds × 300 random flips with ticks (about 22k hits and 27k target spawns), with these results:
- 0 auto-hits.
- Invariant P1 held after every flip.
- The jelly count never went over the tier limit.
- Every target was reachable within `maxFlips` (+1 in the fallback) when it spawned. About 0.05% of spawns needed the fallback.
- The 50 replayed runs were deterministic.

The BFS solver matches a brute-force solver on 300 boards.

## Deviations from the GDD
- 2D Canvas stands in for URP. Bloom is approximated with additive glow sprites and a white flash, and the beam's scrolling texture is an animated dash layer.
- The RNG is xoshiro128** seeded via splitmix32, instead of Pcg32. It is 32-bit friendly in JS. The board hash is 32-bit FNV-1a.
- `refillAfterHit` adds a step: if clearing the path leaves the beam resting on a matching target, `fixAutoHit` places a redirecting jelly on the path. The spec only guards new placements, and the clear itself can cause an auto-hit.
- A flip that leaves the beam on a target it was already resting on is not awarded (§5.1: "do not award it").
- **The hit is a slower, readable sequence** instead of §8's 100 ms hold:
  1. A completion pulse runs from the source along the whole beam, at 9 cells/s, clamped to 0.45–1.1 s.
  2. Each jelly bumps and chimes as the pulse passes it.
  3. The target bursts when the pulse arrives. The HUD score updates at that moment too.
  4. The jellies pop in path order, 90 ms apart, and new ones spawn in after them.

  Target timers freeze and taps are ignored while this plays. The timings live in the tuning JSON: `hitPulse*`, `popDelayMs`, `popStaggerMs`, `spawnStaggerMs`, `pauseTimersDuringHit`. The model still resolves the hit at once, so determinism is unaffected.

## Findings for the designer
1. **`Absorbed` / `Looped` can never happen (§3, §11.5).** Mirrors are two-sided, so the reflection map is reversible. A beam would need a U-turn to come back into the source, and a 90° mirror can't make one. The test case "a path that returns into the source → Absorbed" can't be built. It was replaced with a check that this never occurs on 20k random boards. The guard code stays.
2. **CellPicker as written (§4.2 step 3) never gives slop at the outer edge.** `round(4.58) = 5` is outside the grid, so the touch is rejected before the slop check runs. The fix clamps to the grid first, then applies the slop.
3. **Difficulty (bot sim, 2 flips/s):**
   - Random flipper: about 88 s per run, 19 hits, final tier about 2.8. That is close to the GDD target of "first-time tester survives at least 90 s".
   - Greedy bot that knows the solution: never dies, hitting the 20-minute cap with 600 hits.
   - So once a player reads the board well, the timers in tiers 4–5 may be too generous. Try a lower `lastTierTimeFloorMs` or 3-flip targets in tier 5 in the tuning editor.
