import { env as authEnv } from "@baretext/auth/env";
import { testAuth } from "@baretext/auth/test";
import { test as base, expect } from "@playwright/test";

export { expect } from "@playwright/test";

const cookieDomain = new URL(authEnv.WEB_URL).hostname;

export type E2EUser = typeof testAuth.$Infer.Session.user;

interface AuthFixtures {
  readonly authenticatedUser: E2EUser;
}

export const test = base.extend<AuthFixtures>({
  page: async ({ page }, use) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    await use(page);

    expect(pageErrors, "uncaught page errors").toEqual([]);
  },

  authenticatedUser: async ({ context }, use) => {
    const ctx = await testAuth.$context;
    const user = await ctx.test.saveUser(
      ctx.test.createUser({
        email: `e2e-${crypto.randomUUID()}@example.com`,
        name: "Playwright Writer",
        emailVerified: true,
      }),
    );

    try {
      const cookies = await ctx.test.getCookies({
        userId: user.id,
        domain: cookieDomain,
      });
      await context.addCookies(cookies);
      await use(user);
    } finally {
      await ctx.test.deleteUser(user.id);
    }
  },
});
