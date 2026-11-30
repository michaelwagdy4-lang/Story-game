import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useRoomChannel } from "@/lib/roomChannel";
import { trpc } from "@/lib/trpc";
import {
  ArrowRight,
  Check,
  CircleHelp,
  Image as ImageIcon,
  Layers3,
  Loader2,
  LockKeyhole,
  Medal,
  RotateCcw,
  Sparkles,
  Trophy,
  Undo2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useRoute } from "wouter";
import { toast } from "sonner";

const guestKey = "storyquest-guest-session";
const getGuestSession = () => window.localStorage.getItem(guestKey) ?? "";
const colors: Record<string, string> = {
  gold: "#d6a64a",
  teal: "#2a9d8f",
  blue: "#53799a",
  coral: "#d95d5d",
  purple: "#8b6db1",
  green: "#5b9b6b",
  orange: "#d8894a",
  pink: "#c16c91",
};

export default function GameBoard() {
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
      toast.success(`تم سحب: ${result.card.title}`);
    },
    onError: error => toast.error(error.message),
  });
  const returnCard = trpc.game.returnCard.useMutation({
    onSuccess: () => {
      void utils.game.state.invalidate();
      toast.success("أُعيد الكارت إلى الـ deck");
    },
    onError: error => toast.error(error.message),
  });
  const place = trpc.game.placeCard.useMutation({
    onSuccess: result => {
      setFeedback(result.correct ? "correct" : "wrong");
      void utils.game.state.invalidate();
      if (result.completed) toast.success("اكتملت المرحلة! ننتقل إلى المرحلة التالية.");
    },
    onError: error => toast.error(error.message),
  });

  const activeClaim = state.data?.activeTeamClaims[0];
  const progress = state.data?.progress;
  const stage = progress?.stage;
  const teamColor = useMemo(() => colors[state.data?.player.teamId ? "teal" : "gold"], [state.data?.player.teamId]);
  const progressPercent = progress ? Math.round((progress.revealedPieces / Math.max(1, progress.totalPieces)) * 100) : 0;

  useEffect(() => {
    if (state.data?.room.status === "completed") {
      toast.success("اكتملت الرحلة بالكامل!");
    }
  }, [state.data?.room.status]);

  if (state.isLoading)
    return <div className="loading-screen"><Loader2 className="animate-spin" /><span>نجهّز لوحة الرحلة…</span></div>;
  if (state.error || !state.data)
    return <div className="join-shell"><div className="join-card join-card--center"><LockKeyhole size={38} /><h1>تعذّر فتح الرحلة</h1><p>{state.error?.message ?? "تحقق من رابط اللاعب."}</p><Link href={`/join/${code}`} className="join-back"><ArrowRight size={15} /> العودة إلى الغرفة</Link></div></div>;

  const data = state.data;
  const puzzlePieces = data.puzzle.pieces ?? [];
  const puzzleRows = Math.max(1, ...puzzlePieces.map(piece => piece.rowIndex + 1));
  const puzzleColumns = Math.max(1, ...puzzlePieces.map(piece => piece.columnIndex + 1));
  const discoveredPieceIds = new Set(data.puzzle.discoveredPieceIds ?? []);
  if (data.room.status === "completed")
    return <div className="game-shell"><main className="results-shell"><div className="game-complete"><Trophy size={48} /><span className="studio-kicker">JOURNEY COMPLETE / {data.room.code}</span><h1>أحسنتم يا {data.player.displayName}!</h1><p>اكتملت القصة. نتيجتك الفردية <strong>{data.player.individualScore}</strong> نقطة.</p><Button className="button-gold" onClick={() => navigate(`/join/${code}`)}>العودة إلى اللوبي</Button></div><Leaderboard data={data.leaderboard} final /></main></div>;

  return (
    <div className="game-shell">
      <header className="game-topbar">
        <Link href={`/join/${code}`} className="join-brand"><Sparkles size={18} /> StoryQuest</Link>
        <div className="game-topbar__meta">
          <span className={`status-dot status-dot--${live ? "teal" : "coral"}`} title={`${channel.presence.filter(p => p.connected).length} متصل`}>
            <span className="status-dot__circle" />
            {live ? "مباشر" : channel.status === "reconnecting" ? "جارٍ إعادة الاتصال" : "غير متصل"}
          </span>
          <Badge>جاري اللعب</Badge>
          <span>الغرفة {data.room.code}</span>
        </div>
      </header>
      <main className="game-layout">
        <section className="game-main-card">
          <div className="game-heading">
            <div><span className="studio-kicker">STAGE {stage?.stageNumber ?? "—"}</span><h1>{stage?.title ?? "في انتظار المرحلة التالية"}</h1><p>{stage?.hint || stage?.subtitle || "استخدم الكروت لاكتشاف الصورة خطوة بخطوة."}</p></div>
            <div className="game-score-pill"><Trophy size={17} /><strong>{data.teamScore}</strong><small>نقاط الفريق</small></div>
          </div>
          <div className="stage-art" style={{ "--stage-image": `url(${stage?.imageUrl || stage?.blurredImageUrl || ""})`, "--progress": `${progressPercent}%` } as React.CSSProperties}>
            <div className="stage-art__image" />
            <div className="stage-art__veil"><ImageIcon size={30} /><span>{progressPercent}% من الصورة مكتشف</span></div>
            <div aria-label="قطع الصورة المكتشفة" style={{ position: "absolute", inset: 0, zIndex: 2, pointerEvents: "none" }}>
              {puzzlePieces.filter(piece => discoveredPieceIds.has(piece.id)).map(piece => (
                <div
                  key={piece.id}
                  title={`قطعة ${piece.pieceIndex + 1}`}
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
            {feedback === "correct" ? <><Check size={19} /> صحيح! ظهرت قطعة جديدة من الصورة.</> : feedback === "wrong" ? <><X size={19} /> ليس من هذه المرحلة. خُصمت نقطة وأُعيد الكارت.</> : <><CircleHelp size={18} /> اسحب كارتًا ثم قرر: هل يشرح هذه المرحلة؟</>}
          </div>
        </section>
        <aside className="game-side-card">
          <div className="game-team-head"><div className="team-dot" style={{ background: teamColor }} /><div><span>فريقك</span><strong>الفريق #{data.player.teamId ?? "—"}</strong></div><div className="game-individual-score"><strong>{data.player.individualScore}</strong><small>نقاطي</small></div></div>
          <div className="deck-card"><div className="deck-card__icon"><Layers3 size={30} /></div><div><strong>{data.deckCount}</strong><span>كارت متاح في الـ deck</span></div><Button className="button-gold" onClick={() => draw.mutate({ code, playerId, guestSession })} disabled={Boolean(activeClaim) || draw.isPending || !progress}>{draw.isPending ? <Loader2 className="animate-spin" size={17} /> : <Layers3 size={17} />} سحب كارت</Button></div>
          {activeClaim ? <div className="claimed-card"><span className="studio-kicker">YOUR TEAM CARD</span><h2>{activeClaim.card.title}</h2><p>{activeClaim.card.body}</p>{activeClaim.card.biblicalReference && <small>{activeClaim.card.biblicalReference}</small>}<div className="claimed-card__actions"><Button className="button-gold" onClick={() => place.mutate({ claimId: activeClaim.id, playerId, guestSession })} disabled={place.isPending}>{place.isPending ? <Loader2 className="animate-spin" size={16} /> : <Check size={16} />} وضع على الصورة</Button><Button variant="outline" onClick={() => returnCard.mutate({ claimId: activeClaim.id, playerId, guestSession })} disabled={returnCard.isPending}><Undo2 size={16} /> إرجاع للـ deck</Button></div></div> : <div className="empty-claim"><RotateCcw size={23} /><strong>لا يوجد كارت محجوز</strong><span>اسحب كارتًا ليظهر لفريقك فقط.</span></div>}
          {progress && <div className="game-stats"><div><span>الكروت الصحيحة</span><strong>{progress.correctCards}</strong></div><div><span>المحاولات الخاطئة</span><strong>{progress.wrongCards}</strong></div><div><span>تقدم المرحلة</span><strong>{progress.revealedPieces}/{progress.totalPieces}</strong></div></div>}
        </aside>
      </main>
      <section className="game-leaderboard-wrap"><Leaderboard data={data.leaderboard} /></section>
    </div>
  );
}

function Leaderboard({ data, final = false }: { data: { teams: Array<{ rank: number; id: number; name: string; color: string; score: number; completedStages: number; totalStages: number; completionSeconds: number | null; players: number }>; players: Array<{ rank: number; id: number; displayName: string; teamId: number | null; score: number }>; stages: Array<{ stageId: number; stageNumber: number; title: string; correct: number; wrong: number; points: number }>; eventCount?: number }; final?: boolean }) {
  return <section className={`leaderboard-card ${final ? "leaderboard-card--final" : ""}`}><div className="leaderboard-heading"><div><span className="studio-kicker">{final ? "FINAL RESULTS" : "LIVE RANKING"}</span><h2><Medal size={20} /> لوحة المتصدرين</h2></div><small>{data.eventCount ?? 0} أحداث نقاط موثقة</small></div><div className="leaderboard-grid"><div><h3>ترتيب الفرق</h3><div className="leaderboard-list">{data.teams.map(team => <div className={`leaderboard-row ${team.rank === 1 ? "leaderboard-row--winner" : ""}`} key={team.id}><b>{team.rank}</b><span className="team-dot" style={{ background: team.color }} /><div><strong>{team.name}</strong><small>{team.completedStages}/{team.totalStages} مراحل · {team.players} لاعبين{team.completionSeconds !== null ? ` · ${Math.floor(team.completionSeconds / 60)}د ${team.completionSeconds % 60}ث` : ""}</small></div><em>{team.score}</em></div>)}</div></div><div><h3>ترتيب اللاعبين</h3><div className="leaderboard-list">{data.players.slice(0, 8).map(player => <div className="leaderboard-row" key={player.id}><b>{player.rank}</b><div><strong>{player.displayName}</strong><small>الفريق #{player.teamId ?? "—"}</small></div><em>{player.score}</em></div>)}</div></div></div>{final && <div className="stage-results"><h3>إحصائيات المراحل</h3><div className="stage-results-grid">{data.stages.map(stage => <div key={stage.stageId}><span>المرحلة {stage.stageNumber}</span><strong>{stage.title}</strong><small>صحيح {stage.correct} · أخطاء {stage.wrong} · {stage.points} نقطة</small></div>)}</div></div>}</section>;
}
