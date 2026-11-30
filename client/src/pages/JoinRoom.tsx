import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { trpc } from "@/lib/trpc";
import {
  ArrowRight,
  Check,
  DoorOpen,
  Loader2,
  LockKeyhole,
  RadioTower,
  Users,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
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
  const player = useMemo(
    () => lobby.data?.players.find(item => item.id === playerId),
    [lobby.data, playerId]
  );
  const team = lobby.data?.teams.find(
    item => item.id === (player?.teamId ?? selectedTeam)
  );
  useEffect(() => {
    if (playerId && lobby.data?.room.status === "active") {
      navigate(`/play/${code}/${playerId}`);
    }
  }, [code, lobby.data?.room.status, navigate, playerId]);
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    join.mutate({
      code,
      displayName: name,
      password: password || undefined,
      guestSession: getGuestSession(),
    });
  };
  const toggleReady = () => {
    if (!playerId) return;
    ready.mutate({
      playerId,
      guestSession: getGuestSession(),
      ready: player?.status !== "online",
    });
  };
  if (lobby.isLoading)
    return (
      <div className="loading-screen">
        <Loader2 className="animate-spin" />
        <span>نبحث عن الغرفة…</span>
      </div>
    );
  if (lobby.error || !lobby.data)
    return (
      <div className="join-shell">
        <div className="join-card join-card--center">
          <DoorOpen size={38} />
          <h1>الغرفة غير موجودة</h1>
          <p>تحقق من رمز الدعوة أو اطلب رابطًا جديدًا من قائد اللعبة.</p>
          <Link href="/workspace" className="join-back">
            <ArrowRight size={15} /> العودة
          </Link>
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
              <Users size={16} /> {lobby.data.players.length}/{room.maxPlayers}{" "}
              لاعب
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
            <Button
              className="button-gold"
              type="submit"
              disabled={join.isPending}
            >
              {join.isPending ? (
                <Loader2 className="animate-spin" size={17} />
              ) : (
                <DoorOpen size={17} />
              )}{" "}
              دخول اللوبي
            </Button>
          </form>
        </div>
      </div>
    );
  return (
    <div className="join-shell">
      <header className="join-topbar">
        <Link href="/" className="join-brand">
          <RadioTower size={18} /> StoryQuest
        </Link>
        <Badge>
          {room.status === "active"
            ? "الجلسة بدأت"
            : room.status === "countdown"
              ? "تبدأ الآن"
              : "اللوبي مفتوح"}
        </Badge>
      </header>
      <main className="join-lobby">
        <section className="join-lobby__hero">
          <div>
            <span className="studio-kicker">WAITING LOBBY / {room.code}</span>
            <h1>أهلًا {player?.displayName}</h1>
            <p>
              {room.status === "active"
                ? "بدأت الرحلة. استعد لاكتشاف الصورة مع فريقك."
                : "اختر الاستعداد وانتظر قائد اللعبة لبدء الرحلة."}
            </p>
          </div>
          <div className="join-ready-card">
            <span>فريقك</span>
            <strong style={{ color: colors[team?.color ?? "gold"] }}>
              {team?.name ?? "جارٍ التوزيع"}
            </strong>
            <Button
              className={
                player?.status === "online"
                  ? "ready-button ready-button--on"
                  : "button-gold"
              }
              onClick={toggleReady}
              disabled={
                ready.isPending ||
                (room.status !== "open" && room.status !== "lobby")
              }
            >
              {player?.status === "online" ? (
                <>
                  <Check size={16} /> مستعد
                </>
              ) : (
                "أنا مستعد"
              )}
            </Button>
          </div>
        </section>
        <section className="join-teams">
          <div className="room-panel-heading">
            <div>
              <span className="studio-kicker">TEAM LOBBY</span>
              <h2>الفرق</h2>
            </div>
            <span className="studio-count">
              {lobby.data.players.length}/{room.maxPlayers}
            </span>
          </div>
          <div className="join-team-grid">
            {lobby.data.teams.map(item => (
              <div
                className={`join-team ${item.id === team?.id ? "join-team--mine" : ""}`}
                key={item.id}
              >
                <div className="room-team__title">
                  <span
                    style={{ background: colors[item.color] ?? "#d6a64a" }}
                  />
                  <strong>{item.name}</strong>
                  <small>
                    {
                      lobby.data?.players.filter(
                        playerItem => playerItem.teamId === item.id
                      ).length
                    }
                    /{item.maxPlayers}
                  </small>
                </div>
                <div className="room-team__players">
                  {lobby.data.players
                    .filter(playerItem => playerItem.teamId === item.id)
                    .map(playerItem => (
                      <span
                        key={playerItem.id}
                        className={
                          playerItem.status === "online" ? "is-ready" : ""
                        }
                      >
                        {playerItem.displayName}
                        {playerItem.status === "online" ? " ✓" : ""}
                      </span>
                    ))}
                  {!lobby.data.players.some(
                    playerItem => playerItem.teamId === item.id
                  ) && <small>في انتظار اللاعبين…</small>}
                </div>
              </div>
            ))}
          </div>
        </section>
      </main>
    </div>
  );
}
