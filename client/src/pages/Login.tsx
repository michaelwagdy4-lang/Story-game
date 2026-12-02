import { Button } from "@/components/ui/button";
import { Compass, Loader2, LockKeyhole, Mail } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import {
  currentAccessToken,
  getInitialEmailConfirmationCallback,
  resendSignupConfirmation,
  signIn,
  signUp,
} from "@/lib/supabase";
import { resolveEmailConfirmationCallback } from "@/lib/emailConfirmation";

/** Supabase Auth entry point. Replaces the Manus OAuth redirect. */
export default function Login() {
  const [, navigate] = useLocation();
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [confirmationRequired, setConfirmationRequired] = useState(false);
  const [resending, setResending] = useState(false);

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
    setConfirmationRequired(true);
    setNotice(
      outcome === "expired"
        ? "انتهت صلاحية رابط التأكيد أو استُخدم مسبقًا. أدخل بريدك الإلكتروني وأعد إرسال رسالة جديدة."
        : "تعذّر إتمام تأكيد البريد. أدخل بريدك الإلكتروني لإعادة إرسال رسالة التأكيد."
    );
  }, [navigate]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setNotice(null);
    setConfirmationRequired(false);
    setPending(true);
    try {
      if (mode === "signin") {
        await signIn(email.trim(), password);
        navigate("/workspace");
      } else {
        const result = await signUp(
          email.trim(),
          password,
          name.trim() || undefined
        );
        if (result.confirmationRequired) {
          setConfirmationRequired(true);
          setNotice(
            "تم إنشاء الحساب. أكّد بريدك الإلكتروني من الرسالة، أو أعد إرسال رابط التأكيد أدناه."
          );
        } else {
          navigate("/workspace");
        }
      }
    } catch (submitError) {
      const message =
        submitError instanceof Error
          ? submitError.message
          : "تعذّر إكمال الدخول.";
      if (
        /confirm|otp_expired|email link.*(?:expired|invalid)/i.test(message)
      ) {
        setConfirmationRequired(true);
        setNotice(
          "تعذّر تأكيد البريد. أدخل بريدك الإلكتروني لإعادة إرسال رسالة التأكيد."
        );
      } else {
        setError(message);
      }
    } finally {
      setPending(false);
    }
  };

  const resendConfirmation = async () => {
    const address = email.trim();
    if (!address) {
      setError("أدخل بريدك الإلكتروني أولًا.");
      return;
    }

    setError(null);
    setNotice(null);
    setResending(true);
    try {
      await resendSignupConfirmation(address);
      setConfirmationRequired(true);
      setNotice(
        "تم إرسال رسالة تأكيد جديدة. افحص صندوق الوارد والبريد غير الهام."
      );
    } catch (resendError) {
      const message =
        resendError instanceof Error
          ? resendError.message
          : "تعذّر إعادة إرسال رسالة التأكيد.";
      setError(message);
    } finally {
      setResending(false);
    }
  };

  return (
    <div className="join-shell">
      <div className="join-card">
        <Link href="/" className="join-brand">
          <Compass size={18} /> StoryQuest
        </Link>
        <span className="studio-kicker">
          {mode === "signin" ? "SIGN IN / ADMIN ACCESS" : "CREATE ACCOUNT"}
        </span>
        <h1>{mode === "signin" ? "دخول المشرفين والقادة" : "حساب جديد"}</h1>
        <p className="join-story">
          الدخول يتم عبر Supabase Auth. الحسابات الجديدة تبدأ بدور لاعب، ويمنح
          المشرف العام الأدوار الأعلى.
        </p>
        <form onSubmit={submit} className="join-form">
          {mode === "signup" && (
            <label>
              الاسم المعروض
              <input
                value={name}
                onChange={event => setName(event.target.value)}
                placeholder="اسمك"
                autoComplete="name"
                maxLength={120}
              />
            </label>
          )}
          <label>
            <Mail size={15} /> البريد الإلكتروني
            <input
              type="email"
              value={email}
              onChange={event => setEmail(event.target.value)}
              required
              autoComplete="email"
              placeholder="you@example.com"
            />
          </label>
          <label>
            <LockKeyhole size={15} /> كلمة المرور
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
            />
          </label>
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
            {mode === "signin" ? " تسجيل الدخول" : " إنشاء الحساب"}
          </Button>
          {confirmationRequired && (
            <Button
              className="button-gold"
              type="button"
              onClick={resendConfirmation}
              disabled={pending || resending || !email.trim()}
            >
              {resending ? (
                <Loader2 className="animate-spin" size={17} />
              ) : (
                <Mail size={17} />
              )}
              {resending
                ? " جارٍ إرسال رسالة التأكيد"
                : " إعادة إرسال رسالة التأكيد"}
            </Button>
          )}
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
          {mode === "signin"
            ? "ليس لديك حساب؟ أنشئ حسابًا"
            : "لديك حساب؟ سجّل الدخول"}
        </button>
      </div>
    </div>
  );
}
