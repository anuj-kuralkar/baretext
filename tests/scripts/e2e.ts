import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const testsDir = path.resolve(import.meta.dirname, "..");
const repoRoot = path.resolve(testsDir, "..");

function loadFallbackTestEnv(): void {
  const envTestPath = path.join(repoRoot, ".env.test");
  if (existsSync(envTestPath)) {
    process.loadEnvFile(envTestPath);
  }
}

loadFallbackTestEnv();

const { env } = await import("../env");

async function runChecked(
  cmd: string[],
  options: { cwd?: string; env?: Record<string, string | undefined> } = {},
): Promise<string> {
  const proc = Bun.spawn(cmd, {
    cwd: options.cwd ?? repoRoot,
    env: options.env ?? process.env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode !== 0) {
    throw new Error(
      `Command failed (${exitCode}): ${cmd.join(" ")}\n${stderr || stdout}`,
    );
  }
  return stdout;
}

function pushSchema(): Promise<string> {
  return runChecked([
    "bun",
    "--cwd",
    "packages/db",
    "drizzle-kit",
    "push",
    "--force",
  ]);
}

function runNeon(args: string[]): Promise<string> {
  return runChecked(["bun", "x", "neon", ...args], { cwd: testsDir });
}

async function runPlaywright(extraArgs: string[]): Promise<number> {
  const proc = Bun.spawn(
    [
      "bun",
      "--bun",
      "playwright",
      "test",
      "--config",
      "playwright.config.ts",
      ...extraArgs,
    ],
    {
      cwd: testsDir,
      env: process.env,
      stdout: "inherit",
      stderr: "inherit",
    },
  );
  return await proc.exited;
}

async function main() {
  const extraArgs = process.argv.slice(2);

  // CI creates the branch and pushes the schema in the workflow before this
  // script runs, so there is nothing to provision here.
  if (env.CI) {
    const code = await runPlaywright(extraArgs);
    process.exit(code);
  }

  if (env.NEON_E2E_EXISTING_DB) {
    await pushSchema();
    const code = await runPlaywright(extraArgs);
    process.exit(code);
  }

  try {
    await runNeon(["--version"]);
  } catch {
    throw new Error(
      "Neon CLI is required for local E2E branching. Run `bun install`, then `(cd tests && bunx neon auth)` + `(cd tests && bunx neon link)`, or set NEON_API_KEY and NEON_PROJECT_ID (for example in .env.test).",
    );
  }

  const projectFlags = env.NEON_PROJECT_ID
    ? ["--project-id", env.NEON_PROJECT_ID]
    : [];
  const branchName = `e2e-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000)
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");

  const tempDir = mkdtempSync(path.join(tmpdir(), "baretext-e2e-"));
  const branchEnvFile = path.join(tempDir, "neon.env");
  let branchCreated = false;
  let cleanupPromise: Promise<void> | null = null;

  // Signal handlers and the normal exit path race to clean up. Memoize the
  // work so every caller awaits the same deletion instead of exiting early.
  const cleanupBranch = (): Promise<void> => {
    cleanupPromise ??= (async () => {
      rmSync(tempDir, { recursive: true, force: true });
      if (!branchCreated) return;
      branchCreated = false;
      try {
        await runNeon(["branches", "delete", branchName, ...projectFlags]);
      } catch (error) {
        console.error(
          `Failed to delete ephemeral Neon branch ${branchName}:`,
          error,
        );
      }
    })();
    return cleanupPromise;
  };

  const handleSignal = () => {
    void cleanupBranch().finally(() => process.exit(130));
  };
  process.on("SIGINT", handleSignal);
  process.on("SIGTERM", handleSignal);

  try {
    await runNeon([
      "branches",
      "create",
      "--name",
      branchName,
      "--parent",
      env.NEON_PARENT_BRANCH,
      "--expires-at",
      expiresAt,
      "--output",
      "json",
      ...projectFlags,
    ]);
    branchCreated = true;

    const webUrl = process.env.WEB_URL ?? "http://localhost:3000";

    await runNeon([
      "realtime",
      "enable",
      "--branch",
      branchName,
      "--allowed-origin",
      webUrl,
      ...projectFlags,
    ]);

    await runNeon([
      "env",
      "pull",
      "--branch",
      branchName,
      "--file",
      branchEnvFile,
      "-s",
      "postgres",
      "-s",
      "realtime",
      ...projectFlags,
    ]);

    delete process.env.DATABASE_URL;
    delete process.env.DATABASE_URL_UNPOOLED;
    delete process.env.NEON_REALTIME_URL;
    delete process.env.NEON_REALTIME_SECRET;
    delete process.env.NEXT_PUBLIC_NEON_REALTIME_URL;
    process.loadEnvFile(branchEnvFile);
    if (process.env.NEON_REALTIME_URL) {
      process.env.NEXT_PUBLIC_NEON_REALTIME_URL = process.env.NEON_REALTIME_URL;
    }

    await pushSchema();

    const exitCode = await runPlaywright(extraArgs);
    await cleanupBranch();
    process.exit(exitCode);
  } catch (error) {
    await cleanupBranch();
    throw error;
  }
}

await main();
