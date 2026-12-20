import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { after, describe, it } from 'mocha'

import { BlockedError } from '../../../core/result'
import {
  androidImeAnswer,
  type ImeDevice,
  keyboardData,
  NO_ANDROID_IME_FRAME,
  observeAndroidIme,
  screenOf
} from './androidIme'

/** Mason 2.1.0's answers on a 1080 x 2400 Android phone (engine androidime_test.go). */
const FRAME = { x: 0, y: 1496, width: 1080, height: 904 }
const SHOWN = { visible: true, state: 'shown', frame: FRAME, bottomInset: 904 }
const HIDDEN = { visible: false, state: 'hidden', bottomInset: 0 }
const ANIMATING = {
  visible: true,
  state: 'animating',
  frame: FRAME,
  bottomInset: 904
}
const SHOWN_NO_FRAME = { visible: false, state: 'shown', bottomInset: 0 }
const SCREEN = { width: 1080, height: 2400 }

function failure(work: () => unknown): Error {
  try {
    work()
  } catch (error) {
    return error as Error
  }
  throw new Error('expected a failure')
}

describe('androidIme: the chat2 IME contract from Mason keyboardVisible', function () {
  const runDir = mkdtempSync(join(tmpdir(), 'android-ime-'))
  after(function () {
    rmSync(runDir, { recursive: true, force: true })
  })

  it('answers shown with its frame as bounds and as the open keyboard', function () {
    for (const mode of ['open', 'state'] as const) {
      expect(androidImeAnswer(SHOWN, SCREEN, SCREEN, mode)).deep.equals({
        bounds: FRAME,
        state: { state: 'open', keyboard: FRAME, flags: SHOWN }
      })
    }
  })

  it('reads the answer inside a client data wrapper too', function () {
    expect(
      androidImeAnswer({ data: SHOWN }, SCREEN, SCREEN, 'open')
    ).deep.includes({ bounds: FRAME })
    expect(keyboardData(SHOWN)).equals(SHOWN)
    expect(failure(() => keyboardData(undefined)).message).contains(
      'gave no answer'
    )
  })

  it('scales the frame from screen pixels into the viewport', function () {
    const answer = androidImeAnswer(
      SHOWN,
      SCREEN,
      { width: 540, height: 1200 },
      'open'
    )
    expect(answer).not.equals('animating')
    const keyboard = { x: 0, y: 748, width: 540, height: 452 }
    expect((answer as { bounds: unknown }).bounds).deep.equals(keyboard)
    expect(
      (answer as { state: { keyboard: unknown } }).state.keyboard
    ).deep.equals(keyboard)
  })

  it('answers hidden and visible:false as already closed in state mode, with no bounds', function () {
    for (const hidden of [
      HIDDEN,
      { visible: false, bottomInset: 0, state: 'gone' }
    ]) {
      expect(androidImeAnswer(hidden, SCREEN, SCREEN, 'state')).deep.equals({
        state: { state: 'already-closed', flags: hidden }
      })
    }
  })

  it('fails hidden and visible:false in open mode with the IME visibility text', function () {
    for (const hidden of [HIDDEN, { visible: false, state: 'gone' }]) {
      const error = failure(() =>
        androidImeAnswer(hidden, SCREEN, SCREEN, 'open')
      )
      expect(error.message).contains('IME visibility')
      expect(error.message).contains(`(Mason: "${hidden.state}")`)
    }
  })

  it('fails an unknown state that is not visible:false in either mode', function () {
    for (const mode of ['open', 'state'] as const) {
      expect(
        failure(() =>
          androidImeAnswer(
            { visible: true, state: 'odd' },
            SCREEN,
            SCREEN,
            mode
          )
        ).message
      ).contains('IME visibility (Mason: "odd")')
    }
  })

  it('has no answer yet while the keyboard animates', function () {
    expect(androidImeAnswer(ANIMATING, SCREEN, SCREEN, 'open')).equals(
      'animating'
    )
  })

  it('fails a keyboard shown with no frame in both modes, though visible is false', function () {
    for (const mode of ['open', 'state'] as const) {
      expect(
        failure(() => androidImeAnswer(SHOWN_NO_FRAME, SCREEN, SCREEN, mode))
          .message
      ).contains('answered shown with no frame')
    }
  })

  it('reads visible false with a state other than shown as closed', function () {
    const closed = { visible: false, state: 'odd' }
    expect(androidImeAnswer(closed, SCREEN, SCREEN, 'state')).deep.equals({
      state: { state: 'already-closed', flags: closed }
    })
  })

  it('fails shown with no frame, and a frame off the screen, naming the field', function () {
    expect(
      failure(() =>
        androidImeAnswer(
          { visible: true, state: 'shown', bottomInset: 0 },
          SCREEN,
          SCREEN,
          'open'
        )
      ).message
    ).contains('shown with no frame')
    for (const frame of [
      { ...FRAME, y: 1600 },
      { ...FRAME, x: -1 },
      { ...FRAME, height: 0 },
      { ...FRAME, width: 'wide' }
    ]) {
      expect(
        failure(() =>
          androidImeAnswer({ ...SHOWN, frame }, SCREEN, SCREEN, 'state')
        ).message
      ).contains('keyboardVisible frame')
    }
  })

  it('blocks an answer with no state, a Mason before 2.1.0, as mason-gap:android-ime-frame', function () {
    const error = failure(() =>
      androidImeAnswer({ visible: true }, SCREEN, SCREEN, 'open')
    )
    expect(error).instanceOf(BlockedError)
    expect(error.message).equals(NO_ANDROID_IME_FRAME)
    expect(NO_ANDROID_IME_FRAME).match(/^mason-gap:android-ime-frame: /)
  })

  it('reads the screen size from platformInfo', function () {
    expect(screenOf({ screenWidth: 1080, screenHeight: 2400 })).deep.equals(
      SCREEN
    )
    expect(failure(() => screenOf({ platform: 'android' })).message).contains(
      'no screen size'
    )
    expect(failure(() => screenOf(undefined)).message).contains(
      'no screen size'
    )
  })

  it('blocks a device whose Mason has no keyboardVisible', async function () {
    const error = await observeAndroidIme(
      {
        platformInfo: async () => ({ screenWidth: 1080, screenHeight: 2400 }),
        command: async () => {
          throw Object.assign(new Error('UNSUPPORTED: keyboardVisible'), {
            code: 'UNSUPPORTED'
          })
        }
      },
      { runDir, mode: 'open' }
    ).catch((caught: unknown) => caught)
    expect(error).instanceOf(BlockedError)
    expect((error as Error).message).match(/^mason-gap:android-ime-frame: /)
  })

  it('sends keyboardVisible with no value and one signal for every call', async function () {
    const seen: unknown[][] = []
    const signals: AbortSignal[] = []
    await observeAndroidIme(
      {
        platformInfo: async options => {
          signals.push(options.signal)
          return { screenWidth: 1080, screenHeight: 2400 }
        },
        command: async (name, value, options) => {
          seen.push([name, value])
          signals.push(options.signal)
          return SHOWN
        }
      },
      { runDir, mode: 'open' }
    )
    expect(seen).deep.equals([['keyboardVisible', undefined]])
    expect(signals).lengthOf(2)
    expect(signals[0]).instanceOf(AbortSignal)
    expect(signals[1]).equals(signals[0])
  })

  /** A read that answers only when its signal aborts, with Mason's abort. */
  function hangs(): ImeDevice {
    return {
      platformInfo: async () => ({ screenWidth: 1080, screenHeight: 2400 }),
      command: async (_name, _value, { signal }) =>
        await new Promise((_resolve, reject) => {
          signal.addEventListener(
            'abort',
            () => {
              reject(signal.reason)
            },
            { once: true }
          )
        })
    }
  }

  it('cuts off a hung read at the limit and its margin', async function () {
    const started = Date.now()
    const error = await observeAndroidIme(hangs(), {
      runDir,
      mode: 'open',
      timeoutMs: 50,
      readMarginMs: 50
    }).catch((caught: unknown) => caught)
    expect(error).instanceOf(Error)
    expect(Date.now() - started).lessThan(1000)
  })

  it("ends a hung read when the caller's signal aborts", async function () {
    const caller = new AbortController()
    const started = Date.now()
    const pending = observeAndroidIme(hangs(), {
      runDir,
      mode: 'open',
      signal: caller.signal
    }).catch((caught: unknown) => caught)
    setTimeout(() => {
      caller.abort(new Error('caller stopped'))
    }, 20)
    const error = await pending
    expect((error as Error).message).equals('caller stopped')
    expect(Date.now() - started).lessThan(1000)
  })

  it('reports a keyboard still animating when its last read is slow', async function () {
    const steps: Array<Record<string, unknown>> = []
    const error = await observeAndroidIme(
      {
        platformInfo: async () => ({ screenWidth: 1080, screenHeight: 2400 }),
        command: async () => {
          await new Promise(resolve => setTimeout(resolve, 80))
          return ANIMATING
        }
      },
      { runDir, mode: 'open', timeoutMs: 250, steps }
    ).catch((caught: unknown) => caught)
    expect((error as Error).message).equals(
      'Android IME still animating after 250 ms'
    )
    expect(steps[0]).deep.includes({ reads: 2 })
    expect(
      JSON.parse(readFileSync(String(steps[0].rawPath), 'utf8'))
    ).deep.equals(ANIMATING)
  })

  it('reports a keyboard still animating when its next read hangs', async function () {
    const steps: Array<Record<string, unknown>> = []
    let reads = 0
    const hung = hangs()
    const error = await observeAndroidIme(
      {
        platformInfo: hung.platformInfo,
        command: async (name, value, options) => {
          reads++
          if (reads === 1) return ANIMATING
          return await hung.command(name, value, options)
        }
      },
      { runDir, mode: 'open', timeoutMs: 150, readMarginMs: 50, steps }
    ).catch((caught: unknown) => caught)
    expect((error as Error).message).contains(
      'Android IME still animating after 150 ms'
    )
    expect(steps[0]).deep.includes({ reads: 1 })
  })

  it('writes the answer it failed on and records the failure', async function () {
    const steps: Array<Record<string, unknown>> = []
    const error = await observeAndroidIme(
      {
        platformInfo: async () => ({ screenWidth: 1080, screenHeight: 2400 }),
        command: async () => HIDDEN
      },
      { runDir, mode: 'open', steps }
    ).catch((caught: unknown) => caught)
    expect((error as Error).message).contains('IME visibility')
    const step = steps[0]
    expect(step).deep.includes({ outcome: 'failed', reads: 1 })
    expect(String(step.error)).contains('IME visibility')
    expect(JSON.parse(readFileSync(String(step.rawPath), 'utf8'))).deep.equals(
      HIDDEN
    )
  })
})
