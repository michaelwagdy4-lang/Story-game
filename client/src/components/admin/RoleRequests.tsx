import { Button } from "@/components/ui/button";
import { trpc } from "@/lib/trpc";
import { tr } from "@/lib/uiText";
import { Check, ChevronDown, Loader2, MailCheck, MailWarning, UserCheck, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

type StaffRole = "game_host" | "content_admin";

const GRANTABLE: { role: StaffRole; label: string }[] = [
  { role: "game_host", label: "قائد اللعبة (مشرف غرف)" },
  { role: "content_admin", label: "مسؤول المحتوى" },
];

/**
 * Supervisor requests waiting for a super admin: approve with the role of
 * their choice (which also lets an unconfirmed account sign in) or reject.
 */
export function RoleRequests({ formatDate }: { formatDate: (value: string | null | undefined) => string }) {
  const utils = trpc.useUtils();
  const requests = trpc.users.requests.useQuery(undefined, { refetchInterval: 60_000 });
  const [roles, setRoles] = useState<Record<number, StaffRole>>({});
  const [busy, setBusy] = useState<number | null>(null);
  const decide = trpc.users.decideRequest.useMutation({
    onSuccess: result => {
      if (result.status === "approved") {
        toast.success(
          result.emailConfirmed === false
            ? tr("تمت الموافقة، لكن تعذّر تفعيل البريد. أعد تعيين كلمة المرور له من القائمة.")
            : tr("تمت الموافقة. يمكنه الآن تسجيل الدخول بدوره الجديد.")
        );
      } else {
        toast.success(tr("تم رفض الطلب."));
      }
    },
    onError: error => {
      toast.error(
        error.data?.code === "CONFLICT"
          ? tr("قرّر مسؤول آخر هذا الطلب للتو.")
          : tr("تعذّر حفظ القرار. حاول مرة أخرى.")
      );
    },
    onSettled: () => {
      setBusy(null);
      void utils.users.requests.invalidate();
      void utils.users.list.invalidate();
      void utils.admin.auditLog.invalidate();
    },
  });

  const data = requests.data;
  if (!data || !data.available || data.requests.length === 0) return null;

  return (
    <section className="admin-requests" aria-labelledby="admin-requests-title" data-testid="role-requests">
      <h2 id="admin-requests-title">
        <UserCheck size={18} aria-hidden="true" /> {tr("طلبات الانضمام كمشرف")}
        <span className="admin-requests__count">{data.requests.length}</span>
      </h2>
      <ul className="admin-user-list">
        {data.requests.map(request => {
          const name = request.name || request.email || tr("مستخدم بلا اسم");
          const role = roles[request.id] ?? "game_host";
          const working = busy === request.id;
          return (
            <li key={request.id} className="admin-user" data-testid="role-request">
              <span className="admin-user__initial role-chip--game_host" aria-hidden="true">
                {name.slice(0, 1).toUpperCase()}
              </span>
              <div className="admin-user__body">
                <strong>{name}</strong>
                {request.email && <span dir="ltr">{request.email}</span>}
                <small>
                  {tr("طلب في")} {formatDate(request.createdAt)} ·{" "}
                  {request.emailConfirmed === false ? (
                    <span className="admin-requests__unconfirmed">
                      <MailWarning size={13} aria-hidden="true" /> {tr("البريد غير موثَّق — تأكّد من هوية صاحبه قبل الموافقة")}
                    </span>
                  ) : request.emailConfirmed ? (
                    <span>
                      <MailCheck size={13} aria-hidden="true" /> {tr("البريد مؤكَّد")}
                    </span>
                  ) : null}
                </small>
              </div>
              <label className="admin-user__role">
                <span className="sr-only">{tr("الدور الذي يُمنح لـ {name}", { name })}</span>
                <select
                  value={role}
                  disabled={working}
                  onChange={event => setRoles(current => ({ ...current, [request.id]: event.target.value as StaffRole }))}
                >
                  {GRANTABLE.map(item => (
                    <option key={item.role} value={item.role}>
                      {tr(item.label)}
                    </option>
                  ))}
                </select>
                <ChevronDown size={15} aria-hidden="true" />
              </label>
              <div className="admin-requests__actions">
                <Button
                  type="button"
                  size="sm"
                  disabled={working || decide.isPending}
                  onClick={() => {
                    setBusy(request.id);
                    decide.mutate({ requestId: request.id, decision: "approve", role });
                  }}
                  data-testid="role-request-approve"
                >
                  {working ? <Loader2 className="animate-spin" size={15} /> : <Check size={15} />} {tr("موافقة")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={working || decide.isPending}
                  onClick={() => {
                    setBusy(request.id);
                    decide.mutate({ requestId: request.id, decision: "reject" });
                  }}
                  data-testid="role-request-reject"
                >
                  <X size={15} /> {tr("رفض")}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
