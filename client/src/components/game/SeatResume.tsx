import { Button } from "@/components/ui/button";
import { trpc } from "@/lib/trpc";
import { tr } from "@/lib/uiText";
import { RESUMABLE_ROOM_STATUSES, forgetSeat, recallSeat, seatDestination } from "@/lib/seat";
import { Capacitor } from "@capacitor/core";
import { Gamepad2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";

const GUEST_SESSION_KEY = "storyquest-guest-session";
const HOME_PATHS = new Set(["/", "/workspace"]);

function guestSession() {
  try {
    return window.localStorage.getItem(GUEST_SESSION_KEY) ?? "";
  } catch {
    return "";
  }
}

/**
 * Brings a player back to the game they were playing. The mobile app opens on
 * its home screen after a relaunch or a reload, which used to drop the player
 * out of a running game; the website shows a "back to your game" bar instead
 * of moving anyone who opened the home page on purpose. The seat is checked
 * with the server first, so a finished or closed game is simply forgotten.
 */
export function SeatResume() {
  const [location, navigate] = useLocation();
  const [seat] = useState(() => recallSeat());
  const [dismissed, setDismissed] = useState(false);
  const autoTried = useRef(false);
  const session = seat ? guestSession() : "";
  const onHome = HOME_PATHS.has(location);
  const check = trpc.rooms.mySeat.useQuery(
    { code: seat?.code ?? "", guestSession: session },
    { enabled: Boolean(seat && session.length >= 16 && onHome), retry: 1, refetchOnWindowFocus: false }
  );
  const live =
    check.data &&
    seat &&
    check.data.playerId === seat.playerId &&
    (RESUMABLE_ROOM_STATUSES as readonly string[]).includes(check.data.roomStatus);
  const destination = live && seat ? seatDestination(seat.code, seat.playerId, check.data!.roomStatus) : null;

  useEffect(() => {
    // The seat is gone (game over, removed, room closed): forget it.
    if (check.isSuccess && !live) forgetSeat();
  }, [check.isSuccess, live]);

  useEffect(() => {
    if (!destination || autoTried.current || !Capacitor.isNativePlatform()) return;
    autoTried.current = true;
    navigate(destination);
  }, [destination, navigate]);

  if (!destination || !onHome || dismissed || Capacitor.isNativePlatform()) return null;
  return (
    <div className="seat-resume" role="status" data-testid="seat-resume">
      <Gamepad2 size={18} aria-hidden="true" />
      <span>{tr("لديك لعبة جارية في الغرفة {code}.", { code: seat!.code })}</span>
      <Button className="button-gold" size="sm" onClick={() => navigate(destination)} data-testid="seat-resume-go">
        {tr("ارجع إلى اللعبة")}
      </Button>
      <button type="button" className="seat-resume__close" aria-label={tr("إغلاق")} onClick={() => setDismissed(true)}>
        <X size={16} />
      </button>
    </div>
  );
}
