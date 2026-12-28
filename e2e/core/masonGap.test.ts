import { expect } from 'chai'
import { describe, it } from 'mocha'

import { fakeWeb, meshSession } from '../rigs/umpires/web.test'
import {
  ACCESSIBILITY_GAP,
  COVERAGE_GAP,
  FRAME_SCRIPT_GAP,
  masonCommand,
  masonGap,
  MOTION_FRAMES_GAP,
  NETWORK_LOG_GAP,
  pageFor,
  PUSH_DELIVERY_GAP,
  REDUCED_TRANSPARENCY_GAP,
  REQUEST_HOLD_GAP,
  TAB_LOG_GAP,
  WORKER_LIST_GAP
} from './masonGap'
import { BlockedError } from './result'
import type { WebSession } from './spec'

/** What `send` threw through `masonCommand`, or what it answered. */
async function outcome(
  send: () => Promise<unknown>,
  options: { commands: readonly string[]; also?: readonly RegExp[] } = {
    commands: ['setClipboard']
  }
): Promise<unknown> {
  return await masonCommand('iphone-clipboard', options, send).catch(
    (error: unknown) => error
  )
}

describe('masonGap: driver-gap reasons the runner totals', function () {
  it('builds mason-gap:<capability>: <why>', function () {
    expect(
      masonGap('background-tab', 'maestro-d drives the tab in front')
    ).equals('mason-gap:background-tab: maestro-d drives the tab in front')
  })

  it('passes a command’s answer through, from a promise or a value', async function () {
    expect(await outcome(async () => ({ ok: true }))).deep.equals({ ok: true })
    expect(
      await masonCommand('text-size', { commands: ['setTextSize'] }, () => 7)
    ).equals(7)
  })

  it('blocks on the capability when Mason cannot do the command', async function () {
    const coded = Object.assign(new Error('nope'), { code: 'UNSUPPORTED' })
    const unknown = new Error('unknown command: setClipboard')
    const missing = new TypeError('m.setClipboard is not a function')
    for (const error of [coded, unknown, missing]) {
      const said = await outcome(async () => await Promise.reject(error))
      expect(said, String(error)).instanceOf(BlockedError)
      expect((said as Error).message).equals(
        `mason-gap:iphone-clipboard: ${String(error)}`
      )
    }
    // A site's own narrow refusal, given in `also`.
    const helper = new Error('setting the clipboard needs the helper app')
    const said = await outcome(async () => await Promise.reject(helper), {
      commands: ['setClipboard'],
      also: [/helper app/]
    })
    expect(said).instanceOf(BlockedError)
    expect((said as Error).message).equals(
      'mason-gap:iphone-clipboard: Error: setting the clipboard needs the helper app'
    )
  })

  it('rethrows every other error untouched', async function () {
    const others = [
      // An unknown command it did not send is not this site's gap.
      new Error('unknown command: pasteText'),
      // A failure whose text happens to say "not supported".
      new Error('Operation not supported on socket'),
      new Error('the field did not take the text'),
      // The `also` wording without `also` given.
      new Error('setting the clipboard needs the helper app')
    ]
    for (const error of others) {
      const said = await outcome(async () => await Promise.reject(error))
      expect(said, error.message).equals(error)
    }
  })
})

describe('pageFor: the page for a read Mason cannot serve yet', function () {
  it('answers the page of a session whose getter works', function () {
    const page = { name: 'the puppeteer page' } as unknown as WebSession['page']
    expect(pageFor({ page }, NETWORK_LOG_GAP)).equals(page)
  })

  it('blocks a mesh session on the gap given, not on its missing page', function () {
    const session = meshSession(fakeWeb(''))
    for (const gap of [
      NETWORK_LOG_GAP,
      FRAME_SCRIPT_GAP,
      PUSH_DELIVERY_GAP,
      COVERAGE_GAP
    ]) {
      let said: unknown
      try {
        pageFor(session, gap)
      } catch (error) {
        said = error
      }
      expect(said).instanceOf(BlockedError)
      expect((said as Error).message).equals(gap)
    }
  })

  it('passes any other error from the getter through unchanged', function () {
    const broken = new Error('the browser went away')
    const session = {
      get page(): WebSession['page'] {
        throw broken
      }
    }
    expect(() => pageFor(session, REQUEST_HOLD_GAP)).to.throw(broken)
  })

  it('names each gap by its capability and its Mason issue', function () {
    const gaps: Array<[string, string, string]> = [
      [NETWORK_LOG_GAP, 'browser-network-log', 'mason#77'],
      [TAB_LOG_GAP, 'browser-network-log', 'mason#77'],
      [REQUEST_HOLD_GAP, 'browser-request-hold', 'mason#78'],
      [ACCESSIBILITY_GAP, 'browser-accessibility', 'mason#78'],
      [FRAME_SCRIPT_GAP, 'browser-frame-script', 'mason#118'],
      [PUSH_DELIVERY_GAP, 'browser-push', 'mason#81'],
      [COVERAGE_GAP, 'browser-coverage', 'mason#83'],
      [REDUCED_TRANSPARENCY_GAP, 'browser-emulation', 'mason#149']
    ]
    for (const [gap, capability, issue] of gaps)
      expect(gap.startsWith(`mason-gap:${capability}: ${issue}: `), gap).equals(
        true
      )
    // Merged is not released: the reason says what the row waits for.
    for (const gap of [NETWORK_LOG_GAP, TAB_LOG_GAP])
      expect(gap).includes('it waits for the next Mason release')
    // These capabilities have no Mason issue to name.
    expect(
      MOTION_FRAMES_GAP.startsWith('mason-gap:browser-screencast: ')
    ).equals(true)
    expect(
      WORKER_LIST_GAP.startsWith('mason-gap:browser-worker-list: ')
    ).equals(true)
    expect(new Set(gaps.map(([gap]) => gap)).size).equals(gaps.length)
  })
})
