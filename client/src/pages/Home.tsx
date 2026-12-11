import { useAuth } from "@/_core/hooks/useAuth";
import { useLanguage } from "@/contexts/LanguageContext";
import { useTheme } from "@/contexts/ThemeContext";
import { trpc } from "@/lib/trpc";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpenCheck,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Compass,
  DoorOpen,
  FileStack,
  Gamepad2,
  KeyRound,
  Layers3,
  LayoutDashboard,
  Lightbulb,
  LogOut,
  Menu,
  Moon,
  RadioTower,
  History,
  ShieldCheck,
  Sparkles,
  Sun,
  Users,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { tr } from "@/lib/uiText";
import { ElioraLogo, ElioraMark } from "@/components/brand/ElioraLogo";
import { JoinCodeForm } from "@/components/JoinCodeForm";
import { LanguageToggle } from "@/components/LanguageToggle";
import { AdminDashboard } from "@/components/dashboard/AdminDashboard";

const roleInfo: Record<
  string,
  { label: string; labelEn: string; description: string; color: string }
> = {
  super_admin: {
    label: "المشرف العام",
    labelEn: "Super administrator",
    description: "إدارة المنصة والمستخدمين وكل القصص والغرف.",
    color: "gold",
  },
  content_admin: {
    label: "مسؤول المحتوى",
    labelEn: "Content administrator",
    description: "إنشاء القصص والمراحل والكروت وإرسالها للاعتماد.",
    color: "teal",
  },
  game_host: {
    label: "قائد اللعبة",
    labelEn: "Game host",
    description: "إنشاء الغرف ومتابعة الفرق وتشغيل الرحلة.",
    color: "blue",
  },
  player: {
    label: "لاعب",
    labelEn: "Player",
    description: "المشاركة في الرحلات واكتشاف القصة مع الفريق.",
    color: "ivory",
  },
};

function BrandMark({ compact = false }: { compact?: boolean }) {
  return <ElioraLogo size={compact ? 32 : 38} compact={compact} />;
}

function StatusDot({
  label,
  tone = "teal",
}: {
  label: string;
  tone?: "teal" | "gold" | "coral";
}) {
  return (
    <span className={`status-dot status-dot--${tone}`}>
      <span className="status-dot__circle" />
      {label}
    </span>
  );
}

function ThemeDirectionControls() {
  const { theme, toggleTheme } = useTheme();
  const { t } = useLanguage();

  return (
    <div className="header-controls">
      <LanguageToggle />
      <button
        className="control-button"
        type="button"
        onClick={toggleTheme}
        aria-label={theme === "dark" ? t("theme.toLight") : t("theme.toDark")}
        title={theme === "dark" ? t("theme.toLight") : t("theme.toDark")}
      >
        {theme === "dark" ? <Sun size={17} /> : <Moon size={17} />}
      </button>
    </div>
  );
}

const PREVIEW_CARDS = [
  { tone: "violet", icon: Compass, label: "اكتشف", body: "كل كارت يحمل معلومة تنتظرك." },
  { tone: "gold", icon: Lightbulb, label: "تعلّم", body: "اربط المعنى بالمرحلة الصحيحة." },
  { tone: "cyan", icon: Gamepad2, label: "العب", body: "اكشف الصورة كاملة مع فريقك." },
] as const;

function LoginLanding() {
  return (
    <main className="eliora-landing eliora-night">
      <div className="eliora-sky" aria-hidden="true">
        <span className="eliora-sky__beam eliora-sky__beam--one" />
        <span className="eliora-sky__beam eliora-sky__beam--two" />
        <span className="eliora-sky__beam eliora-sky__beam--three" />
        <span className="eliora-sky__orb eliora-sky__orb--violet" />
        <span className="eliora-sky__orb eliora-sky__orb--gold" />
        <span className="eliora-sky__stars" />
      </div>

      <header className="eliora-landing__header">
        <BrandMark />
        <div className="eliora-landing__header-actions">
          <LanguageToggle />
          <Link href="/login" className="eliora-link-chip">
            <ShieldCheck size={15} aria-hidden="true" /> {tr("دخول المشرفين")}
          </Link>
        </div>
      </header>

      <section className="eliora-hero">
        <div className="eliora-hero__copy">
          <span className="eliora-kicker">
            <Sparkles size={15} aria-hidden="true" /> {tr("رحلة النور والمعرفة")}
          </span>
          <h1 className="eliora-hero__title">
            <span className="eliora-hero__latin" lang="en">ELIORA</span>
            <span className="eliora-hero__arabic" lang="ar">إليورا</span>
          </h1>
          <p className="eliora-hero__tagline">{tr("اكتشف. تعلّم. العب.")}</p>
          <p className="eliora-hero__lead">
            {tr("لعبة جماعية يكتشف فيها فريقك المعرفة كارتًا بعد كارت، ويكشف الصورة المخفية قطعة بعد قطعة. ادخل برمز الغرفة واسمك فقط.")}
          </p>
          <div className="eliora-join-panel">
            <h2>{tr("انضم إلى لعبة الآن")}</h2>
            <JoinCodeForm />
          </div>
        </div>

        <div className="eliora-hero__visual" aria-hidden="true">
          <div className="eliora-hero__halo" />
          {PREVIEW_CARDS.map((card, index) => (
            <div key={card.label} className={`eliora-play-card eliora-play-card--${card.tone} eliora-play-card--${index + 1}`}>
              <span className="eliora-play-card__corner">{index + 1}</span>
              <span className="eliora-play-card__icon">
                <card.icon size={34} strokeWidth={1.7} />
              </span>
              <strong>{tr(card.label)}</strong>
              <small>{tr(card.body)}</small>
              <span className="eliora-play-card__corner eliora-play-card__corner--end">{index + 1}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="eliora-steps" aria-label={tr("كيف تلعب")}>
        <h2>{tr("كيف تلعب")}</h2>
        <ol>
          <li>
            <span className="eliora-steps__icon"><KeyRound size={22} aria-hidden="true" /></span>
            <strong>{tr("خذ رمز الغرفة")}</strong>
            <p>{tr("قائد اللعبة يشارك الرمز أو رمز QR.")}</p>
          </li>
          <li>
            <span className="eliora-steps__icon"><Users size={22} aria-hidden="true" /></span>
            <strong>{tr("اكتب اسمك وانضم لفريقك")}</strong>
            <p>{tr("بدون تسجيل وبدون بريد إلكتروني.")}</p>
          </li>
          <li>
            <span className="eliora-steps__icon"><Layers3 size={22} aria-hidden="true" /></span>
            <strong>{tr("اسحب الكروت واكشف الصورة")}</strong>
            <p>{tr("كل إجابة صحيحة تضيء قطعة جديدة وتمنح فريقك نقاطًا.")}</p>
          </li>
        </ol>
      </section>

      <footer className="eliora-landing__footer">
        <span>ELIORA · {tr("رحلة النور والمعرفة")}</span>
        <span lang="en" dir="ltr">Discover. Learn. Play.</span>
      </footer>
    </main>
  );
}

function StatCard({
  label,
  value,
  icon: Icon,
  tone,
  detail,
}: {
  label: string;
  value: string | number;
  icon: typeof Users;
  tone: string;
  detail: string;
}) {
  return (
    <div className="stat-card">
      <div className={`stat-card__icon stat-card__icon--${tone}`}>
        <Icon size={20} />
      </div>
      <div className="stat-card__content">
        <span>{label}</span>
        <strong>{value}</strong>
        <small>{detail}</small>
      </div>
      <ArrowUpRight className="stat-card__arrow" size={16} />
    </div>
  );
}

type RoleRequestSummary = {
  status: "pending" | "approved" | "rejected";
  createdAt: string;
  decidedAt: string | null;
} | null;

// Players see where their supervisor request stands, and can ask for one if
// they signed up without ticking the box. An admin approves it (choosing the
// role) or rejects it from the users console.
function SupervisorRequestNotice({
  request,
  onChanged,
}: {
  request: RoleRequestSummary;
  onChanged: () => void;
}) {
  const ask = trpc.foundation.requestSupervisor.useMutation({
    onSuccess: () => onChanged(),
  });
  if (request?.status === "pending") {
    return (
      <section className="role-request-notice" data-testid="role-request-status">
        <ShieldCheck size={20} />
        <div>
          <strong>{tr("طلب الإشراف قيد المراجعة")}</strong>
          <p>{tr("أرسلنا طلبك للمشرف العام. ستظهر صلاحياتك الجديدة هنا بمجرد الموافقة.")}</p>
        </div>
      </section>
    );
  }
  const rejected = request?.status === "rejected";
  return (
    <section className="role-request-notice role-request-notice--idle" data-testid="role-request-status">
      <ShieldCheck size={20} />
      <div>
        <strong>
          {rejected ? tr("لم تتم الموافقة على طلب الإشراف") : tr("تريد أن تدير الغرف؟")}
        </strong>
        <p>
          {rejected
            ? tr("يمكنك إرسال طلب جديد بعد 24 ساعة من الرفض.")
            : tr("اطلب صلاحية مشرف، وسيراجع المشرف العام طلبك.")}
        </p>
        {ask.error ? (
          <p className="role-request-notice__error" role="alert">
            {ask.error.data?.code === "TOO_MANY_REQUESTS"
              ? tr("يمكنك إرسال طلب جديد بعد 24 ساعة من الرفض.")
              : tr("تعذر إرسال الطلب، حاول مرة أخرى.")}
          </p>
        ) : null}
      </div>
      <Button
        variant="outline"
        disabled={ask.isPending}
        onClick={() => ask.mutate()}
        data-testid="role-request-ask"
      >
        {tr("طلب صلاحية مشرف")}
      </Button>
    </section>
  );
}

function Workspace({ onLogout }: { onLogout: () => Promise<void> }) {
  const { user } = useAuth();
  const bootstrap = trpc.foundation.bootstrap.useQuery(undefined, {
    enabled: Boolean(user),
  });
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const { language, direction, t } = useLanguage();
  // Arrows point "forward" in reading order: left in Arabic, right in English.
  const Forward = direction === "rtl" ? ArrowLeft : ArrowRight;
  const Back = direction === "rtl" ? ArrowRight : ArrowLeft;
  const Chevron = direction === "rtl" ? ChevronLeft : ChevronRight;
  const role = bootstrap.data?.user.role ?? "player";

  // Switching language must never leave the drawer open (it would then cover
  // the page it was just re-rendered into) — close it on every language change.
  useEffect(() => {
    setSidebarOpen(false);
  }, [language]);
  const info = roleInfo[role] ?? roleInfo.player;
  const stats = bootstrap.data?.stats;

  if (bootstrap.isLoading) {
    return (
              <div className="loading-screen">
        <div className="loading-spinner" />
        <span>{t("workspace.loading")}</span>
      </div>
    );
  }

  if (bootstrap.error || !bootstrap.data) {
    return (
      <div className="loading-screen">
        <CircleHelp size={28} />
        <span>{t("workspace.error")}</span>
        <Button variant="outline" onClick={() => bootstrap.refetch()}>
          {t("action.retry")}
        </Button>
      </div>
    );
  }

  const isStaff = bootstrap.data.permissions.canManageContent || bootstrap.data.permissions.canManageRooms;

  return (
    <div className={`workspace-shell${isStaff ? " workspace-shell--gaming" : ""}`}>
      <aside
        className={`workspace-sidebar ${sidebarOpen ? "workspace-sidebar--open" : ""}`}
      >
        <div className="workspace-sidebar__top">
          <BrandMark compact />
          <button
            className="sidebar-close"
            onClick={() => setSidebarOpen(false)}
            aria-label={t("menu.close")}
          >
            <Back size={19} />
          </button>
        </div>
        <div className="workspace-sidebar__brand">
          <BrandMark />
          <span className="workspace-sidebar__tag">{t("brand.tag")}</span>
        </div>
        <nav className="workspace-nav" aria-label={t("nav.aria")}>
          <div className="workspace-nav__label">{t("nav.yourSpace")}</div>
          <a
            className="workspace-nav__item workspace-nav__item--active"
            href="#overview"
          >
            <LayoutDashboard size={18} />
            <span>{t("nav.overview")}</span>
            <Chevron size={15} />
          </a>
          <div className="workspace-nav__label">{t("nav.journey")}</div>
          {bootstrap.data.permissions.canManageContent ? (
            <Link className="workspace-nav__item" href="/workspace/content">
              <BookOpenCheck size={18} />
              <span>{t("nav.stories")}</span>
              <Chevron size={15} />
            </Link>
          ) : (
            <span className="workspace-nav__item workspace-nav__item--muted">
              <BookOpenCheck size={18} />
              <span>{t("nav.stories")}</span>
              <small>{t("nav.adminsOnly")}</small>
            </span>
          )}
          {bootstrap.data.permissions.canManageContent ? (
            <Link className="workspace-nav__item" href="/workspace/content">
              <FileStack size={18} />
              <span>{t("nav.cards")}</span>
              <small>{t("nav.open")}</small>
            </Link>
          ) : (
            <span className="workspace-nav__item workspace-nav__item--muted">
              <FileStack size={18} />
              <span>{t("nav.cards")}</span>
              <small>{t("nav.adminsOnly")}</small>
            </span>
          )}
          {bootstrap.data.permissions.canManageRooms ? (
            <Link className="workspace-nav__item" href="/workspace/rooms">
              <RadioTower size={18} />
              <span>{t("nav.rooms")}</span>
              <Chevron size={15} />
            </Link>
          ) : (
            <span className="workspace-nav__item workspace-nav__item--muted">
              <RadioTower size={18} />
              <span>{t("nav.rooms")}</span>
              <small>{t("nav.adminsOnly")}</small>
            </span>
          )}
          <div className="workspace-nav__label">{t("nav.system")}</div>
          {bootstrap.data.permissions.canManageUsers ? (
            <>
              <Link className="workspace-nav__item" href="/workspace/admin">
                <Users size={18} />
                <span>{t("nav.users")}</span>
                <Chevron size={15} />
              </Link>
              <Link className="workspace-nav__item" href="/workspace/admin?tab=roles">
                <ShieldCheck size={18} />
                <span>{t("nav.roles")}</span>
                <Chevron size={15} />
              </Link>
            </>
          ) : (
            <>
              <span className="workspace-nav__item workspace-nav__item--muted">
                <Users size={18} />
                <span>{t("nav.users")}</span>
                <small>{t("nav.superAdminOnly")}</small>
              </span>
              <a
                className="workspace-nav__item"
                href="#roles"
                onClick={() => setSidebarOpen(false)}
              >
                <ShieldCheck size={18} />
                <span>{t("nav.roles")}</span>
                <Chevron size={15} />
              </a>
            </>
          )}
          {(bootstrap.data.permissions.canViewAuditLog ?? bootstrap.data.permissions.canManageUsers) ? (
            <Link className="workspace-nav__item" href="/workspace/admin?tab=audit">
              <History size={18} />
              <span>{t("nav.audit")}</span>
              <Chevron size={15} />
            </Link>
          ) : (
            <span className="workspace-nav__item workspace-nav__item--muted">
              <History size={18} />
              <span>{t("nav.audit")}</span>
              <small>{t("nav.superAdminOnly")}</small>
            </span>
          )}
        </nav>
        <div className="workspace-sidebar__bottom">
          <div className="sidebar-user">
            <div className="avatar avatar--gold">
              {(user?.name || "S").slice(0, 1).toUpperCase()}
            </div>
            <div>
              <strong>{user?.name || t("user.fallback")}</strong>
              <span>{language === "ar" ? info.label : info.labelEn}</span>
            </div>
          </div>
          <Link className="logout-link" href="/workspace/account">
            <KeyRound size={16} /> {tr("حسابي · تغيير كلمة المرور")}
          </Link>
          <button className="logout-link" onClick={() => void onLogout()}>
            <LogOut size={16} /> {t("action.logout")}
          </button>
        </div>
      </aside>

      <main className="workspace-main" id="overview">
        <header className="workspace-header">
          <button
            className="mobile-menu"
            onClick={() => setSidebarOpen(true)}
            aria-label={t("menu.open")}
          >
            <Menu size={21} />
          </button>
          <div>
            <span className="workspace-breadcrumb">
              {t("workspace.breadcrumb")}
            </span>
            <h1>{t("workspace.welcome")}</h1>
          </div>
          <div className="workspace-header__actions">
            <StatusDot label={t("system.ready")} />
            <ThemeDirectionControls />
          </div>
        </header>

        {isStaff ? (
          <AdminDashboard
            canManageContent={bootstrap.data.permissions.canManageContent}
            canManageRooms={bootstrap.data.permissions.canManageRooms}
            userName={user?.name || ""}
          />
        ) : (
          <>
        {bootstrap.data.supervisorRequests ? (
          <SupervisorRequestNotice
            request={bootstrap.data.roleRequest ?? null}
            onChanged={() => bootstrap.refetch()}
          />
        ) : null}
        <section className="workspace-intro">
          <div>
            <span className="eyebrow eyebrow--dark">
              <Compass size={15} /> {tr("لوحة قيادة إليورا")}</span>
            <h2>
              {tr("ندير الرحلة من الفكرة إلى")}<br />
              <em>{tr("النتيجة الكاملة.")}</em>
            </h2>
            <p>
              {tr("من هنا تتابع القصص والمراحل والكروت، تفتح غرف اللعب، وتراجع ترتيب الفرق ونتائج الرحلات في مكان واحد.")}</p>
          </div>
          <div className="intro-stamp" aria-hidden="true">
            <ElioraMark size={96} />
          </div>
        </section>

        <section className="workspace-section">
          <div className="section-heading">
            <div>
              <span className="section-kicker">{tr("لمحة سريعة")}</span>
              <h2>{tr("نبض المنصة")}</h2>
            </div>
            <span className="section-caption">
              {tr("أرقام حقيقية من قاعدة البيانات")}</span>
          </div>
          <div className="stats-grid">
            <StatCard
              label={tr("المستخدمون")}
              value={stats ? stats.users : "—"}
              icon={Users}
              tone="gold"
              detail={
                stats?.databaseAvailable
                  ? tr("حسابات مسجلة")
                  : tr("قاعدة البيانات غير متاحة")
              }
            />
            <StatCard
              label={tr("القصص")}
              value={stats ? stats.stories : "—"}
              icon={BookOpenCheck}
              tone="teal"
              detail={tr("رحلات قيد البناء")}
            />
            <StatCard
              label={tr("المراحل")}
              value={stats ? stats.stages : "—"}
              icon={Layers3}
              tone="blue"
              detail={tr("محطات تعليمية")}
            />
            <StatCard
              label={tr("الغرف النشطة")}
              value={stats ? stats.rooms : "—"}
              icon={RadioTower}
              tone="coral"
              detail={
                stats
                  ? tr("{count} لاعب متصل", { count: stats.activePlayers })
                  : tr("ستظهر هنا لاحقًا")
              }
            />
          </div>
        </section>

        <section className="workspace-columns">
          <div className="workspace-panel workspace-panel--role" id="roles">
            <div className="panel-heading">
              <div>
                <span className="section-kicker">{tr("هويتك في الرحلة")}</span>
                <h2>{language === "ar" ? info.label : info.labelEn}</h2>
              </div>
              <Badge className={`role-badge role-badge--${info.color}`}>
                <ShieldCheck size={12} aria-hidden="true" /> {tr("صلاحية مفعّلة")}
              </Badge>
            </div>
            <p className="panel-lead">{tr(info.description)}</p>
            <div className="permission-list">
              <div>
                <span className="permission-icon permission-icon--yes">
                  <Check size={15} />
                </span>
                <span>{tr("الوصول إلى مساحتك في إليورا")}</span>
              </div>
              {bootstrap.data.permissions.canManageContent && (
                <div>
                  <span className="permission-icon permission-icon--yes">
                    <Check size={15} />
                  </span>
                  <span>{tr("تجهيز القصص والمحتوى التعليمي")}</span>
                </div>
              )}
              {bootstrap.data.permissions.canManageRooms && (
                <div>
                  <span className="permission-icon permission-icon--yes">
                    <Check size={15} />
                  </span>
                  <span>{tr("إعداد الغرف وقيادة الجلسات")}</span>
                </div>
              )}
              {bootstrap.data.permissions.canManageUsers && (
                <div>
                  <span className="permission-icon permission-icon--yes">
                    <Check size={15} />
                  </span>
                  <span>{tr("إدارة الأدوار والمستخدمين")}</span>
                </div>
              )}
              {!bootstrap.data.permissions.canManageContent &&
                !bootstrap.data.permissions.canManageRooms && (
                  <div>
                    <span className="permission-icon permission-icon--soft">
                      <KeyRound size={15} />
                    </span>
                    <span>{tr("ستظهر رحلاتك عند دعوتك إلى غرفة")}</span>
                  </div>
                )}
            </div>
          </div>
          <div className="workspace-panel workspace-panel--journey">
            <div className="panel-heading">
              <div>
                <span className="section-kicker">{tr("خريطة البناء")}</span>
                <h2>{tr("من الفكرة إلى الرحلة")}</h2>
              </div>
              <Sparkles size={21} className="panel-sparkle" />
            </div>
            <div className="journey-line journey-line--four">
              <div className="journey-step journey-step--complete">
                <span>01</span>
                <div>
                  <strong>{tr("القصص")}</strong>
                  <small>{tr("المراحل والكروت")}</small>
                </div>
              </div>
              <div className="journey-step">
                <span>02</span>
                <div>
                  <strong>{tr("الغرف")}</strong>
                  <small>{tr("QR والفرق واللوبي")}</small>
                </div>
              </div>
              <div className="journey-step">
                <span>03</span>
                <div>
                  <strong>{tr("اللعب")}</strong>
                  <small>{tr("كشف الصورة والنقاط")}</small>
                </div>
              </div>
              <div className="journey-step journey-step--active">
                <span>04</span>
                <div>
                  <strong>{tr("النتائج")}</strong>
                  <small>{tr("المتصدرون والإحصائيات")}</small>
                </div>
              </div>
            </div>
            <div className="journey-footer">
              <span>
                <Check size={14} /> {tr("بياناتك محمية بالصلاحيات")}</span>
              <span>{tr("كل مرحلة تقرّب الصورة الكاملة")}</span>
            </div>
          </div>
        </section>

          </>
        )}
        {!bootstrap.data.permissions.canManageContent && !bootstrap.data.permissions.canManageRooms && (
          <section className="workspace-panel workspace-join">
            <div>
              <span className="section-kicker">{tr("العب الآن")}</span>
              <h2>{tr("انضم إلى لعبة الآن")}</h2>
            </div>
            <JoinCodeForm compact />
          </section>
        )}
        {bootstrap.data.permissions.canManageContent && (
          <section className="next-step-banner">
            <div className="next-step-banner__icon">
              <DoorOpen size={22} />
            </div>
            <div>
              <span className="section-kicker">{tr("الخطوة التالية")}</span>
              <h2>{tr("محرر القصص جاهز لبناء الرحلة.")}</h2>
              <p>
                {tr("أنشئ القصة، رتّب مراحلها، واربط الكروت التعليمية بأجزاء الصورة.")}</p>
            </div>
            <Link href="/workspace/content" className="next-step-banner__link">
              <Forward className="next-step-banner__arrow" size={22} />
            </Link>
          </section>
        )}
        <footer className="workspace-footer">
          <span>ELIORA · {tr("لوحة الإدارة")}</span>
          <span>
            {tr("آخر دخول:")}{" "}
            {user?.lastSignedIn
              ? new Date(user.lastSignedIn).toLocaleDateString(
                  language === "ar" ? "ar-EG" : "en-GB"
                )
              : tr("الآن")}
          </span>
        </footer>
      </main>
    </div>
  );
}

export default function Home() {
  // Keeps the landing and workspace copy in sync with the language switch.
  useLanguage();
  const auth = useAuth();
  if (auth.loading)
    return (
      <div className="loading-screen eliora-night">
        <div className="loading-spinner" />
        <span>{tr("نفتح باب الرحلة…")}</span>
      </div>
    );
  if (!auth.isAuthenticated) return <LoginLanding />;
  return <Workspace onLogout={auth.logout} />;
}
