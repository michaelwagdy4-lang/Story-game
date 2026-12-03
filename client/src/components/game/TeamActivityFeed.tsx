import { tr } from "@/lib/uiText";
import { Check, Flag, Hand, Undo2, X } from "lucide-react";
import { useEffect, useRef } from "react";

export type TeamActivityItem = {
  id: string;
  kind: "draw" | "correct" | "wrong" | "returned" | "stage";
  at: string;
  playerId: number | null;
  playerName: string | null;
  cardTitle: string | null;
  points: number | null;
  stageNumber: number | null;
};

const ICONS = { draw: Hand, correct: Check, wrong: X, returned: Undo2, stage: Flag } as const;

function describe(item: TeamActivityItem, who: string, self: boolean) {
  const card = item.cardTitle ?? "";
  switch (item.kind) {
    case "draw":
      return self ? tr("سحبتَ كارتًا") : tr("{who} سحب كارتًا", { who });
    case "correct":
      return self ? tr("وضعتَ «{card}» في مكانه", { card }) : tr("{who} وضع «{card}» في مكانه", { who, card });
    case "wrong":
      return self ? tr("جرّبتَ «{card}» ولم يكن صحيحًا", { card }) : tr("{who} جرّب «{card}» ولم يكن صحيحًا", { who, card });
    case "returned":
      return self ? tr("أعدتَ «{card}» إلى المجموعة", { card }) : tr("{who} أعاد «{card}» إلى المجموعة", { who, card });
    case "stage":
      return tr("أكمل فريقكم الفصل {n}!", { n: item.stageNumber ?? "" });
  }
}

function clock(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** What the player's own team did, newest first, as the server recorded it. */
export function TeamActivityFeed({ items, playerId }: { items: TeamActivityItem[]; playerId: number }) {
  // Only events that arrive after the feed first rendered are animated.
  const known = useRef<Set<string> | null>(null);
  const fresh = known.current ? new Set(items.filter(item => !known.current!.has(item.id)).map(item => item.id)) : new Set<string>();
  useEffect(() => {
    known.current = new Set(items.map(item => item.id));
  }, [items]);

  return (
    <section className="team-activity" aria-label={tr("نشاط الفريق")} data-testid="team-activity">
      <h3 className="team-activity__title">{tr("نشاط الفريق")}</h3>
      {items.length === 0 ? (
        <p className="team-activity__empty">{tr("لم يحدث شيء بعد. اسحبوا أول كارت!")}</p>
      ) : (
        <ol className="team-activity__list" aria-live="polite">
          {items.map(item => {
            const Icon = ICONS[item.kind];
            const self = item.playerId === playerId;
            const who = item.playerName ?? tr("أحد اللاعبين");
            return (
              <li key={item.id} className={`team-activity__item is-${item.kind}${self ? " is-self" : ""}${fresh.has(item.id) ? " is-new" : ""}`} data-kind={item.kind}>
                <span className="team-activity__icon" aria-hidden="true"><Icon size={14} /></span>
                <span className="team-activity__text">{describe(item, who, self)}</span>
                {item.points !== null && item.points !== 0 && (
                  <span className="team-activity__points">{item.points > 0 ? `+${item.points}` : item.points}</span>
                )}
                <time className="team-activity__time" dateTime={item.at}>{clock(item.at)}</time>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
