import { Button } from "@/components/ui/button";
import { sound, type SoundSettings } from "@/lib/sound";
import { tr } from "@/lib/uiText";
import { Layers3, Loader2, Volume2, VolumeX } from "lucide-react";
import { useEffect, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";

/** The number of card edges drawn under the top card; the real count is printed. */
const MAX_VISIBLE_LAYERS = 6;

export function visibleDeckLayers(deckCount: number): number {
  if (!Number.isFinite(deckCount) || deckCount <= 0) return 0;
  return Math.min(MAX_VISIBLE_LAYERS, Math.ceil(deckCount / 3));
}

/**
 * The team's physical deck: a 3D stack whose height follows the cards that are
 * really left (the count comes from the server), with the team's colour on the
 * back of every card. `drawToken` changes once per successful draw, which plays
 * the "card leaves the deck" animation; nothing here decides what is drawn.
 */
export function DeckStack({
  deckCount,
  teamColor,
  teamName,
  drawToken,
  canDraw,
  drawing,
  onDraw,
}: {
  deckCount: number;
  teamColor: string;
  teamName: string;
  drawToken: number;
  canDraw: boolean;
  drawing: boolean;
  onDraw: () => void;
}) {
  const layers = visibleDeckLayers(deckCount);
  const style = { "--deck-team": teamColor } as CSSProperties;
  return (
    <div className="card-deck" style={style} data-empty={deckCount <= 0 ? "true" : "false"}>
      <div className="card-deck__table" aria-hidden="true">
        <div className="card-deck__stack" style={{ "--deck-layers": layers } as CSSProperties}>
          {Array.from({ length: layers }, (_, index) => (
            <span key={index} className="card-deck__layer" style={{ "--layer": index } as CSSProperties} />
          ))}
          {deckCount > 0 && (
            <span className="card-deck__top card-back">
              <CardBackFace teamName={teamName} />
            </span>
          )}
          {drawToken > 0 && (
            <span key={drawToken} className="card-deck__flyer card-back">
              <CardBackFace teamName={teamName} />
            </span>
          )}
        </div>
      </div>
      <div className="card-deck__info">
        <strong data-testid="deck-count">{deckCount}</strong>
        <span>{tr("كارت متبقٍ في المجموعة")}</span>
        <Button className="button-gold card-deck__draw" onClick={onDraw} disabled={!canDraw || drawing}>
          {drawing ? <Loader2 className="animate-spin" size={17} /> : <Layers3 size={17} />} {tr("سحب كارت")}
        </Button>
      </div>
    </div>
  );
}

function CardBackFace({ teamName }: { teamName: string }) {
  return (
    <span className="card-back__face">
      <span className="card-back__emblem">✦</span>
      <span className="card-back__team">{teamName}</span>
    </span>
  );
}

/**
 * The card the team holds. It arrives face down and turns over; `cardKey`
 * (the claim id) restarts the turn for each new card.
 */
export function HeldCard({
  cardKey,
  teamColor,
  teamName,
  style,
  children,
}: {
  cardKey: number | string;
  teamColor: string;
  teamName: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <div className="held-card" key={cardKey} style={{ ...style, "--deck-team": teamColor } as CSSProperties}>
      <div className="held-card__inner">
        <div className="held-card__back card-back" aria-hidden="true">
          <CardBackFace teamName={teamName} />
        </div>
        <div className="held-card__front claimed-card">{children}</div>
      </div>
    </div>
  );
}

/** Cards the team already laid on the picture, as a small fanned pile. */
export function PlacedPile({ count, teamColor }: { count: number; teamColor: string }) {
  const shown = Math.min(5, Math.max(0, count));
  return (
    <div className="placed-pile" style={{ "--deck-team": teamColor } as CSSProperties}>
      <div className="placed-pile__cards" aria-hidden="true">
        {shown === 0 ? (
          <span className="placed-pile__slot" />
        ) : (
          Array.from({ length: shown }, (_, index) => (
            <span key={index} className="placed-pile__card" style={{ "--i": index } as CSSProperties} />
          ))
        )}
      </div>
      <div>
        <strong data-testid="placed-count">{count}</strong>
        <span>{tr("كارت على الصورة")}</span>
      </div>
    </div>
  );
}

function useSoundSettings(): SoundSettings {
  return useSyncExternalStore(
    listener => sound.subscribe(listener),
    () => sound.getSettings(),
    () => sound.getSettings()
  );
}

/** Sound on/off and volume, remembered on this device. */
export function SoundControl() {
  const settings = useSoundSettings();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open]);
  const label = settings.enabled ? tr("الصوت مفعّل") : tr("الصوت مكتوم");
  return (
    <div className="sound-control">
      <button
        type="button"
        className="hud-chip sound-control__toggle"
        aria-expanded={open}
        aria-label={tr("إعدادات الصوت")}
        title={label}
        onClick={() => setOpen(value => !value)}
      >
        {settings.enabled ? <Volume2 size={16} aria-hidden="true" /> : <VolumeX size={16} aria-hidden="true" />}
      </button>
      {open && (
        <div className="sound-control__panel" role="group" aria-label={tr("إعدادات الصوت")}>
          <label className="sound-control__row">
            <input
              type="checkbox"
              checked={settings.enabled}
              onChange={event => sound.update({ enabled: event.target.checked })}
            />
            <span>{tr("تشغيل أصوات اللعبة")}</span>
          </label>
          <label className="sound-control__row sound-control__row--volume">
            <span>{tr("مستوى الصوت")}</span>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={Math.round(settings.volume * 100)}
              disabled={!settings.enabled}
              onChange={event => sound.update({ volume: Number(event.target.value) / 100 })}
              aria-valuetext={`${Math.round(settings.volume * 100)}%`}
            />
          </label>
          <Button
            size="sm"
            variant="outline"
            disabled={!settings.enabled}
            onClick={() => sound.play("reveal")}
          >
            {tr("تجربة الصوت")}
          </Button>
        </div>
      )}
    </div>
  );
}
