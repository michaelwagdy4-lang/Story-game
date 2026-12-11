import { Button } from "@/components/ui/button";
import { categoryIcon, categoryLabel, categoryStyle, type CardCategory } from "@/lib/categories";
import { wrongAnswerFeedback } from "@/lib/gameFeedback";
import { playerErrorMessage } from "@/lib/playerErrors";
import { LanguageToggle } from "@/components/LanguageToggle";
import { useRoomChannel } from "@/lib/roomChannel";
import { trpc } from "@/lib/trpc";
import {
  Hand,
  ArrowRight,
  Check,
  CircleHelp,
  Crown,
  Image as ImageIcon,
  Layers3,
  Loader2,
  LockKeyhole,
  Medal,
  Pause,
  RotateCcw,
  Sparkles,
  Star,
  Target,
  Trophy,
  Undo2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { layoutFor, rememberLayout } from "@/lib/puzzleLayouts";
import { Link, useLocation, useRoute } from "wouter";
import { toast } from "sonner";
import { listSeparator, teamLabel, tr } from "@/lib/uiText";
import { teamSwatch } from "@/lib/teamColors";
import { ElioraLogo } from "@/components/brand/ElioraLogo";
import { useLanguage } from "@/contexts/LanguageContext";
import { PlayerAvatar } from "@/components/game/PlayerAvatar";
import { RoomClosedNotice } from "@/components/rooms/RoomClosedNotice";
import { PuzzleBoard } from "@/components/game/PuzzleBoard";
import { DeckStack, HeldCard, PlacedPile, PlayerCardFace, SoundControl } from "@/components/game/CardDeck";
import { sound } from "@/lib/sound";
import { StoryEnding, StoryMoments } from "@/components/game/StoryMoments";
import { TeamActivityFeed } from "@/components/game/TeamActivityFeed";
import { freshTeammateEvents } from "@/lib/teamCues";
import { usePictureFinale, type BoardPicture } from "@/lib/pictureFinale";
import { AchievementGallery, AchievementToasts } from "@/components/game/Achievements";
import { StageGallery, StageWinners } from "@/components/game/StageResults";
import { rememberSeat } from "@/lib/seat";

const guestKey = "storyquest-guest-session";
const getGuestSession = () => window.localStorage.getItem(guestKey) ?? "";


/** Room-state errors from the server, shown in the player's language. */
export default function GameBoard() {
  // Re-renders this page (and its helpers) when the interface language changes.
  useLanguage();
  const [, params] = useRoute("/play/:code/:playerId");
  const [, navigate] = useLocation();
  const code = (params?.code ?? "").toUpperCase();
  const playerId = Number(params?.playerId ?? 0);
  const guestSession = getGuestSession();
  const [feedback, setFeedback] = useState<"correct" | "wrong" | null>(null);
  // Bumped once per successful draw; plays the card-leaves-the-deck animation.
  const [drawToken, setDrawToken] = useState(0);
  // The claim this device just drew: only that card is dealt with the
  // animation; a card already held when the page opens appears face up.
  const [dealtClaimId, setDealtClaimId] = useState<number | null>(null);
  const [faceUpClaimId, setFaceUpClaimId] = useState<number | null>(null);
  // A second tap before React re-renders must not send a second draw.
  const drawLock = useRef(false);
  // Teammates' moves seen so far (null until the first snapshot), and when
  // this player's own placement last completed a stage.
  const knownActivity = useRef<Set<string> | null>(null);
  const ownCompletionAt = useRef(0);
  const [teammateCue, setTeammateCue] = useState<{ id: string; text: string } | null>(null);
  // On phones the held card is a popup over the board; the player can tuck it
  // away to look at the picture, and each new card opens it again.
  const [minimizedClaimId, setMinimizedClaimId] = useState<number | null>(null);
  const phone = usePhoneLayout();

  // Live channel to the room's Durable Object. It only signals *that* something
  // changed; every number below still comes from the authoritative API.
  // Known once the first snapshot arrives; lets the channel tell this team's
  // moves from the other teams' (see the two refresh paths below).
  const [myTeamId, setMyTeamId] = useState<number | null>(null);
  const channel = useRoomChannel({
    code,
    playerId: playerId || null,
    guestSession,
    enabled: Boolean(code && playerId && guestSession),
    teamId: myTeamId,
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
      // The server leaves out a puzzle layout this page already holds
      // (see lib/puzzleLayouts.ts); put it back before anything reads it.
      select: data => {
        const { pieces, piecesKey } = data.puzzle;
        if (pieces) {
          rememberLayout(piecesKey, pieces);
          return data;
        }
        return { ...data, puzzle: { ...data.puzzle, pieces: layoutFor<NonNullable<typeof pieces>[number]>(piecesKey) ?? [] } };
      },
    }
  );
  const utils = trpc.useUtils();
  const isStageRoom = state.data?.room.playMode === "stages";

  // Each `game:update` / `room:active` from the room channel refetches the
  // authoritative snapshot. `gameRevision` increments once per event, so a
  // duplicate or out-of-order frame cannot cause a second update.
  // A burst of moves (every player of every team) arrives as a burst of
  // events; they are folded into one refetch instead of one each.
  const refetchTimer = useRef<number | null>(null);
  const lazyRefetchTimer = useRef<number | null>(null);
  const teamIdNow = state.data?.player.teamId ?? null;
  useEffect(() => setMyTeamId(teamIdNow), [teamIdNow]);
  useEffect(() => {
    if (channel.gameRevision === 0 || refetchTimer.current !== null) return;
    // A short random spread, so every player of a room does not reload at the
    // same instant after a move.
    refetchTimer.current = window.setTimeout(() => {
      refetchTimer.current = null;
      // This refresh also covers any pending lazy one.
      if (lazyRefetchTimer.current !== null) window.clearTimeout(lazyRefetchTimer.current);
      lazyRefetchTimer.current = null;
      void utils.game.state.invalidate();
    }, 120 + Math.floor(Math.random() * 280));
  }, [channel.gameRevision, utils]);
  // Another team's move only changes the leaderboard and the shared deck
  // count. Refreshing every player of a big room for every such move made the
  // load grow with the square of the room size, so those moves are folded into
  // one refresh 1.5–3 s later (or into an earlier refresh for this team).
  useEffect(() => {
    if (channel.otherTeamRevision === 0 || lazyRefetchTimer.current !== null || refetchTimer.current !== null) return;
    lazyRefetchTimer.current = window.setTimeout(() => {
      lazyRefetchTimer.current = null;
      void utils.game.state.invalidate();
    }, 1500 + Math.floor(Math.random() * 1500));
  }, [channel.otherTeamRevision, utils]);
  useEffect(
    () => () => {
      if (refetchTimer.current !== null) window.clearTimeout(refetchTimer.current);
      if (lazyRefetchTimer.current !== null) window.clearTimeout(lazyRefetchTimer.current);
    },
    []
  );
  // Remembered so a refresh, a closed tab or a relaunched app returns here.
  const seatConfirmed = Boolean(state.data);
  useEffect(() => {
    if (seatConfirmed) rememberSeat(code, playerId);
  }, [code, playerId, seatConfirmed]);
  const draw = trpc.game.drawCard.useMutation({
    onSuccess: result => {
      setFeedback(null);
      // The drawn card is in the answer: show it at once instead of waiting
      // for the next snapshot, which then confirms it.
      utils.game.state.setData({ code, playerId, guestSession }, previous =>
        previous && !previous.activeClaim
          ? {
              ...previous,
              activeClaim: {
                id: result.claimId,
                card: result.card as NonNullable<typeof previous.activeClaim>["card"],
                playerId,
                claimedAt: new Date().toISOString(),
              },
              deckCount: Math.max(0, previous.deckCount - 1),
            }
          : previous
      );
      setDealtClaimId(result.claimId);
      setDrawToken(value => value + 1);
      sound.play("draw");
      // The card's title is announced once it is face up (see HeldCard), not
      // before: the toast used to reveal it while the card was still turning.
      void utils.game.state.invalidate();
    },
    onError: error => toast.error(playerErrorMessage(error, { stageRoom: isStageRoom })),
    onSettled: () => {
      drawLock.current = false;
    },
  });
  const startDraw = () => {
    if (drawLock.current || draw.isPending) return;
    drawLock.current = true;
    sound.preload();
    draw.mutate({ code, playerId, guestSession });
  };
  const returnCard = trpc.game.returnCard.useMutation({
    onSuccess: () => {
      sound.play("return");
      void utils.game.state.invalidate();
      toast.success(tr("أُعيد الكارت إلى المجموعة"));
    },
    onError: error => toast.error(playerErrorMessage(error, { stageRoom: isStageRoom })),
  });
  const place = trpc.game.placeCard.useMutation({
    onSuccess: result => {
      setFeedback(result.correct ? "correct" : "wrong");
      // On phones the result shows on the picture (the feedback strip under
      // it would push the deck off the first screen).
      setTeammateCue({
        id: `own:${Date.now()}`,
        text: result.correct ? tr("صحيح! ظهرت قطعة جديدة من الصورة.") : wrongAnswerFeedback(state.data?.room.wrongPenalty ?? 0),
      });
      if (result.correct) {
        // The piece snaps into the picture, then the chime.
        sound.play("snap");
        window.setTimeout(() => sound.play("correct"), 140);
      } else {
        sound.play("wrong");
      }
      if (result.completed) {
        ownCompletionAt.current = Date.now();
        window.setTimeout(() => sound.play("reveal"), 450);
      }
      void utils.game.state.invalidate();
      if (result.completed) toast.success(tr("اكتملت المرحلة! ننتقل إلى المرحلة التالية."));
    },
    onError: error => {
      toast.error(playerErrorMessage(error, { stageRoom: isStageRoom }));
      // A rejected placement (a full category, for example) returns the card to
      // the deck server-side, so refresh or the stale claim stays on screen and
      // blocks the next draw.
      void utils.game.state.invalidate();
    },
  });

  const activeClaim = state.data?.activeClaim ?? null;
  const cardFaceUp = Boolean(activeClaim && (activeClaim.id !== dealtClaimId || faceUpClaimId === activeClaim.id));
  // Teammates holding a card right now: names only, never the card itself.
  const teammatesHolding = useMemo(() => {
    const names = new Map((state.data?.leaderboard.players ?? []).map(item => [item.id, item.displayName]));
    return (state.data?.teammateClaims ?? []).map(claim => names.get(claim.playerId ?? -1) ?? tr("زميل"));
  }, [state.data?.leaderboard.players, state.data?.teammateClaims]);
  // A teammate placed a card or finished the stage: a soft tone and a moment
  // on the picture, so the team feels each other's progress as it happens.
  const teamActivity = state.data?.teamActivity;
  useEffect(() => {
    if (!teamActivity) return;
    const fresh = freshTeammateEvents(knownActivity.current, teamActivity, playerId);
    knownActivity.current = new Set(teamActivity.map(item => item.id));
    const placed = fresh.find(item => item.kind === "correct");
    const finished = fresh.find(item => item.kind === "stage");
    const ownFinish = Date.now() - ownCompletionAt.current < 5000;
    if (placed) {
      sound.play("teammate");
      setTeammateCue({
        id: placed.id,
        text: tr("{who} وضع «{card}» في مكانه", { who: placed.playerName ?? tr("زميل"), card: placed.cardTitle ?? "" }),
      });
    }
    if (finished && !ownFinish) {
      window.setTimeout(() => sound.play("reveal"), placed ? 450 : 0);
      setTeammateCue({ id: finished.id, text: tr("أكمل فريقكم الفصل {n}!", { n: finished.stageNumber ?? "" }) });
    }
  }, [teamActivity, playerId]);
  useEffect(() => {
    if (!teammateCue) return;
    const timer = window.setTimeout(() => setTeammateCue(null), 2600);
    return () => window.clearTimeout(timer);
  }, [teammateCue]);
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
    () => new Map((state.data?.leaderboard.teams ?? []).map(team => [team.id, teamLabel(team.name)])),
    [state.data?.leaderboard.teams]
  );
  const progressPercent = progress ? Math.round((progress.revealedPieces / Math.max(1, progress.totalPieces)) * 100) : 0;
  // The finished picture stays on screen for a moment before the next stage.
  const currentPicture = useMemo<BoardPicture | null>(
    () =>
      stage && state.data
        ? {
            stageId: stage.id,
            imageUrl: stage.imageUrl,
            blurredImageUrl: stage.blurredImageUrl,
            pieces: state.data.puzzle.pieces ?? [],
            discoveredIds: state.data.puzzle.discoveredPieceIds ?? [],
          }
        : null,
    [stage, state.data]
  );
  const finale = usePictureFinale(currentPicture);

  useEffect(() => {
    if (state.data?.room.status === "completed") {
      toast.success(tr("اكتملت الرحلة بالكامل!"));
    }
  }, [state.data?.room.status]);

  const removed = channel.status === "removed" || /PLAYER_REMOVED/.test(state.error?.message ?? "");
  if (removed)
    return (
      <div className="join-shell eliora-night">
        <div className="join-card join-card--center room-removed">
          <LockKeyhole size={38} />
          <h1>{tr("أخرجك قائد اللعبة من هذه الغرفة")}</h1>
          <p>{tr("لم يعد بإمكانك اللعب في هذه الجلسة. إذا كان ذلك خطأ، تواصل مع قائد اللعبة.")}</p>
          <Link href="/" className="join-back"><ArrowRight size={15} /> {tr("الصفحة الرئيسية")}</Link>
        </div>
      </div>
    );
  if (state.isLoading)
    return <div className="loading-screen eliora-night"><Loader2 className="animate-spin" /><span>{tr("نجهّز لوحة الرحلة…")}</span></div>;
  // Keep the board on screen through a failed refresh (a dropped connection,
  // a brief server error): the last good state stays visible and the query
  // keeps retrying. Only a definitive refusal, or no state at all, ends the
  // session view — previously any failed refresh replaced the whole game with
  // the "could not open" screen and players appeared to be thrown out.
  const definitiveError = ["FORBIDDEN", "NOT_FOUND", "UNAUTHORIZED"].includes(state.error?.data?.code ?? "");
  if (!state.data || (state.error && definitiveError))
    return <div className="join-shell eliora-night"><div className="join-card join-card--center"><LockKeyhole size={38} /><h1>{tr("تعذّر فتح الرحلة")}</h1><p>{state.error ? playerErrorMessage(state.error) : tr("تحقق من رابط اللاعب.")}</p><Link href={`/join/${code}`} className="join-back"><ArrowRight size={15} /> {tr("العودة إلى الغرفة")}</Link></div></div>;

  const data = state.data;
  const connectionTrouble = Boolean(state.error) && !definitiveError;
  const puzzlePieces = data.puzzle.pieces ?? [];
  const discoveredPieceIds = new Set(data.puzzle.discoveredPieceIds ?? []);
  const paused = data.room.status === "paused";
  // A stage room: this group plays one stage and then waits for the others.
  const stageRoom = data.room.playMode === "stages";
  const finishedStage =
    stageRoom && !progress
      ? data.stages.find(item => (data.narrative?.completedStageIds ?? []).includes(item.id))
      : undefined;
  // Closed (by the host, or by itself when everyone left or nobody played for
  // 15 minutes): nothing is lost, and a reopen brings this screen back to the
  // game through the room's realtime status event.
  if (data.room.status === "closed")
    return (
      <div className="game-shell eliora-night">
        <main className="results-shell">
          <RoomClosedNotice variant="player" closure={data.room.closure ?? null}>
            <Link href={`/join/${code}`} className="join-back"><ArrowRight size={15} /> {tr("العودة إلى الغرفة")}</Link>
          </RoomClosedNotice>
        </main>
      </div>
    );
  if (data.room.status === "completed")
    return (
      <div className="game-shell eliora-night">
        <AchievementToasts scope={`${code}:${playerId}`} items={data.achievements ?? []} />
        <main className="results-shell">
          <div className="game-complete">
            <div className="results-hero-avatar">
              <Sparkles className="results-hero-avatar__spark results-hero-avatar__spark--a" size={22} aria-hidden="true" />
              <Sparkles className="results-hero-avatar__spark results-hero-avatar__spark--b" size={16} aria-hidden="true" />
              <PlayerAvatar seed={playerId} avatarKey={data.player.avatarKey} size={112} ring={teamColor} />
              <span className="results-hero-avatar__badge"><Trophy size={20} aria-hidden="true" /></span>
            </div>
            <span className="studio-kicker">{tr("اكتملت الرحلة · الغرفة {code}", { code: data.room.code })}</span>
            <h1>{tr("أحسنتم يا {name}!", { name: data.player.displayName })}</h1>
            <p>{tr("اكتملت القصة. نتيجتك الفردية")} <strong>{data.player.individualScore}</strong> {tr("نقطة.")}</p>
            <Button className="button-gold" onClick={() => navigate(`/join/${code}`)}>{tr("العودة إلى اللوبي")}</Button>
          </div>
          {stageRoom && <StageWinners teams={data.leaderboard.teams} players={data.leaderboard.players} />}
          {stageRoom && (
            <StageGallery
              stages={data.stages}
              discoveries={data.narrative?.discoveries ?? []}
              teams={data.leaderboard.teams}
            />
          )}
          <StoryEnding
            ending={data.narrative?.ending ?? null}
            discoveries={data.narrative?.discoveries ?? []}
            finalObjective={data.story.finalObjective ?? null}
          />
          <AchievementGallery items={data.achievements ?? []} />
          <Leaderboard data={data.leaderboard} teamNames={teamNames} playerId={playerId} final />
          <CategoryResults
            categories={data.categories ?? []}
            limits={data.allCategoryLimits ?? []}
            accepted={data.acceptedCards ?? []}
            stages={data.stages}
          />
        </main>
      </div>
    );

  if (finishedStage)
    return (
      <div className="game-shell eliora-night">
        <AchievementToasts scope={`${code}:${playerId}`} items={data.achievements ?? []} />
        <main className="results-shell">
          <section className="stage-waiting" data-testid="stage-waiting" aria-live="polite">
            <span className="studio-kicker">{tr("المرحلة {n}", { n: finishedStage.stageNumber })}</span>
            <h1>{finishedStage.title}</h1>
            {finishedStage.imageUrl && (
              <img className="stage-waiting__art" src={finishedStage.imageUrl} alt={tr("صورة المرحلة {n}: {title}", { n: finishedStage.stageNumber, title: finishedStage.title })} />
            )}
            {finishedStage.description && <p>{finishedStage.description}</p>}
            <strong className="stage-waiting__done">
              <Sparkles size={18} aria-hidden="true" /> {tr("أكملت مجموعتكم المرحلة! +{points} لكل لاعب.", { points: data.room.completionBonus })}
            </strong>
            <span className="stage-waiting__wait">
              <Loader2 className="animate-spin" size={16} aria-hidden="true" /> {tr("ننتظر انتهاء باقي المجموعات…")}
            </span>
          </section>
          <Leaderboard data={data.leaderboard} teamNames={teamNames} playerId={playerId} />
        </main>
      </div>
    );

  const stageDescription =
    stageRoom && stage?.description ? (
      <p className="stage-description" data-testid="stage-description">{stage.description}</p>
    ) : null;
  const stageInfo = (
    <>
          <div className="game-heading">
            <div><span className="studio-kicker">{tr("المرحلة {n}", { n: stage?.stageNumber ?? "—" })}</span><h1>{stage?.title ?? tr("في انتظار المرحلة التالية")}</h1><p>{stage?.hint || stage?.subtitle || tr("استخدم الكروت لاكتشاف الصورة خطوة بخطوة.")}</p>{stage?.objective && <p className="stage-objective" data-testid="stage-objective"><Target size={16} aria-hidden="true" /> <span><strong>{tr("مهمة الفصل:")}</strong> {stage.objective}</span></p>}</div>
          </div>
          {progress && (
            <div className="stage-meter">
              <div className="stage-meter__stars" role="img" aria-label={tr("{n} من 5 نجوم", { n: Math.floor(progressPercent / 20) })}>
                {[0, 1, 2, 3, 4].map(index => (
                  <Star key={index} size={20} className={progressPercent >= (index + 1) * 20 ? "is-lit" : ""} aria-hidden="true" />
                ))}
              </div>
              <span className="stage-meter__count">{tr("{done} من {total} قطع", { done: progress.revealedPieces, total: progress.totalPieces })}</span>
              <div className="stage-meter__bar" aria-hidden="true"><span style={{ width: `${progressPercent}%` }} /></div>
            </div>
          )}
    </>
  );

  return (
    <div className="game-shell eliora-night">
      <header className="game-topbar game-hud">
        <Link href={`/join/${code}`} className="join-brand game-hud__brand" aria-label={tr("العودة إلى الغرفة")}><ElioraLogo size={30} showArabic={false} /></Link>
        <div className="game-hud__player">
          <PlayerAvatar seed={playerId} avatarKey={data.player.avatarKey} size={46} ring={teamColor} />
          <div>
            <b>{data.player.displayName}</b>
            <small style={{ color: teamColor }}>{teamLabel(myTeam?.name) ?? tr("جارٍ التوزيع")}</small>
          </div>
        </div>
        <div className="game-hud__chips">
          <span className="hud-chip hud-chip--gold" title={tr("نقاطي")}><Star size={15} aria-hidden="true" /> {data.player.individualScore}<span className="sr-only"> {tr("نقاطي")}</span></span>
          <span className="hud-chip hud-chip--violet" title={tr("نقاط الفريق")}><Trophy size={15} aria-hidden="true" /> {data.teamScore}<span className="sr-only"> {tr("نقاط الفريق")}</span></span>
        </div>
        <div className="game-topbar__meta">
          <LanguageToggle className="control-button control-button--compact" />
          <span className={`status-dot status-dot--${live ? "teal" : "coral"}`} title={tr("{count} متصل", { count: channel.presence.filter(p => p.connected).length })}>
            <span className="status-dot__circle" />
            {live ? tr("مباشر") : channel.status === "reconnecting" ? tr("جارٍ إعادة الاتصال") : tr("غير متصل")}
          </span>
          <SoundControl />
          <span className="hud-room">{tr("الغرفة {code}", { code: data.room.code })}</span>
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
      {connectionTrouble && (
        <div className="game-paused-banner game-connection-banner" role="status" aria-live="polite">
          <Loader2 size={18} className="animate-spin" aria-hidden="true" />
          <span>
            <strong>{tr("الاتصال غير مستقر")}</strong> {tr("نحاول تحديث اللعبة… ستبقى في مكانك.")}
          </span>
        </div>
      )}
      {paused && (
        <div className="game-paused-banner" role="status" aria-live="polite">
          <Pause size={18} aria-hidden="true" />
          <span>
            <strong>{tr("الجلسة متوقفة مؤقتًا")}</strong> {tr("أوقف قائد اللعبة الجلسة. ستُستأنف اللعبة من حيث توقفت.")}
          </span>
        </div>
      )}
      <AchievementToasts scope={`${code}:${playerId}`} items={data.achievements ?? []} />
      {!paused && (
        <StoryMoments
          scope={`${code}:${playerId}`}
          story={data.story}
          currentStage={stage ?? null}
          discoveries={data.narrative?.discoveries ?? []}
        />
      )}
      <div className="game-desktop">
      <main className="game-layout">
        <section className="game-main-card" id="board">
          {!phone && stageInfo}
          {finale ? (
            <PuzzleBoard
              imageUrl={finale.imageUrl}
              blurredImageUrl={finale.blurredImageUrl}
              pieces={finale.pieces}
              discoveredIds={new Set(finale.discoveredIds)}
              progressPercent={100}
              seed={finale.stageId}
              cue={teammateCue ?? { id: `finale:${finale.stageId}`, text: tr("اكتملت الصورة! أنهى فريقكم هذا الفصل.") }}
            />
          ) : (
            <PuzzleBoard
              imageUrl={stage?.imageUrl}
              blurredImageUrl={stage?.blurredImageUrl}
              pieces={puzzlePieces}
              discoveredIds={discoveredPieceIds}
              progressPercent={progressPercent}
              seed={stage?.id ?? 1}
              cue={teammateCue}
            />
          )}
          {!phone && stageDescription}
          <div className={`game-feedback ${feedback ? `game-feedback--${feedback}` : ""}`}>
            {feedback === "correct" ? <><Check size={19} /> {tr("صحيح! ظهرت قطعة جديدة من الصورة.")}</> : feedback === "wrong" ? <><X size={19} /> {wrongAnswerFeedback(data.room.wrongPenalty)}</> : <><CircleHelp size={18} /> {tr("اسحب كارتًا ثم قرر: هل يشرح هذه المرحلة؟")}</>}
          </div>
        </section>
        <aside className="game-side-card" id="deck">
          <div className="game-team-head"><div className="team-dot" style={{ background: teamColor }} /><div><span>{tr("فريقك")}</span><strong>{teamLabel(myTeam?.name) ?? tr("جارٍ التوزيع")}</strong>{stage && <small className="game-team-head__stage">{tr("المرحلة {n}: {title}", { n: stage.stageNumber, title: stage.title })}</small>}</div><div className="game-individual-score"><strong>{data.player.individualScore}</strong><small>{tr("نقاطي")}</small></div></div>
          <DeckStack
            deckCount={data.deckCount}
            teamColor={teamColor}
            teamName={myTeam?.name ?? "ELIORA"}
            drawToken={drawToken}
            canDraw={!paused && !activeClaim && Boolean(progress)}
            drawing={draw.isPending}
            onDraw={startDraw}
          />
          {phone && <div className="stage-info--phone">{stageInfo}{stageDescription}</div>}
          {activeClaim ? (
            <div className={`card-popup${minimizedClaimId === activeClaim.id ? " is-minimized" : ""}`} data-testid="card-popup">
              <button type="button" className="card-popup__backdrop" tabIndex={-1} aria-hidden="true" onClick={() => setMinimizedClaimId(activeClaim.id)} />
              <div className="card-popup__sheet">
                <button
                  type="button"
                  className="card-popup__toggle"
                  aria-expanded={minimizedClaimId !== activeClaim.id}
                  onClick={() => setMinimizedClaimId(current => (current === activeClaim.id ? null : activeClaim.id))}
                  data-testid="card-popup-toggle"
                >
                  {minimizedClaimId === activeClaim.id ? (
                    <><Layers3 size={16} aria-hidden="true" /> {tr("اعرض كارتك")}: <b>{activeClaim.card.title}</b></>
                  ) : (
                    <><ImageIcon size={16} aria-hidden="true" /> {tr("أخفِ الكارت لرؤية الصورة")}</>
                  )}
                </button>
                <HeldCard cardKey={activeClaim.id} teamColor={teamColor} teamName={myTeam?.name ?? "ELIORA"} style={categoryStyle(activeCategory?.color)} dealing={activeClaim.id === dealtClaimId} onFaceUp={() => sound.play("flip")} onReady={() => setFaceUpClaimId(activeClaim.id)}><PlayerCardFace title={activeClaim.card.title} body={activeClaim.card.body} reference={activeClaim.card.biblicalReference} category={activeCategory}><div className="claimed-card__actions"><Button className="button-gold" onClick={() => { sound.play("place"); place.mutate({ claimId: activeClaim.id, playerId, guestSession }); }} disabled={paused || place.isPending || returnCard.isPending || !cardFaceUp}>{place.isPending ? <Loader2 className="animate-spin" size={16} /> : <Check size={16} />} {tr("وضع على الصورة")}</Button><Button variant="outline" onClick={() => returnCard.mutate({ claimId: activeClaim.id, playerId, guestSession })} disabled={paused || returnCard.isPending || place.isPending || !cardFaceUp}><Undo2 size={16} /> {tr("إرجاع إلى المجموعة")}</Button></div></PlayerCardFace></HeldCard>
              </div>
            </div>
          ) : <div className="empty-claim"><RotateCcw size={23} /><strong>{tr("لا يوجد كارت محجوز")}</strong><span>{tr("اسحب كارتًا ليظهر لك وحدك.")}</span></div>}
          {teammatesHolding.length > 0 && (<p className="teammates-holding" data-testid="teammates-holding"><Hand size={15} aria-hidden="true" />{teammatesHolding.length === 1 ? tr("{name} يحمل كارتًا الآن", { name: teammatesHolding[0] }) : tr("{count} من زملائك يحملون كروتًا الآن: {names}", { count: teammatesHolding.length, names: teammatesHolding.join(listSeparator()) })}</p>)}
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
          {progress && <PlacedPile count={progress.correctCards} teamColor={teamColor} />}
          {progress && <div className="game-stats"><div><span>{tr("الكروت الصحيحة")}</span><strong>{progress.correctCards}</strong></div><div><span>{tr("المحاولات الخاطئة")}</span><strong>{progress.wrongCards}</strong></div><div><span>{tr("تقدم المرحلة")}</span><strong>{progress.revealedPieces}/{progress.totalPieces}</strong></div></div>}
        </aside>
      </main>
      <section className="game-leaderboard-wrap" id="ranking"><TeamActivityFeed items={data.teamActivity ?? []} playerId={playerId} /><Leaderboard data={data.leaderboard} teamNames={teamNames} playerId={playerId} /></section>
      </div>
      <nav className="game-tabbar" aria-label={tr("التنقل في اللعبة")}>
        <a href="#board"><ImageIcon size={20} aria-hidden="true" /><span>{tr("الصورة")}</span></a>
        <a href="#deck" className="game-tabbar__primary"><span className="game-tabbar__fab"><Layers3 size={22} aria-hidden="true" /></span><span>{tr("الكروت")}</span></a>
        <a href="#ranking"><Medal size={20} aria-hidden="true" /><span>{tr("الترتيب")}</span></a>
      </nav>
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
  teams: Array<{ rank: number; id: number; name: string; color: string; assignedStageId?: number | null; score: number; completedStages: number; totalStages: number; completionSeconds: number | null; players: number }>;
  players: Array<{ rank: number; id: number; displayName: string; teamId: number | null; score: number; avatarKey?: string | null }>;
  stages: Array<{ stageId: number; stageNumber: number; title: string; correct: number; wrong: number; points: number }>;
  eventCount?: number;
};

function Podium({ teams, players }: { teams: LeaderboardData["teams"]; players: LeaderboardData["players"] }) {
  const top = teams.slice(0, 3);
  if (top.length < 2) return null;
  // Second, first, third: the winner stands in the middle.
  const order = [top[1], top[0], top[2]].filter(Boolean);
  return (
    <ol className="podium" aria-label={tr("منصة التتويج")}>
      {order.map(team => {
        const members = players.filter(player => player.teamId === team.id).slice(0, 3);
        const color = teamSwatch(team.color);
        return (
          <li key={team.id} className={`podium__place podium__place--${team.rank}`} style={{ "--team": color } as React.CSSProperties}>
            <div className="podium__avatars">
              {team.rank === 1 && <Crown className="podium__crown" size={22} aria-hidden="true" />}
              {members.length ? (
                members.map(member => <PlayerAvatar key={member.id} seed={member.id} avatarKey={member.avatarKey} size={team.rank === 1 ? 58 : 46} ring={color} />)
              ) : (
                <span className="team-dot" style={{ background: color }} />
              )}
            </div>
            <strong>{teamLabel(team.name)}</strong>
            <em>{tr("{points} نقطة", { points: team.score })}</em>
            <div className="podium__block"><span>{team.rank}</span></div>
          </li>
        );
      })}
    </ol>
  );
}

function Leaderboard({ data, teamNames, playerId, final = false }: { data: LeaderboardData; teamNames: Map<number, string>; playerId?: number; final?: boolean }) {
  return (
    <section className={`leaderboard-card ${final ? "leaderboard-card--final" : ""}`}>
      <div className="leaderboard-heading">
        <div>
          <span className="studio-kicker">{final ? tr("النتائج النهائية") : tr("الترتيب المباشر")}</span>
          <h2><Medal size={20} /> {tr("لوحة المتصدرين")}</h2>
        </div>
        <small>{tr("{count} أحداث نقاط موثقة", { count: data.eventCount ?? 0 })}</small>
      </div>
      <Podium teams={data.teams} players={data.players} />
      <div className="leaderboard-grid">
        <div>
          <h3>{tr("ترتيب الفرق")}</h3>
          <div className="leaderboard-list">
            {data.teams.map(team => (
              <div className={`leaderboard-row ${team.rank === 1 ? "leaderboard-row--winner" : ""}`} key={team.id}>
                <b>{team.rank === 1 ? <Crown size={16} aria-label="1" /> : team.rank}</b>
                <span className="team-dot" style={{ background: teamSwatch(team.color) }} />
                <div>
                  <strong>{teamLabel(team.name)}</strong>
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
              <div className={`leaderboard-row ${player.id === playerId ? "leaderboard-row--me" : ""}`} key={player.id}>
                <b>{player.rank}</b>
                <PlayerAvatar seed={player.id} avatarKey={player.avatarKey} size={36} ring={teamSwatch(data.teams.find(team => team.id === player.teamId)?.color)} />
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

/** Phones and small tablets: the layout where the picture and deck share one screen. */
function usePhoneLayout(): boolean {
  return useSyncExternalStore(
    listener => {
      if (typeof window === "undefined" || !window.matchMedia) return () => {};
      const query = window.matchMedia("(max-width: 850px)");
      query.addEventListener?.("change", listener);
      return () => query.removeEventListener?.("change", listener);
    },
    () => (typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(max-width: 850px)").matches : false),
    () => false
  );
}
