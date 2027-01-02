import type { ScoringAudio, ScoringCue } from './scoringAudioTypes'
import { cueSamples, int16Of } from './scoringCueSamples'

/**
 * The field cues on a phone. The native module only passes calls through;
 * every choice is made here, where a test can reach it: when to load, which
 * voice plays next, the audio session to ask for, restarting an engine an
 * interruption stopped, making a new one when iOS has made the old one
 * useless, and swallowing every failure so sound never gets in the way of
 * scoring.
 */

export interface CueSoundsModule {
  load: (
    kind: string,
    samples: readonly number[],
    sampleRate: number
  ) => Promise<boolean>
  play: (kind: string, voice: number) => void
  stop: () => void
  isRunning: () => boolean
  start: () => void
  sessionCategory: () => string
  useAmbientSession: () => void
  needsRebuild: () => boolean
  rebuild: () => void
}

export const SAMPLE_RATE = 44100
export const VOICES = 4
const CUES: ScoringCue[] = ['swish', 'pop', 'bat']
const PLAY_AND_RECORD = 'AVAudioSessionCategoryPlayAndRecord'
const AMBIENT = 'AVAudioSessionCategoryAmbient'

export function makeNativeScoringAudio(
  module: CueSoundsModule | null,
  otherAudioActive: () => boolean = () => false,
  samples = cueSamples
): ScoringAudio {
  let enabled = true
  /** What came of asking for each cue; one never asked for is not here. */
  const loads = new Map<ScoringCue, 'asked' | 'failed'>()
  /** Each cue's samples until it is loaded, so a retry does not remake them. */
  const made = new Map<ScoringCue, readonly number[]>()
  let voice = 0
  const attempt = (step: (native: CueSoundsModule) => void): void => {
    if (module == null) return
    try {
      step(module)
    } catch {
      /* Sound failure never blocks scoring. */
    }
  }
  /**
   * Ambient, mixing with whatever else plays, unless dictation holds the
   * microphone or another of the app's players is sounding. Read every time:
   * a video or the announcer can leave the session in playback after it, or
   * switched off with its category unchanged. iOS does not say whether a
   * session is active, so `retake` asks for it even when it reads ambient.
   */
  const ensureSession = (native: CueSoundsModule, retake: boolean): void => {
    const category = native.sessionCategory()
    if (category === '' || category === PLAY_AND_RECORD) return
    if (otherAudioActive()) return
    if (retake || category !== AMBIENT) native.useAmbientSession()
  }
  const request = (native: CueSoundsModule, kind: ScoringCue): void => {
    const failed = (): void => {
      loads.set(kind, 'failed')
    }
    loads.set(kind, 'asked')
    try {
      const pcm = made.get(kind) ?? int16Of(samples(kind, SAMPLE_RATE))
      made.set(kind, pcm)
      // Nobody waits for the answer: the next calls queue behind the load.
      native.load(kind, pcm, SAMPLE_RATE).then(playable => {
        if (playable) made.delete(kind)
        else failed()
      }, failed)
    } catch {
      failed()
    }
  }
  /** Loads the cues never asked for and, with `retry`, those that failed. */
  const load = (native: CueSoundsModule, retry: boolean): void => {
    for (const kind of CUES) {
      const state = loads.get(kind)
      if (state == null || (retry && state === 'failed')) request(native, kind)
    }
  }
  /** A tap retakes the session; a cue does when the engine is new or stopped. */
  const ready = (native: CueSoundsModule, tapped: boolean): void => {
    const renewed = native.needsRebuild()
    // The new engine is made on the module's own queue: until then an answer
    // would be the old engine's.
    const running = !renewed && native.isRunning()
    // The session first: taking it can change the sound output, which makes
    // an engine made before it useless.
    ensureSession(native, tapped || !running)
    if (renewed) native.rebuild()
    // A cue plays inside a frame, so only a tap tries a failed load again.
    load(native, tapped)
    if (!running) native.start()
  }
  return {
    // Loading touches neither the audio session nor the engine.
    prepare() {
      attempt(native => {
        load(native, true)
      })
    },
    unlock() {
      attempt(native => {
        ready(native, true)
      })
    },
    setEnabled(value) {
      enabled = value
      if (!value)
        attempt(native => {
          native.stop()
        })
    },
    stop() {
      attempt(native => {
        native.stop()
      })
    },
    cue(kind) {
      if (!enabled) return
      attempt(native => {
        ready(native, false)
        native.play(kind, voice)
        voice = (voice + 1) % VOICES
      })
    }
  }
}

/** The app's players that sound on a phone, which the cues must not cut off. */
const sounding = new Set<string>()

/** Says whether one of the app's players is sounding now. */
export function setOtherAudio(source: string, active: boolean): void {
  if (active) sounding.add(source)
  else sounding.delete(source)
}

export function otherAudioSounding(): boolean {
  return sounding.size > 0
}
