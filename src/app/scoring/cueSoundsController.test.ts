import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  type CueSoundsModule,
  makeNativeScoringAudio,
  otherAudioSounding,
  SAMPLE_RATE,
  setOtherAudio
} from './cueSoundsController'
import { cueSamples, int16Of } from './scoringCueSamples'

/** The native module in memory: every call, and a session to play with. */
class FakeCueSounds implements CueSoundsModule {
  calls: string[] = []
  loaded: Record<string, { samples: readonly number[]; rate: number }> = {}
  category = 'AVAudioSessionCategorySoloAmbient'
  running = false
  throwing = false
  stale = false
  startFails = false
  playThrows = false
  /** How a load of each cue goes, when not well. */
  loads: Record<string, 'false' | 'rejects' | 'throws' | undefined> = {}

  private call(name: string): void {
    this.calls.push(name)
    if (this.throwing) throw new Error('Native failure')
  }

  // eslint-disable-next-line @typescript-eslint/promise-function-async -- a native call can throw before it answers
  load(
    kind: string,
    samples: readonly number[],
    sampleRate: number
  ): Promise<boolean> {
    this.call(`load ${kind}`)
    this.loaded[kind] = { samples, rate: sampleRate }
    const how = this.loads[kind]
    if (how === 'throws') throw new Error('Native failure')
    if (how === 'rejects') return Promise.reject(new Error('Native failure'))
    return Promise.resolve(how !== 'false')
  }

  play(kind: string, voice: number): void {
    this.call(`play ${kind} ${voice}`)
    if (this.playThrows) throw new Error('Native failure')
  }

  stop(): void {
    this.call('stop')
  }

  isRunning(): boolean {
    this.call('isRunning')
    return this.running
  }

  start(): void {
    this.call('start')
    this.running = !this.startFails
  }

  sessionCategory(): string {
    this.call('sessionCategory')
    return this.category
  }

  useAmbientSession(): void {
    this.call('useAmbientSession')
    this.category = 'AVAudioSessionCategoryAmbient'
  }

  needsRebuild(): boolean {
    return this.stale
  }

  /** Leaves `running` alone: the module can still answer for the old engine. */
  rebuild(): void {
    this.call('rebuild')
    this.stale = false
  }
}

/** Lets the answers of the loads asked for arrive. */
const answered = async (): Promise<void> => {
  await new Promise(resolve => setImmediate(resolve))
}

describe('field cues on a phone', function () {
  it('is silent with no native module', function () {
    const audio = makeNativeScoringAudio(null)
    expect(() => {
      audio.unlock()
      audio.cue('pop')
      audio.setEnabled(false)
      audio.stop()
    }).not.throws()
  })

  it('asks for an ambient session, loads every cue once and starts the engine on the first unlock', function () {
    const native = new FakeCueSounds()
    const audio = makeNativeScoringAudio(native)
    audio.unlock()
    expect(native.calls).deep.equals([
      'isRunning',
      'sessionCategory',
      'useAmbientSession',
      'load swish',
      'load pop',
      'load bat',
      'start'
    ])
    expect(native.loaded.pop).deep.equals({
      samples: int16Of(cueSamples('pop', SAMPLE_RATE)),
      rate: SAMPLE_RATE
    })
    native.calls = []
    audio.unlock()
    expect(native.calls).deep.equals([
      'isRunning',
      'sessionCategory',
      'useAmbientSession'
    ])
  })

  it('loads the cues with the screen, touching neither the session nor the engine, and only once', function () {
    const native = new FakeCueSounds()
    const audio = makeNativeScoringAudio(native)
    audio.prepare()
    expect(native.calls).deep.equals(['load swish', 'load pop', 'load bat'])
    native.calls = []
    audio.prepare()
    audio.unlock()
    expect(native.calls).deep.equals([
      'isRunning',
      'sessionCategory',
      'useAmbientSession',
      'start'
    ])
    const failing = new FakeCueSounds()
    failing.throwing = true
    expect(() => {
      makeNativeScoringAudio(failing).prepare()
    }).not.throws()
    expect(() => {
      makeNativeScoringAudio(null).prepare()
    }).not.throws()
  })

  it('plays each cue on the next of four voices, and nothing while disabled', function () {
    const native = new FakeCueSounds()
    const audio = makeNativeScoringAudio(native)
    for (const kind of ['swish', 'pop', 'bat', 'swish', 'pop'] as const)
      audio.cue(kind)
    expect(native.calls.filter(call => call.startsWith('play'))).deep.equals([
      'play swish 0',
      'play pop 1',
      'play bat 2',
      'play swish 3',
      'play pop 0'
    ])
    native.calls = []
    // Muting the game stops the cues only: a walk-up song sounding stays so.
    setOtherAudio('walkUp', true)
    audio.setEnabled(false)
    expect(otherAudioSounding()).equals(true)
    setOtherAudio('walkUp', false)
    audio.cue('bat')
    expect(native.calls).deep.equals(['stop'])
    audio.setEnabled(true)
    audio.cue('bat')
    expect(native.calls.at(-1)).equals('play bat 1')
    audio.stop()
    expect(native.calls.at(-1)).equals('stop')
  })

  it('takes the session again on a tap, before the engine starts, though it already reads ambient', function () {
    const native = new FakeCueSounds()
    const audio = makeNativeScoringAudio(native)
    audio.unlock()
    native.running = false
    native.calls = []
    audio.unlock()
    expect(native.calls).deep.equals([
      'isRunning',
      'sessionCategory',
      'useAmbientSession',
      'start'
    ])
  })

  it('takes the session and restarts an engine a call stopped before the next cue', function () {
    const native = new FakeCueSounds()
    const audio = makeNativeScoringAudio(native)
    audio.unlock()
    native.running = false
    native.calls = []
    audio.cue('pop')
    expect(native.calls).deep.equals([
      'isRunning',
      'sessionCategory',
      'useAmbientSession',
      'start',
      'play pop 0'
    ])
  })

  it('makes no session call for a cue while the session reads ambient and the engine runs', function () {
    const native = new FakeCueSounds()
    const audio = makeNativeScoringAudio(native)
    audio.unlock()
    native.calls = []
    audio.cue('pop')
    expect(native.calls).deep.equals([
      'isRunning',
      'sessionCategory',
      'play pop 0'
    ])
  })

  // After a reset the old engine can still say it runs; a new output stops it.
  for (const [change, running, category] of [
    ['a media services reset', true, 'AVAudioSessionCategorySoloAmbient'],
    ['a change of the sound output', false, 'AVAudioSessionCategoryAmbient']
  ] as const) {
    it(`makes a new engine on the tap after ${change}, once, and loads nothing again`, function () {
      const native = new FakeCueSounds()
      const audio = makeNativeScoringAudio(native)
      audio.unlock()
      native.stale = true
      native.running = running
      native.category = category
      native.calls = []
      audio.unlock()
      audio.cue('pop')
      expect(native.calls).deep.equals([
        'sessionCategory',
        'useAmbientSession',
        'rebuild',
        'start',
        'isRunning',
        'sessionCategory',
        'play pop 0'
      ])
      native.calls = []
      audio.unlock()
      expect(native.calls).deep.equals([
        'isRunning',
        'sessionCategory',
        'useAmbientSession'
      ])
    })
  }

  it('makes a new engine for a cue with no tap before it', function () {
    const native = new FakeCueSounds()
    const audio = makeNativeScoringAudio(native)
    audio.unlock()
    native.stale = true
    native.calls = []
    audio.cue('pop')
    expect(native.calls).deep.equals([
      'sessionCategory',
      'useAmbientSession',
      'rebuild',
      'start',
      'play pop 0'
    ])
  })

  it('makes a new engine during dictation and leaves its session alone', function () {
    const native = new FakeCueSounds()
    const audio = makeNativeScoringAudio(native)
    audio.unlock()
    native.stale = true
    native.category = 'AVAudioSessionCategoryPlayAndRecord'
    native.calls = []
    audio.unlock()
    expect(native.calls).deep.equals(['sessionCategory', 'rebuild', 'start'])
  })

  it('tries an engine that will not start once a tap and once a cue, making and loading nothing again', function () {
    const native = new FakeCueSounds()
    native.startFails = true
    const audio = makeNativeScoringAudio(native)
    for (let tap = 0; tap < 10; tap++) {
      audio.unlock()
      audio.cue('swish')
      audio.cue('pop')
    }
    const count = (name: string): number =>
      native.calls.filter(call => call === name).length
    expect(count('rebuild')).equals(0)
    expect(count('start')).equals(30)
    expect(count('useAmbientSession')).equals(30)
    for (const kind of ['swish', 'pop', 'bat'])
      expect(count(`load ${kind}`)).equals(1)
  })

  for (const how of ['false', 'rejects', 'throws'] as const) {
    it(`loads a cue again on the next tap, and not for a cue, when its load ${how === 'false' ? 'answers false' : how}`, async function () {
      const native = new FakeCueSounds()
      const audio = makeNativeScoringAudio(native)
      native.loads.pop = how
      audio.prepare()
      await answered()
      const loads = (): string[] =>
        native.calls.filter(call => call.startsWith('load'))
      expect(loads()).deep.equals(['load swish', 'load pop', 'load bat'])
      native.calls = []
      audio.cue('pop')
      await answered()
      expect(loads()).deep.equals([])
      expect(native.calls.at(-1)).equals('play pop 0')
      native.loads = {}
      audio.unlock()
      await answered()
      expect(loads()).deep.equals(['load pop'])
      audio.unlock()
      await answered()
      expect(loads()).deep.equals(['load pop'])
    })
  }

  it('asks for a cue that never loads once a tap', async function () {
    const native = new FakeCueSounds()
    const audio = makeNativeScoringAudio(native)
    native.loads.bat = 'false'
    for (let tap = 0; tap < 10; tap++) {
      audio.unlock()
      await answered()
      audio.cue('swish')
      audio.cue('bat')
      await answered()
    }
    const count = (name: string): number =>
      native.calls.filter(call => call === name).length
    expect(count('load bat')).equals(10)
    expect(count('load swish')).equals(1)
    expect(count('load pop')).equals(1)
  })

  it('makes the samples of a cue once, however often its load is tried again', async function () {
    const native = new FakeCueSounds()
    const made: string[] = []
    const audio = makeNativeScoringAudio(native, undefined, (kind, rate) => {
      made.push(kind)
      return cueSamples(kind, rate)
    })
    native.loads.bat = 'false'
    for (let tap = 0; tap < 3; tap++) {
      audio.unlock()
      await answered()
    }
    const first = native.loaded.bat.samples
    native.loads = {}
    audio.unlock()
    await answered()
    expect(made).deep.equals(['swish', 'pop', 'bat'])
    expect(native.calls.filter(call => call === 'load bat').length).equals(4)
    expect(native.loaded.bat.samples).equals(first)
  })

  it('does not load a cue again because it could not be played', async function () {
    const native = new FakeCueSounds()
    const audio = makeNativeScoringAudio(native)
    audio.unlock()
    await answered()
    native.playThrows = true
    audio.cue('pop')
    native.playThrows = false
    native.calls = []
    audio.unlock()
    audio.cue('pop')
    expect(native.calls).includes('play pop 0')
    expect(native.calls).not.includes('load pop')
  })

  it('makes the next native call before a load has answered', function () {
    const native = new FakeCueSounds()
    native.load = async kind => {
      native.calls.push(`load ${kind}`)
      return await new Promise<boolean>(() => undefined)
    }
    makeNativeScoringAudio(native).cue('bat')
    expect(native.calls.slice(-5)).deep.equals([
      'load swish',
      'load pop',
      'load bat',
      'start',
      'play bat 0'
    ])
  })

  it('leaves the session alone on a tap while a walk-up song sounds, during dictation and on Android', function () {
    for (const [category, walkUpPlaying] of [
      ['AVAudioSessionCategoryAmbient', true],
      ['AVAudioSessionCategoryPlayback', true],
      ['AVAudioSessionCategoryPlayAndRecord', false],
      ['', false]
    ] as const) {
      const native = new FakeCueSounds()
      native.category = category
      const audio = makeNativeScoringAudio(native, () => walkUpPlaying)
      audio.unlock()
      audio.unlock()
      expect(native.calls).not.includes('useAmbientSession')
      expect(native.calls).includes('start')
    }
  })

  it('takes the session back to ambient after a video or the announcer, unless another player is sounding', function () {
    const native = new FakeCueSounds()
    let walkUpPlaying = false
    const audio = makeNativeScoringAudio(native, () => walkUpPlaying)
    audio.unlock()
    native.category = 'AVAudioSessionCategoryPlayback'
    native.calls = []
    audio.cue('pop')
    expect(native.calls).includes('useAmbientSession')
    native.category = 'AVAudioSessionCategoryPlayback'
    walkUpPlaying = true
    native.calls = []
    audio.cue('pop')
    expect(native.calls).not.includes('useAmbientSession')
    expect(native.category).equals('AVAudioSessionCategoryPlayback')
  })

  it('leaves dictation’s session and Android’s alone', function () {
    for (const category of ['AVAudioSessionCategoryPlayAndRecord', '']) {
      const native = new FakeCueSounds()
      native.category = category
      makeNativeScoringAudio(native).cue('bat')
      expect(native.calls).not.includes('useAmbientSession')
      expect(native.calls).includes('play bat 0')
    }
  })

  it('never throws when the native module does', function () {
    const native = new FakeCueSounds()
    native.throwing = true
    const audio = makeNativeScoringAudio(native)
    expect(() => {
      audio.unlock()
      audio.cue('swish')
      audio.setEnabled(false)
      audio.stop()
    }).not.throws()
  })

  it('knows when one of the app’s players is sounding', function () {
    expect(otherAudioSounding()).equals(false)
    setOtherAudio('walkUp', true)
    setOtherAudio('narration', true)
    expect(otherAudioSounding()).equals(true)
    setOtherAudio('walkUp', false)
    expect(otherAudioSounding()).equals(true)
    setOtherAudio('narration', false)
    expect(otherAudioSounding()).equals(false)
  })
})
