# Technology and conventions

## Stack
- Backend: Node.js (>=24) + TypeScript, Fastify 5, better-sqlite3, zod 4. ESM only (`"type": "module"`, NodeNext imports end in `.js`).
- Client: plain HTML/CSS/JS in `web-shell/` (no framework, no bundler, no eval). Canvas for grid games, DOM text for the terminal.
- Two runtimes share `web-shell/`. The local app talks to its loopback backend. The GitHub Pages build (`npm run build:pages`, meta `hollow-runtime=browser`) has no backend: `web-shell/local-api.js` answers every `/api` call in the page and stores progress in localStorage. It needs the network only to load the page and its own content files.
- Godot 4 (GDScript, Compatibility renderer) lives in `game/`. It mirrors the rule predicates and is the future 3D lab presentation layer.
- Tests: vitest (`tests/**/*.test.ts`). Browser engines in `web-shell/*-engine.js` are pure (no DOM) and are imported directly by tests.

## Commands
- `npm run dev` start the local server (set `HAUNTED_LAB_NO_BROWSER=1` to skip opening a browser)
- `npm test` run all tests once (never use watch mode in automation)
- `npm run typecheck` type-check the server, the tests, and the browser JS (JSDoc, `tsconfig.web.json`)
- `npm run build:server` type-check and compile
- `npm run test:e2e` build, then Playwright journeys on Chromium, WebKit and Firefox (no retries)
- `npm run validate:content` strict schemas + cross-references + crypt reachability and soft-locks + board constraints
- `npm run build:pages` build the web version into `pages-dist/`; `npm run preview:pages` builds and serves it at `http://127.0.0.1:4319/haunted-computer/`
- `npm run doctor` environment preflight

## Conventions
- Game logic that must be deterministic takes a seed and uses `SeededRng` (server/game/rng.ts or web-shell/game-core.js). Never use `Math.random()` inside simulation code. Use it only to pick a fresh run seed.
- Keep `server/game/*.ts` and `web-shell/game-core.js` behaviorally identical. If one changes, change the other and the tests.
- Keep `server/game/haunt.ts` and `web-shell/haunt-core.js` identical, and keep `web-shell/local-api.js` answering exactly as `server/api/server.ts` does. A route, schema or rule change goes in both; `tests/haunt-parity.test.ts` and `tests/local-api.test.ts` compare them.
- `web-shell/` imports are relative (`./x.js`), never root-absolute: Pages serves the site under `/haunted-computer/`. No inline `style` attributes in HTML (the Pages CSP blocks them); set styles from JS or CSS.
- Put gameplay rules in pure engine modules; keep `app.js` as input and rendering glue.
- Content (maps, puzzles, persona, scares) is versioned JSON in `content/` and validated by zod on load. Schemas are strict (unknown fields are errors). Add new fields to `server/content/schemas.ts` first and bump the file's `contentVersion`.
- Pin exact dependency versions when adding packages (`.npmrc` has `save-exact=true`); flag unusual package names.
- The local server serves static assets `no-store`; do not add client caching. GitHub Pages sets its own cache headers, so `tools/build-pages.ts` versions every module URL (`?v=<build id>`) instead.
