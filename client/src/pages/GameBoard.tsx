import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { categoryIcon, categoryLabel, categoryStyle, type CardCategory } from "@/lib/categories";
import { wrongAnswerFeedback } from "@/lib/gameFeedback";
import { useRoomChannel } from "@/lib/roomChannel";
import { trpc } from "@/lib/trpc";
import {
  ArrowRight,
  Check,
  CircleHelp,
  Crown,
  Image as ImageIcon,
  Layers3,
  Loader2,
  LockKeyhole,
  Medal,
  RotateCcw,
  Trophy,
  Undo2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useRoute } from "wouter";
import { toast } from "sonner";
import { tr } from "@/lib/uiText";
import { teamSwatch } from "@/lib/teamColors";
import { ElioraLogo } from "@/components/brand/ElioraLogo";
import { useLanguage } from "@/contexts/LanguageContext";

const guestKey = "storyquest-guest-session";
const getGuestSession = () => window.localStorage.getItem(guestKey) ?? "";


export default function GameBoard() {
  // Re-renders this page (and its helpers) when the interface language changes.
  useLanguage();
  const [, params] = useRoute("/play/:code/:playerId");
  const [, navigate] = useLocation();
  const code = (params?.code ?? "").toUpperCase();
  const playerId = Number(params?.playerId ?? 0);
  const guestSession = getGuestSession();
  const [feedback, setFeedback] = useState<"correct" | "wrong" | null>(null);

  // Live channel to the room's Durable Object. It only signals *that* something
  // changed; every number below still comes from the authoritative API.
  const channel = useRoomChannel({
    code,
    playerId: playerId || null,
    guestSession,
    enabled: Boolean(code && playerId && guestSession),
  });
  const live = channel.status === "connected";

  const state = trpc.game.state.useQuery(
    { code, playerId, guestSession },
    {
      enabled: Boolean(code && playerId && guestSession),
      // The socket is the primary trigger; polling is the fallback when it is down.
      refetchInterval: live ? 15000 : 2500,
      retry: (failureCount, error) =>
        !["NOT_FOUND", "FORBIDDEN", "UNAUTHORIZED", "BAD_REQUEST"].includes(error.data?.code ?? "") && failureCount < 3,
    }
  );
  const utils = trpc.useUtils();

  // Each `game:update` / `room:active` from the room channel refetches the
  // authoritative snapshot. `gameRevision` increments once per event, so a
  // duplicate or out-of-order frame cannot cause a second update.
  useEffect(() => {
    if (channel.gameRevision === 0) return;
    void utils.game.state.invalidate();
  }, [channel.gameRevision, utils]);
  const draw = trpc.game.drawCard.useMutation({
    onSuccess: result => {
      setFeedback(null);
      void utils.game.state.invalidate();
      toast.success(tr("تم سحب: {title}", { title: result.card.title }));
    },
    onError: error => toast.error(error.message),
  });
  const returnCard = trpc.game.returnCard.useMutation({
    onSuccess: () => {
      void utils.game.state.invalidate();
      toast.success(tr("أُعيد الكارت إلى المجموعة"));
    },
    onError: error => toast.error(error.message),
  });
  const place = trpc.game.placeCard.useMutation({
    onSuccess: result => {
      setFeedback(result.correct ? "correct" : "wrong");
      void utils.game.state.invalidate();
      if (result.completed) toast.success(tr("اكتملت المرحلة! ننتقل إلى المرحلة التالية."));
    },
    onError: error => {
      toast.error(error.message);
      // A rejected placement (a full category, for example) returns the card to
      // the deck server-side, so refresh or the stale claim stays on screen and
      // blocks the next draw.
      void utils.game.state.invalidate();
    },
  });

  const activeClaim = state.data?.activeTeamClaims[0];
  const progress = state.data?.progress;
  const stage = progress?.stage;
  const categories = useMemo(() => state.data?.categories ?? [], [state.data?.categories]);
  const categoriesById = useMemo(() => new Map(categories.map(category => [category.id, category])), [categories]);
  const categoryProgress = state.data?.categoryProgress ?? [];
  const categoryLimits = state.data?.categoryLimits ?? [];
  const completionMode = stage?.completionMode === "maximum" ? "maximum" : "exact";
  const activeCategory = activeClaim?.card?.categoryId
    ? categoriesById.get(activeClaim.card.categoryId)
    : undefined;
  // The player's own team, by id, from the leaderboard the API already returns —
  // the board used to print the raw database id ("الفريق #1").
  const myTeam = useMemo(
    () => state.data?.leaderboard.teams.find(team => team.id === state.data?.player.teamId),
    [state.data?.leaderboard.teams, state.data?.player.teamId]
  );
  const teamColor = teamSwatch(myTeam?.color);
  const teamNames = useMemo(
    () => new Map((state.data?.leaderboard.teams ?? []).map(team => [team.id, team.name])),
    [state.data?.leaderboard.teams]
  );
  const progressPercent = progress ? Math.round((progress.revealedPieces / Math.max(1, progress.totalPieces)) * 100) : 0;

  useEffect(() => {
    if (state.data?.room.status === "completed") {
      toast.success(tr("اكتملت الرحلة بالكامل!"));
    }
  }, [state.data?.room.status]);

  if (state.isLoading)
    return <div className="loading-screen eliora-night"><Loader2 className="animate-spin" /><span>{tr("نجهّز لوحة الرحلة…")}</span></div>;
  if (state.error || !state.data)
    return <div className="join-shell eliora-night"><div className="join-card join-card--center"><LockKeyhole size={38} /><h1>{tr("تعذّر فتح الرحلة")}</h1><p>{state.error?.message ?? tr("تحقق من رابط اللاعب.")}</p><Link href={`/join/${code}`} className="join-back"><ArrowRight size={15} /> {tr("العودة إلى الغرفة")}</Link></div></div>;

  const data = state.data;
  const puzzlePieces = data.puzzle.pieces ?? [];
  const puzzleRows = Math.max(1, ...puzzlePieces.map(piece => piece.rowIndex + 1));
  const puzzleColumns = Math.max(1, ...puzzlePieces.map(piece => piece.columnIndex + 1));
  const discoveredPieceIds = new Set(data.puzzle.discoveredPieceIds ?? []);
  if (data.room.status === "completed")
    return (
      <div className="game-shell eliora-night">
        <main className="results-shell">
          <div className="game-complete">
            <Trophy size={48} />
            <span className="studio-kicker">{tr("اكتملت الرحلة · الغرفة {code}", { code: data.room.code })}</span>
            <h1>{tr("أحسنتم يا {name}!", { name: data.player.displayName })}</h1>
            <p>{tr("اكتملت القصة. نتيجتك الفردية")} <strong>{data.player.individualScore}</strong> {tr("نقطة.")}</p>
            <Button className="button-gold" onClick={() => navigate(`/join/${code}`)}>{tr("العودة إلى اللوبي")}</Button>
          </div>
          <CategoryResults
            categories={data.categories ?? []}
            limits={data.allCategoryLimits ?? []}
            accepted={data.acceptedCards ?? []}
            stages={data.stages}
          />
          <Leaderboard data={data.leaderboard} teamNames={teamNames} final />
        </main>
      </div>
    );

  return (
    <div className="game-shell eliora-night">
      <header className="game-topbar">
        <Link href={`/join/${code}`} className="join-brand" aria-label={tr("العودة إلى الغرفة")}><ElioraLogo size={30} showArabic={false} /></Link>
        <div className="game-topbar__meta">
          <span className={`status-dot status-dot--${live ? "teal" : "coral"}`} title={tr("{count} متصل", { count: channel.presence.filter(p => p.connected).length })}>
            <span className="status-dot__circle" />
            {live ? tr("مباشر") : channel.status === "reconnecting" ? tr("جارٍ إعادة الاتصال") : tr("غير متصل")}
          </span>
          <Badge>{tr("جاري اللعب")}</Badge>
          <span>{tr("الغرفة {code}", { code: data.room.code })}</span>
        </div>
      </header>
      {!live && channel.status !== "idle" && (
        <div className="game-connection-banner" role="status" aria-live="polite">
          <span>
            {channel.status === "replaced"
              ? tr("تم فتح اللاعب من جهاز آخر. أعد الاتصال هنا إذا كنت تريد متابعة اللعب من هذا الجهاز.")
              : channel.status === "reconnecting"
                ? tr("انقطع الاتصال المباشر؛ نحاول إعادة الاتصال تلقائيًا. تظل حالة اللعب محفوظة.")
                : tr("الاتصال المباشر غير متاح. يمكنك إعادة الاتصال لمتابعة تحديثات الغرفة فورًا.")}
          </span>
          {(channel.status === "replaced" || channel.status === "disconnected") && (
            <Button variant="outline" size="sm" onClick={channel.reconnect}>
              <RotateCcw size={15} /> {tr("إعادة الاتصال")}</Button>
          )}
        </div>
      )}
      <main className="game-layout">
        <section className="game-main-card">
          <div className="game-heading">
            <div><span className="studio-kicker">{tr("المرحلة {n}", { n: stage?.stageNumber ?? "—" })}</span><h1>{stage?.title ?? tr("في انتظار المرحلة التالية")}</h1><p>{stage?.hint || stage?.subtitle || tr("استخدم الكروت لاكتشاف الصورة خطوة بخطوة.")}</p></div>
            <div className="game-score-pill"><Trophy size={17} /><strong>{data.teamScore}</strong><small>{tr("نقاط الفريق")}</small></div>
          </div>
          <div className="stage-art" style={{ "--stage-image": `url(${stage?.imageUrl || stage?.blurredImageUrl || ""})`, "--progress": `${progressPercent}%` } as React.CSSProperties}>
            <div className="stage-art__image" />
            <div className="stage-art__veil"><ImageIcon size={30} /><span>{progressPercent}{tr("% من الصورة مكتشف")}</span></div>
            <div aria-label={tr("قطع الصورة المكتشفة")} style={{ position: "absolute", inset: 0, zIndex: 2, pointerEvents: "none" }}>
              {puzzlePieces.filter(piece => discoveredPieceIds.has(piece.id)).map(piece => (
                <div
                  key={piece.id}
                  title={tr("قطعة {index}", { index: piece.pieceIndex + 1 })}
                  style={{
                    position: "absolute",
                    left: `${piece.xPercent}%`,
                    top: `${piece.yPercent}%`,
                    width: `${piece.widthPercent}%`,
                    height: `${piece.heightPercent}%`,
                    backgroundImage: `url(${stage?.imageUrl || stage?.blurredImageUrl || ""})`,
                    backgroundSize: `${puzzleColumns * 100}% ${puzzleRows * 100}%`,
                    backgroundPosition: `${(piece.columnIndex * 100) / Math.max(1, puzzleColumns - 1)}% ${(piece.rowIndex * 100) / Math.max(1, puzzleRows - 1)}%`,
                    backgroundRepeat: "no-repeat",
                    boxShadow: "inset 0 0 0 1px rgba(255,255,255,.22)",
                  }}
                />
              ))}
            </div>
            <div className="stage-art__progress"><span style={{ width: `${progressPercent}%` }} /></div>
          </div>
          <div className={`game-feedback ${feedback ? `game-feedback--${feedback}` : ""}`}>
            {feedback === "correct" ? <><Check size={19} /> {tr("صحيح! ظهرت قطعة جديدة من الصورة.")}</> : feedback === "wrong" ? <><X size={19} /> {wrongAnswerFeedback(data.room.wrongPenalty)}</> : <><CircleHelp size={18} /> {tr("اسحب كارتًا ثم قرر: هل يشرح هذه المرحلة؟")}</>}
          </div>
        </section>
        <aside className="game-side-card">
          <div className="game-team-head"><div className="team-dot" style={{ background: teamColor }} /><div><span>{tr("فريقك")}</span><strong>{myTeam?.name ?? tr("جارٍ التوزيع")}</strong></div><div className="game-individual-score"><strong>{data.player.individualScore}</strong><small>{tr("نقاطي")}</small></div></div>
          <div className="deck-card"><div className="deck-card__icon"><Layers3 size={30} /></div><div><strong>{data.deckCount}</strong><span>{tr("كارت متبقٍ في المجموعة")}</span></div><Button className="button-gold" onClick={() => draw.mutate({ code, playerId, guestSession })} disabled={Boolean(activeClaim) || draw.isPending || !progress}>{draw.isPending ? <Loader2 className="animate-spin" size={17} /> : <Layers3 size={17} />} {tr("سحب كارت")}</Button></div>
          {categoryLimits.length > 0 && (
            <div className="category-panel" aria-label={tr("تقدم الفئات")}>
              <div className="category-panel__head">
                <span className="studio-kicker">{tr("تقدّم الفئات")}</span>
                <small>{completionMode === "exact" ? tr("إكمال دقيق") : tr("سعة قصوى")}</small>
              </div>
              {categoryLimits.map(limit => {
                const category = categoriesById.get(limit.categoryId);
                const accepted = categoryProgress.find(item => item.categoryId === limit.categoryId)?.acceptedCount ?? 0;
                const capacity = completionMode === "exact" ? limit.requiredCount : limit.maxCount;
                const percent = capacity > 0 ? Math.min(100, Math.round((accepted / capacity) * 100)) : 100;
                const full = accepted >= capacity;
                const requiredDone = accepted >= limit.requiredCount;
                const Icon = categoryIcon(category);
                return (
                  <div className="category-counter" key={limit.categoryId} data-full={full ? "true" : "false"} style={categoryStyle(category?.color)}>
                    <div className="category-counter__head">
                      <span className="card-category-badge">
                        <Icon size={13} aria-hidden="true" />
                        {category ? categoryLabel(category) : tr("فئة {id}", { id: limit.categoryId })}
                      </span>
                      <span className="category-counter__value">
                        {accepted} / {limit.requiredCount}
                        <small>{tr("الأقصى {count}", { count: limit.maxCount })}</small>
                      </span>
                    </div>
                    <div className="category-counter__bar" role="progressbar" aria-valuemin={0} aria-valuemax={capacity} aria-valuenow={accepted}>
                      <span style={{ width: `${percent}%` }} />
                    </div>
                    <small className="category-counter__note">
                      {full
                        ? tr("مكتملة — اكتملت هذه الفئة")
                        : requiredDone && limit.maxCount > limit.requiredCount
                          ? tr("اكتمل المطلوب — {count} مقعد إضافي متاح", { count: limit.maxCount - accepted })
                          : tr("متبقي {count}", { count: Math.max(0, capacity - accepted) })}
                    </small>
                  </div>
                );
              })}
            </div>
          )}
          {activeClaim ? <div className="claimed-card" style={categoryStyle(activeCategory?.color)}><span className="studio-kicker">{tr("كارت فريقك")}</span>{activeCategory && (<span className="card-category-badge">{(() => { const Icon = categoryIcon(activeCategory); return <Icon size={13} aria-hidden="true" />; })()}{activeCategory ? categoryLabel(activeCategory) : null}</span>)}<h2>{activeClaim.card.title}</h2>{activeClaim.card.body !== activeClaim.card.title && <p>{activeClaim.card.body}</p>}{activeClaim.card.biblicalReference && <small>{activeClaim.card.biblicalReference}</small>}<div className="claimed-card__actions"><Button className="button-gold" onClick={() => place.mutate({ claimId: activeClaim.id, playerId, guestSession })} disabled={place.isPending}>{place.isPending ? <Loader2 className="animate-spin" size={16} /> : <Check size={16} />} {tr("وضع على الصورة")}</Button><Button variant="outline" onClick={() => returnCard.mutate({ claimId: activeClaim.id, playerId, guestSession })} disabled={returnCard.isPending}><Undo2 size={16} /> {tr("إرجاع إلى المجموعة")}</Button></div></div> : <div className="empty-claim"><RotateCcw size={23} /><strong>{tr("لا يوجد كارت محجوز")}</strong><span>{tr("اسحب كارتًا ليظهر لفريقك فقط.")}</span></div>}
          {progress && <div className="game-stats"><div><span>{tr("الكروت الصحيحة")}</span><strong>{progress.correctCards}</strong></div><div><span>{tr("المحاولات الخاطئة")}</span><strong>{progress.wrongCards}</strong></div><div><span>{tr("تقدم المرحلة")}</span><strong>{progress.revealedPieces}/{progress.totalPieces}</strong></div></div>}
        </aside>
      </main>
      <section className="game-leaderboard-wrap"><Leaderboard data={data.leaderboard} teamNames={teamNames} /></section>
    </div>
  );
}

function CategoryResults({
  categories,
  limits,
  accepted,
  stages,
}: {
  categories: CardCategory[];
  limits: Array<{ stageId: number; categoryId: number; requiredCount: number; maxCount: number }>;
  accepted: Array<{ id: number; cardId: number; stageId: number; categoryId: number; title: string }>;
  stages: Array<{ id: number; stageNumber: number; title: string }>;
}) {
  const categoryById = new Map(categories.map(category => [category.id, category]));
  const stagesWithResults = [...stages].sort((a, b) => a.stageNumber - b.stageNumber);
  return (
    <section className="category-results">
      <div className="leaderboard-heading">
        <div>
          <span className="studio-kicker">{tr("مراجعة تعليمية")}</span>
          <h2>{tr("الكروت المجمّعة حسب الفئة")}</h2>
        </div>
      </div>
      {stagesWithResults.map(stage => {
        const stageLimits = limits.filter(limit => limit.stageId === stage.id);
        const stageCards = accepted.filter(card => card.stageId === stage.id);
        if (!stageLimits.length && !stageCards.length) return null;
        return (
          <div className="category-results__stage" key={stage.id}>
            <h3>
              {tr("المرحلة {n}", { n: stage.stageNumber })} — {stage.title}
            </h3>
            <div className="category-results__grid">
              {stageLimits.map(limit => {
                const category = categoryById.get(limit.categoryId);
                const cards = stageCards.filter(card => card.categoryId === limit.categoryId);
                const Icon = categoryIcon(category);
                return (
                  <div className="category-results__group" key={limit.categoryId} style={categoryStyle(category?.color)}>
                    <div className="category-results__group-head">
                      <span className="card-category-badge">
                        <Icon size={13} aria-hidden="true" />
                        {category ? categoryLabel(category) : tr("فئة {id}", { id: limit.categoryId })}
                      </span>
                      <small>
                        {cards.length} / {limit.requiredCount}
                      </small>
                    </div>
                    <ul>
                      {cards.map(card => (
                        <li key={card.id}>{card.title}</li>
                      ))}
                      {!cards.length && <li className="category-results__empty">{tr("لا توجد كروت مقبولة")}</li>}
                    </ul>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </section>
  );
}

type LeaderboardData = {
  teams: Array<{ rank: number; id: number; name: string; color: string; score: number; completedStages: number; totalStages: number; completionSeconds: number | null; players: number }>;
  players: Array<{ rank: number; id: number; displayName: string; teamId: number | null; score: number }>;
  stages: Array<{ stageId: number; stageNumber: number; title: string; correct: number; wrong: number; points: number }>;
  eventCount?: number;
};

function Leaderboard({ data, teamNames, final = false }: { data: LeaderboardData; teamNames: Map<number, string>; final?: boolean }) {
  return (
    <section className={`leaderboard-card ${final ? "leaderboard-card--final" : ""}`}>
      <div className="leaderboard-heading">
        <div>
          <span className="studio-kicker">{final ? tr("النتائج النهائية") : tr("الترتيب المباشر")}</span>
          <h2><Medal size={20} /> {tr("لوحة المتصدرين")}</h2>
        </div>
        <small>{tr("{count} أحداث نقاط موثقة", { count: data.eventCount ?? 0 })}</small>
      </div>
      <div className="leaderboard-grid">
        <div>
          <h3>{tr("ترتيب الفرق")}</h3>
          <div className="leaderboard-list">
            {data.teams.map(team => (
              <div className={`leaderboard-row ${team.rank === 1 ? "leaderboard-row--winner" : ""}`} key={team.id}>
                <b>{team.rank === 1 ? <Crown size={16} aria-label="1" /> : team.rank}</b>
                <span className="team-dot" style={{ background: teamSwatch(team.color) }} />
                <div>
                  <strong>{team.name}</strong>
                  <small>
                    {tr("{done}/{total} مراحل", { done: team.completedStages, total: team.totalStages })} ·{" "}
                    {team.players === 1 ? tr("لاعب واحد") : tr("{count} لاعبين", { count: team.players })}
                    {team.completionSeconds !== null ? ` · ${tr("{m}د {s}ث", { m: Math.floor(team.completionSeconds / 60), s: team.completionSeconds % 60 })}` : ""}
                  </small>
                </div>
                <em>{team.score}</em>
              </div>
            ))}
          </div>
        </div>
        <div>
          <h3>{tr("ترتيب اللاعبين")}</h3>
          <div className="leaderboard-list">
            {data.players.slice(0, 8).map(player => (
              <div className="leaderboard-row" key={player.id}>
                <b>{player.rank}</b>
                <div>
                  <strong>{player.displayName}</strong>
                  <small>{(player.teamId !== null && teamNames.get(player.teamId)) || tr("بدون فريق")}</small>
                </div>
                <em>{player.score}</em>
              </div>
            ))}
          </div>
        </div>
      </div>
      {final && (
        <div className="stage-results">
          <h3>{tr("إحصائيات المراحل")}</h3>
          <div className="stage-results-grid">
            {data.stages.map(stage => (
              <div key={stage.stageId}>
                <span>{tr("المرحلة {n}", { n: stage.stageNumber })}</span>
                <strong>{stage.title}</strong>
                <small>{tr("صحيح {correct} · أخطاء {wrong} · {points} نقطة", { correct: stage.correct, wrong: stage.wrong, points: stage.points })}</small>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
