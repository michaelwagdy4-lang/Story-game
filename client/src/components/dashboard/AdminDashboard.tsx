import { Link } from "wouter";
import {
  Activity,
  BookOpenCheck,
  CheckCircle2,
  Crown,
  DoorOpen,
  Flame,
  Layers3,
  Plus,
  RadioTower,
  Sparkles,
  Target,
  Trophy,
  Users,
  XCircle,
} from "lucide-react";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../../worker/router";
import { trpc } from "@/lib/trpc";
import { teamLabel, tr } from "@/lib/uiText";
import { useLanguage } from "@/contexts/LanguageContext";
import { PlayerAvatar } from "@/components/game/PlayerAvatar";

type DashboardData = NonNullable<inferRouterOutputs<AppRouter>["foundation"]["dashboard"]>;

const STATUS_LABEL: Record<string, string> = {
  draft: "مسودة",
  open: "مفتوحة",
  lobby: "في اللوبي",
  countdown: "تبدأ الآن",
  active: "جارية",
  paused: "متوقفة مؤقتًا",
  completed: "مكتملة",
  closed: "مغلقة",
};

const GAUGE = [
  { key: "active", label: "جارية", color: "#7c5cff" },
  { key: "waiting", label: "في الانتظار", color: "#38bdf8" },
  { key: "paused", label: "متوقفة", color: "#f59e0b" },
  { key: "completed", label: "مكتملة", color: "#34d399" },
  { key: "closed", label: "مغلقة", color: "#f43f5e" },
] as const;

function statusTone(status: string | null) {
  if (status === "active") return "live";
  if (status === "paused") return "warn";
  if (status === "closed") return "off";
  if (status === "completed") return "done";
  return "wait";
}

function Kpi(props: { icon: typeof Users; tone: string; label: string; value: string | number; detail: string }) {
  const Icon = props.icon;
  return (
    <div className={`dash-kpi dash-kpi--${props.tone}`} data-testid="dash-kpi">
      <span className="dash-kpi__icon"><Icon size={20} /></span>
      <div>
        <span className="dash-kpi__label">{props.label}</span>
        <strong className="dash-kpi__value">{props.value}</strong>
        <small>{props.detail}</small>
      </div>
    </div>
  );
}

function ActivityChart({ days, locale }: { days: DashboardData["activity"]; locale: string }) {
  const max = Math.max(1, ...days.map(day => day.correct + day.wrong));
  return (
    <div className="dash-bars" role="img" aria-label={tr("الكروت الصحيحة والخاطئة في آخر ٧ أيام")}>
      {days.map(day => {
        const label = new Date(`${day.day}T12:00:00Z`).toLocaleDateString(locale, { weekday: "short" });
        return (
          <div className="dash-bars__col" key={day.day} title={`${day.day}: ${day.correct} ✓ · ${day.wrong} ✗`}>
            <div className="dash-bars__track">
              <span className="dash-bars__bar dash-bars__bar--wrong" style={{ height: `${(day.wrong / max) * 100}%` }} />
              <span className="dash-bars__bar dash-bars__bar--correct" style={{ height: `${(day.correct / max) * 100}%` }} />
            </div>
            <small>{label}</small>
          </div>
        );
      })}
    </div>
  );
}

function RoomGauge({ counts }: { counts: DashboardData["roomsByStatus"] }) {
  const total = GAUGE.reduce((sum, item) => sum + counts[item.key], 0);
  const radius = 80;
  const length = Math.PI * radius;
  let offset = 0;
  return (
    <div className="dash-gauge">
      <svg viewBox="0 0 200 112" role="img" aria-label={tr("حالة الغرف")}>
        <path d="M20 100 A80 80 0 0 1 180 100" className="dash-gauge__base" />
        {total > 0 &&
          GAUGE.map(item => {
            const part = (counts[item.key] / total) * length;
            const segment = (
              <path
                key={item.key}
                d="M20 100 A80 80 0 0 1 180 100"
                className="dash-gauge__seg"
                stroke={item.color}
                strokeDasharray={`${Math.max(0, part - 3)} ${length}`}
                strokeDashoffset={-offset}
              />
            );
            offset += part;
            return part > 0 ? segment : null;
          })}
      </svg>
      <div className="dash-gauge__center">
        <strong>{total}</strong>
        <span>{tr("غرفة")}</span>
      </div>
      <ul className="dash-gauge__legend">
        {GAUGE.map(item => (
          <li key={item.key}>
            <i style={{ background: item.color }} />
            {tr(item.label)} <b>{counts[item.key]}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

function RecentFeed({ items, locale }: { items: DashboardData["recent"]; locale: string }) {
  if (!items.length) return <p className="dash-empty">{tr("لا توجد أحداث لعب بعد. ستظهر هنا فور بدء أول جلسة.")}</p>;
  return (
    <ul className="dash-feed">
      {items.map(item => {
        const correct = item.kind === "correct_card";
        const wrong = item.kind === "wrong_card";
        const text = correct
          ? tr("وضع كارتًا صحيحًا")
          : wrong
            ? tr("أخطأ في كارت")
            : item.kind === "stage_completion"
              ? tr("أكمل الفريق مرحلة")
              : item.kind === "finish_bonus"
                ? tr("نال مكافأة الإنهاء")
                : tr("أكمل الفريق القصة");
        return (
          <li key={item.id}>
            <PlayerAvatar seed={item.playerId ?? item.id} avatarKey={item.avatarKey} size={34} />
            <div>
              <strong>{item.playerName ?? tr("فريق")}</strong> <span>{text}</span>
              <small>
                {item.roomName ?? ""} · {new Date(item.at).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}
              </small>
            </div>
            {item.points !== 0 ? (
              <b className={item.points > 0 ? "dash-feed__plus" : "dash-feed__minus"}>
                {item.points > 0 ? `+${item.points}` : item.points}
              </b>
            ) : (
              <b className="dash-feed__flag" aria-hidden="true">★</b>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function AdminDashboard(props: { canManageContent: boolean; canManageRooms: boolean; userName: string }) {
  const { language } = useLanguage();
  const locale = language === "ar" ? "ar-EG" : "en-GB";
  const dashboard = trpc.foundation.dashboard.useQuery(undefined, { refetchInterval: 15000 });

  if (dashboard.isLoading) {
    return (
      <div className="dash-loading" aria-busy="true">
        <div className="loading-spinner" />
      </div>
    );
  }
  if (dashboard.error || !dashboard.data) {
    return (
      <div className="dash-panel dash-empty-panel">
        <p>{tr("تعذّر تحميل لوحة القيادة.")}</p>
        <button className="dash-btn" type="button" onClick={() => dashboard.refetch()}>
          {tr("أعد المحاولة")}
        </button>
      </div>
    );
  }

  const data = dashboard.data;
  const kpis = data.kpis;
  const featured = data.featuredStory;
  // A host who has never created a room sees a starting point instead of a
  // wall of zeros. Never for a super admin, whose dashboard counts all rooms.
  const firstRoom = props.canManageRooms && data.scope === "own" && kpis.rooms === 0;

  if (firstRoom) {
    return (
      <div className="dash" data-testid="admin-dashboard">
        <section className="dash-hero">
          <article
            className="dash-banner dash-banner--story"
            style={featured?.coverUrl ? { backgroundImage: `url(${JSON.stringify(featured.coverUrl)})` } : undefined}
            data-testid="dash-featured-story"
          >
            <div className="dash-banner__shade" />
            <div className="dash-banner__body">
              <span className="dash-chip"><Sparkles size={13} /> {featured ? tr("القصة المميزة") : tr("ابدأ الرحلة")}</span>
              <h2>{featured ? featured.title : tr("لا توجد قصة منشورة بعد")}</h2>
              <p>{featured?.subtitle || tr("حوّل القصة إلى مراحل وكروت وصورة تنكشف مع كل إجابة صحيحة.")}</p>
            </div>
          </article>
          <article className="dash-banner dash-banner--live dash-first-room" data-testid="dash-first-room">
            <div className="dash-banner__orbs" aria-hidden="true">
              <span /><span /><span />
            </div>
            <div className="dash-banner__body">
              <span className="dash-chip"><DoorOpen size={13} /> {tr("ابدأ من هنا")}</span>
              <h2>{tr("لسه ما أنشأتش أي غرفة!")}</h2>
              <p>{tr("أنشئ أول غرفة وابدأ رحلتك مع اللاعبين.")}</p>
              <Link href="/workspace/rooms?new=1" className="dash-btn dash-btn--glow" data-testid="dash-create-first-room">
                <Plus size={16} /> {tr("إنشاء أول غرفة")}
              </Link>
            </div>
          </article>
        </section>
        <section className="dash-kpis dash-kpis--single">
          <Kpi
            icon={Layers3}
            tone="gold"
            label={tr("القصص المنشورة")}
            value={kpis.publishedStories}
            detail={tr("{stages} مرحلة · {cards} كارت", { stages: kpis.stages, cards: kpis.cards })}
          />
        </section>
      </div>
    );
  }

  return (
    <div className="dash" data-testid="admin-dashboard">
      <section className="dash-hero">
        <article
          className="dash-banner dash-banner--story"
          style={featured?.coverUrl ? { backgroundImage: `url(${JSON.stringify(featured.coverUrl)})` } : undefined}
          data-testid="dash-featured-story"
        >
          <div className="dash-banner__shade" />
          <div className="dash-banner__body">
            <span className="dash-chip"><Sparkles size={13} /> {featured ? tr("القصة المميزة") : tr("ابدأ الرحلة")}</span>
            <h2>{featured ? featured.title : tr("انشر أول قصة")}</h2>
            <p>{featured?.subtitle || tr("حوّل القصة إلى مراحل وكروت وصورة تنكشف مع كل إجابة صحيحة.")}</p>
            {props.canManageRooms && featured ? (
              <Link href="/workspace/rooms" className="dash-btn dash-btn--glow">
                <Plus size={16} /> {tr("افتح غرفة بهذه القصة")}
              </Link>
            ) : props.canManageContent ? (
              <Link href="/workspace/content" className="dash-btn dash-btn--glow">
                <BookOpenCheck size={16} /> {tr("استوديو القصص")}
              </Link>
            ) : null}
          </div>
        </article>
        <article className="dash-banner dash-banner--live" data-testid="dash-live-banner">
          <div className="dash-banner__orbs" aria-hidden="true">
            <span /><span /><span />
          </div>
          <div className="dash-banner__body">
            <span className="dash-chip dash-chip--live"><i /> {tr("مباشر الآن")}</span>
            <h2>
              <span className="dash-banner__big">{kpis.liveRooms}</span> {tr("غرفة مفتوحة")}
            </h2>
            <p>{tr("{count} لاعب متصل الآن في غرفك.", { count: kpis.onlinePlayers })}</p>
            {props.canManageRooms && (
              <Link href="/workspace/rooms" className="dash-btn">
                <RadioTower size={16} /> {tr("إدارة الغرف")}
              </Link>
            )}
          </div>
        </article>
      </section>

      <section className="dash-kpis">
        <Kpi icon={Users} tone="violet" label={tr("اللاعبون")} value={kpis.players} detail={tr("{count} متصل الآن", { count: kpis.onlinePlayers })} />
        <Kpi icon={DoorOpen} tone="cyan" label={tr("الغرف")} value={kpis.rooms} detail={tr("{count} مفتوحة الآن", { count: kpis.liveRooms })} />
        <Kpi
          icon={Layers3}
          tone="gold"
          label={tr("القصص المنشورة")}
          value={kpis.publishedStories}
          detail={tr("{stages} مرحلة · {cards} كارت", { stages: kpis.stages, cards: kpis.cards })}
        />
        <Kpi
          icon={Target}
          tone="green"
          label={tr("دقة الأسبوع")}
          value={kpis.accuracy === null ? "—" : `${kpis.accuracy}%`}
          detail={tr("{correct} صحيح · {wrong} خطأ", { correct: kpis.weekCorrect, wrong: kpis.weekWrong })}
        />
      </section>

      <section className="dash-grid">
        <div className="dash-panel">
          <header className="dash-panel__head">
            <h3><Activity size={17} /> {tr("نشاط الأسبوع")}</h3>
            <span className="dash-legend">
              <i className="dash-legend__correct" /> {tr("صحيح")} <i className="dash-legend__wrong" /> {tr("خطأ")}
            </span>
          </header>
          <ActivityChart days={data.activity} locale={locale} />
        </div>
        <div className="dash-panel">
          <header className="dash-panel__head">
            <h3><RadioTower size={17} /> {tr("حالة الغرف")}</h3>
          </header>
          <RoomGauge counts={data.roomsByStatus} />
        </div>
        <div className="dash-panel">
          <header className="dash-panel__head">
            <h3><Flame size={17} /> {tr("آخر الأحداث")}</h3>
          </header>
          <RecentFeed items={data.recent} locale={locale} />
        </div>
      </section>

      {data.liveRooms.length > 0 && (
        <section className="dash-panel">
          <header className="dash-panel__head">
            <h3><DoorOpen size={17} /> {tr("الغرف المفتوحة")}</h3>
          </header>
          <div className="dash-rooms">
            {data.liveRooms.map(room => (
              <Link key={room.id} href="/workspace/rooms" className="dash-room" data-testid="dash-room">
                <span
                  className="dash-room__art"
                  style={room.coverUrl ? { backgroundImage: `url(${JSON.stringify(room.coverUrl)})` } : undefined}
                />
                <span className={`dash-pill dash-pill--${statusTone(room.status)}`}>{tr(STATUS_LABEL[room.status] ?? room.status)}</span>
                <strong>{room.name}</strong>
                <small>{room.storyTitle ?? ""}</small>
                <span className="dash-room__meta">
                  <b dir="ltr">{room.code}</b> · {tr("{online}/{players} متصل", { online: room.online, players: room.players })}
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}

      <section className="dash-panel">
        <header className="dash-panel__head">
          <h3><Trophy size={17} /> {tr("المتصدرون")}</h3>
          <span className="dash-muted">{tr("حسب النقاط في غرفك")}</span>
        </header>
        {data.topPlayers.length ? (
          <div className="dash-table-wrap">
            <table className="dash-table" data-testid="dash-leaderboard">
              <thead>
                <tr>
                  <th>#</th>
                  <th>{tr("اللاعب")}</th>
                  <th>{tr("الغرفة")}</th>
                  <th>{tr("الحالة")}</th>
                  <th>{tr("صحيح")}</th>
                  <th>{tr("النقاط")}</th>
                </tr>
              </thead>
              <tbody>
                {data.topPlayers.map(player => (
                  <tr key={player.playerId}>
                    <td>
                      <span className={`dash-rank dash-rank--${player.rank}`}>
                        {player.rank === 1 ? <Crown size={14} /> : player.rank}
                      </span>
                    </td>
                    <td>
                      <span className="dash-player">
                        <PlayerAvatar seed={player.playerId} avatarKey={player.avatarKey} size={32} ring={player.teamColor ?? undefined} />
                        <span>
                          <strong>{player.displayName}</strong>
                          {player.teamName && <small>{teamLabel(player.teamName)}</small>}
                        </span>
                      </span>
                    </td>
                    <td>{player.roomName ?? "—"}</td>
                    <td>
                      <span className={`dash-pill dash-pill--${statusTone(player.roomStatus)}`}>
                        {tr(STATUS_LABEL[player.roomStatus ?? ""] ?? "—")}
                      </span>
                    </td>
                    <td>
                      <span className="dash-score"><CheckCircle2 size={13} /> {player.correct}</span>{" "}
                      <span className="dash-score dash-score--wrong"><XCircle size={13} /> {player.wrong}</span>
                    </td>
                    <td><b className="dash-points">{player.points}</b></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="dash-empty">{tr("لا يوجد متصدرون بعد. سيظهر أبطال كل جلسة هنا.")}</p>
        )}
      </section>
    </div>
  );
}
