import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { sound } from "@/lib/sound";
import { tr } from "@/lib/uiText";
import { BookOpen, Compass, Lightbulb, ScrollText, Sparkles, Target } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

export type StoryDiscovery = {
  stageId: number;
  stageNumber: number;
  title: string;
  text: string | null;
  learningObjective: string | null;
};

type StoryInfo = { title: string; missionBrief: string | null; finalObjective: string | null };
type StageInfo = { id: number; stageNumber: number; title: string; chapterIntro: string | null; objective: string | null };

export type StoryMoment =
  | { kind: "mission"; key: string }
  | { kind: "discovery"; key: string; discovery: StoryDiscovery }
  | { kind: "chapter"; key: string; stage: StageInfo };

/**
 * Picks the next story moment the player has not seen: the mission briefing
 * first, then any chapter the team just completed, then the introduction of
 * the chapter the team is in. Everything shown comes from the server; this
 * only decides the order and remembers what was already shown.
 */
export function nextStoryMoment(input: {
  story: StoryInfo;
  currentStage: StageInfo | null;
  discoveries: StoryDiscovery[];
  seen: ReadonlySet<string>;
}): StoryMoment | null {
  if (input.story.missionBrief && !input.seen.has("mission")) return { kind: "mission", key: "mission" };
  for (const discovery of input.discoveries) {
    const key = `discovery:${discovery.stageId}`;
    if (!input.seen.has(key)) return { kind: "discovery", key, discovery };
  }
  const stage = input.currentStage;
  if (stage?.chapterIntro) {
    const key = `chapter:${stage.id}`;
    if (!input.seen.has(key)) return { kind: "chapter", key, stage };
  }
  return null;
}

function storageKey(scope: string) {
  return `eliora-story-seen:${scope}`;
}

function readSeen(scope: string): Set<string> {
  try {
    const raw = window.localStorage.getItem(storageKey(scope));
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return new Set(Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : []);
  } catch {
    return new Set();
  }
}

/** Shows each story moment once per player and room, in story order. */
export function StoryMoments({
  scope,
  story,
  currentStage,
  discoveries,
}: {
  /** Room code and player id: a new game shows the story again. */
  scope: string;
  story: StoryInfo;
  currentStage: StageInfo | null;
  discoveries: StoryDiscovery[];
}) {
  const [seen, setSeen] = useState<Set<string>>(() => readSeen(scope));
  useEffect(() => setSeen(readSeen(scope)), [scope]);

  // A discovery that arrives on first load of a finished chapter (a refresh,
  // a second device) was already celebrated elsewhere only if it is stored.
  const moment = useMemo(
    () => nextStoryMoment({ story, currentStage, discoveries, seen }),
    [story, currentStage, discoveries, seen]
  );

  useEffect(() => {
    if (moment?.kind === "discovery") sound.play("reveal");
  }, [moment?.key, moment?.kind]);

  const dismiss = useCallback(() => {
    if (!moment) return;
    setSeen(previous => {
      const next = new Set(previous);
      next.add(moment.key);
      try {
        window.localStorage.setItem(storageKey(scope), JSON.stringify([...next]));
      } catch {
        // Blocked storage: the moment is remembered for this visit only.
      }
      return next;
    });
  }, [moment, scope]);

  if (!moment) return null;
  return (
    <Dialog open onOpenChange={open => !open && dismiss()}>
      <DialogContent
        className={`eliora-night story-moment story-moment--${moment.kind}`}
        data-testid={`story-moment-${moment.kind}`}
      >
        {moment.kind === "mission" && (
          <>
            <span className="story-moment__icon" aria-hidden="true"><Compass size={30} /></span>
            <span className="studio-kicker">{tr("مهمتكم في هذه الرحلة")}</span>
            <DialogTitle>{story.title}</DialogTitle>
            <DialogDescription className="story-moment__body">{story.missionBrief}</DialogDescription>
            {story.finalObjective && (
              <p className="story-moment__goal"><Target size={17} aria-hidden="true" /> <span><strong>{tr("الهدف النهائي:")}</strong> {story.finalObjective}</span></p>
            )}
            <Button className="button-gold" onClick={dismiss}>{tr("لنبدأ المهمة")}</Button>
          </>
        )}
        {moment.kind === "chapter" && (
          <>
            <span className="story-moment__icon" aria-hidden="true"><BookOpen size={30} /></span>
            <span className="studio-kicker">{tr("الفصل {n}", { n: moment.stage.stageNumber })}</span>
            <DialogTitle>{moment.stage.title}</DialogTitle>
            <DialogDescription className="story-moment__body">{moment.stage.chapterIntro}</DialogDescription>
            {moment.stage.objective && (
              <p className="story-moment__goal"><Target size={17} aria-hidden="true" /> <span><strong>{tr("مهمة الفصل:")}</strong> {moment.stage.objective}</span></p>
            )}
            <Button className="button-gold" onClick={dismiss}>{tr("ابدأ الفصل")}</Button>
          </>
        )}
        {moment.kind === "discovery" && (
          <>
            <span className="story-moment__icon story-moment__icon--gold" aria-hidden="true"><Sparkles size={30} /></span>
            <span className="studio-kicker">{tr("اكتشاف · الفصل {n}", { n: moment.discovery.stageNumber })}</span>
            <DialogTitle>{moment.discovery.title}</DialogTitle>
            <DialogDescription className="story-moment__body">
              {moment.discovery.text ?? tr("اكتملت الصورة! أنهى فريقكم هذا الفصل.")}
            </DialogDescription>
            {moment.discovery.learningObjective && (
              <p className="story-moment__lesson"><Lightbulb size={17} aria-hidden="true" /> <span><strong>{tr("ماذا تعلّمنا:")}</strong> {moment.discovery.learningObjective}</span></p>
            )}
            <Button className="button-gold" onClick={dismiss}>{tr("تابِع الرحلة")}</Button>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** The story's ending and everything the team uncovered, for the results screen. */
export function StoryEnding({
  ending,
  discoveries,
  finalObjective,
}: {
  ending: { conclusion: string | null; learningSummary: string | null } | null;
  discoveries: StoryDiscovery[];
  finalObjective: string | null;
}) {
  if (!ending?.conclusion && !ending?.learningSummary && discoveries.length === 0) return null;
  return (
    <section className="story-ending" data-testid="story-ending" aria-label={tr("خاتمة القصة")}>
      {ending?.conclusion && (
        <div className="story-ending__conclusion">
          <span className="studio-kicker"><ScrollText size={14} aria-hidden="true" /> {tr("خاتمة القصة")}</span>
          {finalObjective && <h2>{finalObjective}</h2>}
          <p>{ending.conclusion}</p>
        </div>
      )}
      {discoveries.length > 0 && (
        <div className="story-ending__discoveries">
          <span className="studio-kicker"><Sparkles size={14} aria-hidden="true" /> {tr("ما اكتشفه فريقكم")}</span>
          <ol>
            {discoveries.map(discovery => (
              <li key={discovery.stageId}>
                <strong>{discovery.title}</strong>
                {discovery.text && <p>{discovery.text}</p>}
              </li>
            ))}
          </ol>
        </div>
      )}
      {ending?.learningSummary && (
        <div className="story-ending__lesson">
          <span className="studio-kicker"><Lightbulb size={14} aria-hidden="true" /> {tr("ملخص التعلّم")}</span>
          <p>{ending.learningSummary}</p>
        </div>
      )}
    </section>
  );
}
