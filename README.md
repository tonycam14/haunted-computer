<p align="center">
  <img src="assets/brand/logo-1200x800.png" width="600"
       alt="The Haunted Computer Lab logo: a beige HOLLOW II monitor with two mismatched green eyes on its screen and long pale fingers curling over its top edge from behind">
</p>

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

**[Play it in your browser](https://tonycam14.github.io/haunted-computer/)**:
nothing to install, and your progress stays in your browser. See
[Web version](#web-version) for how it differs from the local app.

## See it in two minutes

Open the [web version](https://tonycam14.github.io/haunted-computer/), or run it
locally:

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

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="assets/screenshots/01-terminal.png"
      alt="Green CRT terminal showing the boot log, the HOLLOW ASCII banner, and the list of four disks at the prompt"><br>
      <b>The lab shell.</b> Boot log, disk list, and a typed prompt with Tab completion.</td>
    <td width="50%"><img src="assets/screenshots/02-number-crunch.png"
      alt="Number Crunch After Dark: a 6 by 5 grid of numbers under the heading EAT MULTIPLES OF 3, with the vampire player next to a ghost"><br>
      <b>Number Crunch After Dark.</b> Stage 1 of 3: eat the multiples of 3, dodge the ghost.</td>
  </tr>
  <tr>
    <td><img src="assets/screenshots/03-missing-directory.png"
      alt="The Missing Directory: a transcript of typed commands such as look, read note.txt, take lamp, cd /archive, and use lamp on index"><br>
      <b>The Missing Directory.</b> A typed adventure over local JSON, never a real shell.</td>
    <td><img src="assets/screenshots/04-crypt-runner.png"
      alt="Crypt Runner: a single-screen brick maze with orange ladders, five candles, two skeletons, and an exit door"><br>
      <b>Crypt Runner.</b> Light five candles and reach the exit past two skeletons.</td>
  </tr>
  <tr>
    <td><img src="assets/screenshots/05-something-below.png"
      alt="Something Below: a green lake scene with the player fish, a swarm labeled INSECTS AND LARVAE, an action menu with Chase away selected, and a timer bar"><br>
      <b>Something Below</b> (bonus). Read each visitor and choose before the timer runs out.</td>
    <td><img src="assets/screenshots/06-scare.png"
      alt="A scare: the screen has gone black except for a large red ASCII face with two staring eyes and a wide smile"><br>
      <b>A scare.</b> Each lost run plays exactly one authored scare, then the aftermath.</td>
  </tr>
  <tr>
    <td><img src="assets/screenshots/07-haunt-decay.png"
      alt="The terminal at haunt level 5: the phosphor is dim and tinted, and the edge of a red figure shows at the bottom right of the monitor"><br>
      <b>Haunt 5.</b> The lab decays as the haunting rises. Presentation only, never the rules.</td>
    <td><img src="assets/screenshots/08-behind-monitor.png"
      alt="The camera has pulled back from the monitor, which reads Someone has been standing right there, and a red figure stands beside it in the dark"><br>
      <b>The set-piece.</b> The camera pulls back, and someone is standing beside the monitor.</td>
  </tr>
</table>

Screenshots are produced by `npm run capture`, which drives the real UI with
Playwright against a throwaway data directory.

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
  local-api.js      the web version's stand-in for the server (answers /api in the page)
  haunt-core.js     browser copy of the haunt director, used by local-api.js
  scare.js audio.js sprites.js term.js core.js game-core.js
server/      Fastify loopback API, SQLite (WAL, migrations), haunt director, Bedrock adapter
content/     versioned game / persona / scare JSON, zod-validated on load
tools/       doctor, validate-content, package (portable archive), build-pages
             (web version), serve-static (preview it), capture (screenshots),
             render-brand (logo PNGs), build-game (Godot export; skipped
             without presets)
tests/       vitest unit/integration + Playwright e2e (chromium/webkit/firefox)
game/        Godot 4 project (boot scene + GDScript rule mirror)
assets/      brand/ (logo and icon, SVG sources + PNGs), screenshots/ (README gallery)
.kiro/       steering files and agent hooks
.github/     the workflow that tests the code and deploys the web version
```

Trust boundaries are deliberate: the backend binds to 127.0.0.1, every API call
needs a launcher-issued token, the bootstrap token is scrubbed from the URL, and
a Bedrock key lives only in process memory - never written to disk, logs, or the
client. Only the backend ever calls Bedrock; offline mode makes zero requests.

## Web version

The [web version](https://tonycam14.github.io/haunted-computer/) is the same
client with no backend. GitHub Pages only serves static files, so
`web-shell/local-api.js` answers every `/api` call inside the page, using the
same rules as the server: one scare per loss, idempotent events, and
revision-checked saves. Progress is kept in your browser's local storage. A
parity test sends seeded random sessions to both the real server and
`local-api.js` and checks that every answer matches.

How it differs from the local app:

- **No Bedrock.** The Caretaker uses its written lines only, and `SETUP` says so.
- **Saves live in this browser.** Clearing site data, or a private window,
  starts over. If storage is blocked, progress lasts until the tab closes.
- **It needs the internet to load.** After that it fetches only its own content
  files. A Content-Security-Policy limits scripts, styles and connections to
  the site itself.

`npm run build:pages` writes the site to `pages-dist/` (content validated by the
server's schemas, every module URL versioned so a deploy never mixes with cached
files). `.github/workflows/pages.yml` runs the type check, the tests and the
content check, then deploys on every push to `main`.

## Checks

```bash
npm test                  # unit/integration tests (vitest)
npm run test:e2e          # builds both versions, then Playwright journeys (Chromium, WebKit, Firefox)
npm run typecheck         # server, tests, and the browser JS (JSDoc-checked)
npm run validate:content  # strict schemas, cross-references, crypt soft-locks, 1000-seed boards
npm run build:server      # type-check + compile
npm run package           # portable archive for this OS/CPU (verified on macOS arm64)
npm run build:pages       # the web version, into pages-dist/
npm run preview:pages     # build it and serve it at http://127.0.0.1:4319/haunted-computer/
npm run doctor            # environment preflight
npm run capture           # regenerate assets/screenshots/ (needs a built server)
npm run brand             # re-render the brand PNGs from their SVG sources
```

## Kiro

Steering (`.kiro/steering/`): `product.md` (game and safety rules), `tech.md`
(stack and conventions), `security.md` (trust boundaries and keys), `testing.md`
(loaded when editing game logic or content). Hooks (`.kiro/hooks/`): run tests
when engine code is saved, validate content on save, type-check after each spec
task, review scare changes against the safety rules, and block agent writes to
files that could hold secrets (`.env`, keys, credentials).

## Brand assets

<img src="assets/brand/icon-1024.png" width="96" align="right"
     alt="The HOLLOW II icon: the beige monitor with green eyes and pale fingers over its top edge">

The SVGs in [`assets/brand/`](assets/brand/) are the sources. The PNGs are
rendered from them by `npm run brand`, so edit the SVG and re-render.

| File | Use |
| --- | --- |
| [`icon.svg`](assets/brand/icon.svg) | Square icon, vector source |
| [`icon-1024.png`](assets/brand/icon-1024.png) | Square icon for avatars or app icons (1024x1024) |
| [`logo.svg`](assets/brand/logo.svg) | Wide logo with wordmark and tagline, vector source |
| [`logo-1200x800.png`](assets/brand/logo-1200x800.png) | README header (3:2) |
| [`logo-2400x1600.png`](assets/brand/logo-2400x1600.png) | High-resolution 3:2, suitable as a Devpost thumbnail |

All eight screenshots in [`assets/screenshots/`](assets/screenshots/) are
1280x800.

## Honest status

Built and test-covered: all four disks with win/loss paths, costume powers,
enemy behaviors, the haunt director and seven scares, the cinematic cold open and
behind-monitor set-piece, lab degradation, memory-aware Caretaker lines, both
endings, saves/resume, step mode, the Bedrock connection test (classified errors),
and a portable package verified launching on a clean macOS arm64 setup.

Verified in-browser (Chromium): cold open, onboarding, guided intro, DEMO, a loss
through a scare, the set-piece (confirmed live), haunt decay, settings. The web
version's journeys (boot, onboarding, a loss and its scare, resume after a
reload, reset) run on Chromium, WebKit and Firefox against the built site.

Needs a human: listening tests on the synthesized audio, a real screen-reader
pass, a live Bedrock call (only mocked here), Windows/macOS-Intel packaging on
those machines, and the optional Godot 3D lab (a boot-scene stub today).

## License

[MIT](LICENSE), covering this project's own code, art, text and sounds.

Disk 4, Something Below, is a tribute to MECC's *Odell Lake* (1986). It follows
that game's screen layout, five actions and published scoring table. Its code,
art, animation and text are new. This project is not affiliated with or endorsed
by MECC or the current rights holders of Odell Lake.
