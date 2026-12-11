import { expect } from 'chai'
import { describe, it } from 'mocha'

import { makeScoringAudio } from './scoringAudio'
describe('synthesized scoring sound', function () {
  it('unlocks on a gesture, bounds voices, honors mute, and cancels outstanding sources', async function () {
    let created = 0
    let started = 0
    let stopped = 0
    let resumed = 0
    let disconnected = 0
    const sources: Array<{ onended?: () => void }> = []
    const context = {
      state: 'suspended',
      sampleRate: 8000,
      destination: {},
      resume: async () => {
        resumed++
        context.state = 'running'
      },
      createBuffer: (_channels: number, length: number) => {
        const samples = new Float32Array(length)
        return { getChannelData: () => samples }
      },
      createBufferSource: () => {
        const source = {
          onended: undefined as (() => void) | undefined,
          connect() {},
          disconnect() {
            disconnected++
          },
          start() {
            started++
          },
          stop() {
            stopped++
          },
          buffer: null
        }
        sources.push(source)
        return source
      }
    }
    const audio = makeScoringAudio(() => {
      created++
      return context as unknown as AudioContext
    })
    audio.cue('pop')
    expect(started).equals(0)
    audio.unlock()
    await Promise.resolve()
    expect(created).equals(1)
    expect(resumed).equals(1)
    for (const cue of ['swish', 'pop', 'bat', 'pop', 'swish'] as const)
      audio.cue(cue)
    expect(started).equals(5)
    expect(stopped).equals(4)
    sources.at(-1)?.onended?.()
    expect(disconnected).equals(5)
    audio.setEnabled(false)
    audio.cue('pop')
    expect(started).equals(5)
    audio.setEnabled(true)
    audio.unlock()
    audio.cue('pop')
    audio.stop()
    expect(stopped).equals(5)
  })
  it('makes the context and every cue before the first gesture, and resumes it only on one', async function () {
    let created = 0
    let buffers = 0
    let resumed = 0
    let started = 0
    const context = {
      state: 'suspended',
      sampleRate: 8000,
      destination: {},
      resume: async () => {
        resumed++
        context.state = 'running'
      },
      createBuffer: (_channels: number, length: number) => {
        buffers++
        const samples = new Float32Array(length)
        return { getChannelData: () => samples }
      },
      createBufferSource: () => ({
        connect() {},
        disconnect() {},
        start() {
          started++
        },
        stop() {},
        buffer: null
      })
    }
    const audio = makeScoringAudio(() => {
      created++
      return context as unknown as AudioContext
    })
    audio.prepare()
    audio.prepare()
    expect([created, buffers, resumed]).deep.equals([1, 3, 0])
    audio.cue('pop')
    expect(started).equals(0)
    audio.unlock()
    await Promise.resolve()
    audio.cue('pop')
    audio.cue('bat')
    expect([created, buffers, resumed, started]).deep.equals([1, 3, 1, 2])
    const failing = makeScoringAudio(() => {
      throw new Error('No device')
    })
    expect(() => {
      failing.prepare()
    }).not.throws()
  })
  it('plays the cue of the gesture that unlocks the sound once the context resumes', async function () {
    const { context, made, started, finishResume } = heldContext()
    const audio = makeScoringAudio(() => context as unknown as AudioContext)
    audio.prepare()
    const [swish] = made
    // Before any gesture nothing plays, then or later.
    audio.cue('pop')
    audio.unlock()
    audio.cue('swish')
    expect(started).deep.equals([])
    finishResume()
    await until(() => started.length === 1)
    expect(started).deep.equals([swish])
    // A cue waiting on a resume that a stop overtakes is dropped with it.
    context.state = 'suspended'
    audio.unlock()
    audio.cue('bat')
    audio.stop()
    finishResume()
    await settled()
    expect(started).deep.equals([swish])
  })
  it('plays only the latest of the cues that arrive while a resume is held', async function () {
    const { context, made, started, finishResume } = heldContext()
    const audio = makeScoringAudio(() => context as unknown as AudioContext)
    audio.prepare()
    const [, , bat] = made
    audio.unlock()
    // A browser holding the resume must not release a burst of stale sounds.
    audio.cue('swish')
    audio.cue('pop')
    audio.cue('bat')
    finishResume()
    await until(() => started.length > 0)
    await settled()
    expect(started).deep.equals([bat])
  })
  it('contains unlock and playback failures without affecting scoring', function () {
    let attempts = 0
    const audio = makeScoringAudio(() => {
      attempts++
      throw new Error('No device')
    })
    audio.unlock()
    audio.unlock()
    audio.cue('swish')
    expect(attempts).equals(2)
    const broken = makeScoringAudio(
      () =>
        ({
          state: 'running',
          createBuffer() {
            throw new Error('Lost context')
          }
        }) as unknown as AudioContext
    )
    broken.unlock()
    expect(() => {
      broken.cue('bat')
    }).not.throws()
  })
})

/** A context whose resume waits until the test finishes it, as a browser's can. */
function heldContext(): {
  context: { state: string; resume: () => Promise<void> }
  made: unknown[]
  started: unknown[]
  finishResume: () => void
} {
  const made: unknown[] = []
  const started: unknown[] = []
  let finish: () => void = () => undefined
  const context = {
    state: 'suspended',
    sampleRate: 8000,
    destination: {},
    resume: async () => {
      await new Promise<void>(resolve => {
        finish = () => {
          context.state = 'running'
          resolve()
        }
      })
    },
    createBuffer: (_channels: number, length: number) => {
      const samples = new Float32Array(length)
      const buffer = { getChannelData: () => samples, length }
      made.push(buffer)
      return buffer
    },
    createBufferSource: () => {
      const source = {
        connect() {},
        disconnect() {},
        start() {
          started.push(source.buffer)
        },
        stop() {},
        buffer: null as unknown
      }
      return source
    }
  }
  return {
    context,
    made,
    started,
    finishResume: () => {
      finish()
    }
  }
}

/** Polls `check` until it holds, failing after a deadline. */
async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 2000
  while (!check()) {
    expect(Date.now(), 'the condition never held').lessThan(deadline)
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

/**
 * Lets every promise callback a finished resume started run: they are
 * microtasks, and all of them drain before the next macrotask. An ordering
 * guarantee, not a wait on time, for checking that nothing more plays.
 */
async function settled(): Promise<void> {
  await new Promise(resolve => setImmediate(resolve))
}
