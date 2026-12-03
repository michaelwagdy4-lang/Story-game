/**
 * Game sounds.
 *
 * Every cue is synthesised with the Web Audio API — there are no audio files,
 * so nothing to license, download or cache. The audio context is created on
 * the first cue, which always follows a tap (drawing, placing a card), so
 * browsers' autoplay rules are respected.
 *
 * The player's choice (on/off and volume) is kept on this device only.
 */

export type SoundCue = "draw" | "flip" | "correct" | "wrong" | "return" | "reveal";

export type SoundSettings = { enabled: boolean; volume: number };

const STORAGE_KEY = "eliora-sound";
export const DEFAULT_SOUND_SETTINGS: SoundSettings = { enabled: true, volume: 0.6 };

/** Reads stored settings, falling back to defaults for anything malformed. */
export function parseSoundSettings(raw: string | null | undefined): SoundSettings {
  if (!raw) return { ...DEFAULT_SOUND_SETTINGS };
  try {
    const value = JSON.parse(raw) as Partial<SoundSettings>;
    const volume = typeof value.volume === "number" && Number.isFinite(value.volume) ? value.volume : DEFAULT_SOUND_SETTINGS.volume;
    return {
      enabled: typeof value.enabled === "boolean" ? value.enabled : DEFAULT_SOUND_SETTINGS.enabled,
      volume: Math.min(1, Math.max(0, volume)),
    };
  } catch {
    return { ...DEFAULT_SOUND_SETTINGS };
  }
}

type Listener = (settings: SoundSettings) => void;

class SoundManager {
  private context: AudioContext | null = null;
  private settings: SoundSettings;
  private listeners = new Set<Listener>();

  constructor() {
    let raw: string | null = null;
    try {
      raw = typeof window === "undefined" ? null : window.localStorage.getItem(STORAGE_KEY);
    } catch {
      raw = null;
    }
    this.settings = parseSoundSettings(raw);
  }

  getSettings(): SoundSettings {
    return this.settings;
  }

  update(patch: Partial<SoundSettings>) {
    this.settings = parseSoundSettings(JSON.stringify({ ...this.settings, ...patch }));
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.settings));
    } catch {
      // Private mode or blocked storage: the choice lasts for this visit.
    }
    for (const listener of this.listeners) listener(this.settings);
  }

  subscribe(listener: Listener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  play(cue: SoundCue) {
    if (typeof window === "undefined") return;
    // Acceptance tests read which cues fired; nothing is recorded otherwise.
    const log = (window as unknown as { __elioraSoundLog?: SoundCue[] }).__elioraSoundLog;
    if (Array.isArray(log) && this.settings.enabled) log.push(cue);
    if (!this.settings.enabled || this.settings.volume <= 0) return;
    const context = this.ensureContext();
    if (!context) return;
    const output = context.createGain();
    output.gain.value = this.settings.volume * 0.5;
    output.connect(context.destination);
    const now = context.currentTime;
    switch (cue) {
      case "draw":
        // Card sliding off the deck: a short filtered noise sweep.
        this.noise(context, output, now, 0.22, 1800, 5200, 0.55);
        break;
      case "flip":
        this.noise(context, output, now, 0.09, 3000, 3000, 0.45);
        this.tone(context, output, now + 0.02, 0.06, 880, 660, 0.12, "triangle");
        break;
      case "correct":
        // A bright rising chord.
        [523.25, 659.25, 783.99].forEach((frequency, index) =>
          this.tone(context, output, now + index * 0.07, 0.45, frequency, frequency, 0.22, "sine")
        );
        break;
      case "wrong":
        this.tone(context, output, now, 0.32, 196, 130, 0.3, "triangle");
        break;
      case "return":
        this.noise(context, output, now, 0.18, 4200, 1600, 0.4);
        break;
      case "reveal":
        [1046.5, 1318.5, 1568].forEach((frequency, index) =>
          this.tone(context, output, now + index * 0.05, 0.3, frequency, frequency, 0.08, "sine")
        );
        break;
    }
  }

  private ensureContext(): AudioContext | null {
    if (this.context) {
      if (this.context.state === "suspended") void this.context.resume().catch(() => undefined);
      return this.context;
    }
    const AudioContextClass =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) return null;
    try {
      this.context = new AudioContextClass();
    } catch {
      return null;
    }
    return this.context;
  }

  private tone(
    context: AudioContext,
    output: AudioNode,
    start: number,
    duration: number,
    from: number,
    to: number,
    level: number,
    type: OscillatorType
  ) {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(from, start);
    oscillator.frequency.exponentialRampToValueAtTime(Math.max(1, to), start + duration);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(level, start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    oscillator.connect(gain).connect(output);
    oscillator.start(start);
    oscillator.stop(start + duration + 0.02);
  }

  private noise(
    context: AudioContext,
    output: AudioNode,
    start: number,
    duration: number,
    fromHz: number,
    toHz: number,
    level: number
  ) {
    const length = Math.max(1, Math.floor(context.sampleRate * duration));
    const buffer = context.createBuffer(1, length, context.sampleRate);
    const data = buffer.getChannelData(0);
    for (let index = 0; index < length; index += 1) data[index] = Math.random() * 2 - 1;
    const source = context.createBufferSource();
    source.buffer = buffer;
    const filter = context.createBiquadFilter();
    filter.type = "bandpass";
    filter.Q.value = 0.9;
    filter.frequency.setValueAtTime(fromHz, start);
    filter.frequency.exponentialRampToValueAtTime(Math.max(1, toHz), start + duration);
    const gain = context.createGain();
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(level, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    source.connect(filter).connect(gain).connect(output);
    source.start(start);
    source.stop(start + duration + 0.02);
  }
}

export const sound = new SoundManager();
