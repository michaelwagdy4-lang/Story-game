import { Button } from "@/components/ui/button";
import { Loader2, LockKeyhole, Mail } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { useLanguage } from "@/contexts/LanguageContext";
import {
  currentAccessToken,
  getInitialEmailConfirmationCallback,
  signIn,
} from "@/lib/supabase";
import { trpc } from "@/lib/trpc";
import { resolveEmailConfirmationCallback } from "@/lib/emailConfirmation";
import type { TranslationKey } from "@/lib/i18n";
import { tr } from "@/lib/uiText";
import { ElioraLogo } from "@/components/brand/ElioraLogo";

/**
 * Maps a Supabase Auth failure to an accurate, translated message.
 *
 * GoTrue answers an unconfirmed account and a real credential mismatch with
 * different error codes (`email_not_confirmed` vs `invalid_credentials`), but
 * the old UI printed the raw message for both, so "email not confirmed" looked
 * exactly like "wrong password". The raw message is never shown: it can carry
 * server detail, and it is not localised.
 */
function describeAuthError(
  error: unknown,
  t: (key: TranslationKey) => string
): string {
  const code =
    typeof error === "object" && error && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";
  const raw = error instanceof Error ? error.message : "";
  // Sign-up runs on our server (auth.register), which answers with tRPC codes.
  const data =
    typeof error === "object" && error && "data" in error
      ? ((error as { data?: { code?: string; appCode?: string | null; invalidFields?: string[] } | null }).data ?? null)
      : null;
  if (data?.appCode === "EMAIL_TAKEN") return t("login.emailExists");
  if (data?.code === "TOO_MANY_REQUESTS") return t("login.rateLimited");
  if (data?.appCode === "INVALID_INPUT")
    return data.invalidFields?.includes("email") ? t("login.emailInvalid") : t("login.genericError");

  if (code === "email_not_confirmed" || /email not confirmed/i.test(raw))
    return t("login.emailNotConfirmed");
  if (code === "invalid_credentials" || /invalid login credentials/i.test(raw))
    return t("login.invalidCredentials");
  if (code === "user_already_exists" || /already registered/i.test(raw))
    return t("login.emailExists");
  if (code === "email_address_invalid" || /email address .* is invalid/i.test(raw))
    return t("login.emailInvalid");
  if (
    code === "over_email_send_rate_limit" ||
    code === "over_request_rate_limit" ||
    /rate limit|too many requests/i.test(raw)
  )
    return t("login.rateLimited");
  if (/failed to fetch|networkerror|network request failed/i.test(raw))
    return t("login.network");
  if (/not configured/i.test(raw)) return t("login.notConfigured");
  return t("login.genericError");
}

/** Sign-in / registration screen. */
export default function Login() {
  const [, navigate] = useLocation();
  const { language, t, toggleLanguage } = useLanguage();
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [requestSupervisor, setRequestSupervisor] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const register = trpc.auth.register.useMutation();

  useEffect(() => {
    const outcome = resolveEmailConfirmationCallback(
      getInitialEmailConfirmationCallback(),
      Boolean(currentAccessToken())
    );
    if (outcome === "none") return;

    // Supabase may already have consumed the fragment during initialization.
    // Remove any remaining callback parameters without inspecting or logging them.
    window.history.replaceState(
      window.history.state,
      "",
      window.location.pathname
    );
    if (outcome === "confirmed") {
      navigate("/workspace");
      return;
    }

    setMode("signin");
    setNotice(t("login.emailNotConfirmed"));
  }, [navigate, t]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setNotice(null);
    setPending(true);
    try {
      if (mode === "signin") {
        await signIn(email.trim(), password);
        navigate("/workspace");
      } else {
        // The server creates the account ready to use (no e-mail is sent),
        // then this signs in with the password just chosen.
        await register.mutateAsync({
          email: email.trim(),
          password,
          name: name.trim() || undefined,
          requestSupervisor,
        });
        await signIn(email.trim(), password);
        navigate("/workspace");
      }
    } catch (submitError) {
      const message = describeAuthError(submitError, t);
      if (message === t("login.emailNotConfirmed")) {
        setNotice(message);
      } else {
        setError(message);
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="join-shell eliora-night">
      <div className="join-card">
        <Link href="/" className="join-brand" aria-label={t("action.backHome")}>
          <ElioraLogo size={34} />
        </Link>
        <span className="studio-kicker">
          {mode === "signin" ? t("login.kickerSignIn") : t("login.kickerSignUp")}
        </span>
        <h1>
          {mode === "signin" ? t("login.headingSignIn") : t("login.headingSignUp")}
        </h1>
        <button
          type="button"
          className="control-button"
          onClick={toggleLanguage}
          aria-label={
            language === "ar" ? "Switch to English layout" : tr("التبديل إلى العربية")
          }
          lang={language === "ar" ? "en" : "ar"}
        >
          {language === "ar" ? "EN" : tr("ع")}
        </button>
        <form onSubmit={submit} className="join-form">
          {mode === "signup" && (
            <label>
              {t("login.name")}
              <input
                value={name}
                onChange={event => setName(event.target.value)}
                placeholder={t("login.namePlaceholder")}
                autoComplete="name"
                maxLength={80}
              />
            </label>
          )}
          <label>
            <Mail size={15} /> {t("login.email")}
            <input
              type="email"
              value={email}
              onChange={event => setEmail(event.target.value)}
              required
              autoComplete="email"
              placeholder="you@example.com"
              dir="ltr"
            />
          </label>
          <label>
            <LockKeyhole size={15} /> {t("login.password")}
            <input
              type="password"
              value={password}
              onChange={event => setPassword(event.target.value)}
              required
              minLength={8}
              autoComplete={
                mode === "signin" ? "current-password" : "new-password"
              }
              placeholder="••••••••"
              dir="ltr"
            />
          </label>
          {mode === "signup" && (
            <label className="login-request">
              <input
                type="checkbox"
                checked={requestSupervisor}
                onChange={event => setRequestSupervisor(event.target.checked)}
                data-testid="signup-request-supervisor"
              />
              <span>
                <strong>{t("login.requestSupervisor")}</strong>
                <small>{t("login.requestSupervisorHint")}</small>
              </span>
            </label>
          )}
          {error && (
            <p
              className="join-story"
              role="alert"
              style={{ color: "var(--coral, #d95d5d)" }}
            >
              {error}
            </p>
          )}
          {notice && (
            <p className="join-story" role="status" aria-live="polite">
              {notice}
            </p>
          )}
          <Button className="button-gold" type="submit" disabled={pending}>
            {pending ? (
              <Loader2 className="animate-spin" size={17} />
            ) : (
              <LockKeyhole size={17} />
            )}
            {pending
              ? mode === "signin"
                ? t("login.signingIn")
                : t("login.creating")
              : mode === "signin"
                ? t("login.signIn")
                : t("login.signUp")}
          </Button>
        </form>
        <button
          type="button"
          className="logout-link"
          onClick={() => {
            setMode(current => (current === "signin" ? "signup" : "signin"));
            setError(null);
            setNotice(null);
          }}
        >
          {mode === "signin" ? t("login.toSignUp") : t("login.toSignIn")}
        </button>
      </div>
    </div>
  );
}
