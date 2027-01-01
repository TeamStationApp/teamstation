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
import { scriptLiteral } from '../../../rigs/pageScript'

type Json = Record<string, unknown>

/** The page a browser surface asks for: its size, pixel scale and pointer. */
export interface WebFrame {
  width: number
  height: number
  dpr: number
  coarse: boolean
}

/** What the steps use of the chat UI. */
export type WebUi = Pick<
  Chat2UI,
  'coldOpen' | 'deadline' | 'dom' | 'fixture' | 'steps' | 'surface'
>

export interface WebSteps {
  /**
   * Opens `path` in a fresh document; `beforeLaunch` runs between the old
   * document and the new one. It returns once the new document has loaded;
   * after a `beforeLaunch`, the page's requests may still be under way.
   */
  coldOpen: Chat2UI['coldOpen']
  resize: (width: number, height: number) => Promise<void>
  captureImage: (destination: string) => Promise<Json>
  variant: (name: string, sweep: () => Promise<void>) => Promise<void>
  withoutWasm: (check: () => Promise<void>) => Promise<void>
  /** Submits the sign-in form again while the API refuses it as busy; it answers how often. */
  submitWhileBusy: () => Promise<number>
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

/** What the page answers of its password sign-in. */
export interface SignInRead {
  /** Whether the form still shows. */
  form: boolean
  /** Whether the API refused it for having every password job taken (`src/server/auth/passwords.ts`). */
  busy: boolean
  /** Whether its password field has the keyboard. */
  focused: boolean
}

/**
 * Page code, sent as source: it closes over nothing and uses no `?.` or `??`.
 * `refocus` gives the password field of a refused form the keyboard again: a
 * one-line field lets go of it at the Enter that submits it, and an Enter
 * after that reaches no form.
 */
export function signInInPage(refocus: boolean): SignInRead {
  const field = document.querySelector<HTMLInputElement>('input[type=password]')
  const busy = document.body.innerText.includes('Password verification is busy')
  if (refocus && busy && field !== null) field.focus()
  return {
    form: field !== null,
    busy,
    focused: field !== null && document.activeElement === field
  }
}

const readSignIn = async (
  ui: Pick<Chat2UI, 'dom'>,
  refocus: boolean
): Promise<Json> =>
  await ui.dom(
    // A bundler's keep-names transform wraps names in `__name(…)`; the page has no such helper.
    `const __name=target=>target;return (${signInInPage.toString()})(${String(refocus)})`
  )

/**
 * Submits the page's sign-in again for as long as the API refuses it as busy,
 * as parallel rows make it; it answers how often. The form going away ends
 * it. Any other answer, or `budgetMs` spent, is left for the caller to find.
 */
export async function submitWhileBusy(
  ui: Pick<Chat2UI, 'dom'>,
  submit: () => Promise<unknown>,
  { budgetMs = 30_000, pauseMs = 1000 } = {}
): Promise<number> {
  const end = Date.now() + budgetMs
  let again = 0
  while (Date.now() < end) {
    const { form, busy } = await readSignIn(ui, false)
    if (form !== true) break
    if (busy === true) {
      // Spread out, so rows refused together do not come back together.
      await new Promise(resolve =>
        setTimeout(resolve, pauseMs * (1 + Math.random()))
      )
      // The page may have signed in during the wait: read it again, so the
      // press never lands on what came after the form.
      const now = await readSignIn(ui, true)
      if (now.busy === true && now.focused === true) {
        await submit()
        again++
      }
    }
    await new Promise(resolve => setTimeout(resolve, pauseMs / 4))
  }
  return again
}

/** Mason's steps of a pointer held between them, which only a browser has. */
export type PointerSteps = Record<
  'pointerDown' | 'pointerMove' | 'pointerUp',
  (at: { x?: number; y?: number; pointerType: 'touch' }) => Promise<unknown>
>

/** How many moves a finger's stroke is made of. */
const STROKE_MOVES = 8

/**
 * One stroke of a finger down the middle of a touch page. Mason's `swipe` is
 * a mouse drag in a browser, which scrolls nothing. From its own start it
 * stays clear of the bars at the page's top and bottom; from any other it is
 * cut short a tenth of the height before the page's edge.
 */
export async function fingerSwipe(
  m: PointerSteps,
  frame: Pick<WebFrame, 'width' | 'height'>,
  { direction, duration }: { direction: 'UP' | 'DOWN'; duration: number },
  start: { x: number; y: number } = {
    x: Math.round(frame.width / 2),
    y: Math.round(frame.height * (direction === 'DOWN' ? 0.3 : 0.7))
  }
): Promise<void> {
  const { x } = start
  const travel = frame.height * (direction === 'DOWN' ? 0.4 : -0.4)
  const end = Math.min(
    Math.max(start.y + travel, frame.height * 0.1),
    frame.height * 0.9
  )
  const y = (part: number): number =>
    Math.round(start.y + (end - start.y) * part)
  await m.pointerDown({ x, y: y(0), pointerType: 'touch' })
  for (let move = 1; move <= STROKE_MOVES; move++) {
    await new Promise(resolve => setTimeout(resolve, duration / STROKE_MOVES))
    await m.pointerMove({ x, y: y(move / STROKE_MOVES), pointerType: 'touch' })
  }
  await m.pointerUp({ pointerType: 'touch' })
}

/**
 * Page code, sent as source: it closes over nothing and uses no `?.` or `??`.
 * A point on a message's own text in the page's upper half, under no button;
 * none when the page shows none there.
 */
export function textPointInPage(): { x?: number; y?: number } {
  const list = document.querySelector('[data-testid="chat-message-history"]')
  for (
    let y = Math.round(window.innerHeight * 0.2);
    y < window.innerHeight * 0.5;
    y += 10
  ) {
    for (const part of [0.5, 0.3, 0.65]) {
      const x = Math.round(window.innerWidth * part)
      const hit = document.elementFromPoint(x, y)
      if (
        hit !== null &&
        list !== null &&
        list.contains(hit) &&
        hit.closest('[data-testid^="chat-bubble-"]') !== null &&
        hit.closest('button') === null
      )
        return { x, y }
    }
  }
  return {}
}

/**
 * Where a finger lands on a message's text. A stroke that starts on a button
 * in a message scrolls the list too, but the app does not take it for the
 * reader's scroll, so a check of that scroll starts on text.
 */
export async function textPoint(
  ui: Pick<Chat2UI, 'dom'>
): Promise<{ x: number; y: number }> {
  const { x, y } = await ui.dom(
    // A bundler's keep-names transform wraps names in `__name(…)`; the page has no such helper.
    `const __name=target=>target;return (${textPointInPage.toString()})()`
  )
  assert(
    typeof x === 'number' && typeof y === 'number',
    'Message text under no button required for the stroke'
  )
  return { x, y }
}

/** Where the page is: its document's origin and state, whether it is the browser's own error page, and that page's words. */
const READ_DOCUMENT =
  'const failed=location.protocol==="chrome-error:";return {origin:location.origin,state:document.readyState,failed,left:window.__coldOpenLeft===true,words:failed&&document.body!==null?document.body.innerText:""}'

/**
 * Has the page, which is at about:blank, open `link`, and returns once the
 * new document has loaded. Unlike `openLink`, it does not wait for the page's
 * requests to end. A script that fails, or has no answer within `answerMs`,
 * ends nothing: the page is read again. A page is navigated once more when it
 * stays for `againMs` at any error page of the browser, or at about:blank with
 * no mark of the script, which then never ran; one that stays so after that
 * too throws an error that is no failed check of the app. So does `limitMs`
 * spent, as for a page the script marked that never leaves. It answers how
 * often it navigated.
 */
export async function openFromPage(
  ui: Pick<Chat2UI, 'dom' | 'deadline'>,
  link: string,
  { limitMs = 30_000, answerMs = 5000, pauseMs = 200, againMs = 2000 } = {}
): Promise<number> {
  const { origin } = new URL(link)
  const end = Date.now() + limitMs
  const ask = async (script: string): Promise<Json> => {
    const ms = Math.max(0, Math.min(answerMs, end - Date.now()))
    return await ui.dom(
      script,
      AbortSignal.any([ui.deadline, AbortSignal.timeout(ms)])
    )
  }
  let navigations = 0
  let navigateAt = 0
  let read: Json | undefined
  let failure: string | undefined
  while (Date.now() < end) {
    ui.deadline.throwIfAborted()
    const due = Date.now() >= navigateAt
    if (due && navigations === 2)
      throw new Error(
        `The navigation to ${link} failed twice: ${failure ?? 'the page did not leave about:blank'}`
      )
    let stays = false
    try {
      if (due) {
        navigateAt = Infinity
        navigations++
        // Scheduled, so the script answers before its document goes. The mark
        // tells a page that is being left from one that stays.
        await ask(
          `window.__coldOpenLeft=true;setTimeout(()=>{location.assign(${scriptLiteral(link)})},0);return {opening:true}`
        )
      }
      read = await ask(READ_DOCUMENT)
      if (read.state === 'complete') {
        // A page that loaded just before the second navigation is being left too.
        if (read.origin === origin && read.left !== true) return navigations
        stays =
          (read.failed === true || read.origin === 'null') && read.left !== true
        if (read.failed === true)
          failure =
            /ERR_[A-Z_]+/.exec(String(read.words))?.[0] ??
            'the browser shows its error page'
      }
    } catch (error) {
      // A script fails when its document goes: the next read is of the new one.
      failure = String(error)
    }
    navigateAt = stays ? Math.min(navigateAt, Date.now() + againMs) : Infinity
    await new Promise(resolve => setTimeout(resolve, pauseMs))
  }
  throw new Error(
    `The navigation to ${link} did not load within ${limitMs} ms; last read: ${JSON.stringify(read)}; last failure: ${failure ?? 'none'}`
  )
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
  // The class's own, taken before these steps replace it on `ui`.
  const openAndSettle = ui.coldOpen.bind(ui)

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
    coldOpen: async (path, beforeLaunch) => {
      if (beforeLaunch == null) {
        await openAndSettle(path)
        return
      }
      // `beforeLaunch` may have the page's first requests held. `openLink`
      // waits 5 s for a page's requests to end, and the app shows itself
      // offline once one has had no answer for 10 s (`REQUEST_DEADLINE_MS`):
      // the page opens the link itself, so the check has that time. A held
      // request does not keep the document from loading.
      const at = new Date().toISOString()
      await m.openLink({ link: 'about:blank' })
      await beforeLaunch()
      const navigations = await openFromPage(
        ui,
        ui.fixture.webUrl.replace(/\/$/, '') + path
      )
      ui.steps.push({
        name: 'Real cold workspace lifecycle',
        at,
        platform: ui.surface,
        path,
        keysReset: false,
        navigations
      })
    },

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
    },

    submitWhileBusy: async () =>
      await submitWhileBusy(ui, async () => await m.pressKey({ key: 'ENTER' }))
  }
}
