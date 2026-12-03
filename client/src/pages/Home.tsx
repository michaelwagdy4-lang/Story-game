import { startLogin } from "@/const";
import { useAuth } from "@/_core/hooks/useAuth";
import { useLanguage } from "@/contexts/LanguageContext";
import { useTheme } from "@/contexts/ThemeContext";
import { trpc } from "@/lib/trpc";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpenCheck,
  Check,
  ChevronLeft,
  CircleHelp,
  Compass,
  DoorOpen,
  FileStack,
  KeyRound,
  Layers3,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  RadioTower,
  ShieldCheck,
  Sparkles,
  Sun,
  Users,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { tr } from "@/lib/uiText";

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
  return (
    <div
      className={compact ? "brand-mark brand-mark--compact" : "brand-mark"}
      aria-label="StoryQuest"
    >
      <span className="brand-mark__icon">
        <Compass size={compact ? 18 : 22} strokeWidth={2.1} />
      </span>
      {!compact && (
        <span className="brand-mark__text">
          <strong>Story</strong>
          <span>Quest</span>
        </span>
      )}
    </div>
  );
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
  const { language, toggleLanguage, t } = useLanguage();

  return (
    <div className="header-controls">
      <button
        className="control-button"
        type="button"
        onClick={toggleLanguage}
        aria-label={
          language === "ar" ? "Switch to English layout" : tr("التبديل إلى العربية")
        }
        title={language === "ar" ? "English" : tr("العربية")}
        lang={language === "ar" ? "en" : "ar"}
      >
        {language === "ar" ? "EN" : tr("ع")}
      </button>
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

function LoginLanding() {
  return (
    <main className="landing-page">
      <div className="landing-glow landing-glow--one" />
      <div className="landing-glow landing-glow--two" />
      <header className="landing-header">
        <BrandMark />
        <div className="landing-header__right">
          <ThemeDirectionControls />
          <span className="landing-header__label">{tr("منصة ورش التعليم الكنسي")}</span>
        </div>
      </header>

      <section className="landing-hero">
        <div className="landing-hero__copy">
          <div className="eyebrow">
            <Sparkles size={15} /> {tr("تعلّم بالاكتشاف، وافهم بالربط")}</div>
          <h1>
            {tr("كل قصة تبدأ")}<br />
            <em>{tr("بقطعة واحدة.")}</em>
          </h1>
          <p className="landing-hero__lead">
            {tr("StoryQuest يحوّل ورشة التعليم إلى رحلة جماعية: يكتشف اللاعبون المعلومة، يربطون الكروت، ويكشفون الصورة الكاملة مع فريقهم.")}</p>
          <div className="landing-hero__actions">
            <Button
              className="button-gold button-large"
              onClick={() => startLogin()}
            >
              {tr("دخول المشرفين والقادة")}<ArrowLeft size={18} />
            </Button>
            <span className="landing-hero__note">
              <ShieldCheck size={16} /> {tr("دخول آمن")}</span>
          </div>
        </div>
        <div className="landing-hero__visual" aria-label={tr("رحلة اكتشاف تفاعلية")}>
          <div className="story-orbit story-orbit--outer" />
          <div className="story-orbit story-orbit--inner" />
          <div className="quest-card quest-card--main">
            <div className="quest-card__top">
              <span>{tr("الرحلة 01")}</span>
              <span className="quest-card__dot" />
            </div>
            <div className="quest-card__image">
              <Layers3 size={38} strokeWidth={1.4} />
              <span>
                {tr("الصورة الكاملة")}<br />
                {tr("تنتظر اكتشافك")}</span>
            </div>
            <div className="quest-card__bottom">
              <span>{tr("5 مراحل")}</span>
              <span>{tr("24 كارت")}</span>
              <span>{tr("∞ معنى")}</span>
            </div>
          </div>
          <div className="floating-token floating-token--one">
            <BookOpenCheck size={19} />
          </div>
          <div className="floating-token floating-token--two">
            <Users size={18} />
          </div>
          <div className="floating-token floating-token--three">
            <Check size={18} />
          </div>
        </div>
      </section>

      <section className="landing-principles">
        <div>
          <span>01</span>
          <strong>{tr("اكتشف")}</strong>
          <p>{tr("المعلومة تظهر عندما تبحث عنها.")}</p>
        </div>
        <div>
          <span>02</span>
          <strong>{tr("اربط")}</strong>
          <p>{tr("كل كارت يقربك من الصورة.")}</p>
        </div>
        <div>
          <span>03</span>
          <strong>{tr("تشارك")}</strong>
          <p>{tr("الفهم يصبح أقوى مع الفريق.")}</p>
        </div>
      </section>
      <footer className="landing-footer">
        <span>StoryQuest / foundation v1</span>
        <span>{tr("صُممت لورش الأحد، دراسات الكتاب، وخدمة الشباب")}</span>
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

function Workspace({ onLogout }: { onLogout: () => Promise<void> }) {
  const { user } = useAuth();
  const bootstrap = trpc.foundation.bootstrap.useQuery(undefined, {
    enabled: Boolean(user),
  });
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const { language, t } = useLanguage();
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

  return (
    <div className="workspace-shell">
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
            <ArrowLeft size={19} />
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
            <ChevronLeft size={15} />
          </a>
          <div className="workspace-nav__label">{t("nav.journey")}</div>
          {bootstrap.data.permissions.canManageContent ? (
            <Link className="workspace-nav__item" href="/workspace/content">
              <BookOpenCheck size={18} />
              <span>{t("nav.stories")}</span>
              <ChevronLeft size={15} />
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
              <ChevronLeft size={15} />
            </Link>
          ) : (
            <span className="workspace-nav__item workspace-nav__item--muted">
              <RadioTower size={18} />
              <span>{t("nav.rooms")}</span>
              <small>{t("nav.adminsOnly")}</small>
            </span>
          )}
          <div className="workspace-nav__label">{t("nav.system")}</div>
          <span className="workspace-nav__item workspace-nav__item--muted">
            <ShieldCheck size={18} />
            <span>{t("nav.roles")}</span>
            <small>{t("nav.core")}</small>
          </span>
          <span className="workspace-nav__item workspace-nav__item--muted">
            <CircleHelp size={18} />
            <span>{t("nav.help")}</span>
            <small>{t("nav.unavailable")}</small>
          </span>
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

        <section className="workspace-intro">
          <div>
            <span className="eyebrow eyebrow--dark">
              <Compass size={15} /> {tr("المرحلة الخامسة")}</span>
            <h2>
              {tr("ندير الرحلة من الفكرة إلى")}<br />
              <em>{tr("النتيجة الكاملة.")}</em>
            </h2>
            <p>
              {tr("من هنا تتابع القصص والمراحل والكروت، تفتح غرف اللعب، وتراجع ترتيب الفرق ونتائج الرحلات في مكان واحد.")}</p>
          </div>
          <div className="intro-stamp">
            <span className="intro-stamp__line" />
            <span>CONTROL CENTER</span>
            <strong>05</strong>
            <small>READY TO LEAD</small>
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
          <div className="workspace-panel workspace-panel--role">
            <div className="panel-heading">
              <div>
                <span className="section-kicker">{tr("هويتك في الرحلة")}</span>
                <h2>{language === "ar" ? info.label : info.labelEn}</h2>
              </div>
              <Badge className={`role-badge role-badge--${info.color}`}>
                {info.labelEn}
              </Badge>
            </div>
            <p className="panel-lead">{tr(info.description)}</p>
            <div className="permission-list">
              <div>
                <span className="permission-icon permission-icon--yes">
                  <Check size={15} />
                </span>
                <span>{tr("الوصول إلى مساحة StoryQuest الخاصة بك")}</span>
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
            <div className="journey-line">
              <div className="journey-step journey-step--complete">
                <span>01</span>
                <div>
                  <strong>{tr("الأساس")}</strong>
                  <small>{tr("مكتمل")}</small>
                </div>
              </div>
              <div className="journey-step">
                <span>02</span>
                <div>
                  <strong>{tr("القصص")}</strong>
                  <small>{tr("المراحل والكروت")}</small>
                </div>
              </div>
              <div className="journey-step">
                <span>03</span>
                <div>
                  <strong>{tr("الغرف")}</strong>
                  <small>{tr("QR والفرق واللوبي")}</small>
                </div>
              </div>
              <div className="journey-step">
                <span>04</span>
                <div>
                  <strong>{tr("اللعب")}</strong>
                  <small>{tr("كشف الصورة والنقاط")}</small>
                </div>
              </div>
              <div className="journey-step journey-step--active">
                <span>05</span>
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
              <ArrowLeft className="next-step-banner__arrow" size={22} />
            </Link>
          </section>
        )}
        <footer className="workspace-footer">
          <span>StoryQuest / Control Center 05</span>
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
      <div className="loading-screen">
        <div className="loading-spinner" />
        <span>{tr("نفتح باب الرحلة…")}</span>
      </div>
    );
  if (!auth.isAuthenticated) return <LoginLanding />;
  return <Workspace onLogout={auth.logout} />;
}
