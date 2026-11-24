# Technology and conventions

## Stack
- Backend: Node.js (>=24) + TypeScript, Fastify 5, better-sqlite3, zod 4. ESM only (`"type": "module"`, NodeNext imports end in `.js`).
- Client: plain HTML/CSS/JS in `web-shell/` (no framework, no bundler, no eval). Canvas for grid games, DOM text for the terminal.
- Godot 4 (GDScript, Compatibility renderer) lives in `game/`. It mirrors the rule predicates and is the future 3D lab presentation layer.
- Tests: vitest (`tests/**/*.test.ts`). Browser engines in `web-shell/*-engine.js` are pure (no DOM) and are imported directly by tests.

## Commands
- `npm run dev` start the local server (set `HAUNTED_LAB_NO_BROWSER=1` to skip opening a browser)
- `npm test` run all tests once (never use watch mode in automation)
- `npm run typecheck` type-check the server, the tests, and the browser JS (JSDoc, `tsconfig.web.json`)
- `npm run build:server` type-check and compile
- `npm run test:e2e` build, then Playwright journeys on Chromium, WebKit and Firefox (no retries)
- `npm run validate:content` strict schemas + cross-references + crypt reachability and soft-locks + board constraints
- `npm run doctor` environment preflight

## Conventions
- Game logic that must be deterministic takes a seed and uses `SeededRng` (server/game/rng.ts or web-shell/game-core.js). Never use `Math.random()` inside simulation code. Use it only to pick a fresh run seed.
- Keep `server/game/*.ts` and `web-shell/game-core.js` behaviorally identical. If one changes, change the other and the tests.
- Put gameplay rules in pure engine modules; keep `app.js` as input and rendering glue.
- Content (maps, puzzles, persona, scares) is versioned JSON in `content/` and validated by zod on load. Schemas are strict (unknown fields are errors). Add new fields to `server/content/schemas.ts` first and bump the file's `contentVersion`.
- Pin exact dependency versions when adding packages (`.npmrc` has `save-exact=true`); flag unusual package names.
- Static assets are served `no-store`; do not add client caching.
