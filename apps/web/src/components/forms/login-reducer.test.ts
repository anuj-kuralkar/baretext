import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  initialLoginFormState,
  loginReducer,
  RESEND_COOLDOWN_MS,
} from "./login";

describe("loginReducer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("trims the email and starts a fresh cooldown when advancing to OTP", () => {
    let state = loginReducer(initialLoginFormState, { type: "NEXT" });
    state = loginReducer(state, {
      type: "SET_VALUE",
      value: "  first@example.com  ",
    });

    state = loginReducer(state, { type: "NEXT" });

    expect(state).toEqual({
      step: "otp",
      email: "first@example.com",
      otp: "",
      resendAvailableAt: Date.now() + RESEND_COOLDOWN_MS,
      isPending: false,
      error: null,
    });
  });

  it("clears OTP entry and errors when returning to change email", () => {
    let state = loginReducer(initialLoginFormState, { type: "NEXT" });
    state = loginReducer(state, {
      type: "SET_VALUE",
      value: "first@example.com",
    });
    state = loginReducer(state, { type: "NEXT" });
    state = loginReducer(state, { type: "SET_VALUE", value: "111111" });
    state = loginReducer(state, {
      type: "SET_ERROR",
      error: "Invalid or expired verification code",
    });

    state = loginReducer(state, { type: "PREV" });

    expect(state).toEqual({
      step: "email",
      email: "first@example.com",
      isPending: false,
      error: null,
    });
  });

  it("starts a new cooldown when a later code request is made", () => {
    let state = loginReducer(initialLoginFormState, { type: "NEXT" });
    state = loginReducer(state, {
      type: "SET_VALUE",
      value: "first@example.com",
    });
    state = loginReducer(state, { type: "NEXT" });

    vi.advanceTimersByTime(10_000);
    state = loginReducer(state, { type: "PREV" });
    state = loginReducer(state, {
      type: "SET_VALUE",
      value: "second@example.com",
    });
    state = loginReducer(state, { type: "NEXT" });

    expect(state).toEqual({
      step: "otp",
      email: "second@example.com",
      otp: "",
      resendAvailableAt: Date.now() + RESEND_COOLDOWN_MS,
      isPending: false,
      error: null,
    });
  });
});
