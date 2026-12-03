import { Check, Shuffle } from "lucide-react";
import { useState } from "react";
import { AVATAR_TRAIT_SIZES, avatarFromSeed, encodeAvatar, type AvatarLook } from "@shared/avatar";
import { tr } from "@/lib/uiText";
import { PlayerAvatar } from "./PlayerAvatar";

type Trait = keyof AvatarLook;

const TRAITS: Array<{ trait: Trait; label: string }> = [
  { trait: "headwear", label: "الشعر والقبعة" },
  { trait: "hair", label: "لون الشعر" },
  { trait: "skin", label: "لون البشرة" },
  { trait: "eyes", label: "العيون" },
  { trait: "extra", label: "إضافات" },
  { trait: "backdrop", label: "الخلفية" },
];

const STORAGE_KEY = "eliora-avatar";

/** The avatar this device used last, or a fresh random one. */
export function initialAvatar(): AvatarLook {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored) {
      const look = JSON.parse(stored) as AvatarLook;
      if (Object.keys(AVATAR_TRAIT_SIZES).every(trait => Number.isInteger(look[trait as Trait]) && look[trait as Trait] >= 0 && look[trait as Trait] < AVATAR_TRAIT_SIZES[trait as Trait])) {
        return look;
      }
    }
  } catch {
    // Storage can be unavailable (private mode); a random avatar is fine.
  }
  return avatarFromSeed(Math.random().toString(36));
}

export function rememberAvatar(look: AvatarLook) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(look));
  } catch {
    // Not remembering the choice is harmless.
  }
}

/**
 * Character editor: a large preview, one tab per trait, and a grid of the
 * options for that trait drawn on the current character.
 */
export function AvatarPicker({ value, onChange }: { value: AvatarLook; onChange: (look: AvatarLook) => void }) {
  const [active, setActive] = useState<Trait>("headwear");
  const activeLabel = TRAITS.find(item => item.trait === active)?.label ?? "";
  return (
    <div className="avatar-picker">
      <div className="avatar-picker__stage">
        <PlayerAvatar seed="picker" avatarKey={encodeAvatar(value)} size={112} label={tr("شخصيتك")} />
        <button
          type="button"
          className="avatar-picker__shuffle"
          onClick={() => onChange(avatarFromSeed(Math.random().toString(36)))}
        >
          <Shuffle size={16} aria-hidden="true" /> {tr("عشوائي")}
        </button>
      </div>
      <div className="avatar-picker__tabs" role="tablist" aria-label={tr("أجزاء الشخصية")}>
        {TRAITS.map(item => (
          <button
            key={item.trait}
            type="button"
            role="tab"
            aria-selected={active === item.trait}
            className={active === item.trait ? "is-active" : ""}
            onClick={() => setActive(item.trait)}
          >
            {tr(item.label)}
          </button>
        ))}
      </div>
      <div className="avatar-picker__grid" role="radiogroup" aria-label={tr(activeLabel)}>
        {Array.from({ length: AVATAR_TRAIT_SIZES[active] }, (_, option) => {
          const look = { ...value, [active]: option };
          const selected = value[active] === option;
          return (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={tr("{trait} — خيار {n}", { trait: tr(activeLabel), n: option + 1 })}
              className={`avatar-picker__option ${selected ? "is-selected" : ""}`}
              onClick={() => onChange(look)}
            >
              <PlayerAvatar seed="picker" avatarKey={encodeAvatar(look)} size={54} />
              {selected && (
                <span className="avatar-picker__check" aria-hidden="true">
                  <Check size={12} />
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
