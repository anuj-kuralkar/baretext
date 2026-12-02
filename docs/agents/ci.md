# CI environment

The `Code quality` workflow lives in `.github/workflows/code-quality.yaml`.
Its E2E job declares the `ci-e2e` GitHub environment so it can use credentials
that are separate from production and unavailable to untrusted runs.

## Why an environment?

- Environment secrets and variables are injected only into jobs that declare
  `environment: ci-e2e`.
- Fork pull requests never receive them. The E2E job is also skipped for forks.
- Dependabot pull requests cannot read Actions or environment secrets, so the
  E2E job is skipped for them as well. Typecheck, lint, build, and unit tests
  still run.
- You can add protection rules (required reviewers, deployment branches) under
  **Settings → Environments → ci-e2e** without editing the workflow.

## Create the environment

In the GitHub UI: **Settings → Environments → New environment → `ci-e2e`**.

With the GitHub CLI:

```bash
gh api --method PUT "repos/{owner}/{repo}/environments/ci-e2e"
```

## Add variables and secrets

Use a dedicated Neon project and a dedicated Upstash database for CI. Do not
reuse production credentials.

| Name                          | Kind     | Purpose                                                     |
| ----------------------------- | -------- | ----------------------------------------------------------- |
| `CI_NEON_PROJECT_ID`          | Variable | Neon project that hosts ephemeral E2E branches              |
| `CI_NEON_API_KEY`             | Secret   | API key that can create and delete branches in that project |
| `CI_UPSTASH_REDIS_REST_URL`   | Variable | Test Upstash REST endpoint                                  |
| `CI_UPSTASH_REDIS_REST_TOKEN` | Secret   | Test Upstash REST token                                     |

```bash
gh variable set CI_NEON_PROJECT_ID --env ci-e2e
gh secret set CI_NEON_API_KEY --env ci-e2e
gh variable set CI_UPSTASH_REDIS_REST_URL --env ci-e2e
gh secret set CI_UPSTASH_REDIS_REST_TOKEN --env ci-e2e
```

The workflow generates `BETTER_AUTH_SECRET` for each run. OAuth client IDs,
`RESEND_API_KEY`, and `ELECTRIC_URL` are test placeholders because the current
E2E suite only exercises email/password session flows. If a future test needs a
real OAuth app or email delivery, add environment secrets for it instead of
reusing production values.

Keep these CI credentials out of `.env.test`, committed files, and workflow
`env:` blocks. `.env.test` is for local development only and is gitignored;
local Neon credentials for branching may live there, but CI uses the `ci-e2e`
environment instead.

## Branch protection

If `main` requires status checks, remove the old `Format` check and require the
current job names: `Typecheck`, `Lint`, `Format`, `Build`, `Unit tests`,
`Commit lint`, `E2E tests (Neon Branch)`, and `CI gate`. Skipped jobs
(docs-only changes, forks, and Dependabot pull requests) report success and do
not block merges; `CI gate` fails if a required job failed or was cancelled
instead of skipped.

`Lint` runs Biome lint only. `Format` runs `bun run fmt:check`, which covers
code and Markdown. The Lefthook pre-commit hook still formats staged files.

## How the E2E job uses Neon

1. Creates a branch named `ci-e2e-<run_id>-<attempt>` from `main` with a
   two-hour expiry.
2. Exports the branch's pooled and direct database URLs (masked), then pushes
   the Drizzle schema so the branch is ready for both Neon Realtime and the
   apps.
3. Enables Neon Realtime on that branch.
4. Pulls only `NEON_REALTIME_URL` and `NEON_REALTIME_SECRET` into
   `$RUNNER_TEMP`, masks the secret, exports the values, and deletes the
   temporary file. No Neon env file is written into the repository.
5. Builds the apps, installs Chromium, and runs Playwright. On failure it
   uploads `tests/playwright-report/` and `tests/test-results/` as artifacts.
6. Deletes the branch even when tests fail.

## Local development

`tests/scripts/e2e.ts` loads `.env.test` for non-Neon secrets and pulls a
temporary branch environment when it creates a local Neon branch. `.env.test`
is gitignored; production variables live only in Vercel.
