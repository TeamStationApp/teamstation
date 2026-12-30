import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { after, describe, it } from 'mocha'

import { APP_STARTED_BY_LINK } from '../../../../src/test/chat2Ui'
import type { HarnessContext } from '../../../core/spec'
import type { Chat2Fixture } from '../../../fixtures/chat2Fixture'
import type { AndroidCaptureIme } from '../../../rigs/chat2Maestro'
import type { ImeMode, ImeObservation } from './androidIme'
import { conversationUi } from './conversationUi'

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

describe('conversationUi: on a phone', function () {
  const runDir = mkdtempSync(join(tmpdir(), 'conversation-ui-'))
  after(function () {
    rmSync(runDir, { recursive: true, force: true })
  })

  /** The chat UI on a fake phone that records what it is asked. */
  async function phoneUi(
    surface: 'ios' | 'android'
  ): Promise<{ ui: any; calls: string[] }> {
    const calls: string[] = []
    const ctx = {
      runDir,
      stack: { origin: 'https://stack.example.test' },
      attached: () => ({
        platformInfo: async () => ({ platform: surface }),
        stopApp: async ({ appId }: { appId: string }) => {
          calls.push('stop ' + appId)
        }
      })
    } as unknown as HarnessContext
    const fixture = { appId: 'app.example.test' } as unknown as Chat2Fixture
    const { ui } = await conversationUi(ctx, fixture, surface, 'variants')
    Object.assign(ui, {
      openNativeLink: async (path: string) => {
        calls.push('link ' + path)
      },
      visible: async () => false
    })
    return { ui, calls }
  }

  it('starts the stopped app by a link it dropped twice, and says so', async function () {
    const { ui, calls } = await phoneUi('ios')
    await ui.open('/chat')
    expect(calls).deep.equals([
      'link /chat',
      'link /chat',
      'stop app.example.test',
      'link /chat'
    ])
    expect(ui.steps.at(-1)).deep.equals({
      name: APP_STARTED_BY_LINK,
      path: '/chat',
      outcome: 'passed'
    })
  })

  it('sets an iPhone’s variants through Mason, and no Android phone’s', async function () {
    expect((await phoneUi('ios')).ui.nativeVariant).a('function')
    expect((await phoneUi('android')).ui.nativeVariant).equals(undefined)
  })
})
