import { sound } from "@/lib/sound";
import { tr } from "@/lib/uiText";
import { Award, BookCheck, Crown, Flame, Gem, Handshake, Lock, Sun } from "lucide-react";
import { useEffect, useRef } from "react";
import { toast } from "sonner";

export type AchievementItem = {
  id: string;
  scope: "player" | "team";
  earned: boolean;
  earnedAt: string | null;
};

const META: Record<string, { icon: typeof Award; title: string; text: string }> = {
  "first-light": { icon: Sun, title: "أول نور", text: "ضع أول كارت صحيح على الصورة." },
  "steady-hand": { icon: Flame, title: "يد ثابتة", text: "ثلاثة كروت صحيحة متتالية دون خطأ." },
  explorer: { icon: Gem, title: "مستكشف", text: "ضع خمسة كروت صحيحة." },
  "whole-team": { icon: Handshake, title: "روح الفريق", text: "كل لاعب في الفريق وضع كارتًا صحيحًا." },
  "flawless-chapter": { icon: Award, title: "فصل بلا أخطاء", text: "أكمل الفريق فصلًا دون أي كارت خاطئ." },
  "first-to-finish": { icon: Crown, title: "السبّاقون", text: "أول فريق يكمل فصلًا." },
  "journey-complete": { icon: BookCheck, title: "نهاية الرحلة", text: "أكمل الفريق كل فصول القصة." },
};

function meta(id: string) {
  return META[id] ?? { icon: Award, title: id, text: "" };
}

function storageKey(scope: string) {
  return `eliora-achievements-seen:${scope}`;
}

/**
 * Celebrates each achievement once, when the server first reports it. The
 * achievements already earned when the page opens (a refresh, a second
 * device) are remembered without a celebration.
 */
export function AchievementToasts({ scope, items }: { scope: string; items: AchievementItem[] }) {
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    const earned = items.filter(item => item.earned).map(item => item.id);
    if (!seen.current) {
      let stored: string[] | null = null;
      try {
        const raw = window.localStorage.getItem(storageKey(scope));
        stored = raw ? (JSON.parse(raw) as string[]) : null;
      } catch {
        stored = null;
      }
      seen.current = new Set(stored ?? earned);
    }
    const fresh = earned.filter(id => !seen.current!.has(id));
    for (const id of fresh) {
      const { icon: Icon, title, text } = meta(id);
      seen.current.add(id);
      toast(tr("إنجاز جديد: {title}", { title: tr(title) }), {
        description: tr(text),
        icon: <Icon size={18} aria-hidden="true" />,
        className: "achievement-toast",
      });
    }
    if (fresh.length > 0) sound.play("reveal");
    try {
      window.localStorage.setItem(storageKey(scope), JSON.stringify([...seen.current]));
    } catch {
      // Blocked storage: the celebration may repeat after a reload.
    }
  }, [items, scope]);
  return null;
}

/** Every achievement, earned or still locked, for the results screen. */
export function AchievementGallery({ items }: { items: AchievementItem[] }) {
  if (items.length === 0) return null;
  const count = items.filter(item => item.earned).length;
  return (
    <section className="achievement-gallery" data-testid="achievements" aria-label={tr("الإنجازات")}>
      <header>
        <span className="studio-kicker">{tr("الإنجازات")}</span>
        <strong>{tr("{n} من {total}", { n: count, total: items.length })}</strong>
      </header>
      <ul>
        {items.map(item => {
          const { icon: Icon, title, text } = meta(item.id);
          return (
            <li key={item.id} className={item.earned ? "is-earned" : "is-locked"} data-achievement={item.id} data-earned={item.earned}>
              <span className="achievement-gallery__badge" aria-hidden="true">{item.earned ? <Icon size={24} /> : <Lock size={20} />}</span>
              <span className="achievement-gallery__text">
                <strong>{tr(title)}</strong>
                <small>{tr(text)}</small>
                <em>{item.scope === "team" ? tr("إنجاز الفريق") : tr("إنجاز شخصي")}</em>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
