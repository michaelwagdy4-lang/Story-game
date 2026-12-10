// Super-admin dialogs: create an account with a chosen password, and set a new
// password for someone who lost theirs. The password is shown once so the
// admin can hand it over; the person can change it later from "My account".

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { trpc } from "@/lib/trpc";
import { tr } from "@/lib/uiText";
import { Eye, EyeOff, Loader2, RefreshCw } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";

export type Role = "player" | "game_host" | "content_admin" | "super_admin";

export const MIN_PASSWORD_LENGTH = 8;

/** A readable random password: no look-alike characters (0/O, 1/l/I). */
export function generatePassword(length = 12): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const bytes = new Uint32Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, value => alphabet[value % alphabet.length]).join("");
}

export function PasswordInput({
  id,
  value,
  onChange,
  autoComplete = "new-password",
  withGenerator = false,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete?: string;
  withGenerator?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="account-password">
      <input
        id={id}
        type={visible ? "text" : "password"}
        value={value}
        dir="ltr"
        autoComplete={autoComplete}
        minLength={MIN_PASSWORD_LENGTH}
        maxLength={72}
        required
        onChange={event => onChange(event.target.value)}
      />
      <button
        type="button"
        onClick={() => setVisible(shown => !shown)}
        aria-label={visible ? tr("إخفاء كلمة المرور") : tr("إظهار كلمة المرور")}
        title={visible ? tr("إخفاء كلمة المرور") : tr("إظهار كلمة المرور")}
      >
        {visible ? <EyeOff size={16} /> : <Eye size={16} />}
      </button>
      {withGenerator && (
        <button
          type="button"
          onClick={() => {
            onChange(generatePassword());
            setVisible(true);
          }}
          aria-label={tr("توليد كلمة مرور")}
          title={tr("توليد كلمة مرور")}
        >
          <RefreshCw size={16} />
        </button>
      )}
    </div>
  );
}

export function CreateUserDialog({
  open,
  onOpenChange,
  roles,
  roleLabel,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  roles: Role[];
  roleLabel: (role: Role) => string;
}) {
  const utils = trpc.useUtils();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState(() => generatePassword());
  const [role, setRole] = useState<Role>("super_admin");

  const reset = () => {
    setName("");
    setEmail("");
    setPassword(generatePassword());
    setRole("super_admin");
  };

  const create = trpc.users.create.useMutation({
    onSuccess: () => {
      toast.success(tr("تم إنشاء الحساب. أرسل البريد وكلمة المرور للمستخدم ليسجّل الدخول."));
      void utils.users.list.invalidate();
      void utils.admin.auditLog.invalidate();
      reset();
      onOpenChange(false);
    },
    onError: error => {
      if (error.data?.code === "CONFLICT") toast.error(tr("يوجد حساب بهذا البريد بالفعل."));
      else if (error.data?.code === "BAD_REQUEST") toast.error(tr("تحقّق من البريد وأن كلمة المرور 8 أحرف على الأقل."));
      else toast.error(tr("تعذر إنشاء الحساب. حاول مرة أخرى."));
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (password.length < MIN_PASSWORD_LENGTH) {
      toast.error(tr("كلمة المرور يجب أن تكون 8 أحرف على الأقل."));
      return;
    }
    create.mutate({ name: name.trim(), email: email.trim(), password, role });
  };

  return (
    <Dialog open={open} onOpenChange={value => !create.isPending && onOpenChange(value)}>
      <DialogContent className="eliora-night">
        <form className="account-form" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{tr("إضافة مستخدم")}</DialogTitle>
            <DialogDescription>
              {tr("أنشئ حسابًا بكلمة مرور تختارها. يستطيع المستخدم تغييرها لاحقًا من «حسابي».")}
            </DialogDescription>
          </DialogHeader>
          <label htmlFor="new-user-name">{tr("الاسم")}</label>
          <input id="new-user-name" value={name} maxLength={80} required onChange={event => setName(event.target.value)} />
          <label htmlFor="new-user-email">{tr("البريد الإلكتروني")}</label>
          <input
            id="new-user-email"
            type="email"
            dir="ltr"
            autoComplete="off"
            value={email}
            maxLength={254}
            required
            onChange={event => setEmail(event.target.value)}
          />
          <label htmlFor="new-user-password">{tr("كلمة المرور")}</label>
          <PasswordInput id="new-user-password" value={password} onChange={setPassword} withGenerator />
          <label htmlFor="new-user-role">{tr("الدور")}</label>
          <select id="new-user-role" value={role} onChange={event => setRole(event.target.value as Role)}>
            {roles.map(option => (
              <option key={option} value={option}>
                {roleLabel(option)}
              </option>
            ))}
          </select>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={create.isPending} onClick={() => onOpenChange(false)}>
              {tr("إلغاء")}
            </Button>
            <Button type="submit" disabled={create.isPending}>
              {create.isPending && <Loader2 className="animate-spin" size={15} />} {tr("إنشاء الحساب")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ResetPasswordDialog({
  target,
  onClose,
}: {
  target: { userId: string; name: string } | null;
  onClose: () => void;
}) {
  const utils = trpc.useUtils();
  const [password, setPassword] = useState(() => generatePassword());
  const setPasswordMutation = trpc.users.setPassword.useMutation({
    onSuccess: result => {
      toast.success(
        result.signedOut
          ? tr("تم تعيين كلمة المرور الجديدة وتسجيل خروج المستخدم من كل أجهزته. أرسلها للمستخدم.")
          : tr("تم تعيين كلمة المرور الجديدة. أرسلها للمستخدم.")
      );
      void utils.admin.auditLog.invalidate();
      setPassword(generatePassword());
      onClose();
    },
    onError: error => {
      if (error.data?.code === "FORBIDDEN") toast.error(tr("غيّر كلمة مرورك من «حسابي»."));
      else toast.error(tr("تعذر تعيين كلمة المرور. حاول مرة أخرى."));
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!target) return;
    if (password.length < MIN_PASSWORD_LENGTH) {
      toast.error(tr("كلمة المرور يجب أن تكون 8 أحرف على الأقل."));
      return;
    }
    setPasswordMutation.mutate({ userId: target.userId, password });
  };

  return (
    <Dialog open={Boolean(target)} onOpenChange={open => !open && !setPasswordMutation.isPending && onClose()}>
      <DialogContent className="eliora-night">
        <form className="account-form" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{tr("تعيين كلمة مرور جديدة")}</DialogTitle>
            <DialogDescription>
              {target && tr("كلمة المرور الحالية لـ {name} ستتوقف عن العمل.", { name: target.name })}
            </DialogDescription>
          </DialogHeader>
          <label htmlFor="reset-user-password">{tr("كلمة المرور الجديدة")}</label>
          <PasswordInput id="reset-user-password" value={password} onChange={setPassword} withGenerator />
          <DialogFooter>
            <Button type="button" variant="outline" disabled={setPasswordMutation.isPending} onClick={onClose}>
              {tr("إلغاء")}
            </Button>
            <Button type="submit" disabled={setPasswordMutation.isPending}>
              {setPasswordMutation.isPending && <Loader2 className="animate-spin" size={15} />} {tr("حفظ كلمة المرور")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
