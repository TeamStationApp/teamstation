import type { ScoringAudio, ScoringCue } from './scoringAudioTypes'
import { cueSamples } from './scoringCueSamples'

const CUES: ScoringCue[] = ['swish', 'pop', 'bat']
/** The field cues in the browser, from the shared samples. */
export function makeScoringAudio(
  createContext: () => AudioContext = () => new AudioContext()
): ScoringAudio {
  let context: AudioContext | undefined
  let enabled = true
  // The resume the first gesture started: the press that unlocks the sound
  // also cues it (a pitch's release), before the context is running.
  let resuming: Promise<void> | undefined
  // The one cue waiting on that resume: the latest, so a browser that holds
  // the resume plays a single sound when it lets go, never a stale burst. A
  // stop drops it with the rest.
  let waiting: ScoringCue | undefined
  const voices = new Set<AudioBufferSourceNode>()
  const buffers = new Map<ScoringCue, AudioBuffer>()
  const stop = (): void => {
    waiting = undefined
    for (const voice of voices) {
      try {
        voice.stop()
        voice.disconnect()
      } catch {
        /* Already ended. */
      }
    }
    voices.clear()
  }
  const bufferOf = (kind: ScoringCue, audio: AudioContext): AudioBuffer => {
    let buffer = buffers.get(kind)
    if (buffer == null) {
      const samples = cueSamples(kind, audio.sampleRate)
      buffer = audio.createBuffer(1, samples.length, audio.sampleRate)
      buffer.getChannelData(0).set(samples)
      buffers.set(kind, buffer)
    }
    return buffer
  }
  const play = (kind: ScoringCue, audio: AudioContext): void => {
    try {
      if (voices.size >= 4) stop()
      const source = audio.createBufferSource()
      source.buffer = bufferOf(kind, audio)
      source.connect(audio.destination)
      voices.add(source)
      source.onended = () => {
        voices.delete(source)
        source.disconnect()
      }
      source.start()
    } catch {
      /* Sound failure never blocks scoring. */
    }
  }
  return {
    // A context made without a gesture stays suspended until `unlock`.
    prepare() {
      try {
        context ??= createContext()
        for (const kind of CUES) bufferOf(kind, context)
      } catch {
        /* Made on the gesture instead. */
      }
    },
    unlock() {
      try {
        context ??= createContext()
        if (context.state === 'suspended')
          resuming = context.resume().catch(() => undefined)
      } catch {
        /* Retry on a later user gesture. */
      }
    },
    setEnabled(value) {
      enabled = value
      if (!value) stop()
    },
    stop,
    cue(kind) {
      const audio = context
      if (!enabled || audio == null) return
      if (audio.state === 'running') {
        play(kind, audio)
        return
      }
      // A cue waits only on a gesture's resume; none plays before a gesture.
      if (resuming == null) return
      const first = waiting == null
      waiting = kind
      if (first)
        resuming
          .then(() => {
            const latest = waiting
            waiting = undefined
            if (latest != null && enabled && audio.state === 'running')
              play(latest, audio)
          })
          .catch(() => undefined)
    }
  }
}
export const scoringAudio = makeScoringAudio()
