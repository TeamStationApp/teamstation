import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { after, describe, it } from 'mocha'

import type { HarnessContext } from '../../../core/spec'
import type { Chat2Fixture } from '../../../fixtures/chat2Fixture'
import type { AndroidCaptureIme } from '../../../rigs/chat2Maestro'
import type { ImeMode, ImeObservation } from './androidIme'
import { conversationUi, WEB_SURFACES } from './conversationUi'

/** Mason 2.1.0's keyboardVisible answers on a 1080 x 2400 Android phone. */
const FRAME = { x: 0, y: 1496, width: 1080, height: 904 }
const SHOWN = { visible: true, state: 'shown', frame: FRAME, bottomInset: 904 }
const HIDDEN = { visible: false, state: 'hidden', bottomInset: 0 }
const ANIMATING = { visible: false, state: 'animating', bottomInset: 0 }

interface ImeUi {
  observeAndroidIme: (
    options: { signal?: AbortSignal; timeoutMs?: number },
    mode: ImeMode
  ) => Promise<ImeObservation>
  readAndroidIme: () => Promise<{
    bounds: unknown
    rawPath: string
    viewport: unknown
  }>
  readAndroidImeState: () => Promise<AndroidCaptureIme>
  steps: Array<Record<string, unknown>>
}

describe('conversationUi: the Android IME from Mason keyboardVisible', function () {
  const runDir = mkdtempSync(join(tmpdir(), 'conversation-ui-'))
  after(function () {
    rmSync(runDir, { recursive: true, force: true })
  })

  /** The chat UI on a fake Android phone answering `answers` in turn, the last one after. */
  async function phoneUi(
    answers: unknown[]
  ): Promise<{ ui: ImeUi; reads: () => number }> {
    let reads = 0
    const phone = {
      platformInfo: async () => ({
        platform: 'android',
        screenWidth: 1080,
        screenHeight: 2400
      }),
      command: async () => answers[Math.min(reads++, answers.length - 1)]
    }
    const ctx = {
      runDir,
      stack: { origin: 'https://stack.example.test' },
      attached: (role: string) => {
        expect(role).equals('phone')
        return phone
      }
    } as unknown as HarnessContext
    const fixture = {
      devices: { android: { physical: true } }
    } as unknown as Chat2Fixture
    const { ui } = await conversationUi(
      ctx,
      fixture,
      'android',
      'header-and-composer'
    )
    return { ui: ui as unknown as ImeUi, reads: () => reads }
  }

  it('reads again while the keyboard animates, then answers it open', async function () {
    const { ui, reads } = await phoneUi([ANIMATING, SHOWN])
    const observed = await ui.observeAndroidIme({}, 'open')
    expect(reads()).equals(2)
    expect(observed.bounds).deep.equals(FRAME)
    expect(observed.state).deep.equals({
      state: 'open',
      keyboard: FRAME,
      flags: SHOWN
    })
    expect(observed.viewport).deep.equals({ width: 1080, height: 2400 })
    expect(JSON.parse(readFileSync(observed.rawPath, 'utf8'))).deep.equals(
      SHOWN
    )
    expect(observed.rawPath.startsWith(join(runDir, 'chat-ui'))).equals(true)
    expect(ui.steps.at(-1)).deep.includes({
      name: 'Android IME read from Mason keyboardVisible',
      outcome: 'passed',
      reads: 2,
      rawPath: observed.rawPath
    })
  })

  it('fails a keyboard still animating at the call’s limit', async function () {
    const { ui, reads } = await phoneUi([ANIMATING])
    const error = await ui
      .observeAndroidIme({ timeoutMs: 350 }, 'open')
      .catch((caught: unknown) => caught)
    expect((error as Error).message).equals(
      'Android IME still animating after 350 ms'
    )
    expect(reads()).greaterThan(1)
  })

  it('answers a hidden keyboard as already closed', async function () {
    const { ui } = await phoneUi([HIDDEN])
    expect(await ui.readAndroidImeState()).deep.equals({
      state: 'already-closed',
      flags: HIDDEN
    })
  })

  it('re-reads a keyboard Mason reports hidden right after the tap on a physical phone', async function () {
    const { ui, reads } = await phoneUi([HIDDEN, SHOWN])
    const read = await ui.readAndroidIme()
    expect(reads()).equals(2)
    expect(read.bounds).deep.equals(FRAME)
    expect(JSON.parse(readFileSync(read.rawPath, 'utf8'))).deep.equals(SHOWN)
  })
})

describe('conversationUi: the page of a Mason browser', function () {
  const runDir = mkdtempSync(join(tmpdir(), 'conversation-ui-web-'))
  after(function () {
    rmSync(runDir, { recursive: true, force: true })
  })

  /** Opens `surface` on a fake browser whose page reads the frame it was given, with `wrong` over it. */
  async function openPage(
    surface: keyof typeof WEB_SURFACES,
    wrong: Record<string, unknown> = {}
  ): Promise<{ asked: unknown[]; sent: unknown[]; ui: any }> {
    const asked: unknown[] = []
    const sent: unknown[] = []
    let frame: Record<string, unknown> = {}
    const m = {
      openLink: async ({ link }: { link: string }) => {
        sent.push(link)
      },
      setViewport: async (value: Record<string, unknown>) => {
        sent.push(value)
        frame = value
      },
      evalBrowserScript: async ({ script }: { script: string }) => ({
        data: script.startsWith('return JSON.stringify([innerWidth')
          ? JSON.stringify([frame.width, frame.height])
          : JSON.stringify({
              width: frame.width,
              height: frame.height,
              dpr: frame.deviceScaleFactor,
              coarse: frame.mobile === true,
              scale: 1,
              ...wrong
            })
      })
    }
    const ctx = {
      runDir,
      stack: { origin: 'https://stack.example.test' },
      browser: async (...args: unknown[]) => {
        asked.push(...args)
        return {
          m,
          get page() {
            throw new Error('a Mason browser has no page')
          }
        }
      }
    } as unknown as HarnessContext
    const { ui } = await conversationUi(
      ctx,
      { webUrl: 'https://stack.example.test/' } as unknown as Chat2Fixture,
      surface,
      'E1'
    )
    return { asked, sent, ui }
  }

  for (const [surface, { width, height, coarse }] of Object.entries(
    WEB_SURFACES
  ))
    it(`opens ${surface} at its size, two pixels to the point`, async function () {
      const { asked, sent, ui } = await openPage(
        surface as keyof typeof WEB_SURFACES
      )
      expect(asked).deep.equals([
        { width, height },
        {
          observeNetwork: true,
          ...(coarse ? { touch: { width, height } } : {})
        }
      ])
      expect(sent).deep.equals([
        'https://stack.example.test/',
        {
          width,
          height,
          deviceScaleFactor: 2,
          ...(coarse ? { mobile: true } : {})
        }
      ])
      expect(ui.metrics()).deep.equals({ width, height, coarse, dpr: 2 })
      await ui.resize(width, 600)
      expect(ui.metrics()).deep.equals({ width, height: 600, coarse, dpr: 2 })
    })

  for (const wrong of [{ width: 561 }, { dpr: 1 }, { coarse: false }])
    it(`fails a page that reads ${JSON.stringify(wrong)}`, async function () {
      const error = await openPage('web-touch', wrong).catch(
        (caught: unknown) => caught
      )
      expect(String(error)).contains('differs from requested surface')
    })
})
