// Live room channel for the SPA.
//
// One hook, used by JoinRoom and GameBoard, that keeps a WebSocket to the
// room's Durable Object and turns its events into React state:
//   * presence (names, teams, ready, host, connected) from the server, never
//     from a local guess;
//   * the countdown deadline (`endsAt` in server time) plus the clock offset, so
//     every device shows the same remaining seconds;
//   * a `gameRevision` counter that pages use to refetch authoritative state
//     after each `game:update` / `room:active`.
//
// Reliability: exponential backoff reconnect, heartbeat pings, a stale-socket
// timeout, `seq`-based deduplication, and a `hello` reset after reconnecting so
// authoritative state is restored instead of replayed.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  PROTOCOL_VERSION,
  isFreshEvent,
  isOtherTeamUpdate,
  mergePresence,
  remainingSeconds,
  roomSocketUrl,
  serverClockOffset,
  type CountdownState,
  type PresenceEntry,
  type ServerEvent,
} from "@shared/realtime";

// The Pages Function proxy only speaks HTTP, so a WebSocket upgrade to the
// same origin on *.pages.dev never reaches the Worker and every player stays
// "offline" (which blocks rooms.start). Talk to the Worker origin directly
// unless an API origin is configured; same-origin deployments keep working.
const DEFAULT_REALTIME_ORIGIN = "https://storyquest.michaelwagdy4.workers.dev";

function realtimeOrigin(origin: string) {
  const configured = (import.meta.env.VITE_API_ORIGIN as string | undefined)?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  try {
    if (/\.pages\.dev$/i.test(new URL(origin).hostname)) return DEFAULT_REALTIME_ORIGIN;
  } catch {
    return origin;
  }
  return origin;
}

export type ConnectionStatus =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnected"
  | "replaced"
  | "removed";

export type RoomChannel = {
  status: ConnectionStatus;
  presence: PresenceEntry[];
  countdown: CountdownState | null;
  secondsLeft: number;
  roomStatus: string | null;
  gameRevision: number;
  /**
   * Counts `game:update`s caused by a player of ANOTHER team. They only move
   * the leaderboard and the shared deck count, so pages refresh for them
   * lazily; `gameRevision` counts everything that concerns this player's team
   * (and every event whose author's team is unknown).
   */
  otherTeamRevision: number;
  you: { playerId: number; isHost: boolean; teamId: number | null; displayName: string } | null;
  lastError: { code: string; message: string } | null;
  latencyMs: number | null;
  sendReady: (ready: boolean) => void;
  start: () => void;
  cancel: () => void;
  reconnect: () => void;
};

const HEARTBEAT_MS = 20_000;
const STALE_MS = 50_000;
const MAX_BACKOFF_MS = 8_000;

export function useRoomChannel(options: {
  code: string;
  playerId: number | null;
  guestSession: string;
  enabled?: boolean;
  /** This player's team, once known, to tell its own team's moves from the others'. */
  teamId?: number | null;
}): RoomChannel {
  const { code, playerId, guestSession, enabled = true } = options;
  const teamIdRef = useRef<number | null>(options.teamId ?? null);
  teamIdRef.current = options.teamId ?? null;

  const [status, setStatus] = useState<ConnectionStatus>("idle");
  const [presence, setPresence] = useState<PresenceEntry[]>([]);
  const [countdown, setCountdown] = useState<CountdownState | null>(null);
  const [roomStatus, setRoomStatus] = useState<string | null>(null);
  const [gameRevision, setGameRevision] = useState(0);
  const [otherTeamRevision, setOtherTeamRevision] = useState(0);
  const presenceRef = useRef<PresenceEntry[]>([]);
  presenceRef.current = presence;
  const [you, setYou] = useState<RoomChannel["you"]>(null);
  const [lastError, setLastError] = useState<RoomChannel["lastError"]>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);

  const socketRef = useRef<WebSocket | null>(null);
  const lastSeqRef = useRef(0);
  const offsetRef = useRef(0);
  const lastMessageAtRef = useRef(0);
  const backoffRef = useRef(500);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const heartbeatRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const manualCloseRef = useRef(false);
  const pingSentAtRef = useRef<number | null>(null);

  const send = useCallback((payload: Record<string, unknown>) => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify({ v: PROTOCOL_VERSION, ...payload }));
    return true;
  }, []);

  const connect = useCallback(() => {
    if (!enabled || !playerId || !code || !guestSession) return;
    if (typeof window === "undefined") return;

    const existing = socketRef.current;
    if (existing && (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)) return;

    manualCloseRef.current = false;
    setStatus(current => (current === "connected" ? current : "connecting"));

    const url = roomSocketUrl(
      realtimeOrigin(window.location.origin),
      code,
      playerId,
      guestSession
    );
    const socket = new WebSocket(url);
    socketRef.current = socket;

    socket.onopen = () => {
      backoffRef.current = 500;
      lastMessageAtRef.current = Date.now();
      setStatus("connected");
      // Ask for a fresh authoritative snapshot after every (re)connect.
      socket.send(JSON.stringify({ v: PROTOCOL_VERSION, type: "snapshot" }));
    };

    socket.onmessage = event => {
      lastMessageAtRef.current = Date.now();
      let payload: ServerEvent;
      try {
        payload = JSON.parse(String(event.data)) as ServerEvent;
      } catch {
        return;
      }
      if (typeof payload?.type !== "string") return;

      if (payload.type === "hello") {
        // A new connection resets the sequence baseline and the clock offset.
        lastSeqRef.current = payload.seq ?? 0;
        offsetRef.current = serverClockOffset(payload.serverTime);
        setPresence(current => mergePresence(current, payload.presence ?? []));
        setYou(payload.you ?? null);
        setRoomStatus(payload.room?.status ?? null);
        setCountdown(payload.countdown ?? null);
        setStatus("connected");
        setLastError(null);
        return;
      }

      if (!isFreshEvent(lastSeqRef.current, payload)) return; // duplicate or out of order
      lastSeqRef.current = payload.seq;

      switch (payload.type) {
        case "presence":
          setPresence(current => mergePresence(current, payload.presence));
          return;

        case "countdown":
          offsetRef.current = serverClockOffset(payload.serverTime);
          setCountdown({ endsAt: payload.endsAt, seconds: payload.seconds, startedBy: payload.startedBy });
          return;

        case "countdown:cancelled":
          setCountdown(null);
          return;

        case "room:status":
          setRoomStatus(payload.status);
          setGameRevision(revision => revision + 1);
          return;

        case "room:active":
          setCountdown(null);
          setRoomStatus("active");
          setGameRevision(revision => revision + 1);
          return;

        case "game:update": {
          if (isOtherTeamUpdate(teamIdRef.current, presenceRef.current, payload.playerId)) {
            setOtherTeamRevision(revision => revision + 1);
          } else {
            setGameRevision(revision => revision + 1);
          }
          return;
        }

        case "pong":
          if (pingSentAtRef.current) {
            setLatencyMs(Date.now() - pingSentAtRef.current);
            pingSentAtRef.current = null;
          }
          return;

        case "error":
          setLastError({ code: payload.code, message: payload.message });
          return;
      }
    };

    socket.onclose = event => {
      socketRef.current = null;
      if (manualCloseRef.current) {
        setStatus("disconnected");
        return;
      }
      if (event.code === 4001) {
        // Another tab/device took over this player's connection.
        setStatus("replaced");
        return;
      }
      if (event.code === 4003) {
        // The host removed this player from the room: do not reconnect.
        setStatus("removed");
        return;
      }
      setStatus("reconnecting");
      const delay = backoffRef.current;
      backoffRef.current = Math.min(backoffRef.current * 2, MAX_BACKOFF_MS);
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = setTimeout(() => connect(), delay);
    };

    socket.onerror = () => {
      // `onclose` follows and drives the retry.
    };
  }, [code, enabled, guestSession, playerId]);

  useEffect(() => {
    connect();
    return () => {
      manualCloseRef.current = true;
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      const socket = socketRef.current;
      socketRef.current = null;
      if (socket && socket.readyState <= WebSocket.OPEN) socket.close(1000, "component-unmount");
    };
  }, [connect]);

  useEffect(() => {
    if (!enabled) return;
    heartbeatRef.current = setInterval(() => {
      const socket = socketRef.current;
      if (!socket || socket.readyState !== WebSocket.OPEN) return;
      if (Date.now() - lastMessageAtRef.current > STALE_MS) {
        // Half-open connection: force a reconnect so the snapshot is re-fetched.
        socket.close(4000, "heartbeat-timeout");
        return;
      }
      pingSentAtRef.current = Date.now();
      send({ type: "ping", at: Date.now() });
    }, HEARTBEAT_MS);
    return () => {
      if (heartbeatRef.current) clearInterval(heartbeatRef.current);
    };
  }, [enabled, send]);

  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!countdown) return;
    const timer = setInterval(() => setTick(value => value + 1), 250);
    return () => clearInterval(timer);
  }, [countdown]);

  const secondsLeft = useMemo(() => {
    if (!countdown) return 0;
    void tick;
    return remainingSeconds(countdown.endsAt, offsetRef.current);
  }, [countdown, tick]);

  const sendReady = useCallback((ready: boolean) => send({ type: "ready", ready }), [send]);
  const start = useCallback(() => send({ type: "start" }), [send]);
  const cancel = useCallback(() => send({ type: "cancel" }), [send]);
  const reconnect = useCallback(() => {
    manualCloseRef.current = false;
    backoffRef.current = 500;
    const socket = socketRef.current;
    socketRef.current = null;
    if (socket) {
      try {
        socket.close(4000, "manual-reconnect");
      } catch {
        // already closed
      }
    }
    connect();
  }, [connect]);

  return {
    status,
    presence,
    countdown,
    secondsLeft,
    roomStatus,
    gameRevision,
    otherTeamRevision,
    you,
    lastError,
    latencyMs,
    sendReady,
    start,
    cancel,
    reconnect,
  };
}
