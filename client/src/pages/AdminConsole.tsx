import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useAuth } from "@/_core/hooks/useAuth";
import { useLanguage } from "@/contexts/LanguageContext";
import { CreateUserDialog, ResetPasswordDialog } from "@/components/admin/UserAccountDialogs";
import { RoleRequests } from "@/components/admin/RoleRequests";
import { trpc } from "@/lib/trpc";
import { tr } from "@/lib/uiText";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  History,
  KeyRound,
  Loader2,
  Minus,
  Search,
  ShieldCheck,
  UserCog,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Link, useSearch } from "wouter";

type Role = "player" | "game_host" | "content_admin" | "super_admin";
type Tab = "users" | "roles" | "audit";

const ROLES: Role[] = ["super_admin", "content_admin", "game_host", "player"];

const ROLE_LABELS: Record<Role, string> = {
  super_admin: "المشرف العام",
  content_admin: "مسؤول المحتوى",
  game_host: "قائد اللعبة",
  player: "لاعب",
};

const CAPABILITY_LABELS: Record<string, { label: string; hint: string }> = {
  play: { label: "اللعب والانضمام للغرف", hint: "المشاركة في الرحلات مع الفريق." },
  manageContent: { label: "إدارة المحتوى", hint: "إنشاء القصص والمراحل والكروت وتعديلها وإرسالها للاعتماد." },
  publishContent: { label: "اعتماد ونشر وأرشفة القصص", hint: "نقل القصة من المراجعة إلى النشر أو الأرشيف." },
  hostRooms: { label: "إنشاء الغرف وتشغيلها", hint: "إنشاء غرفة لقصة منشورة وبدء الجلسة." },
  manageAllRooms: { label: "إدارة غرف الجميع", hint: "قائد اللعبة يدير غرفه فقط." },
  manageUsers: { label: "إدارة المستخدمين والأدوار", hint: "تغيير دور أي مستخدم عدا نفسه." },
  viewAuditLog: { label: "عرض سجل النشاط", hint: "قراءة كل الإجراءات المسجلة." },
};

const ENTITY_LABELS: Record<string, string> = {
  story: "قصة",
  stage: "مرحلة",
  card: "كارت",
  card_category: "فئة كروت",
  room: "غرفة",
  user: "مستخدم",
};

const ACTION_LABELS: Record<string, string> = {
  "story.created": "أنشأ قصة",
  "story.updated": "عدّل قصة",
  "story.archived": "أرشف قصة",
  "story.duplicated": "نسخ قصة",
  "story.status.draft": "أعاد قصة إلى المسودة",
  "story.status.under_review": "أرسل قصة للمراجعة",
  "story.status.approved": "اعتمد قصة",
  "story.status.published": "نشر قصة",
  "story.status.archived": "أرشف قصة",
  "stage.created": "أضاف مرحلة",
  "stage.updated": "عدّل مرحلة",
  "stage.deleted": "حذف مرحلة",
  "stage.puzzle_configured": "ضبط صورة اللغز لمرحلة",
  "stage.category_limits_saved": "حفظ حدود الفئات لمرحلة",
  "card.created": "أضاف كارتًا",
  "card.updated": "عدّل كارتًا",
  "card.deleted": "حذف كارتًا",
  "category.updated": "عدّل فئة كروت",
  "room.created": "أنشأ غرفة",
  "room.started": "بدأ العد التنازلي لغرفة",
  "room.activated": "شغّل غرفة",
  "room.status.open": "فتح غرفة",
  "room.status.lobby": "نقل غرفة إلى اللوبي",
  "room.status.paused": "أوقف غرفة مؤقتًا",
  "room.status.completed": "أنهى غرفة",
  "room.status.closed": "أغلق غرفة",
  "user.role_changed": "غيّر دور مستخدم",
  "user.created": "أنشأ حساب مستخدم",
  "user.password_reset": "عيّن كلمة مرور جديدة لمستخدم",
  "user.self_registered": "أنشأ حسابًا لنفسه",
  "user.role_request_approved": "وافق على طلب مشرف",
  "user.role_request_rejected": "رفض طلب مشرف",
};

function roleLabel(role: string | null | undefined) {
  return role && role in ROLE_LABELS ? tr(ROLE_LABELS[role as Role]) : tr("غير معروف");
}

function useDateFormat() {
  const { language } = useLanguage();
  return useMemo(() => {
    const format = new Intl.DateTimeFormat(language === "ar" ? "ar-EG" : "en-GB", {
      dateStyle: "medium",
      timeStyle: "short",
    });
    return (value: string | null | undefined) => (value ? format.format(new Date(value)) : "—");
  }, [language]);
}

function initialTab(search: string): Tab {
  const tab = new URLSearchParams(search).get("tab");
  return tab === "roles" || tab === "audit" ? tab : "users";
}

export default function AdminConsole() {
  const auth = useAuth();
  const search = useSearch();
  const { direction } = useLanguage();
  const Back = direction === "rtl" ? ArrowRight : ArrowLeft;
  const [tab, setTab] = useState<Tab>(() => initialTab(search));
  const bootstrap = trpc.foundation.bootstrap.useQuery(undefined, { enabled: Boolean(auth.user) });

  useEffect(() => setTab(initialTab(search)), [search]);

  if (auth.loading || bootstrap.isLoading) {
    return (
      <div className="loading-screen">
        <Loader2 className="animate-spin" />
        <span>{tr("نجهّز لوحة الإدارة…")}</span>
      </div>
    );
  }

  const permissions = bootstrap.data?.permissions;
  const canManageUsers = Boolean(permissions?.canManageUsers);
  // Older Workers do not send canViewAuditLog; both are super-admin only there.
  const canViewAudit = Boolean(permissions?.canViewAuditLog ?? permissions?.canManageUsers);

  if (!canManageUsers && !canViewAudit) {
    return (
      <div className="loading-screen">
        <ShieldCheck size={28} />
        <span>{tr("هذه الصفحة للمشرف العام فقط.")}</span>
        <Link href="/workspace">{tr("العودة لمساحة العمل")}</Link>
      </div>
    );
  }

  const tabs: Array<{ id: Tab; label: string; icon: typeof Users; allowed: boolean }> = [
    { id: "users", label: "المستخدمون", icon: Users, allowed: canManageUsers },
    { id: "roles", label: "الأدوار والصلاحيات", icon: ShieldCheck, allowed: canManageUsers },
    { id: "audit", label: "سجل النشاط", icon: History, allowed: canViewAudit },
  ];
  const visibleTabs = tabs.filter(item => item.allowed);
  const activeTab = visibleTabs.some(item => item.id === tab) ? tab : visibleTabs[0].id;

  return (
    <div className="room-shell admin-shell">
      <header className="room-topbar">
        <Link href="/workspace" className="room-back">
          <Back size={16} /> {tr("مساحة العمل")}
        </Link>
        <div>
          <span className="studio-kicker">{tr("إدارة المنصة")}</span>
          <h1>{tr("المستخدمون والصلاحيات والسجل")}</h1>
        </div>
      </header>
      <main className="room-main admin-main">
        <div className="admin-tabs" role="tablist" aria-label={tr("أقسام الإدارة")}>
          {visibleTabs.map(item => (
            <button
              key={item.id}
              type="button"
              role="tab"
              id={`admin-tab-${item.id}`}
              aria-controls={`admin-panel-${item.id}`}
              aria-selected={activeTab === item.id}
              className={activeTab === item.id ? "is-active" : ""}
              onClick={() => setTab(item.id)}
            >
              <item.icon size={17} aria-hidden="true" /> {tr(item.label)}
            </button>
          ))}
        </div>
        <section
          className="admin-panel"
          role="tabpanel"
          id={`admin-panel-${activeTab}`}
          aria-labelledby={`admin-tab-${activeTab}`}
        >
          {activeTab === "users" && <UsersPanel currentUserId={auth.user?.id ?? ""} />}
          {activeTab === "roles" && <RolesPanel />}
          {activeTab === "audit" && <AuditPanel />}
        </section>
      </main>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

type PendingChange = { userId: string; name: string; from: Role; to: Role };

function UsersPanel({ currentUserId }: { currentUserId: string }) {
  const formatDate = useDateFormat();
  const utils = trpc.useUtils();
  const [searchText, setSearchText] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [roleFilter, setRoleFilter] = useState<Role | undefined>();
  const [page, setPage] = useState(1);
  const [pending, setPending] = useState<PendingChange | null>(null);
  const [creating, setCreating] = useState(false);
  const [resetTarget, setResetTarget] = useState<{ userId: string; name: string } | null>(null);
  const pageSize = 20;

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearchTerm(searchText.trim());
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchText]);

  const users = trpc.users.list.useQuery(
    { search: searchTerm || undefined, role: roleFilter, page, pageSize },
    { placeholderData: previous => previous }
  );
  const setRole = trpc.users.setRole.useMutation({
    onSuccess: () => {
      toast.success(tr("تم تغيير الدور"));
      void utils.users.list.invalidate();
      void utils.admin.auditLog.invalidate();
    },
    onError: error => {
      if (error.data?.code === "CONFLICT") {
        toast.error(
          /super admin/i.test(error.message)
            ? tr("يجب أن يبقى مشرف عام واحد على الأقل.")
            : tr("تغيّر دور هذا المستخدم للتو. حدّث الصفحة وحاول مرة أخرى.")
        );
      } else if (error.data?.code === "FORBIDDEN") {
        toast.error(tr("لا يمكنك تنفيذ هذا التغيير."));
      } else {
        toast.error(tr("تعذر تغيير الدور. حاول مرة أخرى."));
      }
      void utils.users.list.invalidate();
    },
    onSettled: () => setPending(null),
  });

  const data = users.data;
  const totalPages = data ? Math.max(1, Math.ceil(data.total / pageSize)) : 1;

  return (
    <div className="admin-users">
      <div className="admin-users__actions">
        <Button type="button" onClick={() => setCreating(true)}>
          <UserPlus size={16} /> {tr("إضافة مستخدم")}
        </Button>
      </div>
      <label className="admin-search">
        <Search size={17} aria-hidden="true" />
        <span className="sr-only">{tr("ابحث بالاسم أو البريد")}</span>
        <input
          type="search"
          value={searchText}
          onChange={event => setSearchText(event.target.value)}
          placeholder={tr("ابحث بالاسم أو البريد")}
          maxLength={80}
        />
        {searchText && (
          <button type="button" onClick={() => setSearchText("")} aria-label={tr("مسح البحث")}>
            <X size={15} />
          </button>
        )}
      </label>
      <RoleRequests formatDate={formatDate} />
      <div className="admin-role-filter" role="group" aria-label={tr("تصفية حسب الدور")}>
        <button
          type="button"
          className={!roleFilter ? "is-active" : ""}
          aria-pressed={!roleFilter}
          onClick={() => {
            setRoleFilter(undefined);
            setPage(1);
          }}
        >
          <span>{tr("الكل")}</span>
          <strong>{data ? Object.values(data.roleCounts).reduce((sum, value) => sum + value, 0) : "…"}</strong>
        </button>
        {ROLES.map(role => (
          <button
            key={role}
            type="button"
            className={`role-chip role-chip--${role} ${roleFilter === role ? "is-active" : ""}`}
            aria-pressed={roleFilter === role}
            onClick={() => {
              setRoleFilter(role);
              setPage(1);
            }}
          >
            <span>{roleLabel(role)}</span>
            <strong>{data?.roleCounts[role] ?? "…"}</strong>
          </button>
        ))}
      </div>


      {users.isLoading ? (
        <div className="admin-empty">
          <Loader2 className="animate-spin" />
        </div>
      ) : users.error ? (
        <div className="admin-empty">
          <span>{tr("تعذر تحميل المستخدمين.")}</span>
          <Button variant="outline" onClick={() => users.refetch()}>
            {tr("إعادة المحاولة")}
          </Button>
        </div>
      ) : !data?.users.length ? (
        <div className="admin-empty">
          <Users size={26} />
          <span>{tr("لا يوجد مستخدمون مطابقون.")}</span>
        </div>
      ) : (
        <ul className="admin-user-list" aria-busy={users.isFetching}>
          {data.users.map(user => {
            const self = user.id === currentUserId;
            const name = user.name || user.email || tr("مستخدم بلا اسم");
            return (
              <li key={user.id} className="admin-user">
                <span className={`admin-user__initial role-chip--${user.role}`} aria-hidden="true">
                  {name.slice(0, 1).toUpperCase()}
                </span>
                <div className="admin-user__body">
                  <strong>
                    {name}
                    {self && <em>{tr("أنت")}</em>}
                  </strong>
                  {user.email && <span dir="ltr">{user.email}</span>}
                  <small>
                    {tr("آخر دخول:")} {formatDate(user.lastSignedIn)} · {tr("انضم")} {formatDate(user.createdAt)}
                  </small>
                </div>
                <label className="admin-user__role">
                  <span className="sr-only">{tr("دور {name}", { name })}</span>
                  <select
                    value={user.role}
                    disabled={self || setRole.isPending}
                    title={self ? tr("لا يمكنك تغيير دورك") : undefined}
                    onChange={event =>
                      setPending({ userId: user.id, name, from: user.role, to: event.target.value as Role })
                    }
                  >
                    {ROLES.map(role => (
                      <option key={role} value={role}>
                        {roleLabel(role)}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={15} aria-hidden="true" />
                </label>
                {!self && (
                  <button
                    type="button"
                    className="admin-user__password"
                    onClick={() => setResetTarget({ userId: user.id, name })}
                    aria-label={tr("تعيين كلمة مرور جديدة لـ {name}", { name })}
                    title={tr("تعيين كلمة مرور جديدة")}
                  >
                    <KeyRound size={16} />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {data && data.total > pageSize && (
        <nav className="admin-pager" aria-label={tr("صفحات المستخدمين")}>
          <Button variant="outline" disabled={page <= 1} onClick={() => setPage(value => value - 1)}>
            {tr("السابق")}
          </Button>
          <span>{tr("صفحة {page} من {total}", { page, total: totalPages })}</span>
          <Button variant="outline" disabled={page >= totalPages} onClick={() => setPage(value => value + 1)}>
            {tr("التالي")}
          </Button>
        </nav>
      )}

      <CreateUserDialog open={creating} onOpenChange={setCreating} roles={ROLES} roleLabel={roleLabel} />
      <ResetPasswordDialog target={resetTarget} onClose={() => setResetTarget(null)} />

      <AlertDialog open={Boolean(pending)} onOpenChange={open => !open && !setRole.isPending && setPending(null)}>
        <AlertDialogContent className="eliora-night">
          <AlertDialogHeader>
            <AlertDialogTitle>{tr("تغيير الدور")}</AlertDialogTitle>
            <AlertDialogDescription>
              {pending &&
                tr("سيتغير دور {name} من «{from}» إلى «{to}». تبدأ الصلاحيات الجديدة مع طلبه التالي ويُسجَّل التغيير في السجل.", {
                  name: pending.name,
                  from: roleLabel(pending.from),
                  to: roleLabel(pending.to),
                })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={setRole.isPending}>{tr("إلغاء")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={setRole.isPending}
              onClick={event => {
                event.preventDefault();
                if (pending) setRole.mutate({ userId: pending.userId, role: pending.to });
              }}
            >
              {setRole.isPending && <Loader2 className="animate-spin" size={15} />} {tr("تأكيد التغيير")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Roles and permissions
// ---------------------------------------------------------------------------

function RolesPanel() {
  const { language } = useLanguage();
  const matrix = trpc.admin.capabilities.useQuery();
  const directory = trpc.foundation.roleDirectory.useQuery();

  if (matrix.isLoading || directory.isLoading) {
    return (
      <div className="admin-empty">
        <Loader2 className="animate-spin" />
      </div>
    );
  }
  if (matrix.error || !matrix.data) {
    return (
      <div className="admin-empty">
        <span>{tr("تعذر تحميل الصلاحيات.")}</span>
        <Button variant="outline" onClick={() => matrix.refetch()}>
          {tr("إعادة المحاولة")}
        </Button>
      </div>
    );
  }

  return (
    <div className="admin-roles">
      <p className="admin-note">
        <ShieldCheck size={16} aria-hidden="true" />
        {tr("هذه الصلاحيات يفرضها الخادم على كل طلب، وليست مجرد إخفاء للأزرار. لتغيير دور شخص استخدم قسم المستخدمين.")}
      </p>
      <div className="admin-role-cards">
        {(directory.data ?? []).map(role => (
          <article key={role.id} className={`admin-role-card role-chip--${role.id}`}>
            <strong>{language === "ar" ? role.label : role.labelEn}</strong>
            <span>{tr(role.description)}</span>
          </article>
        ))}
      </div>
      <div className="admin-matrix-wrap">
        <table className="admin-matrix">
          <caption className="sr-only">{tr("مصفوفة الصلاحيات")}</caption>
          <thead>
            <tr>
              <th scope="col">{tr("الصلاحية")}</th>
              {ROLES.map(role => (
                <th key={role} scope="col">
                  {roleLabel(role)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {matrix.data.map(capability => {
              const label = CAPABILITY_LABELS[capability.id];
              return (
                <tr key={capability.id}>
                  <th scope="row">
                    <strong>{label ? tr(label.label) : capability.id}</strong>
                    {label && <small>{tr(label.hint)}</small>}
                  </th>
                  {ROLES.map(role => {
                    const allowed = (capability.roles as string[]).includes(role);
                    return (
                      <td key={role} className={allowed ? "is-allowed" : ""}>
                        {allowed ? <Check size={17} aria-hidden="true" /> : <Minus size={15} aria-hidden="true" />}
                        <span className="sr-only">{allowed ? tr("مسموح") : tr("غير مسموح")}</span>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------

function AuditPanel() {
  const formatDate = useDateFormat();
  const [entityType, setEntityType] = useState<string>("");
  const [actor, setActor] = useState<{ id: string; name: string } | null>(null);
  const [expanded, setExpanded] = useState<number | null>(null);

  const log = trpc.admin.auditLog.useInfiniteQuery(
    { limit: 30, entityType: entityType || undefined, actorId: actor?.id },
    { getNextPageParam: last => last.nextCursor }
  );
  const events = log.data?.pages.flatMap(page => page.events) ?? [];

  return (
    <div className="admin-audit">
      <div className="admin-audit__filters">
        <label className="admin-select">
          <span>{tr("النوع")}</span>
          <select value={entityType} onChange={event => setEntityType(event.target.value)}>
            <option value="">{tr("كل الأنواع")}</option>
            {Object.entries(ENTITY_LABELS).map(([id, label]) => (
              <option key={id} value={id}>
                {tr(label)}
              </option>
            ))}
          </select>
          <ChevronDown size={15} aria-hidden="true" />
        </label>
        {actor && (
          <button type="button" className="admin-filter-chip" onClick={() => setActor(null)}>
            <UserCog size={15} aria-hidden="true" />
            {tr("بواسطة {name}", { name: actor.name })}
            <X size={14} aria-label={tr("إزالة التصفية")} />
          </button>
        )}
      </div>

      {log.isLoading ? (
        <div className="admin-empty">
          <Loader2 className="animate-spin" />
        </div>
      ) : log.error ? (
        <div className="admin-empty">
          <span>{tr("تعذر تحميل السجل.")}</span>
          <Button variant="outline" onClick={() => log.refetch()}>
            {tr("إعادة المحاولة")}
          </Button>
        </div>
      ) : !events.length ? (
        <div className="admin-empty">
          <History size={26} />
          <span>{tr("لا توجد أحداث مطابقة.")}</span>
        </div>
      ) : (
        <ol className="admin-audit__list">
          {events.map(event => {
            const actorName = event.actor ? event.actor.name || event.actor.email || tr("مستخدم بلا اسم") : tr("النظام");
            const entity = ENTITY_LABELS[event.entityType] ? tr(ENTITY_LABELS[event.entityType]) : event.entityType;
            const hasDetails = event.metadata !== null && typeof event.metadata === "object";
            const roleChange =
              event.action === "user.role_changed" && hasDetails
                ? (event.metadata as { from?: string; to?: string })
                : null;
            return (
              <li key={event.id} className="admin-event">
                <span className={`admin-event__dot admin-event__dot--${event.entityType}`} aria-hidden="true" />
                <div className="admin-event__body">
                  <p>
                    {event.actor ? (
                      <button
                        type="button"
                        className="admin-event__actor"
                        onClick={() => setActor({ id: event.actor!.id, name: actorName })}
                        title={tr("عرض نشاط هذا الشخص فقط")}
                      >
                        {actorName}
                      </button>
                    ) : (
                      <strong>{actorName}</strong>
                    )}{" "}
                    {ACTION_LABELS[event.action] ? (
                      tr(ACTION_LABELS[event.action])
                    ) : (
                      <>
                        <code dir="ltr">{event.action}</code> {entity}
                      </>
                    )}{" "}
                    {event.entityId && (
                      <span className="admin-event__entity" dir="ltr">
                        #{event.entityType === "user" ? event.entityId.slice(0, 8) : event.entityId}
                      </span>
                    )}
                  </p>
                  {roleChange && (
                    <p className="admin-event__change">
                      {roleLabel(roleChange.from)} → {roleLabel(roleChange.to)}
                    </p>
                  )}
                  <small>
                    <time dateTime={event.createdAt}>{formatDate(event.createdAt)}</time>
                    {event.actor?.role && <> · {roleLabel(event.actor.role)}</>}
                  </small>
                  {hasDetails && (
                    <>
                      <button
                        type="button"
                        className="admin-event__toggle"
                        aria-expanded={expanded === event.id}
                        onClick={() => setExpanded(value => (value === event.id ? null : event.id))}
                      >
                        {expanded === event.id ? tr("إخفاء التفاصيل") : tr("التفاصيل")}
                      </button>
                      {expanded === event.id && (
                        <pre dir="ltr" className="admin-event__details">
                          {JSON.stringify(event.metadata, null, 2)}
                        </pre>
                      )}
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}

      {log.hasNextPage && (
        <div className="admin-pager">
          <Button variant="outline" disabled={log.isFetchingNextPage} onClick={() => log.fetchNextPage()}>
            {log.isFetchingNextPage && <Loader2 className="animate-spin" size={15} />} {tr("عرض أحداث أقدم")}
          </Button>
        </div>
      )}
    </div>
  );
}
