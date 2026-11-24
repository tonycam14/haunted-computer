# The Haunted Computer Lab

**A dead classroom computer boots itself and asks you to stay. Play its games.
Lose, and it reaches back out of the screen.**

HOLLOW II is a local, offline-first retro arcade played entirely from the
keyboard, inside a simulated green-phosphor CRT. You load fictional floppy disks,
each a complete original game. A normal arcade shows GAME OVER. This one shows you
a short, authored scare that knows what you just did, then changes the room around
the monitor as the haunting escapes it.

> Built with Kiro. Runs with no account, no cloud, and no internet. Nothing is
> ever clicked.

## See it in two minutes

```bash
npm install
npm run dev     # prints http://127.0.0.1:4317/#token=... and opens your browser
```

At the prompt, type **`DEMO`**. It walks the signature beats back to back: the
self-powering cold open, a Number Crunch loss into the monitor-lunge scare, the
disk label rewriting itself to IT REMEMBERS, the lab decaying as the haunting
rises, and the set-piece where the camera pulls back and a figure is standing
beside the monitor. (Press any key to advance, ESC to leave.)

Then type **`PLAY 1`** to actually play.

## Why it is different

- **The failure IS the game.** Every loss commits exactly once and plays one of
  seven authored scares, chosen by a haunt director that avoids repeats, respects a
  cooldown, and scales Off / Mild / Full. No strobes, no volume spikes, no fake
  OS errors.
- **A presence that remembers.** The Caretaker references the run you just lost
  ("Multiples, primes, sums. I watched you miss all three."), and the boot
  sequence corrupts a little more each time you fail. With an optional Bedrock key
  the lines are live; offline, authored fallbacks keep the character intact.
- **The haunting leaves the screen.** Haunt level 0-5 tints the phosphor, warps
  the vignette, accrues dead pixels, and at its peak reveals the room and a figure
  around the monitor. It changes presentation only, never the math or the rules.
- **Keyboard-only, and genuinely accessible.** Typed shell, Tab completion,
  command history. `STEP 1` / `STEP 3` give a full text step-mode of the canvas
  games (position, neighbors, enemies, one move at a time) for screen-reader play.
  Reduced motion, readable (no-glow) mode, high contrast, and independent volume.

## The disks

1. **Number Crunch After Dark** - a 6x5 math grid over three stages (multiples,
   primes, expressions). Three hearts, three enemy types, and four costumes with
   real powers: Vampire dash, Ghost phase, Pumpkin reveal, Mummy trap.
2. **The Missing Directory** - a typed adventure over local JSON. Allowlisted
   commands only; it never touches a real shell or your files. Hazards warn first
   and bite only on an immediate repeat; invalid grammar never costs you.
3. **Crypt Runner** - a ladder maze: light five candles and reach the exit past
   two skeletons that warn, chase briefly, then rest. You are always faster, and
   no position can trap you (the content check proves it on every map).
4. **Something Below** (bonus) - modeled on MECC's Odell Lake (1986), on a green
   monitor. Its scoring follows the published table; the art, code and text are
   original. You are
   one of six lake fish (your species changes every 5 encounters). For each
   visitor, move the box to Eat, Chase away, Ignore, Shallow escape or Deep
   escape before the timer runs out; running out of time counts as Ignore. The
   creatures are named only on BEGINNER, like the original's "go exploring" mode.
   Survive 10 encounters for the bonus fragment. Every misread feeds the shape in
   the deep, which rises toward you. When it reaches you the water goes silent,
   then a mouth fills the screen.

Complete disks 1-3 for their boot fragments; the three unlock **RELEASE** (set
the Caretaker free). Reach haunt 5 to unlock **SEAL** (trap it behind the glass).
Two endings, both authored, both earned. Disk 4 is a self-contained bonus.

## Commands

`DEMO` guided tour · `DISKS` · `PLAY 1|2|3|4` · `RESUME n` · `RETRY` · `STEP 1|3`
accessible mode · `COSTUME` · `DIFFICULTY` · `INTENSITY off|mild|full` · `SOUND` ·
`MOTION` · `CRT` · `READABLE` · `CONTRAST` · `SETUP` (optional Bedrock) · `RELEASE`
/ `SEAL` · `STATUS` · `RESET` · `HELP`. In a game: ESC pauses, Q quits (saved),
ESC/Enter skips a scare to the same aftermath.

## How it is built

Plain ES modules, no framework, no bundler, no `eval`. The game rules live in
pure, deterministic engines (seeded RNG, fixed 100 ms ticks) that run identically
in the browser and in the test suite. The server keeps a TypeScript mirror of the
board and crypt rules, and a parity test runs both on the same seeds, so a
1000-seed board check or a BFS that proves every crypt is completable (with no
soft-locks) covers the exact rules you play.

```
web-shell/   browser client
  app.js            lab shell, onboarding, guided intro, endings
  experience.js     cold open, lab degradation, the behind-monitor set-piece
  demo.js           the DEMO walkthrough
  games.js          the four disks: input, rendering, sound, saving, failure flow
  crunch-engine.js / crypt-engine.js / terminal-engine.js / odell-engine.js /
  step-mode.js      pure rules
  odell-view.js     the animated lake for disk 4
  scare.js audio.js sprites.js term.js core.js game-core.js
server/      Fastify loopback API, SQLite (WAL, migrations), haunt director, Bedrock adapter
content/     versioned game / persona / scare JSON, zod-validated on load
tools/       doctor, validate-content, package (portable archive), capture
             (screenshots), build-game (Godot export; skipped without presets)
tests/       vitest unit/integration + Playwright e2e (chromium/webkit/firefox)
game/        Godot 4 project (boot scene + GDScript rule mirror)
.kiro/       steering files and agent hooks
```

Trust boundaries are deliberate: the backend binds to 127.0.0.1, every API call
needs a launcher-issued token, the bootstrap token is scrubbed from the URL, and
a Bedrock key lives only in process memory - never written to disk, logs, or the
client. Only the backend ever calls Bedrock; offline mode makes zero requests.

## Checks

```bash
npm test                  # unit/integration tests (vitest)
npm run test:e2e          # builds the server, then Playwright journeys (Chromium, WebKit, Firefox)
npm run typecheck         # server, tests, and the browser JS (JSDoc-checked)
npm run validate:content  # strict schemas, cross-references, crypt soft-locks, 1000-seed boards
npm run build:server      # type-check + compile
npm run package           # portable archive for this OS/CPU (verified on macOS arm64)
npm run doctor            # environment preflight
```

## Kiro

Steering (`.kiro/steering/`): `product.md` (game and safety rules), `tech.md`
(stack and conventions), `security.md` (trust boundaries and keys), `testing.md`
(loaded when editing game logic or content). Hooks (`.kiro/hooks/`): run tests
when engine code is saved, validate content on save, type-check after each spec
task, review scare changes against the safety rules, and block agent writes to
files that could hold secrets (`.env`, keys, credentials).

## Honest status

Built and test-covered: all four disks with win/loss paths, costume powers,
enemy behaviors, the haunt director and seven scares, the cinematic cold open and
behind-monitor set-piece, lab degradation, memory-aware Caretaker lines, both
endings, saves/resume, step mode, the Bedrock connection test (classified errors),
and a portable package verified launching on a clean macOS arm64 setup.

Verified in-browser (Chromium): cold open, onboarding, guided intro, DEMO, a loss
through a scare, the set-piece (confirmed live), haunt decay, settings.

Needs a human: listening tests on the synthesized audio, a real screen-reader
pass, a live Bedrock call (only mocked here), Windows/macOS-Intel packaging on
those machines, and the optional Godot 3D lab (a boot-scene stub today).
```
