/**
 * ELIORA mark: the program emblem — the golden cross with the dove over the
 * open book, on the brand blue. Rendered from brand/eliora-logo.html by
 * scripts/render-app-icons.mjs, the same art as the app and browser icons.
 */
export function ElioraMark({ size = 40, className }: { size?: number; className?: string }) {
  return (
    <img
      src={size * 2 <= 192 ? "/icons/eliora-192.png" : "/icons/eliora-512.png"}
      width={size}
      height={size}
      className={`eliora-mark ${className ?? ""}`}
      style={{ borderRadius: Math.round(size * 0.28) }}
      alt=""
      aria-hidden="true"
      draggable={false}
      decoding="async"
    />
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
