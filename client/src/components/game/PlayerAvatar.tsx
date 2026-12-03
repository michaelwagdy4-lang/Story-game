import { useId } from "react";
import {
  AVATAR_BACKDROP,
  AVATAR_EXTRAS,
  AVATAR_EYES,
  AVATAR_HAIR,
  AVATAR_HEADWEAR,
  AVATAR_SKIN,
  avatarFromSeed,
  decodeAvatar,
  type AvatarLook,
} from "@shared/avatar";

/**
 * ELIORA player avatars: small original cartoon characters drawn in SVG.
 *
 * A player's chosen avatar is stored as a short key (see shared/avatar.ts).
 * Without one, the look is derived deterministically from a seed (the
 * player's id), so every screen shows the same character for that player.
 */

export type ResolvedLook = {
  skin: string;
  hair: string;
  backdrop: readonly [string, string];
  headwear: (typeof AVATAR_HEADWEAR)[number];
  eyes: (typeof AVATAR_EYES)[number];
  extra: (typeof AVATAR_EXTRAS)[number];
};

export function resolveLook(look: AvatarLook): ResolvedLook {
  return {
    skin: AVATAR_SKIN[look.skin],
    hair: AVATAR_HAIR[look.hair],
    backdrop: AVATAR_BACKDROP[look.backdrop],
    headwear: AVATAR_HEADWEAR[look.headwear],
    eyes: AVATAR_EYES[look.eyes],
    extra: AVATAR_EXTRAS[look.extra],
  };
}

/** The look to draw: the player's chosen avatar when valid, otherwise one derived from the seed. */
export function avatarLook(seed: string | number, avatarKey?: string | null): ResolvedLook {
  return resolveLook(decodeAvatar(avatarKey) ?? avatarFromSeed(seed));
}

function Headwear({ look }: { look: ResolvedLook }) {
  const hair = look.hair;
  switch (look.headwear) {
    case "puffs":
      return (
        <g fill={hair}>
          <circle cx="22" cy="24" r="10" />
          <circle cx="58" cy="24" r="10" />
          <path d="M22 38c0-14 8-20 18-20s18 6 18 20c-6-6-12-8-18-8s-12 2-18 8Z" />
        </g>
      );
    case "spiky":
      return <path fill={hair} d="M20 40 18 22l8 6 4-12 6 9 6-11 5 11 6-8 2 11 7-4-2 16c-6-7-13-9-20-9s-14 2-20 9Z" />;
    case "cap":
      return (
        <g>
          <path fill="#ff6b6b" d="M19 38c0-13 9-21 21-21s21 8 21 21Z" />
          <path fill="#ff8f8f" d="M40 17c6 0 11 2 14 6-4-1-9-2-14-2Z" />
          <path fill="#e04848" d="M38 36h30c2 0 2 4 0 4H38Z" />
          <circle cx="40" cy="18" r="2.4" fill="#ffd36b" />
        </g>
      );
    case "beanie":
      return (
        <g>
          <path fill="#2fd3c8" d="M18 38c0-14 10-22 22-22s22 8 22 22Z" />
          <rect x="16" y="33" width="48" height="8" rx="4" fill="#1ea99f" />
          <circle cx="40" cy="14" r="4.5" fill="#fff3c4" />
        </g>
      );
    case "crown":
      return (
        <g>
          <path fill={hair} d="M20 40c0-13 8-20 20-20s20 7 20 20c-5-5-12-7-20-7s-15 2-20 7Z" />
          <path fill="#ffc94d" stroke="#ff9f43" strokeWidth="1.2" d="M27 22 30 10l6 7 4-9 4 9 6-7 3 12Z" />
          <circle cx="40" cy="15" r="1.8" fill="#ff6b9a" />
        </g>
      );
    case "bob":
      return <path fill={hair} d="M17 50c-3-20 6-33 23-33s26 13 23 33c-3-2-4-8-4-13-6-4-12-6-19-6s-13 2-19 6c0 5-1 11-4 13Z" />;
    case "explorer":
      return (
        <g>
          <ellipse cx="40" cy="33" rx="29" ry="5" fill="#a8743a" />
          <path fill="#c98f4b" d="M24 33c0-11 7-17 16-17s16 6 16 17Z" />
          <rect x="24" y="27" width="32" height="5" fill="#7a4a12" />
        </g>
      );
    default:
      return <path fill={hair} d="M19 40c-1-14 8-23 21-23s22 9 21 23c-4-6-10-9-16-9-2 3-6 5-11 5-6 0-10 1-15 4Z" />;
  }
}

function Eyes({ look }: { look: ResolvedLook }) {
  const ink = "#1b1433";
  if (look.eyes === "happy")
    return (
      <g fill="none" stroke={ink} strokeWidth="2.6" strokeLinecap="round">
        <path d="M30 46q3-4 6 0" />
        <path d="M44 46q3-4 6 0" />
      </g>
    );
  if (look.eyes === "wink")
    return (
      <g>
        <ellipse cx="33" cy="46" rx="3.2" ry="4" fill={ink} />
        <circle cx="34.2" cy="44.6" r="1.1" fill="#fff" />
        <path d="M44 46h6" stroke={ink} strokeWidth="2.6" strokeLinecap="round" />
      </g>
    );
  return (
    <g>
      <ellipse cx="33" cy="46" rx="3.4" ry="4.2" fill={ink} />
      <ellipse cx="47" cy="46" rx="3.4" ry="4.2" fill={ink} />
      <circle cx="34.3" cy="44.5" r="1.2" fill="#fff" />
      <circle cx="48.3" cy="44.5" r="1.2" fill="#fff" />
    </g>
  );
}

export function PlayerAvatar({
  seed,
  avatarKey,
  size = 44,
  ring,
  label,
  className = "",
}: {
  seed: string | number;
  /** The player's chosen avatar key, when they picked one. */
  avatarKey?: string | null;
  size?: number;
  /** Ring colour, usually the player's team colour. */
  ring?: string;
  /** Accessible name; omit for decorative avatars next to a visible name. */
  label?: string;
  className?: string;
}) {
  const look = avatarLook(seed, avatarKey);
  const gradientId = `avatar-bg-${useId().replace(/:/g, "")}`;
  return (
    <span
      className={`player-avatar ${className}`}
      style={{ width: size, height: size, "--avatar-ring": ring ?? look.backdrop[1] } as React.CSSProperties}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <svg viewBox="0 0 80 80" width="100%" height="100%">
        <defs>
          <radialGradient id={gradientId} cx="50%" cy="30%" r="75%">
            <stop offset="0" stopColor={look.backdrop[1]} />
            <stop offset="1" stopColor={look.backdrop[0]} />
          </radialGradient>
        </defs>
        <circle cx="40" cy="40" r="40" fill={`url(#${gradientId})`} />
        <path d="M14 80c2-14 13-21 26-21s24 7 26 21Z" fill={look.backdrop[0]} opacity=".85" />
        <path d="M24 80c1-9 7-14 16-14s15 5 16 14Z" fill="#fff" opacity=".18" />
        <ellipse cx="18" cy="47" rx="4" ry="5" fill={look.skin} />
        <ellipse cx="62" cy="47" rx="4" ry="5" fill={look.skin} />
        <ellipse cx="40" cy="45" rx="21" ry="21" fill={look.skin} />
        <Headwear look={look} />
        <Eyes look={look} />
        {look.extra === "cheeks" && (
          <g fill="#ff7aa8" opacity=".55">
            <ellipse cx="27" cy="54" rx="4" ry="2.6" />
            <ellipse cx="53" cy="54" rx="4" ry="2.6" />
          </g>
        )}
        {look.extra === "glasses" && (
          <g fill="none" stroke="#1b1433" strokeWidth="1.8">
            <circle cx="33" cy="46" r="6.5" />
            <circle cx="47" cy="46" r="6.5" />
            <path d="M39.5 46h1" />
          </g>
        )}
        {look.extra === "star" && <path d="m55 54 1.4 3 3.2.4-2.4 2.2.7 3.2-2.9-1.6-2.9 1.6.7-3.2-2.4-2.2 3.2-.4Z" fill="#ffc94d" />}
        <path d="M33 56q7 6 14 0" fill="none" stroke="#1b1433" strokeWidth="2.4" strokeLinecap="round" />
      </svg>
    </span>
  );
}
