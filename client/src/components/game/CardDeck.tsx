import { Button } from "@/components/ui/button";
import { categoryIcon, categoryLabel, type CardCategory } from "@/lib/categories";
import { sound, type SoundSettings } from "@/lib/sound";
import { teamLabel, tr } from "@/lib/uiText";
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
  const enabled = canDraw && !drawing && deckCount > 0;
  return (
    <div
      className="card-deck"
      style={style}
      data-empty={deckCount <= 0 ? "true" : "false"}
      data-drawing={drawing ? "true" : "false"}
      data-ready={enabled ? "true" : "false"}
      data-testid="card-deck"
    >
      {/* The deck itself is a second, larger tap target for the same action;
          the labelled button below is the one assistive tech announces. */}
      <button
        type="button"
        className="card-deck__table"
        onClick={onDraw}
        disabled={!enabled}
        tabIndex={-1}
        aria-hidden="true"
      >
        <span className="card-deck__stack" style={{ "--deck-layers": layers } as CSSProperties}>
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
        </span>
      </button>
      <div className="card-deck__info">
        <span className="card-deck__count">
          <strong data-testid="deck-count">{deckCount}</strong>
          <span>{tr("كارت متبقٍ في المجموعة")}</span>
        </span>
        <Button className="button-gold card-deck__draw" onClick={onDraw} disabled={!enabled}>
          {drawing ? <Loader2 className="animate-spin" size={18} /> : <Layers3 size={18} />} {tr("سحب كارت")}
        </Button>
      </div>
    </div>
  );
}

function CardBackFace({ teamName }: { teamName: string }) {
  return (
    <span className="card-back__face">
      <span className="card-back__emblem">✦</span>
      <span className="card-back__team">{teamLabel(teamName)}</span>
    </span>
  );
}

/** How long a freshly drawn card takes to land face down and turn over. */
export const DEAL_DURATION_MS = 1100;
/** The moment, within the deal, when the card turns face up. */
export const FLIP_AT_MS = 520;

/**
 * The card the player holds.
 *
 * A freshly drawn card (`dealing`) lands face down from the deck, rests for a
 * beat, then turns over; its actions stay disabled until it is face up, so a
 * tap can never land on a card that is still turning (taps used to be lost
 * mid-flip). A card that was already held when the page opened appears face
 * up at once. `cardKey` (the claim id) restarts the deal for each new card.
 */
export function HeldCard({
  cardKey,
  teamColor,
  teamName,
  style,
  dealing = false,
  onFaceUp,
  onReady,
  children,
}: {
  cardKey: number | string;
  teamColor: string;
  teamName: string;
  style?: CSSProperties;
  dealing?: boolean;
  onFaceUp?: () => void;
  onReady?: () => void;
  children: ReactNode;
}) {
  return (
    <HeldCardBody key={cardKey} {...{ teamColor, teamName, style, dealing, onFaceUp, onReady }}>
      {children}
    </HeldCardBody>
  );
}

function HeldCardBody({
  teamColor,
  teamName,
  style,
  dealing,
  onFaceUp,
  onReady,
  children,
}: {
  teamColor: string;
  teamName: string;
  style?: CSSProperties;
  dealing: boolean;
  onFaceUp?: () => void;
  onReady?: () => void;
  children: ReactNode;
}) {
  const [ready, setReady] = useState(!dealing);
  const reduced = usePrefersReducedMotion();
  useEffect(() => {
    if (!dealing || reduced) {
      setReady(true);
      onReady?.();
      return;
    }
    const flip = window.setTimeout(() => onFaceUp?.(), FLIP_AT_MS);
    // The timer, not `animationend`, decides: it also fires when the
    // animation never runs (a hidden tab, an old WebView).
    const done = window.setTimeout(() => {
      setReady(true);
      onReady?.();
    }, DEAL_DURATION_MS);
    return () => {
      window.clearTimeout(flip);
      window.clearTimeout(done);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per dealt card
  }, []);
  return (
    <div
      className={`held-card${dealing && !reduced ? " is-dealing" : ""}`}
      data-ready={ready ? "true" : "false"}
      data-testid="held-card"
      style={{ ...style, "--deck-team": teamColor, "--deal-ms": `${DEAL_DURATION_MS}ms` } as CSSProperties}
      aria-busy={!ready}
    >
      <div className="held-card__inner">
        <div className="held-card__back card-back" aria-hidden="true">
          <CardBackFace teamName={teamName} />
        </div>
        <div className="held-card__front claimed-card" inert={!ready ? true : undefined}>
          {children}
        </div>
      </div>
    </div>
  );
}

/**
 * The face of a card as the player reads it, shared by the game and the Admin
 * Studio preview so the editor sees exactly what a player will.
 */
export function PlayerCardFace({
  title,
  body,
  reference,
  category,
  children,
}: {
  title: string;
  body: string;
  reference?: string | null;
  category?: CardCategory | null;
  children?: ReactNode;
}) {
  const Icon = category ? categoryIcon(category) : null;
  return (
    <>
      <span className="studio-kicker">{tr("كارتك")}</span>
      {category && Icon && (
        <span className="card-category-badge">
          <Icon size={13} aria-hidden="true" />
          {categoryLabel(category)}
        </span>
      )}
      <h2>{title}</h2>
      {body && body !== title && <p>{body}</p>}
      {reference && <small>{reference}</small>}
      {children}
    </>
  );
}

function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    listener => {
      if (typeof window === "undefined" || !window.matchMedia) return () => {};
      const query = window.matchMedia("(prefers-reduced-motion: reduce)");
      query.addEventListener?.("change", listener);
      return () => query.removeEventListener?.("change", listener);
    },
    () => (typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)").matches : false),
    () => false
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
