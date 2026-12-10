// "My account": any signed-in user (admins included) changes their own password.

import { Button } from "@/components/ui/button";
import { MIN_PASSWORD_LENGTH, PasswordInput } from "@/components/admin/UserAccountDialogs";
import { useAuth } from "@/_core/hooks/useAuth";
import { useLanguage } from "@/contexts/LanguageContext";
import { changeOwnPassword } from "@/lib/supabase";
import { tr } from "@/lib/uiText";
import { ArrowLeft, ArrowRight, KeyRound, Loader2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Link } from "wouter";

export default function Account() {
  const { language } = useLanguage();
  const auth = useAuth({ redirectOnUnauthenticated: true });
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [saving, setSaving] = useState(false);
  const Back = language === "ar" ? ArrowRight : ArrowLeft;

  if (auth.loading || !auth.user) {
    return (
      <div className="loading-screen">
        <Loader2 className="animate-spin" />
      </div>
    );
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (next.length < MIN_PASSWORD_LENGTH) {
      toast.error(tr("كلمة المرور يجب أن تكون 8 أحرف على الأقل."));
      return;
    }
    if (next !== confirm) {
      toast.error(tr("كلمتا المرور الجديدتان غير متطابقتين."));
      return;
    }
    if (next === current) {
      toast.error(tr("اختر كلمة مرور مختلفة عن الحالية."));
      return;
    }
    setSaving(true);
    try {
      await changeOwnPassword(current, next);
      toast.success(tr("تم تغيير كلمة المرور، وتم تسجيل الخروج من أجهزتك الأخرى."));
      setCurrent("");
      setNext("");
      setConfirm("");
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (message === "WRONG_CURRENT_PASSWORD") toast.error(tr("كلمة المرور الحالية غير صحيحة."));
      else if (/weak|short|characters/i.test(message)) toast.error(tr("كلمة المرور الجديدة ضعيفة. اختر كلمة أطول."));
      else toast.error(tr("تعذر تغيير كلمة المرور. حاول مرة أخرى."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="room-shell admin-shell">
      <header className="room-topbar">
        <Link href="/workspace" className="room-back">
          <Back size={16} /> {tr("مساحة العمل")}
        </Link>
        <div>
          <span className="studio-kicker">{auth.user.email}</span>
          <h1>{tr("حسابي")}</h1>
        </div>
      </header>
      <main className="room-main admin-main">
        <section className="account-card">
          <h2>
            <KeyRound size={18} aria-hidden="true" /> {tr("تغيير كلمة المرور")}
          </h2>
          <p>{tr("أدخل كلمة المرور الحالية ثم الجديدة (8 أحرف على الأقل).")}</p>
          <form className="account-form" onSubmit={submit}>
            <label htmlFor="current-password">{tr("كلمة المرور الحالية")}</label>
            <PasswordInput id="current-password" value={current} onChange={setCurrent} autoComplete="current-password" />
            <label htmlFor="new-password">{tr("كلمة المرور الجديدة")}</label>
            <PasswordInput id="new-password" value={next} onChange={setNext} />
            <label htmlFor="confirm-password">{tr("تأكيد كلمة المرور الجديدة")}</label>
            <PasswordInput id="confirm-password" value={confirm} onChange={setConfirm} />
            <div className="account-form__actions">
              <Button type="submit" disabled={saving}>
                {saving && <Loader2 className="animate-spin" size={15} />} {tr("حفظ كلمة المرور")}
              </Button>
            </div>
          </form>
        </section>
      </main>
    </div>
  );
}
