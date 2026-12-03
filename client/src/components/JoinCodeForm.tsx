import { tr } from "@/lib/uiText";
import { ArrowLeft, ArrowRight, KeyRound } from "lucide-react";
import { useState } from "react";
import { useLocation } from "wouter";
import { useLanguage } from "@/contexts/LanguageContext";

/** Room codes are generated as short upper-case alphanumerics (the API accepts 4–16). */
export function normalizeRoomCode(value: string): string {
  return value.replace(/[^0-9a-z]/gi, "").toUpperCase().slice(0, 16);
}

/**
 * Player entry: no account, no e-mail, no password — only the room code the
 * host shares. The name is asked on the next screen (`/join/:code`), which is
 * the existing guest-session flow.
 */
export function JoinCodeForm({ autoFocus = false, compact = false }: { autoFocus?: boolean; compact?: boolean }) {
  const { direction } = useLanguage();
  const [, navigate] = useLocation();
  const [code, setCode] = useState("");
  const [touched, setTouched] = useState(false);
  const valid = code.length >= 4;
  const Arrow = direction === "rtl" ? ArrowLeft : ArrowRight;

  return (
    <form
      className={`join-code-form ${compact ? "join-code-form--compact" : ""}`}
      onSubmit={event => {
        event.preventDefault();
        setTouched(true);
        if (valid) navigate(`/join/${code}`);
      }}
    >
      <label htmlFor="eliora-room-code" className="join-code-form__label">
        <KeyRound size={16} aria-hidden="true" /> {tr("رمز الغرفة")}
      </label>
      <div className="join-code-form__row">
        <input
          id="eliora-room-code"
          dir="ltr"
          inputMode="text"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          autoFocus={autoFocus}
          maxLength={16}
          value={code}
          placeholder="ABC123"
          aria-invalid={touched && !valid}
          aria-describedby="eliora-room-code-hint"
          onChange={event => setCode(normalizeRoomCode(event.target.value))}
        />
        <button type="submit" className="eliora-btn eliora-btn--primary">
          {tr("انطلق")} <Arrow size={18} aria-hidden="true" />
        </button>
      </div>
      <small id="eliora-room-code-hint" className={touched && !valid ? "is-error" : undefined}>
        {touched && !valid
          ? tr("اكتب رمز الغرفة كاملًا (4 أحرف على الأقل).")
          : tr("لا حساب ولا كلمة مرور — فقط الرمز الذي يعطيه لك قائد اللعبة.")}
      </small>
    </form>
  );
}
