import { describe, expect, it } from "vitest";
import {
  getEmailConfirmationRedirect,
  inspectEmailConfirmationCallback,
  resolveEmailConfirmationCallback,
} from "./emailConfirmation";

describe("email confirmation redirect", () => {
  it("uses the production application origin and login callback", () => {
    expect(
      getEmailConfirmationRedirect(
        "https://storyquest.michaelwagdy4.workers.dev"
      )
    ).toBe("https://storyquest.michaelwagdy4.workers.dev/login");
  });

  it("uses the local application origin and login callback during development", () => {
    expect(getEmailConfirmationRedirect("http://localhost:3000")).toBe(
      "http://localhost:3000/login"
    );
  });
});

describe("Supabase email confirmation callback", () => {
  it("recognizes a successful implicit-flow callback only when the session exists", () => {
    const callback = inspectEmailConfirmationCallback(
      "https://storyquest.michaelwagdy4.workers.dev/login#access_token=redacted-test-value&type=signup"
    );

    expect(callback).toBe("confirmation");
    expect(resolveEmailConfirmationCallback(callback, true)).toBe("confirmed");
  });

  it("does not mistake a PKCE code for an implicit-flow confirmation", () => {
    const callback = inspectEmailConfirmationCallback(
      "http://localhost:3000/login?code=redacted-test-value"
    );

    expect(callback).toBe("pkce");
    expect(resolveEmailConfirmationCallback(callback, true)).toBe("incomplete");
  });

  it("handles an expired OTP error in the fragment", () => {
    expect(
      inspectEmailConfirmationCallback(
        "http://localhost:3000/login#error=access_denied&error_code=otp_expired&error_description=Email%20link%20expired"
      )
    ).toBe("expired");
  });

  it("handles an invalid or expired link in the query string", () => {
    expect(
      inspectEmailConfirmationCallback(
        "https://storyquest.michaelwagdy4.workers.dev/login?error=access_denied&error_description=Email%20link%20is%20invalid%20or%20has%20expired"
      )
    ).toBe("expired");
  });

  it("classifies other callback errors without exposing URL values", () => {
    const callback = inspectEmailConfirmationCallback(
      "https://storyquest.michaelwagdy4.workers.dev/login#error=access_denied&error_code=access_denied"
    );

    expect(callback).toBe("error");
    expect(resolveEmailConfirmationCallback(callback, false)).toBe("error");
  });

  it("does not treat an ordinary login URL as a confirmation callback", () => {
    expect(
      inspectEmailConfirmationCallback(
        "https://storyquest.michaelwagdy4.workers.dev/login"
      )
    ).toBe("none");
  });
});
