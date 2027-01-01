/**
 * The steps of the chat UI (`src/test/chat2Ui.ts`) that need the browser
 * itself, on a browser leased from the Mason mesh: the page's size and pixel
 * scale, its picture, and its colour scheme. `conversationUi.ts` puts them in
 * place of the class's own, which speak CDP.
 */
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import type { Chat2UI } from '../../../../src/test/chat2Ui'
import type { MaestroDevice } from '../../../core/maestro'
import { INIT_SCRIPT_GAP } from '../../../core/masonGap'
import {
  emulateMedia,
  PageSizeKept,
  resizePage
} from '../../../core/meshSession'
import { type NetworkLog, sentAmong } from '../../../core/networkLog'
import { BlockedError } from '../../../core/result'
import { digest } from '../../../fixtures/chat2Fixture'
import { withRestore } from '../../../rigs/app/appearance'
import type { PageRequests } from '../../../rigs/chat/fixtureProxy'
import type { CaptureViewport } from '../../../rigs/chat2Maestro'

type Json = Record<string, unknown>

/** The page a browser surface asks for: its size, pixel scale and pointer. */
export interface WebFrame {
  width: number
  height: number
  dpr: number
  coarse: boolean
}

/** What the steps use of the chat UI. */
export type WebUi = Pick<Chat2UI, 'dom' | 'steps' | 'deadline' | 'surface'>

export interface WebSteps {
  resize: (width: number, height: number) => Promise<void>
  captureImage: (destination: string) => Promise<Json>
  variant: (name: string, sweep: () => Promise<void>) => Promise<void>
  withoutWasm: (check: () => Promise<void>) => Promise<void>
}

/** How long a page may take to lay itself out again at a new size: a long history relays every mounted row. */
const RESIZE_MS = 10_000

/** How long past that the last read of its size may take: a read cut off shows no size. */
const LAST_READ_MS = 5000

const PNG_SIGNATURE = '89504e470d0a1a0a'

const READ_FRAME =
  'return {width:innerWidth,height:innerHeight,dpr:devicePixelRatio,coarse:matchMedia("(pointer:coarse)").matches,scale:visualViewport===null?1:visualViewport.scale,scrollX,scrollY}'

const READ_PREFERENCES =
  'return {dark:matchMedia("(prefers-color-scheme:dark)").matches,motion:matchMedia("(prefers-reduced-motion:reduce)").matches,transparency:matchMedia("(prefers-reduced-transparency:reduce)").matches,dpr:devicePixelRatio,viewportWidth:innerWidth}'

/** Whether the page reads `frame`, not zoomed. */
function isFrame(read: Json, frame: WebFrame): boolean {
  return (
    read.width === frame.width &&
    read.height === frame.height &&
    read.dpr === frame.dpr &&
    read.coarse === frame.coarse &&
    read.scale === 1
  )
}

/**
 * Gives the page `frame`'s size and pixel scale; a touch frame is laid out as
 * a phone's. Touch itself is `ctx.browser`'s. It answers the refusal of a page
 * that kept another size, as one whose content is wider than a phone may, for
 * `refusedFrame` to judge by what the page reads.
 */
export async function framePage(
  m: MaestroDevice,
  frame: WebFrame
): Promise<PageSizeKept | undefined> {
  try {
    await resizePage(m, {
      width: frame.width,
      height: frame.height,
      deviceScaleFactor: frame.dpr,
      mobile: frame.coarse
    })
  } catch (error) {
    if (!(error instanceof PageSizeKept)) throw error
    return error
  }
}

/**
 * Throws `refusal` when the page it was about now reads the size after all:
 * Mason may still put the old size back, so nothing may pass on it. A page
 * that reads another size fails the caller's own check instead: that is the
 * app's fault, not a missing step.
 */
export function refusedFrame(
  refusal: PageSizeKept | undefined,
  matches: boolean
): void {
  if (refusal != null && matches) throw refusal
}

type Log = Pick<NetworkLog, 'mark' | 'exchanges'>

/**
 * The page's own requests to other hosts than the app's at `origin`, such as
 * a photo's, read from the network log of the browser `observe` is given. A
 * run with no browser has none. An answer of none is one the log can show:
 * it must have seen the page ask the app for something. The first `mark` that
 * finds such a request notes it for good, since a long row's log lets its
 * oldest entries go.
 */
export function pageRequests(
  origin: string
): PageRequests & { observe: (log: Log) => void } {
  const app = new URL(origin).host
  let log: Log | undefined
  let recorded = false
  return {
    observe: opened => {
      log = opened
      recorded = false
    },
    mark: async () => {
      if (log == null) return 0
      if (!recorded) {
        // A log that cannot show it here is asked again by `since`, which throws.
        const seen = await log
          .exchanges({ url: app }, { since: 0, need: 'sent' })
          .catch(() => [])
        recorded = seen.length > 0
      }
      return await log.mark()
    },
    since: async mark => {
      if (log == null) return []
      const elsewhere = {
        url: 'http',
        where: ({ url }: { url: string }) => {
          const { protocol, host } = new URL(url)
          return protocol.startsWith('http') && host !== app
        }
      }
      const sent = await log.exchanges(elsewhere, { since: mark, need: 'sent' })
      if (sent.length === 0 && !recorded) {
        await sentAmong(log, elsewhere, app, { since: 0 })
        recorded = true
      }
      return sent.map(({ method, path }) => ({ method, path }))
    }
  }
}

/** The browser's steps for `ui`, whose page was given `opened`; `onFrame` hears each size the page takes after it. */
export function webSteps(
  m: MaestroDevice,
  ui: WebUi,
  opened: WebFrame,
  onFrame: (frame: WebFrame) => void,
  { resizeMs = RESIZE_MS } = {}
): WebSteps {
  let frame = opened

  const captureFrame = async (): Promise<CaptureViewport> => {
    const read = await ui.dom(READ_FRAME)
    assert(
      ['width', 'height', 'dpr', 'scale', 'scrollX', 'scrollY'].every(key =>
        Number.isFinite(read[key])
      ) && typeof read.coarse === 'boolean',
      'Actual browser capture geometry required'
    )
    return read as unknown as CaptureViewport
  }

  return {
    resize: async (width, height) => {
      const expected = { ...frame, width, height }
      const refusal = await framePage(m, expected)
      const end = Date.now() + resizeMs
      const signal = AbortSignal.any([
        ui.deadline,
        AbortSignal.timeout(resizeMs + LAST_READ_MS)
      ])
      let actual: Json
      let matches: boolean
      for (;;) {
        actual = await ui.dom(READ_FRAME, signal)
        matches = isFrame(actual, expected)
        if (matches || refusal != null || Date.now() >= end) break
        await new Promise(resolve => setTimeout(resolve, 200))
      }
      refusedFrame(refusal, matches)
      ui.steps.push({
        name: 'Resized viewport and pointer measurements',
        outcome: matches ? 'passed' : 'failed',
        expected,
        actual
      })
      assert(matches, 'Actual resized viewport/pointer/pixel scale differs')
      frame = expected
      onFrame(expected)
    },

    captureImage: async destination => {
      const expectedRaster = {
        width: frame.width * frame.dpr,
        height: frame.height * frame.dpr
      }
      const before = await captureFrame()
      const observation: Json = {
        name: 'Read-only viewport capture observer',
        method: 'Mason screenshot of the page',
        frame,
        expectedRaster,
        before
      }
      ui.steps.push(observation)
      try {
        assert(
          isFrame(before as unknown as Json, frame),
          'Browser capture geometry differs from its measured frame'
        )
        const bytes = Buffer.from(await m.screenshot())
        const isPng = bytes.toString('hex', 0, 8) === PNG_SIGNATURE
        const rawPath = destination + (isPng ? '.raw.png' : '.raw.bin')
        writeFileSync(rawPath, bytes, { mode: 0o600, flag: 'wx' })
        const rawSha256 = digest(rawPath)
        const after = await captureFrame()
        Object.assign(observation, { rawPath, rawSha256, after })
        assert.deepEqual(
          after,
          before,
          'Read-only capture changed browser viewport, pixel scale or scroll'
        )
        assert(
          isPng &&
            bytes.length >= 24 &&
            bytes.toString('ascii', 12, 16) === 'IHDR',
          'The capture must be actual PNG bytes'
        )
        const actualRaster = {
          width: bytes.readUInt32BE(16),
          height: bytes.readUInt32BE(20)
        }
        observation.actualRaster = actualRaster
        assert.deepEqual(
          actualRaster,
          expectedRaster,
          'Viewport PNG dimensions differ from the exact measured browser raster'
        )
        writeFileSync(destination, bytes, { mode: 0o600, flag: 'wx' })
        observation.outcome = 'passed'
        return {
          rawPath,
          rawSha256,
          sha256: digest(destination),
          format: 'PNG',
          ...actualRaster,
          captureObserver: observation
        }
      } catch (error) {
        observation.outcome = 'failed'
        throw error
      }
    },

    variant: async (name, sweep) => {
      // `conversationRun.ts` blocks the variants no Mason browser takes.
      assert(
        name === 'light' || name === 'dark',
        'No browser runs the accessibility variant ' + name
      )
      const row: Json = {
        name: 'Accessibility variant',
        variant: name,
        startedAt: new Date().toISOString(),
        platform: ui.surface
      }
      const run = async (): Promise<void> => {
        await emulateMedia(m, { 'prefers-color-scheme': name })
        const actual = await ui.dom(READ_PREFERENCES)
        row.environment = actual
        assert(
          actual.dark === (name === 'dark') &&
            actual.motion === false &&
            actual.transparency === false,
          'Actual browser media preferences differ'
        )
        if (name === 'dark')
          Object.assign(row, {
            applicability: 'not-applicable',
            reason:
              'App has no public dark-theme selector; default ThemeProvider uses tsBallpark. OS-dark is applied and its actual light fallback is reviewed. Mounted tsDark component coverage is separate.',
            osPreferenceApplied: true
          })
        await sweep()
      }
      const restore = async (): Promise<void> => {
        try {
          await emulateMedia(m, { 'prefers-color-scheme': 'light' })
          row.restoredAt = new Date().toISOString()
        } catch (error) {
          row.restoreError = String(error)
          throw error
        }
      }
      try {
        await withRestore(run, restore, {
          failed: 'the browser was not put back in light'
        })
        row.outcome = 'passed'
      } catch (error) {
        row.outcome = 'failed'
        throw error
      } finally {
        ui.steps.push(row)
      }
    },

    withoutWasm: async () => {
      throw new BlockedError(INIT_SCRIPT_GAP)
    }
  }
}
