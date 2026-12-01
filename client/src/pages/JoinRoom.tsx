import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useRoomChannel } from "@/lib/roomChannel";
import { trpc } from "@/lib/trpc";
import {
  ArrowRight,
  Check,
  Crown,
  DoorOpen,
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

const guestKey = "storyquest-guest-session";
const getGuestSession = () => {
  const existing = window.localStorage.getItem(guestKey);
  if (existing) return existing;
  const value = `${crypto.randomUUID()}-${Date.now()}`;
  window.localStorage.setItem(guestKey, value);
  return value;
};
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

const connectionLabel = (status: string) =>
  status === "connected"
    ? "متصل مباشر"
    : status === "reconnecting"
      ? "جارٍ إعادة الاتصال"
      : status === "connecting"
        ? "جارٍ الاتصال"
        : status === "replaced"
          ? "فُتحت الجلسة في جهاز آخر"
          : "غير متصل";

export default function JoinRoom() {
  const [, params] = useRoute("/join/:code");
  const [, navigate] = useLocation();
  const code = (params?.code ?? "").toUpperCase();
  const lobby = trpc.rooms.getLobby.useQuery(
    { code },
    { enabled: Boolean(code), refetchInterval: 2500 }
  );
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [playerId, setPlayerId] = useState<number | null>(null);
  const [selectedTeam, setSelectedTeam] = useState<number | undefined>();
  const navigatedRef = useRef(false);

  const join = trpc.rooms.join.useMutation({
    onSuccess: result => {
      setPlayerId(result.playerId);
      setSelectedTeam(result.teamId ?? undefined);
      toast.success("انضممت إلى اللوبي");
    },
    onError: error => toast.error(error.message),
  });
  const ready = trpc.rooms.ready.useMutation({
    onSuccess: () => void lobby.refetch(),
    onError: error => toast.error(error.message),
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
  const team = lobby.data?.teams.find(
    item => item.id === (me?.teamId ?? selectedTeam)
  );

  // The authoritative transition: the Durable Object broadcasts `room:active`
  // after its alarm fires. Navigate exactly once.
  useEffect(() => {
    const active = channel.roomStatus === "active" || lobby.data?.room.status === "active";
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
    join.mutate({
      code,
      displayName: name,
      password: password || undefined,
      guestSession: getGuestSession(),
    });
  };

  if (lobby.isLoading)
    return (
      <div className="loading-screen">
        <Loader2 className="animate-spin" />
        <span>نبحث عن الغرفة…</span>
      </div>
    );
  if (!lobby.data)
    return (
      <div className="join-shell">
        <div className="join-card join-card--center">
          {lobby.error?.data?.code === "NOT_FOUND" ? <DoorOpen size={38} /> : <WifiOff size={38} />}
          <h1>{lobby.error?.data?.code === "NOT_FOUND" ? "الغرفة غير موجودة" : "تعذّر الاتصال بالغرفة"}</h1>
          <p>
            {lobby.error?.data?.code === "NOT_FOUND"
              ? "تحقق من رمز الدعوة أو اطلب رابطًا جديدًا من قائد اللعبة."
              : "قد يكون الاتصال انقطع مؤقتًا. جرّب تحديث بيانات الغرفة قبل الرجوع."}
          </p>
          {lobby.error?.data?.code !== "NOT_FOUND" && (
            <Button variant="outline" onClick={() => void lobby.refetch()} disabled={lobby.isFetching}>
              {lobby.isFetching ? <Loader2 className="animate-spin" size={16} /> : <Wifi size={16} />}
              إعادة المحاولة
            </Button>
          )}
          <Link href="/workspace" className="join-back"><ArrowRight size={15} /> العودة</Link>
        </div>
      </div>
    );

  const room = lobby.data.room;
  if (!playerId)
    return (
      <div className="join-shell">
        <div className="join-card">
          <Link href="/" className="join-brand">
            <RadioTower size={18} /> StoryQuest
          </Link>
          <span className="studio-kicker">JOIN WORKSHOP / {room.code}</span>
          <h1>{room.name}</h1>
          <p className="join-story">{lobby.data.storyTitle}</p>
          <div className="join-room-summary">
            <span>
              <Users size={16} /> {presence.length}/{room.maxPlayers} لاعب
            </span>
            <span>
              <RadioTower size={16} /> {lobby.data.teams.length} فرق
            </span>
          </div>
          <form onSubmit={submit} className="join-form">
            <label>
              اسمك في الجلسة
              <input
                autoFocus
                value={name}
                onChange={event => setName(event.target.value)}
                required
                minLength={2}
                maxLength={120}
                placeholder="اكتب اسمك هنا"
              />
            </label>
            {room.requiresPassword && (
              <label>
                <LockKeyhole size={15} /> كلمة مرور الغرفة
                <input
                  type="password"
                  value={password}
                  onChange={event => setPassword(event.target.value)}
                  required
                  placeholder="كلمة المرور"
                />
              </label>
            )}
            <Button className="button-gold" type="submit" disabled={join.isPending}>
              {join.isPending ? <Loader2 className="animate-spin" size={17} /> : <DoorOpen size={17} />} دخول اللوبي
            </Button>
          </form>
        </div>
      </div>
    );

  const connectedCount = presence.filter(item => item.connected).length;
  const readyCount = presence.filter(item => item.status === "online").length;

  return (
    <div className="join-shell">
      <header className="join-topbar">
        <Link href="/" className="join-brand">
          <RadioTower size={18} /> StoryQuest
        </Link>
        <div className="game-topbar__meta">
          <span
            className={`status-dot status-dot--${live ? "teal" : channel.status === "reconnecting" ? "gold" : "coral"}`}
            title={connectionLabel(channel.status)}
          >
            <span className="status-dot__circle" />
            {connectionLabel(channel.status)}
          </span>
          {!live && (
            <Button variant="outline" onClick={channel.reconnect}>
              إعادة الاتصال
            </Button>
          )}
          <Badge>
            {room.status === "active"
              ? "الجلسة بدأت"
              : room.status === "countdown"
                ? "تبدأ الآن"
                : "اللوبي مفتوح"}
          </Badge>
        </div>
      </header>

      {channel.lastError && (
        <div className="join-card join-card--center" role="alert">
          <X size={16} /> {channel.lastError.message}
        </div>
      )}

      {channel.countdown && (
        <section className="join-lobby__hero" aria-live="polite">
          <div>
            <span className="studio-kicker">STARTING / {code}</span>
            <h1>
              <Timer size={26} /> تبدأ الرحلة خلال {channel.secondsLeft}…
            </h1>
            <p>العد التنازلي يدار من الخادم؛ كل اللاعبين يرون نفس الوقت.</p>
          </div>
          {channel.you?.isHost && (
            <Button variant="outline" onClick={channel.cancel} className="ready-button">
              <X size={16} /> إلغاء البدء
            </Button>
          )}
        </section>
      )}

      <main className="join-lobby">
        <section className="join-lobby__hero">
          <div>
            <span className="studio-kicker">WAITING LOBBY / {room.code}</span>
            <h1>
              أهلًا {me?.displayName}
              {me?.isHost && <Crown size={20} />}
            </h1>
            <p>
              {room.status === "active"
                ? "بدأت الرحلة. استعد لاكتشاف الصورة مع فريقك."
                : live
                  ? "اختر الاستعداد وانتظر قائد اللعبة لبدء الرحلة."
                  : "انقطع الاتصال المباشر — نعرض الحالة عبر الاستطلاع الدوري حتى يعود."}
            </p>
            <div className="join-room-summary">
              <span>
                <Wifi size={16} /> {connectedCount} متصل
              </span>
              <span>
                <Check size={16} /> {readyCount} مستعد
              </span>
              {channel.latencyMs !== null && <span>زمن الاستجابة {channel.latencyMs}ms</span>}
            </div>
          </div>
          <div className="join-ready-card">
            <span>فريقك</span>
            <strong style={{ color: colors[team?.color ?? "gold"] }}>{team?.name ?? "جارٍ التوزيع"}</strong>
            <Button
              className={me?.status === "online" ? "ready-button ready-button--on" : "button-gold"}
              onClick={toggleReady}
              disabled={ready.isPending || (room.status !== "open" && room.status !== "lobby")}
            >
              {me?.status === "online" ? (
                <>
                  <Check size={16} /> مستعد
                </>
              ) : (
                "أنا مستعد"
              )}
            </Button>
            {channel.you?.isHost && (
              <Button
                className="button-gold"
                onClick={channel.start}
                disabled={Boolean(channel.countdown) || readyCount === 0}
              >
                <Play size={16} /> ابدأ العد التنازلي
              </Button>
            )}
          </div>
        </section>

        <section className="join-teams">
          <div className="room-panel-heading">
            <div>
              <span className="studio-kicker">TEAM LOBBY</span>
              <h2>الفرق</h2>
            </div>
            <span className="studio-count">
              {presence.length}/{room.maxPlayers}
            </span>
          </div>
          <div className="join-team-grid">
            {lobby.data.teams.map(item => (
              <div
                className={`join-team ${item.id === team?.id ? "join-team--mine" : ""}`}
                key={item.id}
              >
                <div className="room-team__title">
                  <span style={{ background: colors[item.color] ?? "#d6a64a" }} />
                  <strong>{item.name}</strong>
                  <small>
                    {presence.filter(playerItem => playerItem.teamId === item.id).length}/{item.maxPlayers}
                  </small>
                </div>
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
                              ? "متصل ومستعد"
                              : "متصل"
                            : "غير متصل"
                        }
                        style={{ opacity: playerItem.connected ? 1 : 0.55 }}
                      >
                        {playerItem.connected ? <Wifi size={12} /> : <WifiOff size={12} />}
                        {playerItem.displayName}
                        {playerItem.isHost ? <Crown size={12} /> : null}
                        {playerItem.status === "online" ? " ✓" : ""}
                      </span>
                    ))}
                  {!presence.some(playerItem => playerItem.teamId === item.id) && (
                    <small>في انتظار اللاعبين…</small>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      </main>
    </div>
  );
}
