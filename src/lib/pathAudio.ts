export type PathSoundName =
  | 'ui_click'
  | 'ui_success'
  | 'task_complete'
  | 'assignment_submit'
  | 'focus_start'
  | 'focus_complete'
  | 'break_start'
  | 'notification'
  | 'summit_climb'
  | 'summit_overtake'
  | 'summit_victory'
  | 'summit_descend'
  | 'volt_appear'
  | 'volt_greet'
  | 'volt_think'
  | 'volt_respond'
  | 'volt_success';

export interface PathSoundPreferences {
  soundEnabled: boolean;
  soundUiEnabled: boolean;
  soundFocusEnabled: boolean;
  soundSummitEnabled: boolean;
  soundVoltEnabled: boolean;
  soundNotificationsEnabled: boolean;
  soundVolume: number; // 0..100
  vibrationEnabled: boolean;
}

export const DEFAULT_SOUND_PREFS: PathSoundPreferences = {
  soundEnabled: true,
  soundUiEnabled: true,
  soundFocusEnabled: true,
  soundSummitEnabled: true,
  soundVoltEnabled: true,
  soundNotificationsEnabled: true,
  soundVolume: 75,
  vibrationEnabled: true,
};

const SOUND_PREFS_CACHE_KEY = 'path_sound_prefs_v1';
const PLAYED_EVENTS_STORAGE_KEY = 'path_played_audio_events_v1';

const SOUND_COOLDOWN_MS: Record<PathSoundName, number> = {
  ui_click: 65,
  ui_success: 180,
  task_complete: 180,
  assignment_submit: 350,
  focus_start: 400,
  focus_complete: 800,
  break_start: 700,
  notification: 1500,
  summit_climb: 450,
  summit_overtake: 450,
  summit_victory: 1200,
  summit_descend: 450,
  volt_appear: 250,
  volt_greet: 600,
  volt_think: 600,
  volt_respond: 260,
  volt_success: 350,
};

let audioCtx: AudioContext | null = null;
let masterGain: GainNode | null = null;
let noiseBuffer: AudioBuffer | null = null;
let unlockBound = false;
let focusSessionActive = false;

const lastPlayedAt = new Map<PathSoundName, number>();
const playedEventsMemory = new Set<string>();
let cachedPrefs: PathSoundPreferences | null = null;

function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return 75;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function normalizeSoundPrefs(
  input: Partial<PathSoundPreferences> | null | undefined,
): PathSoundPreferences {
  return {
    soundEnabled: input?.soundEnabled !== false,
    soundUiEnabled: input?.soundUiEnabled !== false,
    soundFocusEnabled: input?.soundFocusEnabled !== false,
    soundSummitEnabled: input?.soundSummitEnabled !== false,
    soundVoltEnabled: input?.soundVoltEnabled !== false,
    soundNotificationsEnabled: input?.soundNotificationsEnabled !== false,
    soundVolume:
      typeof input?.soundVolume === 'number' ? clampVolume(input.soundVolume) : 75,
    vibrationEnabled: input?.vibrationEnabled !== false,
  };
}

export function cacheSoundPreferences(prefs: PathSoundPreferences): void {
  const normalized = normalizeSoundPrefs(prefs);
  cachedPrefs = normalized;
  if (masterGain && audioCtx) {
    try {
      const target = normalized.soundEnabled ? normalized.soundVolume / 100 : 0;
      masterGain.gain.setTargetAtTime(target, audioCtx.currentTime, 0.02);
    } catch {
      // Ignore Web Audio scheduling errors
    }
  }
  try {
    window.localStorage.setItem(SOUND_PREFS_CACHE_KEY, JSON.stringify(normalized));
  } catch {
    // Non-critical storage cache
  }
}

export function readCachedSoundPreferences(): PathSoundPreferences {
  if (cachedPrefs) return cachedPrefs;
  try {
    const raw = window.localStorage.getItem(SOUND_PREFS_CACHE_KEY);
    if (!raw) {
      cachedPrefs = { ...DEFAULT_SOUND_PREFS };
      return cachedPrefs;
    }
    cachedPrefs = normalizeSoundPrefs(JSON.parse(raw) as Partial<PathSoundPreferences>);
    return cachedPrefs;
  } catch {
    cachedPrefs = { ...DEFAULT_SOUND_PREFS };
    return cachedPrefs;
  }
}

export function setFocusSessionAudioActive(active: boolean): void {
  focusSessionActive = active;
}

export function hasPlayedAudioEvent(eventKey: string): boolean {
  if (!eventKey) return false;
  if (playedEventsMemory.has(eventKey)) return true;
  try {
    const raw = window.sessionStorage.getItem(PLAYED_EVENTS_STORAGE_KEY);
    if (!raw) return false;
    const list = JSON.parse(raw) as unknown;
    if (Array.isArray(list) && list.includes(eventKey)) {
      playedEventsMemory.add(eventKey);
      return true;
    }
  } catch {
    // Ignore storage errors
  }
  return false;
}

export function markAudioEventPlayed(eventKey: string): void {
  if (!eventKey) return;
  playedEventsMemory.add(eventKey);
  try {
    const raw = window.sessionStorage.getItem(PLAYED_EVENTS_STORAGE_KEY);
    const list = raw ? ((JSON.parse(raw) as unknown[]) ?? []) : [];
    const next = Array.isArray(list) ? list.filter((x) => typeof x === 'string') : [];
    if (!next.includes(eventKey)) {
      next.push(eventKey);
      if (next.length > 160) next.splice(0, next.length - 160);
      window.sessionStorage.setItem(PLAYED_EVENTS_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // Ignore storage errors
  }
}

function getAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  return (
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext ||
    null
  );
}

function ensureAudioEngine(): { ctx: AudioContext; out: GainNode } | null {
  const Ctor = getAudioContextCtor();
  if (!Ctor) return null;
  try {
    if (!audioCtx) {
      audioCtx = new Ctor();
      const compressor = audioCtx.createDynamicsCompressor();
      compressor.threshold.setValueAtTime(-16, audioCtx.currentTime);
      compressor.knee.setValueAtTime(18, audioCtx.currentTime);
      compressor.ratio.setValueAtTime(5, audioCtx.currentTime);
      compressor.attack.setValueAtTime(0.004, audioCtx.currentTime);
      compressor.release.setValueAtTime(0.14, audioCtx.currentTime);

      masterGain = audioCtx.createGain();
      const prefs = readCachedSoundPreferences();
      const initialVol = prefs.soundEnabled ? prefs.soundVolume / 100 : 0;
      masterGain.gain.setValueAtTime(initialVol, audioCtx.currentTime);

      masterGain.connect(compressor);
      compressor.connect(audioCtx.destination);

      // Pre-generate a reusable 1.0s white noise buffer for electric whooshes/sparkles
      const sampleRate = audioCtx.sampleRate || 44100;
      const buf = audioCtx.createBuffer(1, sampleRate, sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < data.length; i += 1) {
        data[i] = Math.random() * 2 - 1;
      }
      noiseBuffer = buf;
    }

    if (audioCtx.state === 'suspended') {
      void audioCtx.resume().catch(() => {
        // Browsers may block resume outside user gesture
      });
    }

    if (!masterGain) return null;
    return { ctx: audioCtx, out: masterGain };
  } catch {
    return null;
  }
}

export function initPathAudioUnlock(): void {
  if (unlockBound || typeof window === 'undefined') return;
  unlockBound = true;
  const unlock = () => {
    const engine = ensureAudioEngine();
    if (engine && engine.ctx.state === 'running') {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
      window.removeEventListener('touchstart', unlock);
    }
  };
  window.addEventListener('pointerdown', unlock, { passive: true });
  window.addEventListener('keydown', unlock, { passive: true });
  window.addEventListener('touchstart', unlock, { passive: true });
}

function getSoundCategory(name: PathSoundName): 'ui' | 'focus' | 'summit' | 'volt' | 'notification' {
  if (name === 'focus_start' || name === 'focus_complete' || name === 'break_start') return 'focus';
  if (
    name === 'summit_climb' ||
    name === 'summit_overtake' ||
    name === 'summit_victory' ||
    name === 'summit_descend'
  ) {
    return 'summit';
  }
  if (
    name === 'volt_appear' ||
    name === 'volt_greet' ||
    name === 'volt_think' ||
    name === 'volt_respond' ||
    name === 'volt_success'
  ) {
    return 'volt';
  }
  if (name === 'notification') return 'notification';
  return 'ui';
}

function isAllowedByPreferences(
  name: PathSoundName,
  prefs: PathSoundPreferences,
  bypassFocusMute: boolean,
): boolean {
  if (!prefs.soundEnabled || prefs.soundVolume <= 0) return false;
  const category = getSoundCategory(name);

  if (focusSessionActive && !bypassFocusMute && (name === 'ui_click' || category === 'notification')) {
    return false;
  }

  switch (category) {
    case 'ui':
      return prefs.soundUiEnabled;
    case 'focus':
      return prefs.soundFocusEnabled;
    case 'summit':
      return prefs.soundSummitEnabled;
    case 'volt':
      return prefs.soundVoltEnabled;
    case 'notification':
      return prefs.soundNotificationsEnabled;
  }
}

function playTone(
  ctx: AudioContext,
  out: AudioNode,
  opts: {
    type?: OscillatorType;
    freq: number;
    endFreq?: number;
    startOffset: number;
    duration: number;
    gain: number;
    attack?: number;
    filterFreq?: number;
  },
): void {
  const t0 = ctx.currentTime + opts.startOffset;
  const t1 = t0 + opts.duration;
  const attack = opts.attack ?? 0.008;

  const osc = ctx.createOscillator();
  const env = ctx.createGain();
  osc.type = opts.type ?? 'sine';
  osc.frequency.setValueAtTime(opts.freq, t0);
  if (opts.endFreq !== undefined) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(30, opts.endFreq), t1);
  }

  env.gain.setValueAtTime(0.0001, t0);
  env.gain.linearRampToValueAtTime(Math.max(0.0002, opts.gain), t0 + attack);
  env.gain.exponentialRampToValueAtTime(0.0001, t1);

  if (opts.filterFreq) {
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(opts.filterFreq, t0);
    osc.connect(filter);
    filter.connect(env);
  } else {
    osc.connect(env);
  }

  env.connect(out);
  osc.start(t0);
  osc.stop(t1 + 0.02);
}

function playFilteredNoise(
  ctx: AudioContext,
  out: AudioNode,
  opts: {
    startOffset: number;
    duration: number;
    gain: number;
    filterType: BiquadFilterType;
    startFreq: number;
    endFreq: number;
    q?: number;
  },
): void {
  if (!noiseBuffer) return;
  const t0 = ctx.currentTime + opts.startOffset;
  const t1 = t0 + opts.duration;

  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer;

  const filter = ctx.createBiquadFilter();
  filter.type = opts.filterType;
  filter.Q.setValueAtTime(opts.q ?? 2.4, t0);
  filter.frequency.setValueAtTime(opts.startFreq, t0);
  filter.frequency.exponentialRampToValueAtTime(Math.max(60, opts.endFreq), t1);

  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, t0);
  env.gain.linearRampToValueAtTime(Math.max(0.0002, opts.gain), t0 + opts.duration * 0.25);
  env.gain.exponentialRampToValueAtTime(0.0001, t1);

  src.connect(filter);
  filter.connect(env);
  env.connect(out);

  src.start(t0);
  src.stop(t1 + 0.02);
}

function scheduleSound(ctx: AudioContext, out: AudioNode, name: PathSoundName): void {
  switch (name) {
    // ── General Futuristic Interactions ──────────────────────────────────────
    case 'ui_click': {
      playTone(ctx, out, {
        type: 'triangle',
        freq: 980,
        endFreq: 1460,
        startOffset: 0,
        duration: 0.028,
        gain: 0.055,
        attack: 0.003,
        filterFreq: 3200,
      });
      break;
    }

    case 'ui_success': {
      playTone(ctx, out, {
        type: 'sine',
        freq: 739.99, // F#5
        startOffset: 0,
        duration: 0.19,
        gain: 0.075,
        attack: 0.008,
      });
      playTone(ctx, out, {
        type: 'triangle',
        freq: 987.77, // B5
        startOffset: 0.075,
        duration: 0.28,
        gain: 0.068,
        attack: 0.01,
        filterFreq: 2800,
      });
      break;
    }

    case 'task_complete': {
      playTone(ctx, out, {
        type: 'triangle',
        freq: 440, // A4
        startOffset: 0,
        duration: 0.14,
        gain: 0.07,
        attack: 0.006,
        filterFreq: 2400,
      });
      playTone(ctx, out, {
        type: 'sine',
        freq: 554.37, // C#5
        startOffset: 0.055,
        duration: 0.19,
        gain: 0.08,
        attack: 0.007,
      });
      playTone(ctx, out, {
        type: 'sine',
        freq: 659.25, // E5
        startOffset: 0.115,
        duration: 0.32,
        gain: 0.09,
        attack: 0.01,
      });
      playTone(ctx, out, {
        type: 'sine',
        freq: 1318.51, // gentle E6 air harmonic
        startOffset: 0.12,
        duration: 0.26,
        gain: 0.025,
        attack: 0.012,
      });
      break;
    }

    case 'assignment_submit': {
      playTone(ctx, out, {
        type: 'triangle',
        freq: 392, // G4
        startOffset: 0,
        duration: 0.16,
        gain: 0.075,
        filterFreq: 2200,
      });
      playTone(ctx, out, {
        type: 'sine',
        freq: 493.88, // B4
        startOffset: 0.06,
        duration: 0.22,
        gain: 0.08,
      });
      playTone(ctx, out, {
        type: 'sine',
        freq: 587.33, // D5
        startOffset: 0.12,
        duration: 0.36,
        gain: 0.09,
      });
      playTone(ctx, out, {
        type: 'sine',
        freq: 783.99, // G5 lock-in sparkle
        startOffset: 0.19,
        duration: 0.42,
        gain: 0.065,
      });
      playFilteredNoise(ctx, out, {
        startOffset: 0.02,
        duration: 0.22,
        gain: 0.025,
        filterType: 'bandpass',
        startFreq: 600,
        endFreq: 2600,
        q: 3.0,
      });
      break;
    }

    case 'focus_start': {
      playTone(ctx, out, {
        type: 'sine',
        freq: 293.66, // D4
        endFreq: 440, // A4 warm focus lock
        startOffset: 0,
        duration: 0.34,
        gain: 0.085,
        attack: 0.025,
      });
      playTone(ctx, out, {
        type: 'triangle',
        freq: 587.33, // D5
        startOffset: 0.09,
        duration: 0.36,
        gain: 0.045,
        attack: 0.03,
        filterFreq: 1800,
      });
      break;
    }

    case 'focus_complete': {
      const notes = [523.25, 659.25, 783.99, 987.77]; // C5 E5 G5 B5 luminous chime
      notes.forEach((freq, i) => {
        playTone(ctx, out, {
          type: 'sine',
          freq,
          startOffset: i * 0.11,
          duration: 0.56,
          gain: i === notes.length - 1 ? 0.075 : 0.09,
          attack: 0.015,
        });
      });
      playTone(ctx, out, {
        type: 'triangle',
        freq: 261.63, // warm C4 pad anchor
        startOffset: 0,
        duration: 0.72,
        gain: 0.04,
        attack: 0.04,
        filterFreq: 1200,
      });
      break;
    }

    case 'break_start': {
      playTone(ctx, out, {
        type: 'sine',
        freq: 587.33, // D5
        startOffset: 0,
        duration: 0.34,
        gain: 0.065,
        attack: 0.03,
      });
      playTone(ctx, out, {
        type: 'sine',
        freq: 440, // A4
        startOffset: 0.12,
        duration: 0.44,
        gain: 0.07,
        attack: 0.035,
      });
      playTone(ctx, out, {
        type: 'sine',
        freq: 659.25, // open E5 air
        startOffset: 0.24,
        duration: 0.52,
        gain: 0.045,
        attack: 0.04,
      });
      break;
    }

    case 'notification': {
      playTone(ctx, out, {
        type: 'sine',
        freq: 659.25, // E5
        startOffset: 0,
        duration: 0.15,
        gain: 0.065,
        attack: 0.008,
      });
      playTone(ctx, out, {
        type: 'sine',
        freq: 987.77, // B5
        startOffset: 0.08,
        duration: 0.26,
        gain: 0.055,
        attack: 0.008,
      });
      break;
    }

    // ── Classroom Summit Special Signatures ──────────────────────────────────
    case 'summit_climb': {
      // Short ascending electric whoosh
      playFilteredNoise(ctx, out, {
        startOffset: 0,
        duration: 0.52,
        gain: 0.068,
        filterType: 'bandpass',
        startFreq: 280,
        endFreq: 2600,
        q: 2.6,
      });
      playTone(ctx, out, {
        type: 'sawtooth',
        freq: 220,
        endFreq: 587.33,
        startOffset: 0,
        duration: 0.46,
        gain: 0.045,
        attack: 0.04,
        filterFreq: 1650,
      });
      playTone(ctx, out, {
        type: 'sine',
        freq: 440,
        endFreq: 880,
        startOffset: 0.06,
        duration: 0.42,
        gain: 0.065,
        attack: 0.03,
      });
      break;
    }

    case 'summit_overtake': {
      // Energetic electric sparkle
      const sparkle = [880, 1108.73, 1318.51, 1760]; // A5 C#6 E6 A6
      sparkle.forEach((freq, i) => {
        playTone(ctx, out, {
          type: i % 2 === 0 ? 'triangle' : 'sine',
          freq,
          startOffset: i * 0.055,
          duration: 0.26,
          gain: 0.072 - i * 0.008,
          attack: 0.005,
          filterFreq: 4800,
        });
      });
      playFilteredNoise(ctx, out, {
        startOffset: 0.02,
        duration: 0.34,
        gain: 0.045,
        filterType: 'highpass',
        startFreq: 2400,
        endFreq: 6800,
        q: 1.8,
      });
      break;
    }

    case 'summit_victory': {
      // PATH signature #1 achievement fanfare
      // Deep punchy anchor
      playTone(ctx, out, {
        type: 'triangle',
        freq: 130.81, // C3
        startOffset: 0,
        duration: 0.95,
        gain: 0.14,
        attack: 0.015,
        filterFreq: 480,
      });
      // Rising electric surge into the summit peak
      playFilteredNoise(ctx, out, {
        startOffset: 0,
        duration: 0.44,
        gain: 0.065,
        filterType: 'bandpass',
        startFreq: 350,
        endFreq: 3600,
        q: 2.2,
      });
      // Bright heroic ascending motif
      const motif: Array<{ freq: number; t: number; dur: number; g: number; type: OscillatorType }> = [
        { freq: 523.25, t: 0.02, dur: 0.34, g: 0.1, type: 'triangle' }, // C5
        { freq: 659.25, t: 0.11, dur: 0.38, g: 0.105, type: 'triangle' }, // E5
        { freq: 783.99, t: 0.20, dur: 0.45, g: 0.115, type: 'triangle' }, // G5
        { freq: 1046.5, t: 0.31, dur: 0.92, g: 0.13, type: 'sine' }, // C6 peak!
        { freq: 1318.51, t: 0.36, dur: 0.85, g: 0.085, type: 'sine' }, // E6 crest
        { freq: 1567.98, t: 0.43, dur: 0.82, g: 0.068, type: 'sine' }, // G6 shimmer
      ];
      for (const n of motif) {
        playTone(ctx, out, {
          type: n.type,
          freq: n.freq,
          startOffset: n.t,
          duration: n.dur,
          gain: n.g,
          attack: 0.01,
          filterFreq: n.type === 'triangle' ? 3200 : undefined,
        });
      }
      // Subtle celebratory electric sparkle tail
      playFilteredNoise(ctx, out, {
        startOffset: 0.32,
        duration: 0.56,
        gain: 0.048,
        filterType: 'highpass',
        startFreq: 3200,
        endFreq: 7600,
        q: 1.5,
      });
      break;
    }

    case 'summit_descend': {
      // Gentle, non-negative descending soft electronic tone
      playTone(ctx, out, {
        type: 'sine',
        freq: 523.25, // C5
        endFreq: 440, // A4
        startOffset: 0,
        duration: 0.22,
        gain: 0.055,
        attack: 0.012,
      });
      playTone(ctx, out, {
        type: 'sine',
        freq: 392.0, // G4
        endFreq: 329.63, // E4
        startOffset: 0.11,
        duration: 0.26,
        gain: 0.042,
        attack: 0.016,
      });
      break;
    }

    // ── VOLT Assistant Original Sounds ───────────────────────────────────────
    case 'volt_appear': {
      playTone(ctx, out, {
        type: 'sine',
        freq: 360,
        endFreq: 780,
        startOffset: 0,
        duration: 0.095,
        gain: 0.068,
        attack: 0.008,
      });
      break;
    }

    case 'volt_greet': {
      playTone(ctx, out, {
        type: 'sine',
        freq: 659.25, // E5
        startOffset: 0,
        duration: 0.15,
        gain: 0.06,
        attack: 0.01,
      });
      playTone(ctx, out, {
        type: 'sine',
        freq: 830.61, // G#5 warm friendly greet
        startOffset: 0.09,
        duration: 0.22,
        gain: 0.068,
        attack: 0.01,
      });
      break;
    }

    case 'volt_think': {
      playTone(ctx, out, {
        type: 'sine',
        freq: 520,
        endFreq: 590,
        startOffset: 0,
        duration: 0.085,
        gain: 0.032,
        attack: 0.008,
      });
      playTone(ctx, out, {
        type: 'sine',
        freq: 660,
        endFreq: 710,
        startOffset: 0.095,
        duration: 0.09,
        gain: 0.028,
        attack: 0.008,
      });
      break;
    }

    case 'volt_respond': {
      playTone(ctx, out, {
        type: 'triangle',
        freq: 440,
        endFreq: 659.25,
        startOffset: 0,
        duration: 0.11,
        gain: 0.042,
        attack: 0.008,
        filterFreq: 2400,
      });
      break;
    }

    case 'volt_success': {
      playTone(ctx, out, {
        type: 'sine',
        freq: 783.99, // G5
        startOffset: 0,
        duration: 0.14,
        gain: 0.062,
        attack: 0.008,
      });
      playTone(ctx, out, {
        type: 'sine',
        freq: 987.77, // B5
        startOffset: 0.07,
        duration: 0.17,
        gain: 0.065,
        attack: 0.008,
      });
      playTone(ctx, out, {
        type: 'sine',
        freq: 1174.66, // D6
        startOffset: 0.14,
        duration: 0.25,
        gain: 0.062,
        attack: 0.01,
      });
      break;
    }
  }
}

export function playPathSound(
  name: PathSoundName,
  options?: {
    eventKey?: string;
    ignoreCooldown?: boolean;
    bypassFocusMute?: boolean;
    overridePrefs?: Partial<PathSoundPreferences>;
  },
): boolean {
  if (typeof window === 'undefined') return false;
  if (document.visibilityState === 'hidden' && name !== 'focus_complete' && name !== 'break_start') {
    return false;
  }

  const basePrefs = readCachedSoundPreferences();
  const effectivePrefs = options?.overridePrefs
    ? normalizeSoundPrefs({ ...basePrefs, ...options.overridePrefs })
    : basePrefs;

  if (!isAllowedByPreferences(name, effectivePrefs, Boolean(options?.bypassFocusMute))) {
    return false;
  }

  if (options?.eventKey && hasPlayedAudioEvent(options.eventKey)) {
    return false;
  }

  const now = Date.now();
  if (!options?.ignoreCooldown) {
    const prev = lastPlayedAt.get(name) ?? 0;
    if (now - prev < SOUND_COOLDOWN_MS[name]) {
      return false;
    }
  }

  const engine = ensureAudioEngine();
  if (!engine) return false;

  try {
    const targetGain = effectivePrefs.soundVolume / 100;
    engine.out.gain.cancelScheduledValues(engine.ctx.currentTime);
    engine.out.gain.setValueAtTime(targetGain, engine.ctx.currentTime);
    scheduleSound(engine.ctx, engine.out, name);
    lastPlayedAt.set(name, now);
    if (options?.eventKey) {
      markAudioEventPlayed(options.eventKey);
    }
    return true;
  } catch {
    return false;
  }
}

export function triggerPathHaptic(pattern: number | number[] = 18): void {
  const prefs = readCachedSoundPreferences();
  if (!prefs.vibrationEnabled) return;
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
  try {
    navigator.vibrate(pattern);
  } catch {
    // Gracefully ignore OS/browser vibration restrictions
  }
}
