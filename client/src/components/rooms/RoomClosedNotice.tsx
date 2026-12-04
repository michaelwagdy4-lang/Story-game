import { Loader2, LockKeyhole, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ReactNode } from "react";
import { tr } from "@/lib/uiText";

export type RoomClosure = {
  reason: "all_players_left" | "inactivity" | "manual" | null;
  closedAt: string | null;
  reopenable: boolean;
} | null;

/** Why the room closed, in the words a player or an admin needs. */
export function closureReasonText(closure: RoomClosure) {
  switch (closure?.reason) {
    case "all_players_left":
      return tr("أُغلقت الغرفة تلقائيًا لأن كل اللاعبين خرجوا منها.");
    case "inactivity":
      return tr("أُغلقت الغرفة تلقائيًا بعد ١٥ دقيقة بدون أي نشاط من اللاعبين.");
    case "manual":
      return tr("أغلق قائد اللعبة هذه الغرفة.");
    default:
      return tr("هذه الغرفة مغلقة.");
  }
}

function closedAtText(closedAt: string | null) {
  if (!closedAt) return null;
  const date = new Date(closedAt);
  if (Number.isNaN(date.getTime())) return null;
  return tr("وقت الإغلاق: {time}", {
    time: date.toLocaleString(undefined, { hour: "2-digit", minute: "2-digit", day: "numeric", month: "short" }),
  });
}

/**
 * Shown wherever a closed room appears. Players get the reason and the promise
 * that nothing is lost; only the admin variant offers "reopen", and the server
 * checks that permission again (rooms.reopen) whatever this component shows.
 */
export function RoomClosedNotice(props: {
  closure: RoomClosure;
  variant: "player" | "admin";
  onReopen?: () => void;
  reopening?: boolean;
  children?: ReactNode;
}) {
  const { closure, variant, onReopen, reopening } = props;
  const when = closedAtText(closure?.closedAt ?? null);
  return (
    <section className="room-closed-notice" role="status" data-testid="room-closed-notice" data-reason={closure?.reason ?? ""}>
      <span className="room-closed-notice__icon" aria-hidden="true">
        <LockKeyhole size={22} />
      </span>
      <div className="room-closed-notice__body">
        <strong>{tr("الغرفة مغلقة")}</strong>
        <p>{closureReasonText(closure)}</p>
        <p>{tr("كل شيء محفوظ: اللاعبون والفرق والنقاط والكروت وقطع الصورة والمرحلة الحالية.")}</p>
        {when && <small>{when}</small>}
        {variant === "player" ? (
          <p className="room-closed-notice__hint">{tr("قائد اللعبة وحده يستطيع إعادة فتحها، وستكمل اللعبة من حيث توقفت.")}</p>
        ) : closure?.reopenable ? (
          <Button className="button-gold" onClick={onReopen} disabled={reopening || !onReopen} data-testid="room-reopen">
            {reopening ? <Loader2 className="animate-spin" size={16} /> : <RotateCcw size={16} />} {tr("إعادة فتح الغرفة")}
          </Button>
        ) : (
          <p className="room-closed-notice__hint">{tr("أُغلقت هذه الغرفة قبل تسجيل حالة الإغلاق، لذلك لا يمكن إعادة فتحها.")}</p>
        )}
        {props.children}
      </div>
    </section>
  );
}
