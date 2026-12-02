import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { LoginForm } from "./login";

describe("LoginForm", () => {
  it("renders every sign-in method", () => {
    render(<LoginForm />);

    expect(
      screen.getByRole("button", { name: "Sign in with Email" }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: /Sign in with Google/i }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: /Sign in with GitHub/i }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Sign in with Passkey" }),
    ).toBeVisible();
  });

  it("requires a non-blank email before requesting a verification code", async () => {
    const user = userEvent.setup();
    render(<LoginForm />);

    await user.click(
      screen.getByRole("button", { name: "Sign in with Email" }),
    );

    const submit = screen.getByRole("button", {
      name: "Send Verification code",
    });
    expect(submit).toBeDisabled();

    const emailInput = screen.getByLabelText("Email address");
    await user.type(emailInput, "   ");
    expect(submit).toBeDisabled();

    await user.clear(emailInput);
    await user.type(emailInput, "ada@example.com");
    expect(submit).toBeEnabled();
  });

  it("returns to the sign-in methods when Back is clicked", async () => {
    const user = userEvent.setup();
    render(<LoginForm />);

    await user.click(
      screen.getByRole("button", { name: "Sign in with Email" }),
    );
    await user.click(screen.getByRole("button", { name: "Back" }));

    expect(
      screen.getByRole("button", { name: "Sign in with Email" }),
    ).toBeVisible();
  });
});
