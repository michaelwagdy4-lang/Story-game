import { useId } from "react";

/**
 * ELIORA mark: a four-pointed star of light rising out of an open book-shaped
 * arc — "a journey of light & knowledge". Pure SVG so it stays crisp from a
 * 16px favicon to the landing hero and inherits no font.
 */
export function ElioraMark({ size = 40, className }: { size?: number; className?: string }) {
  const id = useId().replace(/:/g, "");
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      className={className}
      role="img"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={`${id}-bg`} x1="8" y1="4" x2="56" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#3b2a8f" />
          <stop offset="1" stopColor="#120c33" />
        </linearGradient>
        <radialGradient id={`${id}-glow`} cx="32" cy="28" r="22" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#ffe9a8" stopOpacity=".95" />
          <stop offset=".45" stopColor="#ffc24b" stopOpacity=".35" />
          <stop offset="1" stopColor="#ffc24b" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={`${id}-star`} x1="32" y1="8" x2="32" y2="46" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#fff7dc" />
          <stop offset=".55" stopColor="#ffd36b" />
          <stop offset="1" stopColor="#ff9f43" />
        </linearGradient>
        <linearGradient id={`${id}-arc`} x1="10" y1="48" x2="54" y2="48" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#7c5cff" />
          <stop offset=".5" stopColor="#4fd8ff" />
          <stop offset="1" stopColor="#7c5cff" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="18" fill={`url(#${id}-bg)`} />
      <circle cx="32" cy="28" r="22" fill={`url(#${id}-glow)`} />
      <path
        d="M32 8c1.6 9.6 4.4 13.9 13 16-8.6 2.1-11.4 6.4-13 16-1.6-9.6-4.4-13.9-13-16 8.6-2.1 11.4-6.4 13-16Z"
        fill={`url(#${id}-star)`}
      />
      <circle cx="46" cy="13" r="1.8" fill="#fff3c4" />
      <circle cx="17" cy="16" r="1.2" fill="#c9bbff" />
      <path
        d="M12 46c6.5-4.4 13.2-4.4 20 0 6.8-4.4 13.5-4.4 20 0"
        fill="none"
        stroke={`url(#${id}-arc)`}
        strokeWidth="3.2"
        strokeLinecap="round"
      />
      <path d="M32 46v6" stroke="#4fd8ff" strokeWidth="2.4" strokeLinecap="round" opacity=".8" />
    </svg>
  );
}

/** Mark + wordmark. `showArabic` adds the Arabic name under the Latin one. */
export function ElioraLogo({
  size = 40,
  compact = false,
  showArabic = true,
  className,
}: {
  size?: number;
  compact?: boolean;
  showArabic?: boolean;
  className?: string;
}) {
  return (
    <span className={`eliora-logo ${className ?? ""}`} aria-label="ELIORA — إليورا" role="img">
      <ElioraMark size={size} />
      {!compact && (
        <span className="eliora-logo__text" aria-hidden="true">
          <strong>ELIORA</strong>
          {showArabic && <small lang="ar">إليورا</small>}
        </span>
      )}
    </span>
  );
}
