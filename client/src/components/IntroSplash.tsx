import { INTRO_SESSION_KEY, shouldPlayIntro } from "@/lib/intro";
import { tr } from "@/lib/uiText";
import { Capacitor } from "@capacitor/core";
import { useEffect, useRef, useState } from "react";

function initialVisibility(): boolean {
  if (typeof window === "undefined") return false;
  let played = false;
  try {
    played = window.sessionStorage.getItem(INTRO_SESSION_KEY) === "1";
  } catch {
    played = false;
  }
  return shouldPlayIntro({
    native: Capacitor.isNativePlatform(),
    search: window.location.search,
    playedThisLaunch: played,
    reducedMotion: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false,
  });
}

/**
 * The opening film of the mobile app (about five seconds), full screen over
 * the app while it loads. It can be skipped with a tap; if the film cannot
 * play at all, the app opens straight away.
 */
export function IntroSplash() {
  const [visible, setVisible] = useState(initialVisibility);
  const [leaving, setLeaving] = useState(false);
  const video = useRef<HTMLVideoElement>(null);

  const finish = () => {
    try {
      window.sessionStorage.setItem(INTRO_SESSION_KEY, "1");
    } catch {
      // Blocked storage: the film may play again on the next navigation reload.
    }
    setLeaving(true);
    window.setTimeout(() => setVisible(false), 450);
  };

  useEffect(() => {
    if (!visible) return;
    const node = video.current;
    if (!node) return;
    // With sound where the platform allows it; muted otherwise.
    node.play().catch(() => {
      node.muted = true;
      node.play().catch(() => finish());
    });
    // A safety net: the app always opens, even if the film stalls.
    const timer = window.setTimeout(finish, 9000);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per mount
  }, []);

  if (!visible) return null;
  const base = (import.meta.env?.BASE_URL ?? "/").replace(/\/?$/, "/");
  return (
    <div className={`intro-splash${leaving ? " is-leaving" : ""}`} data-testid="intro-splash" role="presentation">
      <video
        ref={video}
        className="intro-splash__video"
        src={`${base}intro/eliora-intro.mp4`}
        poster={`${base}intro/eliora-intro-poster.jpg`}
        playsInline
        preload="auto"
        onEnded={finish}
        onError={finish}
      />
      <button type="button" className="intro-splash__skip" onClick={finish}>
        {tr("تخطي")}
      </button>
    </div>
  );
}
