---
inclusion: fileMatch
fileMatchPattern: "{tests/**,server/game/**,server/api/**,web-shell/**-engine.js,web-shell/game-core.js,web-shell/haunt-core.js,web-shell/local-api.js,content/**}"
---

# Testing expectations for game logic and content

- Every rule, engine, or content change needs a vitest test in `tests/`. Deterministic simulations are tested with fixed seeds.
- Board generation: assert the 8-12 valid / 8+ invalid / bounded-range invariants across many seeds (currently 1000 per rule), for both `server/game/board.ts` and `web-shell/game-core.js`; `tests/parity.test.ts` asserts the two produce identical boards.
- Crypt maps: every candle and the exit must be reachable under the real movement rules (ladders and falling), and no reachable position may be a soft-lock (every reachable cell can still reach spawn, every candle and the exit). Run `npm run validate:content` after editing any map.
- Failure flow: assert a failure commits exactly once, yields exactly one scare, and a duplicate event id never double-applies.
- Missing Directory: invalid grammar never costs integrity; hazards warn first and cost only on the immediate exact repeat; the right code at the wrong time is never punished.
- Web version: `tests/local-api.test.ts` sends seeded random sessions to the real server and to `web-shell/local-api.js` and requires identical answers; `tests/haunt-parity.test.ts` does the same for the haunt director; `tests/e2e/web.spec.ts` plays the built site (`pages-dist`) with no backend. Add a case to the parity session when a route or rule changes.
- Browser journeys (`tests/e2e`) wait on visible state, never fixed sleeps, and run with `retries: 0`. A flaky journey is a bug to fix, not to retry.
- After editing code, run `npm run build:server`, `npm run typecheck`, and `npm test`. Do not claim visual, audio, or screen-reader behavior passes without a human check; say what was and was not verified.
