import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

import type { MessageView } from '../../../src/app/chat/engine/apply'
import type { MaestroDevice } from '../../core/maestro'
import { masonGap } from '../../core/masonGap'
import { BlockedError } from '../../core/result'
import type { WebSession } from '../../core/spec'
import type { HTTPRequest, Page } from '../../core/web'
import {
  androidScopedBounds,
  flattenPublicHierarchy,
  type PublicNode
} from '../chat2Maestro'
import {
  authenticatedActor,
  type ChatLinkFixture,
  type providerFor
} from './messageLinkFixture'

/** Hold only the authenticated thumbnail lookup for this new incoming message. */
export async function receiveWithDelayedImage(
  web: WebSession | undefined,
  thumbnailId: string,
  origin: string,
  receive: () => Promise<MessageView>
): Promise<MessageView> {
  if (web == null) return await receive()
  const page = web.page
  const path = '/chat/attachments/' + encodeURIComponent(thumbnailId)
  const held: HTTPRequest[] = []
  let waiting = true
  const intercept = (request: HTTPRequest): void => {
    if (request.isInterceptResolutionHandled()) return
    const url = new URL(request.url())
    if (
      waiting &&
      request.method() === 'GET' &&
      url.origin === origin &&
      url.pathname.endsWith(path)
    )
      held.push(request)
    else request.continue().catch(() => {})
  }
  const release = async (): Promise<void> => {
    waiting = false
    await Promise.all(
      held.splice(0).map(async request => {
        await request.continue().catch(() => {})
      })
    )
  }
  await page.setRequestInterception(true)
  page.on('request', intercept)
  try {
    const received = await receive()
    const row = '[data-testid="chat-message-' + received.id + '"]'
    const image = row + ' [data-testid="chat-message-preview-thumbnail"]'
    const until = Date.now() + 10000
    while (held.length === 0 && Date.now() < until) await delay(50)
    assert(held.length > 0, 'Expected the actual recipient thumbnail request')
    assert.equal(await page.$(image), null)
    await page.$eval(row, el => {
      el.scrollIntoView({ block: 'center' })
    })
    const geometry = async (): Promise<number[]> =>
      await page.$eval(row, async el => {
        await new Promise<void>(resolve =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              resolve()
            })
          )
        )
        const rect = el.getBoundingClientRect()
        return [rect.top, rect.height]
      })
    const [top, height] = await geometry()
    assert(top < (await page.evaluate(() => innerHeight)) && top + height > 0)
    await release()
    await page.waitForSelector(image, { visible: true, timeout: 15000 })
    const [afterTop, afterHeight] = await geometry()
    assert(
      Math.abs(afterTop - top) <= 2,
      'Loading the image moved the visible incoming message'
    )
    assert(
      Math.abs(afterHeight - height) <= 2,
      'The preview changed the message height when its image arrived'
    )
    return received
  } finally {
    await release()
    page.off('request', intercept)
    await page.setRequestInterception(false)
  }
}

/** Chrome's own ids, as a phone's Chrome tab shows them. */
const CHROME = 'com.android.chrome:id/'
const CHROME_URL_BAR = CHROME + 'url_bar'
const CHROME_TOOLBAR = CHROME + 'toolbar'
/** Ids every app's screen may carry: the framework's own and the status bar's. */
const SYSTEM_PACKAGES = new Set(['android', 'com.android.systemui'])

/** What the phone shows after the app opened a URL in the default browser. */
export interface BrowserFront {
  front: 'in-front' | 'other' | 'unreadable'
  /** What was on screen instead, for a failure or a Blocked reason. */
  detail: string
}

/**
 * The URL as Chrome's URL bar shows it: no scheme, no default port, and no
 * `/` on an empty path.
 */
export function chromeBarForm(url: string): string {
  const u = new URL(url)
  const rest = u.pathname + u.search + u.hash
  return u.host + (rest === '/' ? '' : rest)
}

/**
 * Whether the URL bar's text names the opened URL: the same reduced form, or
 * the bare `host[:port]` Chrome elides it to. A partial path, or the path
 * without its query or fragment, does not.
 */
export function barShows(bar: string, url: string): boolean {
  const host = new URL(url).host
  let shown = bar.trim().replace(/^https?:\/\//, '')
  if (shown === host + '/') shown = host
  return shown === chromeBarForm(url) || shown === host
}

/** The detail `browserInFront` names when the app under test holds the screen. */
function appScreenDetail(appId: string): string {
  return 'the app’s own screen (' + appId + ')'
}

/** The detail `browserInFront` names for a read with no other app's ids. */
const NO_APP_IDS = 'a screen with no app’s ids'

/** Whether a read is Chrome's with nothing to compare: an empty URL bar, or its toolbar with no bar. */
function isChromeUnreadable(nodes: readonly PublicNode[]): boolean {
  return nodes.some(
    node => node.id === CHROME_URL_BAR || node.id === CHROME_TOOLBAR
  )
}

/** The packages whose ids a flattened hierarchy carries. */
function packagesIn(nodes: readonly PublicNode[]): Set<string> {
  const packages = new Set<string>()
  for (const node of nodes) {
    const pkg = /^([\w.]+):id\//.exec(node.id ?? '')?.[1]
    if (pkg != null) packages.add(pkg)
  }
  return packages
}

/**
 * Which app holds the screen in one flattened Android hierarchy, after the
 * app under test (`appId`) opened `url` in the phone's default browser. Page
 * text matching `shows` with none of the app's ids wins first, whichever
 * browser shows it; else Chrome's URL bar is compared with `url`. Packages
 * in `baseline` (those seen on the app's own screen, such as a Samsung
 * launcher's Edge panel handle) never name the app in front.
 */
export function browserInFront(
  nodes: readonly PublicNode[],
  appId: string,
  { url, shows }: { url: string; shows: string },
  baseline: ReadonlySet<string> = new Set()
): BrowserFront {
  const pattern = new RegExp(shows)
  const appPrefix = appId + ':id/'
  if (nodes.some(node => node.id?.startsWith(appPrefix) === true))
    return { front: 'other', detail: appScreenDetail(appId) }
  if (nodes.some(node => node.text != null && pattern.test(node.text)))
    return { front: 'in-front', detail: 'page text matching ' + shows }
  const bar = nodes.find(node => node.id === CHROME_URL_BAR)
  if (bar != null) {
    const text = bar.text?.trim() ?? ''
    if (text === '')
      return {
        front: 'unreadable',
        detail: 'Chrome’s URL bar has no text and no page text is readable'
      }
    return barShows(text, url)
      ? { front: 'in-front', detail: 'Chrome’s URL bar showing ' + text }
      : { front: 'other', detail: 'Chrome’s URL bar showing ' + text }
  }
  if (nodes.some(node => node.id === CHROME_TOOLBAR))
    return {
      front: 'unreadable',
      detail: 'Chrome’s toolbar with no URL bar and no page text'
    }
  if (nodes.some(node => node.id?.startsWith(CHROME) === true))
    return { front: 'other', detail: 'Chrome without its toolbar' }
  const counts = new Map<string, number>()
  for (const node of nodes) {
    const pkg = /^([\w.]+):id\//.exec(node.id ?? '')?.[1]
    if (pkg != null && !SYSTEM_PACKAGES.has(pkg) && !baseline.has(pkg))
      counts.set(pkg, (counts.get(pkg) ?? 0) + 1)
  }
  const [top] = [...counts].sort((a, b) => b[1] - a[1])
  if (top != null) return { front: 'other', detail: 'another app, ' + top[0] }
  if (nodes.some(node => node.id != null || node.text != null))
    return { front: 'other', detail: NO_APP_IDS }
  return { front: 'unreadable', detail: 'a hierarchy with no ids or text' }
}

/**
 * Waits until the phone's browser holds the screen with the opened page
 * (`browserInFront`), and writes the last hierarchy read to `evidence` (a
 * path in the run directory) however it ends. At the timeout, Chrome that
 * replaced the app and stayed unreadable on every read after (nothing else
 * seen) is Blocked on Mason not exposing it; anything else fails, naming the
 * last readable thing in front (the app's own screen when it never left). A read with
 * only the packages the app's own screen carried (on a Samsung phone, the
 * launcher's Edge panel handle) is a transition frame, not another app.
 */
export async function awayFromApp(
  m: MaestroDevice,
  appId: string,
  opened: { url: string; shows: string },
  { evidence, timeoutMs = 12000 }: { evidence: string; timeoutMs?: number }
): Promise<void> {
  const until = Date.now() + timeoutMs
  const appScreen = appScreenDetail(appId)
  let last: unknown
  let now: BrowserFront = { front: 'unreadable', detail: 'no hierarchy read' }
  // The packages on every read where the app held the screen.
  const baseline = new Set<string>()
  // The last read, after the app left, that showed something other than the page.
  let elsewhere: BrowserFront | undefined
  // The last read that was not unreadable, the app's own screen included.
  let lastReadable: BrowserFront | undefined
  // Whether Chrome replaced the app: an unreadable Chrome read (an empty URL
  // bar, or its toolbar with no bar) after the last read of the app's screen.
  let left = false
  try {
    for (;;) {
      last = await m.hierarchy()
      const nodes = flattenPublicHierarchy(last)
      now = browserInFront(nodes, appId, opened, baseline)
      if (now.front === 'in-front') return
      if (now.front !== 'unreadable') lastReadable = now
      if (now.detail === appScreen) {
        left = false
        for (const pkg of packagesIn(nodes)) baseline.add(pkg)
      } else if (now.front === 'other' && now.detail !== NO_APP_IDS)
        elsewhere = now
      else if (now.front === 'unreadable' && isChromeUnreadable(nodes))
        left = true
      if (Date.now() >= until) break
      await delay(100)
    }
  } finally {
    if (last !== undefined)
      writeFileSync(evidence, JSON.stringify(last, null, 2) + '\n')
  }
  if (now.front === 'unreadable' && left && elsewhere == null)
    throw new BlockedError(
      masonGap(
        'android-chrome-content',
        `${now.detail}, not page text or URL-bar text for ${opened.url}`
      )
    )
  const seen =
    now.front === 'unreadable' ? (elsewhere ?? lastReadable ?? now) : now
  assert.fail(
    `Expected the browser in front showing ${opened.url} (${opened.shows}), not ${seen.detail}`
  )
}

/**
 * Whether the page the app left is covered once the opened tab is in front:
 * hidden or unfocused within `readMs`. A browser that keeps a background tab
 * visible and focused leaves nothing to check, so the row is Blocked.
 */
export async function oldPageCovered(
  page: Pick<Page, 'evaluate'>,
  readMs = 2000
): Promise<void> {
  const until = Date.now() + readMs
  for (;;) {
    const state = await page.evaluate(() => ({
      visibility: document.visibilityState,
      focused: document.hasFocus()
    }))
    if (state.visibility === 'hidden' || !state.focused) return
    if (Date.now() >= until)
      throw new BlockedError(
        masonGap(
          'background-tab',
          'the chat page stayed visible and focused with the opened tab in front'
        )
      )
    await delay(100)
  }
}

/**
 * The tab the chat page opened `url` in: a new target, with the chat page
 * itself still on `original`. A card that navigated the chat page to `url`
 * fails here rather than reaching the background-tab check.
 */
export async function openedTab(
  page: Pick<Page, 'browser' | 'target' | 'url'>,
  url: string,
  original: string,
  timeout = 12000
): Promise<Page> {
  const target = await page
    .browser()
    .waitForTarget(target => target.url() === url, { timeout })
  assert(
    target !== page.target() && page.url() === original,
    `The preview opened ${url} in the chat tab itself, not in a new tab`
  )
  const tab = await target.page()
  assert(tab != null)
  return tab
}

/**
 * Exercise the card itself and read the member's authoritative cursor while
 * it is covered. `appId` is the app under test, `shows` what the opened
 * page puts on screen and `evidence` where the Android browser check writes
 * the hierarchy it read.
 */
export async function checkCoveredPreview(
  m: MaestroDevice,
  web: WebSession | undefined,
  platform: string,
  fixture: ChatLinkFixture,
  peer: Awaited<ReturnType<typeof providerFor>>,
  received: MessageView,
  appId: string,
  shows: string,
  evidence: string
): Promise<void> {
  const actor = await authenticatedActor(fixture, fixture.observer, 'provider')
  const cursor = async (): Promise<number> =>
    (await actor.client.chatReads(fixture.conversationId)).find(
      read => read.userId === actor.person.userId
    )?.seq ?? 0
  const url = received.preview!.url
  const original = web?.page.url()
  const row = { id: 'chat-message-' + received.id }
  if (web != null) {
    await m.tapOn({
      css: '[data-testid="' + row.id + '"] [data-testid="chat-link-preview"] a'
    })
    const tab = await openedTab(web.page, url, original!)
    await tab.bringToFront()
    await m.switchTab({ url })
    await oldPageCovered(web.page)
  } else if (platform === 'android') {
    const box = androidScopedBounds(await m.hierarchy(), {
      id: 'chat-message-preview-thumbnail',
      childOf: row
    })
    await m.tapOn({
      point:
        Math.round(box.x + box.width / 2) +
        ',' +
        Math.round(box.y + box.height / 2)
    })
    await awayFromApp(m, appId, { url, shows }, { evidence })
  } else {
    await m.tapOn({ id: 'chat-open-preview-with-thumbnail', childOf: row })
    await m.assertVisible({
      text: '^(Done|Close|Close Browser)$',
      timeout: 12000
    })
  }
  try {
    const before = await cursor()
    const incoming = await peer.engine.sendText(
      fixture.conversationId,
      'While you were reading ' + randomUUID().slice(0, 8)
    )
    assert(incoming != null && incoming.seq > before)
    // Allow the socket and the visible-read debounce to run while the browser is foreground.
    for (let i = 0; i < 5; i++) {
      await delay(300)
      assert.equal(
        await cursor(),
        before,
        'The covered conversation advanced its read cursor'
      )
    }
  } finally {
    if (web != null) {
      await m.closeTab()
      await m.switchTab({ url: original })
    } else if (platform === 'android') await m.pressKey({ key: 'BACK' })
    else await m.tapOn({ text: '^(Done|Close|Close Browser)$' })
  }
  await m.assertVisible({ id: 'chat-composer', timeout: 12000 })
}
