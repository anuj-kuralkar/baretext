import { expect, test } from "./fixtures";

test.describe("authentication", () => {
  test("redirects unauthenticated visitors from /notes to /login", async ({
    page,
  }) => {
    await page.goto("/notes");

    await expect(page).toHaveURL(/\/login$/);
    await expect(
      page.getByRole("button", { name: /Sign in with Email/i }),
    ).toBeVisible();
  });

  test("lets an authenticated user open /notes", async ({
    page,
    authenticatedUser,
  }) => {
    await page.goto("/notes");

    await expect(page).toHaveURL(/\/notes$/);
    await expect(page.getByText(authenticatedUser.name)).toBeVisible();
  });

  test("redirects an authenticated user from /login to /notes", async ({
    page,
    authenticatedUser,
  }) => {
    await page.goto("/login");

    await expect(page).toHaveURL(/\/notes$/);
    await expect(page.getByText(authenticatedUser.name)).toBeVisible();
  });
});
