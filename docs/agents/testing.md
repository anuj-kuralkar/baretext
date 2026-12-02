# Testing Guide

## Test Best Practices

- **One behavior per test.** Each test proves a single observable outcome; split multi-step journeys into one case per step so a failure names the broken behavior.
- **Test the real boundary.** Drive the app's own entry point against the suite's real database, auth, and email transport. Use mocks only where the real dependency cannot run in the test.
- **Assert the outcome, not the wiring.** Check status codes, persisted rows, and rendered UI rather than a fake's call counts or generated IDs.
- **Cover your code, not its dependencies.** Skip tests that only re-assert Better Auth, a library helper, or a test fake's own logic; keep the test that proves your integration with it.
- **Isolate every case.** Give each test its own user, room, or session and remove it in teardown; never depend on ordering or another test's fixtures.
- **Prefer web-first assertions.** Use role/label queries and auto-retrying assertions instead of fixed sleeps; control time and randomness where behavior depends on them.

## Colocated Unit Tests (Vitest + React Testing Library)

- Colocate unit tests beside source files as `*.test.ts` or `*.test.tsx` inside `apps/*/src` and `packages/*/src`.
- Run all unit projects with `bun run test:unit -- --reporter=agent` (always `bun run`, never bare `bun test`), or scope with `--project=<name>-unit` (`api-unit`, `web-unit`, `auth-unit`, `db-unit`, `emails-unit`).
- Test `apps/web` UI components in `happy-dom` with `@testing-library/react` (`render`, `screen`, `userEvent`). Query by accessible role or label and assert rendered DOM state.
- Do not give a `.ts` and `.tsx` test the same basename in one directory (for example `login.test.ts` plus `login.test.tsx`). TypeScript 7 includes only the `.ts` file, leaving the component test untypechecked; name reducer/helper tests distinctly, such as `login-reducer.test.ts`.

## Elysia Route & Service Tests (`apps/api`)

- Import `app` from `src/app.ts` without starting a port (`app.listen()` stays in `src/index.ts`).
- Exercise HTTP routes with `app.handle(new Request("http://localhost/...", init))` — always construct `Request` with an absolute URL — or `treaty(app)` from `@elysia/eden` for typed assertions.
- Await `await app.modules` before `app.handle()` when testing routes registered via async plugins.
- Test pure business helpers directly; test route contracts for schema validation (`422`), auth rejection (`401`), headers, and status codes.

## Auth Testing (`@baretext/auth/test`)

- Import `testAuth` from `@baretext/auth/test` (`packages/auth/src/test.ts`), which enables `testUtils({ captureOTP: true })` and an in-memory email sender while keeping `testUtils` out of production `@baretext/auth`.
- Access helpers via `const { test } = await testAuth.$context`:
  - **Factories & DB**: `test.createUser()`, `test.saveUser(user)`, `test.deleteUser(user.id)`
  - **API sessions**: `test.getAuthHeaders({ userId })` or `test.login({ userId })`
  - **Playwright sessions**: `test.getCookies({ userId, domain: "localhost" })` passed to `context.addCookies(cookies)`
  - **OTP capture**: `test.clearOTPs()` in `beforeEach`, then `test.getOTP(email)` after triggering `sendVerificationOTP`
- Keep `authClient` and session endpoints unmocked (per ADR-0004).

## Playwright E2E & Neon Branching (`tests/e2e`)

- Place full-stack E2E specs in `tests/e2e/*.spec.ts` (`@baretext/e2e`).
- Run with `bun run test:e2e -- --reporter=line` (`line` keeps output compact; add `--last-failed` when iterating on failures).
- Local runs via `tests/scripts/e2e.ts` automatically:
  1. Create an isolated ephemeral Neon branch (`neon branches create` with a 1-hour `--expires-at` TTL).
  2. Enable Neon Realtime on that branch and pull its Postgres + Realtime env vars into a temporary `neon.env` outside the repository.
  3. Push the Drizzle schema using direct `DATABASE_URL_UNPOOLED` (keep pooled `DATABASE_URL` for app runtime traffic).
  4. Boot fresh `@baretext/api` and `@baretext/web` servers against that branch and run Playwright.
  5. Delete the branch on completion or signal exit.
- Local branching requires the workspace `neon` CLI (`bun install`) plus an authenticated session (`(cd tests && bunx neon auth)` + `(cd tests && bunx neon link)`) or `NEON_API_KEY` + `NEON_PROJECT_ID` (both can live in `.env.test`). Set `NEON_E2E_EXISTING_DB=true` only when pointing at an externally managed branch; the runner pushes the schema but skips branch creation. CI sets `CI=true`, creates the branch in the workflow, and pushes the schema before running Playwright, so it does not use this flag.
- The runner loads `.env.test` before starting the servers, so keep the non-Neon secrets there (`ELECTRIC_URL`, OAuth credentials, Upstash credentials, `AUTH_SENDER_EMAIL`, `RESEND_API_KEY`). The API validates `ELECTRIC_URL` at boot even when a spec only exercises auth; use a placeholder such as `http://localhost:3001` for auth-only runs.

## CI E2E

- The `Code quality` workflow runs E2E for same-repository PRs and pushes to `main` when non-docs files change. Fork PRs skip the job because they cannot read the environment secrets. On failure, the workflow uploads the Playwright HTML report and traces.
- CI uses the `ci-e2e` GitHub environment, a dedicated Neon project, and a dedicated Upstash database. See [`docs/agents/ci.md`](./ci.md) for the required variables/secrets and `gh` setup commands.
- CI never writes a Neon env file into the repository. It pulls only the branch's Realtime URL/secret into `$RUNNER_TEMP`, masks the secret, exports the values, and removes the file. Local development keeps non-Neon values in `.env.test`; production values live only in Vercel.

## Coverage Tech Debt Gate

- Run `bun run test:coverage -- --reporter=agent` to evaluate V8 coverage across `src/**/*.{ts,tsx}` against the 80% global thresholds (lines, statements, functions, branches).
- Expect this gate to fail until existing modules reach 80% coverage; check it after adding unit tests to verify coverage trends upward without regressing.
