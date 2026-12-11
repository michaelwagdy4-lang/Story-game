import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useRoomChannel } from "@/lib/roomChannel";
import { trpc } from "@/lib/trpc";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Crown,
  DoorOpen,
  Palette,
  Loader2,
  LockKeyhole,
  Play,
  RadioTower,
  Timer,
  Users,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useRoute } from "wouter";
import { toast } from "sonner";
import { teamLabel, tr } from "@/lib/uiText";
import { useLanguage } from "@/contexts/LanguageContext";
import { teamSwatch } from "@/lib/teamColors";
import { ElioraLogo } from "@/components/brand/ElioraLogo";
import { JoinCodeForm } from "@/components/JoinCodeForm";
import { PlayerAvatar } from "@/components/game/PlayerAvatar";
import { AvatarPicker, initialAvatar, rememberAvatar } from "@/components/game/AvatarPicker";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { decodeAvatar, encodeAvatar, type AvatarLook } from "@shared/avatar";
import { errorCode, playerErrorMessage } from "@/lib/playerErrors";
import { LanguageToggle } from "@/components/LanguageToggle";
import { RoomClosedNotice } from "@/components/rooms/RoomClosedNotice";
import { rememberSeat } from "@/lib/seat";

/** A touch screen, where focusing a field opens the on-screen keyboard. */
function coarsePointer() {
  return typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches === true;
}

const guestKey = "storyquest-guest-session";
const getGuestSession = () => {
  const existing = window.localStorage.getItem(guestKey);
  if (existing) return existing;
  const value = `${crypto.randomUUID()}-${Date.now()}`;
  window.localStorage.setItem(guestKey, value);
  return value;
};

const connectionLabel = (status: string) =>
  status === "connected"
    ? tr("متصل مباشر")
    : status === "reconnecting"
      ? tr("جارٍ إعادة الاتصال")
      : status === "connecting"
        ? tr("جارٍ الاتصال")
        : status === "replaced"
          ? tr("فُتحت الجلسة في جهاز آخر")
          : tr("غير متصل");

export default function JoinRoom() {
  // Re-renders this page when the interface language changes.
  const { direction } = useLanguage();
  const BackArrow = direction === "rtl" ? ArrowRight : ArrowLeft;
  const [, params] = useRoute("/join/:code");
  const [, navigate] = useLocation();
  const code = (params?.code ?? "").toUpperCase();
  const lobby = trpc.rooms.getLobby.useQuery(
    { code },
    {
      enabled: Boolean(code),
      refetchInterval: 2500,
      // A wrong code is final: show "room not found" at once instead of
      // spinning through React Query's three back-off retries (~7 s).
      retry: (failureCount, error) => error.data?.code !== "NOT_FOUND" && failureCount < 3,
    }
  );
  // A stage room: every group plays one stage, and players pick theirs.
  const stageRoom = lobby.data?.room.playMode === "stages";
  const stageFor = (stageId: number | null) => lobby.data?.stages.find(stage => stage.id === stageId) ?? null;
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [playerId, setPlayerId] = useState<number | null>(null);
  const [selectedTeam, setSelectedTeam] = useState<number | undefined>();
  const [avatar, setAvatar] = useState<AvatarLook>(initialAvatar);
  const [avatarDialogOpen, setAvatarDialogOpen] = useState(false);
  const [avatarDraft, setAvatarDraft] = useState<AvatarLook>(avatar);
  // The key this device saved, shown until the public lobby reflects it.
  const [myAvatarKey, setMyAvatarKey] = useState<string | null>(null);
  const navigatedRef = useRef(false);
  const [removedByHost, setRemovedByHost] = useState(false);

  // A device that already has a seat here (a refresh, a lost link, the app
  // relaunched) gets it back without joining again; this also works once the
  // game started, when new joins are refused.
  const seat = trpc.rooms.mySeat.useQuery(
    { code, guestSession: getGuestSession() },
    { enabled: Boolean(code), retry: 1, staleTime: Infinity, refetchOnWindowFocus: false }
  );
  useEffect(() => {
    if (playerId || !seat.data) return;
    setPlayerId(seat.data.playerId);
    setSelectedTeam(seat.data.teamId ?? undefined);
    rememberSeat(code, seat.data.playerId);
  }, [code, playerId, seat.data]);

  const join = trpc.rooms.join.useMutation({
    onSuccess: (result, variables) => {
      setPlayerId(result.playerId);
      rememberSeat(code, result.playerId);
      setSelectedTeam(result.teamId ?? undefined);
      if (result.avatarSaved && variables.avatarKey) setMyAvatarKey(variables.avatarKey);
      void lobby.refetch();
      toast.success(tr("انضممت إلى اللوبي"));
    },
    onError: error => {
      if (errorCode(error) === "PLAYER_REMOVED") {
        setRemovedByHost(true);
        return;
      }
      toast.error(playerErrorMessage(error, { stageRoom }));
    },
  });
  const saveAvatar = trpc.rooms.setAvatar.useMutation({
    onSuccess: result => {
      setMyAvatarKey(result.avatarKey);
      setAvatar(avatarDraft);
      rememberAvatar(avatarDraft);
      setAvatarDialogOpen(false);
      void lobby.refetch();
      toast.success(tr("تم حفظ شخصيتك"));
    },
    onError: error =>
      toast.error(
        error.data?.code === "PRECONDITION_FAILED"
          ? tr("تغيير الشخصية غير متاح حاليًا. حاول لاحقًا.")
          : playerErrorMessage(error, { stageRoom })
      ),
  });
  const chooseTeam = trpc.rooms.chooseTeam.useMutation({
    onSuccess: result => {
      setSelectedTeam(result.teamId);
      void lobby.refetch();
      if (result.changed) toast.success(stageRoom ? tr("انضممت إلى المرحلة") : tr("انضممت إلى الفريق"));
    },
    onError: error => {
      void lobby.refetch();
      toast.error(playerErrorMessage(error, { stageRoom }));
    },
  });
  const ready = trpc.rooms.ready.useMutation({
    onSuccess: () => void lobby.refetch(),
    onError: error => toast.error(playerErrorMessage(error, { stageRoom })),
  });

  // Live channel: drives presence, the ready state and the host countdown.
  const channel = useRoomChannel({
    code,
    playerId,
    guestSession: getGuestSession(),
    enabled: Boolean(code && playerId),
  });

  const live = channel.status === "connected";

  const presence = useMemo(() => {
    if (channel.presence.length) {
      return channel.presence.map(entry => ({
        id: entry.playerId,
        displayName: entry.displayName,
        teamId: entry.teamId,
        status: entry.ready ? "online" : entry.connected ? "waiting" : "offline",
        isHost: entry.isHost,
        connected: entry.connected,
      }));
    }
    // Before the socket is up (or if it is unavailable) the HTTP lobby is the
    // fallback, so the screen is never empty while connecting.
    return (lobby.data?.players ?? []).map(player => ({
      id: player.id,
      displayName: player.displayName,
      teamId: player.teamId,
      status: player.status,
      isHost: false,
      connected: player.status !== "offline",
    }));
  }, [channel.presence, lobby.data?.players]);

  const me = presence.find(item => item.id === playerId);
  // Chosen avatars come from the public lobby, which refreshes every 2.5 s.
  const avatarKeys = useMemo(() => {
    const keys = new Map((lobby.data?.players ?? []).map(player => [player.id, player.avatarKey]));
    if (playerId && myAvatarKey) keys.set(playerId, myAvatarKey);
    return keys;
  }, [lobby.data?.players, myAvatarKey, playerId]);
  const myTeamId = me ? me.teamId : (selectedTeam ?? null);
  const team = lobby.data?.teams.find(item => item.id === myTeamId);
  const roomMode = lobby.data?.room.teamAssignmentMode ?? "auto";
  const lobbyOpen = lobby.data ? ["open", "lobby"].includes(lobby.data.room.status) : false;
  // Mirrors the server rules (sq_set_player_team) only to decide what to show;
  // the server enforces them again under the room lock.
  const canPickTeam =
    Boolean(playerId) &&
    lobbyOpen &&
    roomMode !== "auto" &&
    (myTeamId === null || (lobby.data?.room.allowTeamSwitch ?? true)) &&
    // The host closed the player's team: nobody leaves it until it reopens.
    !lobby.data?.teams.find(team => team.id === myTeamId)?.locked;

  // The authoritative transition: the Durable Object broadcasts `room:active`
  // after its alarm fires. Navigate exactly once.
  useEffect(() => {
    const active =
      channel.roomStatus === "active" || lobby.data?.room.status === "active" || lobby.data?.room.status === "paused";
    if (!playerId || !active || navigatedRef.current) return;
    navigatedRef.current = true;
    navigate(`/play/${code}/${playerId}`);
  }, [channel.roomStatus, code, lobby.data?.room.status, navigate, playerId]);

  const toggleReady = () => {
    if (!playerId) return;
    const nextReady = !(me?.status === "online");
    if (live) {
      channel.sendReady(nextReady);
      return;
    }
    ready.mutate({ playerId, guestSession: getGuestSession(), ready: nextReady });
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    rememberAvatar(avatar);
    join.mutate({
      code,
      displayName: name,
      password: password || undefined,
      guestSession: getGuestSession(),
      avatarKey: encodeAvatar(avatar),
    });
  };

  if (lobby.isLoading || (!playerId && seat.isLoading))
    return (
      <div className="loading-screen eliora-night">
        <Loader2 className="animate-spin" />
        <span>{tr("نبحث عن الغرفة…")}</span>
      </div>
    );
  if (!lobby.data)
    return (
      <div className="join-shell eliora-night">
        <div className="join-card join-card--center">
          {lobby.error?.data?.code === "NOT_FOUND" ? <DoorOpen size={38} /> : <WifiOff size={38} />}
          <h1>{lobby.error?.data?.code === "NOT_FOUND" ? tr("الغرفة غير موجودة") : tr("تعذّر الاتصال بالغرفة")}</h1>
          <p>
            {lobby.error?.data?.code === "NOT_FOUND"
              ? tr("تحقق من رمز الدعوة أو اطلب رابطًا جديدًا من قائد اللعبة.")
              : tr("قد يكون الاتصال انقطع مؤقتًا. جرّب تحديث بيانات الغرفة قبل الرجوع.")}
          </p>
          {lobby.error?.data?.code !== "NOT_FOUND" && (
            <Button variant="outline" onClick={() => void lobby.refetch()} disabled={lobby.isFetching}>
              {lobby.isFetching ? <Loader2 className="animate-spin" size={16} /> : <Wifi size={16} />}
              {tr("إعادة المحاولة")}</Button>
          )}
          {lobby.error?.data?.code === "NOT_FOUND" && <JoinCodeForm autoFocus compact />}
          <Link href="/" className="join-back"><BackArrow size={15} /> {tr("العودة")}</Link>
        </div>
      </div>
    );

  if (removedByHost || channel.status === "removed")
    return (
      <div className="join-shell eliora-night">
        <div className="join-card join-card--center room-removed">
          <LockKeyhole size={38} />
          <h1>{tr("أخرجك قائد اللعبة من هذه الغرفة")}</h1>
          <p>{tr("لم يعد بإمكانك اللعب في هذه الجلسة. إذا كان ذلك خطأ، تواصل مع قائد اللعبة.")}</p>
          <Link href="/" className="join-back"><BackArrow size={15} /> {tr("الصفحة الرئيسية")}</Link>
        </div>
      </div>
    );

  const room = lobby.data.room;
  if (!playerId)
    return (
      <div className="join-shell eliora-night">
        <div className={`join-card${stageRoom ? " join-card--stages" : ""}`}>
          <div className="join-card__top">
            <Link href="/" className="join-brand" aria-label={tr("الصفحة الرئيسية")}>
              <ElioraLogo size={34} showArabic={false} />
            </Link>
            <LanguageToggle className="control-button control-button--compact" />
          </div>
          {stageRoom && (
            <img
              className="join-program-logo"
              src="/brand/eliora-program-logo.webp"
              alt={tr("شعار البرنامج: ورشة العمل — المسيح نور العالم")}
              width={720}
              height={928}
              data-testid="join-program-logo"
            />
          )}
          {lobby.data.storyCoverUrl && (
            <img className="join-cover" src={lobby.data.storyCoverUrl} alt={tr("غلاف القصة: {title}", { title: lobby.data.storyTitle ?? "" })} />
          )}
          <span className="studio-kicker">{tr("الدخول إلى الغرفة")} · <span dir="ltr">{room.code}</span></span>
          <h1>{room.name}</h1>
          <p className="join-story">{lobby.data.storyTitle}</p>
          {stageRoom && lobby.data.storyDescription && (
            <p className="join-story-summary" data-testid="join-story-summary">{lobby.data.storyDescription}</p>
          )}
          <div className="join-room-summary">
            <span>
              <Users size={16} /> {tr("{count}/{max} لاعب", { count: presence.length, max: room.maxPlayers })}</span>
            <span>
              <RadioTower size={16} />{" "}
              {stageRoom
                ? tr("{count} مراحل", { count: lobby.data.stages.length })
                : tr("{count} فرق", { count: lobby.data.teams.length })}
            </span>
          </div>
          <form onSubmit={submit} className="join-form">
            <label>
              {tr("اسمك في الجلسة")}<input
                // On a phone the keyboard would cover the room and avatar first.
                autoFocus={!coarsePointer()}
                value={name}
                onChange={event => setName(event.target.value)}
                required
                minLength={2}
                maxLength={120}
                placeholder={tr("اكتب اسمك هنا")}
              />
            </label>
            {room.requiresPassword && (
              <label>
                <LockKeyhole size={15} /> {tr("كلمة مرور الغرفة")}<input
                  type="password"
                  value={password}
                  onChange={event => setPassword(event.target.value)}
                  required
                  placeholder={tr("كلمة المرور")}
                />
              </label>
            )}
            <fieldset className="join-form__avatar">
              <legend>{tr("اختر شخصيتك")}</legend>
              <AvatarPicker value={avatar} onChange={setAvatar} />
            </fieldset>
            <Button className="button-gold" type="submit" disabled={join.isPending}>
              {join.isPending ? <Loader2 className="animate-spin" size={17} /> : <DoorOpen size={17} />}{" "}
              {stageRoom ? tr("اختر مرحلتك") : tr("دخول اللوبي")}</Button>
          </form>
        </div>
      </div>
    );

  const connectedCount = presence.filter(item => item.connected).length;
  const readyCount = presence.filter(item => item.status === "online").length;

  return (
    <div className="join-shell eliora-night">
      <header className="join-topbar">
        <Link href="/" className="join-brand" aria-label={tr("الصفحة الرئيسية")}>
          <ElioraLogo size={32} showArabic={false} />
        </Link>
        <div className="game-topbar__meta">
          <LanguageToggle className="control-button control-button--compact" />
          <span
            className={`status-dot status-dot--${live ? "teal" : channel.status === "reconnecting" ? "gold" : "coral"}`}
            title={connectionLabel(channel.status)}
          >
            <span className="status-dot__circle" />
            {connectionLabel(channel.status)}
          </span>
          {!live && (
            <Button variant="outline" onClick={channel.reconnect}>
              {tr("إعادة الاتصال")}</Button>
          )}
          <Badge>
            {room.status === "closed"
              ? tr("الغرفة مغلقة")
              : room.status === "paused"
                ? tr("الجلسة متوقفة مؤقتًا")
                : room.status === "completed"
                  ? tr("انتهت الجلسة.")
                  : room.status === "active"
                    ? tr("الجلسة بدأت")
                    : room.status === "countdown"
                      ? tr("تبدأ الآن")
                      : tr("اللوبي مفتوح")}
          </Badge>
        </div>
      </header>

      {room.status === "closed" && (
        <div className="join-card join-card--center">
          <RoomClosedNotice variant="player" closure={room.closure ?? null} />
        </div>
      )}

      {channel.lastError && (
        <div className="join-card join-card--center" role="alert">
          <X size={16} /> {playerErrorMessage({ message: channel.lastError.message, data: { appCode: channel.lastError.code } }, { stageRoom })}
        </div>
      )}

      {channel.countdown && (
        <section className="join-lobby__hero" aria-live="polite">
          <div>
            <span className="studio-kicker">{tr("استعدوا!")}</span>
            <h1>
              <Timer size={26} /> {tr("تبدأ الرحلة خلال {n}…", { n: channel.secondsLeft })}
            </h1>
            <p>{tr("العد التنازلي يدار من الخادم؛ كل اللاعبين يرون نفس الوقت.")}</p>
          </div>
          {channel.you?.isHost && (
            <Button variant="outline" onClick={channel.cancel} className="ready-button">
              <X size={16} /> {tr("إلغاء البدء")}</Button>
          )}
        </section>
      )}

      <main className="join-lobby">
        <section className="join-lobby__hero">
          {me && (
            <div className="join-lobby__avatar">
              <PlayerAvatar seed={me.id} avatarKey={avatarKeys.get(me.id)} size={92} ring={teamSwatch(team?.color)} />
              {me.isHost && <Crown className="join-lobby__crown" size={22} aria-hidden="true" />}
              <Button
                variant="outline"
                className="join-lobby__avatar-edit"
                onClick={() => {
                  setAvatarDraft(decodeAvatar(avatarKeys.get(me.id)) ?? avatar);
                  setAvatarDialogOpen(true);
                }}
              >
                <Palette size={15} aria-hidden="true" /> {tr("تغيير الشخصية")}
              </Button>
            </div>
          )}
          <div className="join-lobby__welcome">
            <span className="studio-kicker">{tr("غرفة الانتظار")} · <span dir="ltr">{room.code}</span></span>
            <h1>
              {tr("أهلًا")} {me?.displayName}
              {me?.isHost && <Crown size={20} />}
            </h1>
            <p>
              {room.status === "active"
                ? tr("بدأت الرحلة. استعد لاكتشاف الصورة مع فريقك.")
                : stageRoom
                  ? myTeamId === null
                    ? tr("اختر المرحلة التي ستلعبها من القائمة.")
                    : lobby.data.autoStart
                      ? tr("انتظر حتى تكتمل كل المراحل أو يغلقها قائد اللعبة؛ تبدأ الرحلة تلقائيًا.")
                      : tr("انتظر حتى تكتمل المراحل ويبدأ قائد اللعبة الرحلة.")
                : live
                  ? tr("اختر الاستعداد وانتظر قائد اللعبة لبدء الرحلة.")
                  : tr("انقطع الاتصال المباشر — نعرض الحالة عبر الاستطلاع الدوري حتى يعود.")}
            </p>
            <div className="join-room-summary">
              <span>
                <Wifi size={16} /> {connectedCount} {tr("متصل")}</span>
              <span>
                <Check size={16} /> {readyCount} {tr("مستعد")}</span>
              {channel.latencyMs !== null && <span>{tr("زمن الاستجابة {ms}ms", { ms: channel.latencyMs })}</span>}
            </div>
          </div>
          <div className="join-ready-card">
            <span>{stageRoom ? tr("مرحلتك") : tr("فريقك")}</span>
            <strong style={{ color: teamSwatch(team?.color) }} data-testid="join-my-team">
              {stageRoom
                ? (stageFor(team?.assignedStageId ?? null)?.title ?? teamLabel(team?.name) ?? tr("لم تختر مرحلة بعد"))
                : (teamLabel(team?.name) ?? (roomMode === "auto" ? tr("جارٍ التوزيع") : tr("لم تختر فريقًا بعد")))}
            </strong>
            <Button
              className={me?.status === "online" ? "ready-button ready-button--on" : "button-gold"}
              onClick={toggleReady}
              disabled={ready.isPending || (room.status !== "open" && room.status !== "lobby")}
            >
              {me?.status === "online" ? (
                <>
                  <Check size={16} /> {tr("مستعد")}</>
              ) : (
                tr("أنا مستعد")
              )}
            </Button>
            {channel.you?.isHost && (
              <Button
                className="button-gold"
                onClick={channel.start}
                disabled={Boolean(channel.countdown) || readyCount === 0}
              >
                <Play size={16} /> {tr("ابدأ العد التنازلي")}</Button>
            )}
          </div>
        </section>

        <section className="join-teams">
          <div className="room-panel-heading">
            <div>
              <span className="studio-kicker">{stageRoom ? tr("اختيار المرحلة") : tr("اختيار الفرق")}</span>
              <h2>{stageRoom ? tr("المراحل") : tr("الفرق")}</h2>
            </div>
            <span className="studio-count">
              {presence.length}/{room.maxPlayers}
            </span>
          </div>
          {playerId && roomMode !== "auto" && myTeamId === null && (
            <p className="join-team-prompt" data-testid="join-team-prompt">
              {stageRoom
                ? tr("اختر المرحلة التي ستلعبها. لاعبو المرحلة الواحدة مجموعة واحدة، ولكل مرحلة عدد أقصى.")
                : tr("اختر فريقك من الفرق التالية. من لا يختار يوزَّع تلقائيًا عند البدء.")}
            </p>
          )}
          <div className={`join-team-grid${stageRoom ? " join-team-grid--stages" : ""}`}>
            {lobby.data.teams.map(item => {
              const stage = stageRoom ? stageFor(item.assignedStageId) : null;
              return (
              <div
                className={`join-team ${item.id === team?.id ? "join-team--mine" : ""}${stage ? " join-team--stage" : ""}`}
                key={item.id}
                data-testid={stage ? `join-stage-${stage.stageNumber}` : undefined}
              >
                {stage && (
                  <div className="join-stage__art" aria-hidden="true">
                    {/* Only the blurred picture before play; without one, the panel's gradient stands in. */}
                    {stage.blurredImageUrl && <img src={stage.blurredImageUrl} alt="" />}
                    <span>{tr("المرحلة {n}", { n: stage.stageNumber })}</span>
                  </div>
                )}
                <div className="room-team__title">
                  <span style={{ background: teamSwatch(item.color) }} />
                  <strong>{stage ? stage.title : teamLabel(item.name)}</strong>
                  <small>
                    {presence.filter(playerItem => playerItem.teamId === item.id).length}/{item.maxPlayers}
                  </small>
                </div>
                {stage?.description && <p className="join-stage__text">{stage.description}</p>}
                <div className="room-team__players">
                  {presence
                    .filter(playerItem => playerItem.teamId === item.id)
                    .map(playerItem => (
                      <span
                        key={playerItem.id}
                        className={playerItem.status === "online" ? "is-ready" : ""}
                        title={
                          playerItem.connected
                            ? playerItem.status === "online"
                              ? tr("متصل ومستعد")
                              : tr("متصل")
                            : tr("غير متصل")
                        }
                        style={{ opacity: playerItem.connected ? 1 : 0.55 }}
                      >
                        <PlayerAvatar seed={playerItem.id} avatarKey={avatarKeys.get(playerItem.id)} size={30} ring={teamSwatch(item.color)} />
                        {playerItem.connected ? <Wifi size={12} /> : <WifiOff size={12} />}
                        {playerItem.displayName}
                        {playerItem.isHost ? <Crown size={12} /> : null}
                        {playerItem.status === "online" ? " ✓" : ""}
                      </span>
                    ))}
                  {!presence.some(playerItem => playerItem.teamId === item.id) && (
                    <small>{tr("في انتظار اللاعبين…")}</small>
                  )}
                </div>
                {canPickTeam && item.id !== myTeamId && (() => {
                  const taken = presence.filter(playerItem => playerItem.teamId === item.id).length;
                  const full = taken >= item.maxPlayers;
                  const closed = Boolean(lobby.data?.teams.find(team => team.id === item.id)?.locked);
                  return (
                    <Button
                      type="button"
                      variant="outline"
                      className="join-team__pick"
                      data-testid={`join-team-pick-${item.id}`}
                      disabled={full || closed || chooseTeam.isPending}
                      onClick={() =>
                        playerId &&
                        chooseTeam.mutate({ playerId, guestSession: getGuestSession(), teamId: item.id })
                      }
                    >
                      {stageRoom
                        ? closed
                          ? tr("المرحلة مغلقة")
                          : full
                            ? tr("المرحلة مكتملة")
                            : myTeamId === null
                              ? tr("ادخل هذه المرحلة")
                              : tr("انتقل لهذه المرحلة")
                        : closed
                        ? tr("الفريق مغلق")
                        : full
                        ? tr("الفريق مكتمل")
                        : myTeamId === null
                          ? tr("انضم لهذا الفريق")
                          : tr("انتقل لهذا الفريق")}
                    </Button>
                  );
                })()}
              </div>
              );
            })}
          </div>
        </section>
      </main>

      <Dialog open={avatarDialogOpen} onOpenChange={setAvatarDialogOpen}>
        <DialogContent className="eliora-night avatar-dialog">
          <DialogHeader>
            <DialogTitle>{tr("تغيير الشخصية")}</DialogTitle>
            <DialogDescription>{tr("يراها كل اللاعبين في اللوبي وأثناء اللعب.")}</DialogDescription>
          </DialogHeader>
          <AvatarPicker value={avatarDraft} onChange={setAvatarDraft} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setAvatarDialogOpen(false)}>
              {tr("إلغاء")}
            </Button>
            <Button
              className="button-gold"
              disabled={saveAvatar.isPending || !playerId}
              onClick={() =>
                playerId &&
                saveAvatar.mutate({ playerId, guestSession: getGuestSession(), avatarKey: encodeAvatar(avatarDraft) })
              }
            >
              {saveAvatar.isPending ? <Loader2 className="animate-spin" size={16} /> : <Check size={16} />} {tr("حفظ الشخصية")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
