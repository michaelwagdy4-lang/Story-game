import { Button } from "@/components/ui/button";
import { Compass, Loader2, LockKeyhole, Mail } from "lucide-react";
import { useState } from "react";
import { Link, useLocation } from "wouter";
import { signIn, signUp } from "@/lib/supabase";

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
        await signUp(email.trim(), password, name.trim() || undefined);
        navigate("/workspace");
      }
    } catch (submitError) {
      const message = submitError instanceof Error ? submitError.message : "تعذّر إكمال الدخول.";
      if (/confirm/i.test(message)) {
        setNotice(message);
      } else {
        setError(message);
      }
    } finally {
      setPending(false);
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
          الدخول يتم عبر Supabase Auth. الحسابات الجديدة تبدأ بدور لاعب، ويمنح المشرف العام الأدوار الأعلى.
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
              autoComplete={mode === "signin" ? "current-password" : "new-password"}
              placeholder="••••••••"
            />
          </label>
          {error && (
            <p className="join-story" role="alert" style={{ color: "var(--coral, #d95d5d)" }}>
              {error}
            </p>
          )}
          {notice && <p className="join-story">{notice}</p>}
          <Button className="button-gold" type="submit" disabled={pending}>
            {pending ? <Loader2 className="animate-spin" size={17} /> : <LockKeyhole size={17} />}
            {mode === "signin" ? " تسجيل الدخول" : " إنشاء الحساب"}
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
          {mode === "signin" ? "ليس لديك حساب؟ أنشئ حسابًا" : "لديك حساب؟ سجّل الدخول"}
        </button>
      </div>
    </div>
  );
}
