import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { RoomReportDialog } from "@/components/rooms/RoomReportDialog";
import { RoomClosedNotice } from "@/components/rooms/RoomClosedNotice";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import {
  ArrowRight,
  Copy,
  DoorOpen,
  FileSpreadsheet,
  Flag,
  Loader2,
  Pause,
  Play,
  Plus,
  RadioTower,
  Rocket,
  UserMinus,
  Users,
  X,
  Shuffle,
  Lock,
  LockOpen,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";
import { listSeparator, teamLabel, tr } from "@/lib/uiText";
import { playerErrorMessage } from "@/lib/playerErrors";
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
const statusToasts: Record<string, string> = {
  paused: "تم إيقاف الجلسة مؤقتًا",
  active: "استُؤنفت الجلسة",
  completed: "انتهت الجلسة",
  closed: "أُغلقت الغرفة",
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
  teamAssignmentMode: TeamMode;
  allowTeamSwitch: boolean;
  playMode: PlayMode;
};
type PlayMode = "teams" | "stages";
const PLAY_MODES: { value: PlayMode; title: string; hint: string }[] = [
  { value: "teams", title: "فرق تمر على كل المراحل", hint: "كل فريق يمر على كل المراحل بالترتيب." },
  { value: "stages", title: "مجموعة لكل مرحلة", hint: "يختار كل لاعب مرحلة؛ لاعبو المرحلة الواحدة مجموعة واحدة." },
];
type TeamMode = "auto" | "choose" | "mixed";
const TEAM_MODES: { value: TeamMode; title: string; hint: string }[] = [
  { value: "auto", title: "توزيع تلقائي", hint: "اللعبة توزّع اللاعبين بالتساوي، وأنت تنقل من تشاء." },
  { value: "choose", title: "اللاعب يختار", hint: "يختار كل لاعب فريقه في اللوبي حتى يمتلئ." },
  { value: "mixed", title: "مختلط", hint: "توزيع تلقائي، ويستطيع اللاعب الانتقال لفريق فيه مكان." },
];
const initialForm: FormState = {
  name: "",
  description: "",
  storyId: "",
  password: "",
  teamCount: "4",
  playersPerTeam: "4",
  countdownSeconds: "3",
  teamAssignmentMode: "auto",
  allowTeamSwitch: true,
  playMode: "teams",
};

// Mirrors the server: players can be removed until the room is finished.
function canRemovePlayers(status: string) {
  return status !== "completed" && status !== "closed";
}
function hasSession(status: string) {
  return status === "active" || status === "paused" || status === "completed" || status === "closed";
}

export default function RoomStudio() {
  // Re-renders this page when the interface language changes.
  useLanguage();
  const auth = useAuth();
  const rooms = trpc.rooms.list.useQuery(undefined, {
    enabled: auth.isAuthenticated,
    refetchInterval: 5000,
  });
  // The host's own list of published stories: content.listStories is for
  // content admins only, so a game host saw an empty story picker.
  const stories = trpc.rooms.stories.useQuery(undefined, {
    enabled: auth.isAuthenticated,
  });
  const [form, setForm] = useState(initialForm);
  // "?new=1" (the dashboard's "create your first room") opens the form at once.
  const [showForm, setShowForm] = useState(
    () => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("new") === "1"
  );
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has("new")) {
      window.history.replaceState(window.history.state, "", window.location.pathname);
    }
  }, []);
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
    onError: error => toast.error(playerErrorMessage(error)),
  });
  const [confirm, setConfirm] = useState<
    | { kind: "end" }
    | { kind: "remove"; playerId: number; name: string }
    | { kind: "start"; notReady: number; players: number; emptyTeams: string[] }
    | null
  >(null);
  const [reportOpen, setReportOpen] = useState(false);
  const updateStatus = trpc.rooms.updateStatus.useMutation({
    onSuccess: result => {
      if (result.changed) toast.success(tr(statusToasts[result.status] ?? "تم تحديث حالة الغرفة"));
      setConfirm(null);
      void Promise.all([utils.rooms.list.invalidate(), lobby.refetch()]);
    },
    onError: error => {
      setConfirm(null);
      toast.error(playerErrorMessage(error));
    },
  });
  const reopenRoom = trpc.rooms.reopen.useMutation({
    onSuccess: result => {
      if (result.changed) toast.success(tr("أُعيد فتح الغرفة واستُعيدت حالتها السابقة"));
      void Promise.all([utils.rooms.list.invalidate(), lobby.refetch()]);
    },
    onError: error => toast.error(playerErrorMessage(error)),
  });
  const removePlayer = trpc.rooms.removePlayer.useMutation({
    onSuccess: () => {
      toast.success(tr("تم إخراج اللاعب من الغرفة"));
      setConfirm(null);
      void Promise.all([utils.rooms.list.invalidate(), lobby.refetch()]);
    },
    onError: error => {
      setConfirm(null);
      toast.error(playerErrorMessage(error));
    },
  });
  const movePlayer = trpc.rooms.movePlayer.useMutation({
    onSuccess: result => {
      if (result.changed) toast.success(tr("تم نقل اللاعب"));
      void lobby.refetch();
    },
    onError: error => toast.error(playerErrorMessage(error)),
  });
  const startRoom = trpc.rooms.start.useMutation({
    onSuccess: result => {
      if (result.needsConfirmation) {
        // Not everyone is ready or a team is still empty: the host decides.
        setConfirm({
          kind: "start",
          notReady: result.notReady,
          players: result.players,
          emptyTeams: result.emptyTeams.map(team => teamLabel(team.name)),
        });
        return;
      }
      setConfirm(null);
      setCountdown(result.countdownSeconds);
    },
    onError: error => {
      setConfirm(null);
      toast.error(playerErrorMessage(error));
    },
  });
  const lockTeam = trpc.rooms.setTeamLocked.useMutation({
    onSuccess: result => {
      toast.success(result.locked ? tr("أُغلق الفريق: لا دخول ولا خروج") : tr("أُعيد فتح الفريق"));
      void lobby.refetch();
    },
    onError: error => toast.error(playerErrorMessage(error)),
  });
  const activateRoom = trpc.rooms.activate.useMutation({
    onSuccess: () =>
      void Promise.all([utils.rooms.list.invalidate(), lobby.refetch()]),
    onError: error => {
      toast.error(playerErrorMessage(error));
      // e.g. the countdown was cancelled: show the room as it really is.
      void Promise.all([utils.rooms.list.invalidate(), lobby.refetch()]);
    },
  });
  const selectedRoom = rooms.data?.find(room => room.code === selectedCode);
  const teamsEditable = lobby.data ? ["open", "lobby"].includes(lobby.data.room.status) : false;
  const publishedStories = useMemo(
    () => (stories.data ?? []).filter(story => story.status === "published"),
    [stories.data]
  );
  const stageRoom = form.playMode === "stages";
  const selectedStory = publishedStories.find(story => String(story.id) === form.storyId);
  const stageCount = selectedStory?.stageCount ?? 0;
  const capacity = (stageRoom ? stageCount : Number(form.teamCount)) * Number(form.playersPerTeam);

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

  const update = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm(current => ({ ...current, [key]: value }));
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!form.storyId) return toast.error(tr("اختر قصة منشورة أولًا"));
    // The same rules the server enforces, said in words instead of "unexpected error".
    if (form.name.trim().length < 2) return toast.error(tr("اسم الغرفة يجب أن يكون حرفين على الأقل."));
    const password = form.password.trim();
    if (password && password.length < 4) {
      return toast.error(tr("كلمة مرور الغرفة يجب أن تكون 4 أحرف على الأقل، أو اتركها فارغة."));
    }
    createRoom.mutate({
      name: form.name,
      description: form.description || null,
      storyId: Number(form.storyId),
      password: form.password.trim() || null,
      teamCount: Number(form.teamCount),
      playersPerTeam: Number(form.playersPerTeam),
      countdownSeconds: Number(form.countdownSeconds),
      correctPoints: 1,
      wrongPenalty: 1,
      completionBonus: 10,
      teamAssignmentMode: stageRoom ? "choose" : form.teamAssignmentMode,
      allowTeamSwitch: stageRoom || form.teamAssignmentMode === "choose" ? form.allowTeamSwitch : true,
      playMode: form.playMode,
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
                  <Badge data-testid="room-status-badge" data-status={lobby.data.room.status}>{tr(statusLabels[lobby.data.room.status])}</Badge>
                </div>
                {lobby.data.room.status === "closed" && (
                  <RoomClosedNotice
                    variant="admin"
                    closure={lobby.data.room.closure ?? null}
                    reopening={reopenRoom.isPending}
                    onReopen={() => reopenRoom.mutate({ roomId: lobby.data!.room.id })}
                  />
                )}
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
                <div className="room-team-mode" data-testid="room-team-mode">
                  <Shuffle size={14} />
                  {lobby.data.room.playMode === "stages"
                    ? tr("مجموعة لكل مرحلة")
                    : tr(TEAM_MODES.find(mode => mode.value === lobby.data.room.teamAssignmentMode)?.title ?? "توزيع تلقائي")}
                  {lobby.data.room.teamAssignmentMode === "choose" && !lobby.data.room.allowTeamSwitch
                    ? ` · ${tr("الاختيار نهائي")}`
                    : ""}
                  {lobby.data.room.playMode === "stages"
                    ? ` · ${lobby.data.autoStart ? tr("تبدأ تلقائيًا عند اكتمال المجموعات أو إغلاقها") : tr("تبدأ بإذنك")}`
                    : ""}
                </div>
                {lobby.data.players.some(player => player.teamId === null) && (
                  <div className="room-team room-team--unassigned" data-testid="room-unassigned">
                    <div className="room-team__title">
                      <strong>{tr("لم يختاروا فريقًا بعد")}</strong>
                      <small>{tr("يوزَّعون تلقائيًا عند البدء")}</small>
                    </div>
                    <div className="room-team__players">
                      {lobby.data.players
                        .filter(player => player.teamId === null)
                        .map(player => (
                          <span key={player.id}>
                            {player.displayName}
                            {teamsEditable && (
                              <TeamMoveSelect
                                playerName={player.displayName}
                                currentTeamId={null}
                                teams={lobby.data.teams.filter(team => !team.locked)}
                                disabled={movePlayer.isPending}
                                onMove={teamId =>
                                  movePlayer.mutate({ roomId: lobby.data.room.id, playerId: player.id, teamId })
                                }
                              />
                            )}
                          </span>
                        ))}
                    </div>
                  </div>
                )}
                <div className="room-teams">
                  {lobby.data.teams.map(team => (
                    <div className="room-team" key={team.id} data-locked={team.locked ? "true" : "false"}>
                      <div className="room-team__title">
                        <span
                          style={{
                            background: teamColors[team.color] ?? "#d6a64a",
                          }}
                        />
                        <strong>{teamLabel(team.name)}</strong>
                        <small>
                          {
                            lobby.data?.players.filter(
                              player => player.teamId === team.id
                            ).length
                          }
                          /{team.maxPlayers}
                        </small>
                        {teamsEditable && (
                          <button
                            type="button"
                            className="room-team-lock"
                            aria-pressed={team.locked}
                            disabled={lockTeam.isPending}
                            title={team.locked ? tr("فتح الفريق") : tr("إغلاق الفريق: لا دخول ولا خروج")}
                            onClick={() =>
                              lockTeam.mutate({ roomId: lobby.data.room.id, teamId: team.id, locked: !team.locked })
                            }
                          >
                            {team.locked ? <Lock size={14} /> : <LockOpen size={14} />}
                            <span>{team.locked ? tr("مغلق") : tr("إغلاق")}</span>
                          </button>
                        )}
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
                              {teamsEditable && !team.locked && lobby.data.teams.some(other => other.id !== team.id && !other.locked) && (
                                <TeamMoveSelect
                                  playerName={player.displayName}
                                  currentTeamId={team.id}
                                  teams={lobby.data.teams.filter(other => !other.locked)}
                                  disabled={movePlayer.isPending}
                                  onMove={teamId =>
                                    movePlayer.mutate({ roomId: lobby.data.room.id, playerId: player.id, teamId })
                                  }
                                />
                              )}
                              {!player.isHost &&
                                canRemovePlayers(lobby.data.room.status) && (
                                  <button
                                    type="button"
                                    className="room-player-remove"
                                    aria-label={tr("إخراج {name}", {
                                      name: player.displayName,
                                    })}
                                    title={tr("إخراج اللاعب")}
                                    onClick={() =>
                                      setConfirm({
                                        kind: "remove",
                                        playerId: player.id,
                                        name: player.displayName,
                                      })
                                    }
                                  >
                                    <UserMinus size={13} />
                                  </button>
                                )}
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
                  {lobby.data.room.status === "active" && (
                    <Button
                      variant="outline"
                      disabled={updateStatus.isPending}
                      onClick={() =>
                        updateStatus.mutate({
                          roomId: lobby.data.room.id,
                          status: "paused",
                        })
                      }
                    >
                      <Pause size={16} /> {tr("إيقاف مؤقت")}</Button>
                  )}
                  {lobby.data.room.status === "paused" && (
                    <Button
                      className="button-gold"
                      disabled={updateStatus.isPending}
                      onClick={() =>
                        updateStatus.mutate({
                          roomId: lobby.data.room.id,
                          status: "active",
                        })
                      }
                    >
                      <Play size={16} /> {tr("استئناف")}</Button>
                  )}
                  {(lobby.data.room.status === "active" ||
                    lobby.data.room.status === "paused") && (
                    <Button
                      variant="outline"
                      className="room-action--danger"
                      disabled={updateStatus.isPending}
                      onClick={() => setConfirm({ kind: "end" })}
                    >
                      <Flag size={16} /> {tr("إنهاء الجلسة")}</Button>
                  )}
                  {lobby.data.room.status === "completed" && (
                    <Button
                      variant="outline"
                      disabled={updateStatus.isPending}
                      onClick={() =>
                        updateStatus.mutate({
                          roomId: lobby.data.room.id,
                          status: "closed",
                        })
                      }
                    >
                      {tr("إغلاق الغرفة")}</Button>
                  )}
                  {hasSession(lobby.data.room.status) && (
                    <Button
                      variant="outline"
                      onClick={() => setReportOpen(true)}
                    >
                      <FileSpreadsheet size={16} /> {tr("تقرير النتائج")}</Button>
                  )}
                </div>
                <RoomReportDialog
                  roomId={lobby.data.room.id}
                  open={reportOpen}
                  onOpenChange={setReportOpen}
                />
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
      <AlertDialog
        open={Boolean(confirm)}
        onOpenChange={open =>
          !open &&
          !updateStatus.isPending &&
          !removePlayer.isPending &&
          !startRoom.isPending &&
          setConfirm(null)
        }
      >
        <AlertDialogContent className="eliora-night">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm?.kind === "remove"
                ? tr("إخراج اللاعب")
                : confirm?.kind === "start"
                  ? tr("بدء الجلسة قبل اكتمال الغرفة؟")
                  : tr("إنهاء الجلسة")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.kind === "remove"
                ? tr("سيخرج {name} من الغرفة ولن يستطيع العودة إليها، وتعود أي بطاقة يحملها إلى فريقه. يُسجَّل الإجراء في السجل.", {
                    name: confirm.name,
                  })
                : confirm?.kind === "start"
                  ? null
                  : tr("ستنتهي الجلسة لجميع اللاعبين وتُثبَّت النتائج الحالية. لا يمكن استئنافها بعد ذلك.")}
            </AlertDialogDescription>
            {confirm?.kind === "start" && (
              <ul className="start-warnings" data-testid="start-warnings">
                {confirm.notReady > 0 && (
                  <li>{tr("{count} من {total} لاعبين لم يضغطوا «جاهز» بعد.", { count: confirm.notReady, total: confirm.players })}</li>
                )}
                {confirm.emptyTeams.length > 0 && (
                  <li>{tr("فرق بلا لاعبين ولن تشارك: {names}", { names: confirm.emptyTeams.join(listSeparator()) })}</li>
                )}
                <li>{tr("يمكنك الانتظار، أو البدء الآن باللاعبين الموجودين.")}</li>
              </ul>
            )}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              disabled={updateStatus.isPending || removePlayer.isPending || startRoom.isPending}
            >
              {confirm?.kind === "start" ? tr("انتظار") : tr("إلغاء")}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={updateStatus.isPending || removePlayer.isPending || startRoom.isPending}
              onClick={event => {
                event.preventDefault();
                const roomId = lobby.data?.room.id;
                if (!confirm || !roomId) return;
                if (confirm.kind === "remove")
                  removePlayer.mutate({ roomId, playerId: confirm.playerId });
                else if (confirm.kind === "start") startRoom.mutate({ roomId, force: true });
                else updateStatus.mutate({ roomId, status: "completed" });
              }}
            >
              {(updateStatus.isPending || removePlayer.isPending || startRoom.isPending) && (
                <Loader2 className="animate-spin" size={15} />
              )}{" "}
              {confirm?.kind === "remove" ? tr("إخراج") : confirm?.kind === "start" ? tr("ابدأ الآن") : tr("إنهاء الجلسة")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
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
                minLength={2}
                maxLength={180}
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
                minLength={4}
                maxLength={120}
                autoComplete="new-password"
                placeholder={tr("اتركها فارغة للدخول المفتوح")}
              />
            </label>
            <fieldset className="team-mode-picker" data-testid="play-mode">
              <legend>{tr("شكل اللعب")}</legend>
              <div className="team-mode-picker__options" role="radiogroup">
                {PLAY_MODES.map(mode => (
                  <label
                    key={mode.value}
                    className={`team-mode-option${form.playMode === mode.value ? " is-selected" : ""}`}
                  >
                    <input
                      type="radio"
                      name="playMode"
                      value={mode.value}
                      checked={form.playMode === mode.value}
                      onChange={() => update("playMode", mode.value)}
                    />
                    <strong>{tr(mode.title)}</strong>
                    <small>{tr(mode.hint)}</small>
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="room-form-grid">
              {stageRoom ? (
                <div className="room-stage-count" data-testid="stage-group-count">
                  {tr("عدد المجموعات")}
                  <strong>{selectedStory ? tr("{n} مرحلة", { n: stageCount }) : tr("اختر القصة")}</strong>
                </div>
              ) : (
              <label>
                {tr("عدد الفرق")}<input
                  type="number"
                  min="2"
                  max="12"
                  value={form.teamCount}
                  onChange={event => update("teamCount", event.target.value)}
                />
              </label>
              )}
              <label>
                {stageRoom ? tr("لاعبون لكل مرحلة") : tr("لاعبون لكل فريق")}<input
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
            {stageRoom ? (
              <label className="team-mode-picker__switch">
                <input
                  type="checkbox"
                  checked={form.allowTeamSwitch}
                  onChange={event => update("allowTeamSwitch", event.target.checked)}
                />
                {tr("السماح للاعب بتغيير مرحلته قبل البدء")}
              </label>
            ) : (
            <fieldset className="team-mode-picker">
              <legend>{tr("طريقة توزيع الفرق")}</legend>
              <div className="team-mode-picker__options" role="radiogroup">
                {TEAM_MODES.map(mode => (
                  <label
                    key={mode.value}
                    className={`team-mode-option${form.teamAssignmentMode === mode.value ? " is-selected" : ""}`}
                  >
                    <input
                      type="radio"
                      name="teamAssignmentMode"
                      value={mode.value}
                      checked={form.teamAssignmentMode === mode.value}
                      onChange={() => update("teamAssignmentMode", mode.value)}
                    />
                    <strong>{tr(mode.title)}</strong>
                    <small>{tr(mode.hint)}</small>
                  </label>
                ))}
              </div>
              {form.teamAssignmentMode === "choose" && (
                <label className="team-mode-picker__switch">
                  <input
                    type="checkbox"
                    checked={form.allowTeamSwitch}
                    onChange={event => update("allowTeamSwitch", event.target.checked)}
                  />
                  {tr("السماح للاعب بتغيير فريقه بعد الاختيار")}
                </label>
              )}
            </fieldset>
            )}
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

/** The host's override: move a player to another team that has a free seat. */
function TeamMoveSelect({
  playerName,
  currentTeamId,
  teams,
  disabled,
  onMove,
}: {
  playerName: string;
  currentTeamId: number | null;
  teams: { id: number; name: string }[];
  disabled: boolean;
  onMove: (teamId: number) => void;
}) {
  return (
    <select
      className="room-player-move"
      aria-label={tr("نقل {name} إلى فريق آخر", { name: playerName })}
      value=""
      disabled={disabled}
      onChange={event => {
        const teamId = Number(event.target.value);
        if (teamId) onMove(teamId);
      }}
    >
      <option value="">{currentTeamId === null ? tr("ضع في فريق…") : tr("نقل إلى…")}</option>
      {teams
        .filter(team => team.id !== currentTeamId)
        .map(team => (
          <option key={team.id} value={team.id}>
            {teamLabel(team.name)}
          </option>
        ))}
    </select>
  );
}
