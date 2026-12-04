import "@/styles/puzzle.css";
import { boardSize, jigsawShapes, type JigsawPiece } from "@/lib/jigsaw";
import { tr } from "@/lib/uiText";
import { ImageIcon, Loader2 } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";

/**
 * The stage picture as a jigsaw.
 *
 * The board takes the uploaded image's own aspect ratio, so the whole picture
 * is shown — never cropped or stretched. The blurred layer and every revealed
 * piece are drawn in one SVG coordinate system that matches the image, so a
 * revealed piece always shows exactly the part of the picture beneath it.
 */
export function PuzzleBoard({
  imageUrl,
  blurredImageUrl,
  pieces,
  discoveredIds,
  progressPercent,
  seed,
  cue = null,
}: {
  imageUrl: string | null | undefined;
  blurredImageUrl?: string | null;
  pieces: JigsawPiece[];
  discoveredIds: Set<number>;
  progressPercent: number;
  seed: number;
  /** A teammate's move to show over the picture for a moment. */
  cue?: { id: string; text: string } | null;
}) {
  const source = imageUrl || blurredImageUrl || "";
  const [ratio, setRatio] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const clipPrefix = useId().replace(/[^a-zA-Z0-9_-]/g, "");

  useEffect(() => {
    setRatio(null);
    setFailed(false);
    if (!source) return;
    let active = true;
    const probe = new Image();
    probe.onload = () => {
      if (active && probe.naturalWidth > 0 && probe.naturalHeight > 0) setRatio(probe.naturalWidth / probe.naturalHeight);
    };
    probe.onerror = () => {
      if (active) setFailed(true);
    };
    probe.src = source;
    return () => {
      active = false;
    };
  }, [source]);

  const { width, height } = boardSize(ratio ?? 4 / 3);
  const shapes = useMemo(() => jigsawShapes(pieces, { width, height, seed }), [pieces, width, height, seed]);

  // Pieces revealed while the board is open get a short arrival animation;
  // pieces already found when the page loads appear without one.
  const discoveredKey = [...discoveredIds].sort((a, b) => a - b).join(",");
  const [known, setKnown] = useState<{ key: string; ids: Set<number> } | null>(null);
  useEffect(() => {
    const ids = new Set(discoveredKey ? discoveredKey.split(",").map(Number) : []);
    const timer = window.setTimeout(() => setKnown({ key: discoveredKey, ids }), known ? 1400 : 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `known` only picks the delay
  }, [discoveredKey]);
  const fresh = new Set<number>();
  if (known) for (const id of discoveredIds) if (!known.ids.has(id)) fresh.add(id);

  // Every piece found: the seams fade and the picture reads as one image. The
  // moment it happens on screen (the last piece is still arriving), a light
  // sweeps across it once.
  const complete = pieces.length > 0 && pieces.every(piece => discoveredIds.has(piece.id));
  const completing = complete && fresh.size > 0;

  const blurSource = blurredImageUrl || source;
  return (
    <div
      className="stage-art puzzle-board"
      style={{ "--board-ratio": String(ratio ?? 4 / 3) } as React.CSSProperties}
      data-ratio={ratio ? ratio.toFixed(3) : undefined}
      data-complete={complete ? "true" : "false"}
      data-completing={completing ? "true" : undefined}
      data-testid="puzzle-board"
    >
      <svg
        className="puzzle-board__svg"
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={tr("قطع الصورة المكتشفة")}
      >
        <defs>
          {/* The hidden picture is blurred and grey; found pieces show it in colour. */}
          <filter id={`${clipPrefix}-blur`} x="-5%" y="-5%" width="110%" height="110%">
            <feGaussianBlur stdDeviation={Math.max(8, width / 70)} />
            <feColorMatrix type="saturate" values="0" />
          </filter>
          <filter id={`${clipPrefix}-grey`}>
            <feColorMatrix type="saturate" values="0" />
          </filter>
          {shapes
            .filter(shape => discoveredIds.has(shape.id))
            .map(shape => (
              <clipPath id={`${clipPrefix}-piece-${shape.id}`} key={shape.id}>
                <path d={shape.path} />
              </clipPath>
            ))}
        </defs>
        {blurSource && ratio && (
          <image
            className="puzzle-board__blur"
            href={blurSource}
            x={0}
            y={0}
            width={width}
            height={height}
            preserveAspectRatio="none"
            filter={blurredImageUrl ? `url(#${clipPrefix}-grey)` : `url(#${clipPrefix}-blur)`}
          />
        )}
        <rect className="puzzle-board__veil" x={0} y={0} width={width} height={height} />
        {shapes.map(shape => (
          <path key={`guide-${shape.id}`} className="puzzle-board__guide" d={shape.path} />
        ))}
        {source &&
          ratio &&
          shapes
            .filter(shape => discoveredIds.has(shape.id))
            .map(shape => (
              <g key={shape.id} className={`puzzle-board__piece${fresh.has(shape.id) ? " is-new" : ""}`}>
                <image
                  href={source}
                  x={0}
                  y={0}
                  width={width}
                  height={height}
                  preserveAspectRatio="none"
                  clipPath={`url(#${clipPrefix}-piece-${shape.id})`}
                />
                <path className="puzzle-board__edge" d={shape.path} />
              </g>
            ))}
      </svg>
      {(!ratio || discoveredIds.size === 0) && (
        <div className="stage-art__veil">
          {!ratio && source && !failed ? <Loader2 className="animate-spin" size={28} /> : <ImageIcon size={30} />}
          <span>
            {failed ? tr("تعذر تحميل صورة المرحلة") : `${progressPercent}${tr("% من الصورة مكتشف")}`}
          </span>
        </div>
      )}
      {completing && <span className="puzzle-board__sweep" aria-hidden="true" />}
      {cue && (
        <span key={cue.id} className="puzzle-board__cue" role="status" data-testid="teammate-cue">
          {cue.text}
        </span>
      )}
      {ratio && discoveredIds.size > 0 && (
        <span className="puzzle-board__badge">
          {progressPercent}
          {tr("% من الصورة مكتشف")}
        </span>
      )}
      <div className="stage-art__progress">
        <span style={{ width: `${progressPercent}%` }} />
      </div>
    </div>
  );
}
