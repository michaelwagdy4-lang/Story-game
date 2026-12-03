import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import {
  ArrowRight,
  Copy,
  DoorOpen,
  Loader2,
  Plus,
  RadioTower,
  Rocket,
  Users,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";
import { tr } from "@/lib/uiText";
import { useLanguage } from "@/contexts/LanguageContext";

const statusLabels: Record<string, string> = {
  draft: "مسودة",
  open: "مفتوحة",
  lobby: "اللوبي",
  countdown: "العد التنازلي",
  active: "جارية",
  paused: "متوقفة",
  completed: "مكتملة",
  closed: "مغلقة",
};
const teamColors: Record<string, string> = {
  gold: "#d6a64a",
  teal: "#2a9d8f",
  blue: "#53799a",
  coral: "#d95d5d",
  purple: "#8b6db1",
  green: "#5b9b6b",
  orange: "#d8894a",
  pink: "#c16c91",
  indigo: "#6670b8",
  lime: "#8aa34c",
  cyan: "#55a7b5",
  rose: "#b85d70",
};

type FormState = {
  name: string;
  description: string;
  storyId: string;
  password: string;
  teamCount: string;
  playersPerTeam: string;
  countdownSeconds: string;
};
const initialForm: FormState = {
  name: "",
  description: "",
  storyId: "",
  password: "",
  teamCount: "4",
  playersPerTeam: "4",
  countdownSeconds: "3",
};

export default function RoomStudio() {
  // Re-renders this page when the interface language changes.
  useLanguage();
  const auth = useAuth();
  const rooms = trpc.rooms.list.useQuery(undefined, {
    enabled: auth.isAuthenticated,
    refetchInterval: 5000,
  });
  const stories = trpc.content.listStories.useQuery(undefined, {
    enabled: auth.isAuthenticated,
  });
  const [form, setForm] = useState(initialForm);
  const [showForm, setShowForm] = useState(false);
  const [selectedCode, setSelectedCode] = useState<string | null>(null);
  const [countdown, setCountdown] = useState<number | null>(null);
  const lobby = trpc.rooms.getLobby.useQuery(
    { code: selectedCode ?? "" },
    { enabled: Boolean(selectedCode), refetchInterval: 2500 }
  );
  const utils = trpc.useUtils();
  const createRoom = trpc.rooms.create.useMutation({
    onSuccess: result => {
      toast.success(tr("تم إنشاء الغرفة"));
      setShowForm(false);
      setForm(initialForm);
      setSelectedCode(result.code);
      void utils.rooms.list.invalidate();
    },
    onError: error => toast.error(error.message),
  });
  const updateStatus = trpc.rooms.updateStatus.useMutation({
    onSuccess: () =>
      void Promise.all([utils.rooms.list.invalidate(), lobby.refetch()]),
    onError: error => toast.error(error.message),
  });
  const startRoom = trpc.rooms.start.useMutation({
    onSuccess: result => {
      setCountdown(result.countdownSeconds);
    },
    onError: error => toast.error(error.message),
  });
  const activateRoom = trpc.rooms.activate.useMutation({
    onSuccess: () =>
      void Promise.all([utils.rooms.list.invalidate(), lobby.refetch()]),
    onError: error => toast.error(error.message),
  });
  const selectedRoom = rooms.data?.find(room => room.code === selectedCode);
  const publishedStories = useMemo(
    () => (stories.data ?? []).filter(story => story.status === "published"),
    [stories.data]
  );
  const capacity = Number(form.teamCount) * Number(form.playersPerTeam);

  useEffect(() => {
    if (countdown === null) return;
    if (countdown <= 0) {
      if (selectedRoom) activateRoom.mutate({ roomId: selectedRoom.id });
      setCountdown(null);
      return;
    }
    const timer = window.setTimeout(
      () => setCountdown(value => (value ?? 1) - 1),
      1000
    );
    return () => window.clearTimeout(timer);
  }, [countdown, selectedRoom, activateRoom]);
  if (auth.loading || rooms.isLoading)
    return (
      <div className="loading-screen">
        <Loader2 className="animate-spin" />
        <span>{tr("نجهّز غرف اللعب…")}</span>
      </div>
    );
  if (rooms.error)
    return (
      <div className="loading-screen">
        <span>{tr("لا تملك صلاحية إدارة الغرف.")}</span>
        <Link href="/workspace">{tr("العودة لمساحة العمل")}</Link>
      </div>
    );

  const update = (key: keyof FormState, value: string) =>
    setForm(current => ({ ...current, [key]: value }));
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!form.storyId) return toast.error(tr("اختر قصة منشورة أولًا"));
    createRoom.mutate({
      name: form.name,
      description: form.description || null,
      storyId: Number(form.storyId),
      password: form.password || null,
      teamCount: Number(form.teamCount),
      playersPerTeam: Number(form.playersPerTeam),
      countdownSeconds: Number(form.countdownSeconds),
      correctPoints: 1,
      wrongPenalty: 1,
      completionBonus: 10,
    });
  };
  const joinUrl = selectedCode
    ? `${window.location.origin}/join/${selectedCode}`
    : "";
  const copyJoin = () => {
    if (joinUrl)
      void navigator.clipboard
        .writeText(joinUrl)
        .then(() => toast.success(tr("تم نسخ رابط الدخول")));
  };

  return (
    <div className="room-shell">
      <header className="room-topbar">
        <Link href="/workspace" className="room-back">
          <ArrowRight size={16} /> {tr("مساحة العمل")}</Link>
        <div>
          <span className="studio-kicker">{tr("قائد اللعبة")}</span>
          <h1>{tr("غرف اللعب واللوبي")}</h1>
        </div>
        <Button className="button-gold" onClick={() => setShowForm(true)}>
          <Plus size={16} /> {tr("غرفة جديدة")}</Button>
      </header>
      <main className="room-main">
        <section className="room-intro">
          <div>
            <span className="studio-kicker">{tr("جلسة مباشرة")}</span>
            <h2>
              {tr("حوّل القصة إلى")} <em>{tr("جلسة مشتركة.")}</em>
            </h2>
            <p>{tr("أنشئ غرفة، شارك الرمز، واجمع الفريق قبل أن تبدأ الرحلة.")}</p>
          </div>
          <div className="room-intro__stat">
            <RadioTower size={20} />
            <strong>{rooms.data?.length ?? 0}</strong>
            <span>{tr("غرفك")}</span>
          </div>
        </section>
        <div className="room-grid">
          <section className="room-list-panel">
            <div className="room-panel-heading">
              <div>
                <span className="studio-kicker">{tr("غرفك")}</span>
                <h3>{tr("الغرف")}</h3>
              </div>
              <span className="studio-count">
                {rooms.data?.length ?? 0} {tr("غرفة")}</span>
            </div>
            {rooms.data?.length ? (
              <div className="room-list">
                {rooms.data.map(room => (
                  <button
                    key={room.id}
                    className={`room-list-item ${selectedCode === room.code ? "room-list-item--active" : ""}`}
                    onClick={() => setSelectedCode(room.code)}
                  >
                    <span className="room-list-item__code">{room.code}</span>
                    <span className="room-list-item__body">
                      <strong>{room.name}</strong>
                      <small>
                        {room.storyTitle} · {room.playerCount}/{room.maxPlayers}{" "}
                        {tr("لاعب")}</small>
                    </span>
                    <Badge>{tr(statusLabels[room.status] ?? room.status)}</Badge>
                  </button>
                ))}
              </div>
            ) : (
              <div className="room-empty">
                <DoorOpen size={28} />
                <strong>{tr("لا توجد غرف بعد")}</strong>
                <span>{tr("أنشئ غرفة مرتبطة بقصة منشورة لبدء اللوبي.")}</span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setShowForm(true)}
                >
                  <Plus size={15} /> {tr("إنشاء غرفة")}</Button>
              </div>
            )}
          </section>
          <section className="room-detail-panel">
            {selectedCode && lobby.data ? (
              <>
                <div className="room-detail-head">
                  <div>
                    <span className="studio-kicker">
                      ROOM / {lobby.data.room.code}
                    </span>
                    <h3>{lobby.data.room.name}</h3>
                    <p>{lobby.data.storyTitle}</p>
                  </div>
                  <Badge>{tr(statusLabels[lobby.data.room.status])}</Badge>
                </div>
                <div className="room-share">
                  <div>
                    <span className="studio-kicker">{tr("ادعُ اللاعبين")}</span>
                    <strong>{lobby.data.room.code}</strong>
                    <small>{joinUrl}</small>
                  </div>
                  <div className="room-share__actions">
                    <Button variant="outline" size="sm" onClick={copyJoin}>
                      <Copy size={14} /> {tr("نسخ الرابط")}</Button>
                    <img
                      src={`https://api.qrserver.com/v1/create-qr-code/?size=120x120&data=${encodeURIComponent(joinUrl)}`}
                      alt={tr("QR Code للدخول")}
                    />
                  </div>
                </div>
                <div className="room-detail-stats">
                  <div>
                    <Users size={16} />
                    <strong>{lobby.data.players.length}</strong>
                    <span>{tr("لاعب")}</span>
                  </div>
                  <div>
                    <RadioTower size={16} />
                    <strong>{lobby.data.teams.length}</strong>
                    <span>{tr("فرق")}</span>
                  </div>
                  <div>
                    <Rocket size={16} />
                    <strong>{lobby.data.room.maxPlayers}</strong>
                    <span>{tr("السعة")}</span>
                  </div>
                </div>
                <div className="room-teams">
                  {lobby.data.teams.map(team => (
                    <div className="room-team" key={team.id}>
                      <div className="room-team__title">
                        <span
                          style={{
                            background: teamColors[team.color] ?? "#d6a64a",
                          }}
                        />
                        <strong>{team.name}</strong>
                        <small>
                          {
                            lobby.data?.players.filter(
                              player => player.teamId === team.id
                            ).length
                          }
                          /{team.maxPlayers}
                        </small>
                      </div>
                      <div className="room-team__players">
                        {lobby.data.players
                          .filter(player => player.teamId === team.id)
                          .map(player => (
                            <span
                              key={player.id}
                              className={
                                player.status === "online" ? "is-ready" : ""
                              }
                            >
                              {player.displayName}
                              {player.status === "online" ? " ✓" : ""}
                            </span>
                          ))}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="room-actions">
                  {lobby.data.room.status === "open" ||
                  lobby.data.room.status === "lobby" ? (
                    <Button
                      className="button-gold"
                      disabled={
                        startRoom.isPending || !lobby.data.players.length
                      }
                      onClick={() =>
                        startRoom.mutate({ roomId: lobby.data.room.id })
                      }
                    >
                      <Rocket size={16} /> {tr("بدء الجلسة")}</Button>
                  ) : null}
                  {lobby.data.room.status === "open" ||
                  lobby.data.room.status === "lobby" ? (
                    <Button
                      variant="outline"
                      onClick={() =>
                        updateStatus.mutate({
                          roomId: lobby.data.room.id,
                          status: "closed",
                        })
                      }
                    >
                      {tr("إغلاق الغرفة")}</Button>
                  ) : null}
                </div>
                {countdown !== null && (
                  <div className="room-countdown">
                    <span>{tr("تبدأ الرحلة خلال")}</span>
                    <strong>{countdown}</strong>
                  </div>
                )}
              </>
            ) : (
              <div className="room-empty room-empty--large">
                <RadioTower size={38} />
                <strong>{tr("اختر غرفة من القائمة")}</strong>
                <span>{tr("ستظهر هنا دعوة QR والفرق واللاعبون وحالة الاستعداد.")}</span>
              </div>
            )}
          </section>
        </div>
      </main>
      {showForm && (
        <div className="room-modal-backdrop">
          <form className="room-modal" onSubmit={submit}>
            <button
              type="button"
              className="room-modal__close"
              onClick={() => setShowForm(false)}
            >
              <X size={18} />
            </button>
            <span className="studio-kicker">{tr("إعداد الغرفة")}</span>
            <h3>{tr("إنشاء غرفة لعب")}</h3>
            <p>{tr("اختر قصة منشورة وحدد مساحة الفرق.")}</p>
            <label>
              {tr("اسم الغرفة")}<input
                value={form.name}
                onChange={event => update("name", event.target.value)}
                required
                placeholder={tr("ورشة سفراء الإنجيل")}
              />
            </label>
            <label>
              {tr("القصة")}<select
                value={form.storyId}
                onChange={event => update("storyId", event.target.value)}
                required
              >
                <option value="">{tr("اختر قصة منشورة")}</option>
                {publishedStories.map(story => (
                  <option key={story.id} value={story.id}>
                    {story.title}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {tr("كلمة مرور اختيارية")}<input
                type="password"
                value={form.password}
                onChange={event => update("password", event.target.value)}
                placeholder={tr("اتركها فارغة للدخول المفتوح")}
              />
            </label>
            <div className="room-form-grid">
              <label>
                {tr("عدد الفرق")}<input
                  type="number"
                  min="2"
                  max="12"
                  value={form.teamCount}
                  onChange={event => update("teamCount", event.target.value)}
                />
              </label>
              <label>
                {tr("لاعبون لكل فريق")}<input
                  type="number"
                  min="1"
                  max="20"
                  value={form.playersPerTeam}
                  onChange={event =>
                    update("playersPerTeam", event.target.value)
                  }
                />
              </label>
            </div>
            <div className="room-capacity">
              {tr("السعة الإجمالية:")}<strong>{capacity} {tr("لاعب")}</strong>
            </div>
            <label>
              {tr("وصف مختصر")}<textarea
                value={form.description}
                onChange={event => update("description", event.target.value)}
                placeholder={tr("هدف هذه الجلسة…")}
              />
            </label>
            <Button
              className="button-gold"
              type="submit"
              disabled={createRoom.isPending}
            >
              {createRoom.isPending ? (
                <Loader2 className="animate-spin" size={16} />
              ) : (
                <Plus size={16} />
              )}{" "}
              {tr("إنشاء الغرفة")}</Button>
          </form>
        </div>
      )}
    </div>
  );
}
