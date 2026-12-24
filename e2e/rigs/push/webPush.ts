import {
  type NavTabId,
  navTabId
} from '../../../src/app/components/tabBarModel'
import { pageFor, PUSH_DELIVERY_GAP } from '../../core/masonGap'
import type {
  HarnessContext,
  PermissionSetting,
  WebSession
} from '../../core/spec'
import { exists, type Web } from '../../core/webReads'
import { scriptLiteral } from '../pageScript'
import type { CapturedPush } from './captured'
import { apiOf, pause, until } from './pushWorld'

/**
 * The notification scenarios in a browser of the run's own: the page's
 * notification permission, Account's three switches, the app's ask, and the
 * notifications its service worker shows. The UI is driven through Mason
 * steps (`web.m`); the page is read through the session's `web`, by functions
 * that close over nothing and use no `?.` or `??`.
 *
 * What a browser's push service and its notification centre would do has
 * no UI to drive: a push the stack's push capture took is handed to the
 * page's service worker as the push service would hand it
 * (`ServiceWorker.deliverPushMessage`), and a tap on a notification is the
 * `notificationclick` the browser would fire, dispatched in the worker. No
 * Mason step does either yet: both go through
 * `pageFor(web, PUSH_DELIVERY_GAP)`.
 */

export const MESSAGES = 'Notify for direct messages and mentions'
export const RSVP_EVENTS = 'Notify for RSVPed events'
export const LEAGUE_MANAGEMENT = 'Notify for league management'
export const SWITCHES = [MESSAGES, RSVP_EVENTS, LEAGUE_MANAGEMENT]
export const BLOCKED = 'Notifications are blocked by this device'
export const ALLOW = 'Allow notifications on this device'
export const ASK_TITLE =
  "TeamStation would like to send you notifications for events you've RSVP'd to and for direct messages from other users"
export const ASK_WEB_BLOCKED =
  "Allow notifications for TeamStation in your browser's site settings."
/** How soon one browser's switch must show what was tapped. */
export const WITHIN_MS = 5000

/** A phone-width window. */
export const PHONE = { width: 390, height: 844 }
/** A phone-width window tall enough for Account to show every section at once. */
export const TALL = { width: 390, height: 3000 }

/** The browser's own answer to a site asking to notify. */
export type NotificationState = PermissionSetting

/**
 * A browser of the scenario's own at `size`, its notification permission
 * for the stack's origin `state` (`ctx.browserPermission`, set on this
 * browser before its first page).
 */
export async function pushBrowser(
  ctx: HarnessContext,
  state: NotificationState,
  size: { width: number; height: number } = PHONE
): Promise<WebSession> {
  const web = await ctx.browser(size)
  await ctx.browserPermission('notifications', state, { on: web })
  return web
}

/** The person's answer to the browser's own question about notifications, `state`. */
export async function setNotifications(
  ctx: HarnessContext,
  web: WebSession,
  state: NotificationState
): Promise<void> {
  await ctx.browserPermission('notifications', state, { on: web })
}

/**
 * Checks the page's origin has the permission `state`: the harness set it,
 * so a page that reads otherwise is a failure, not a state to test.
 */
export async function expectPermission(
  web: Web,
  state: NotificationState
): Promise<void> {
  const want = state === 'prompt' ? 'default' : state
  const found = await web.web.evaluate(() => Notification.permission)
  if (found !== want) {
    throw new Error(
      `The page's notification permission is ${found}, not the ${want} the browser was given`
    )
  }
}

/** Opens `path` on the stack's web build. */
export async function open(
  ctx: HarnessContext,
  web: Web,
  path: string
): Promise<void> {
  await web.m.openLink({
    link: `${ctx.stack.origin.replace(/\/+$/, '')}${path}`
  })
}

/** The page's path, as `location` has it. */
export async function pathOf(web: Web): Promise<string> {
  // A tap that navigates can break a read under way: `waitFor` counts a read
  // that throws as not yet, and reads again once the next page is up.
  return await web.web.waitFor(() => window.location.pathname, {
    timeout: 10000
  })
}

/** Signs `role` in through the real password form, on the stack's Home. */
export async function signedIn(
  ctx: HarnessContext,
  web: WebSession,
  role: string,
  state: NotificationState
): Promise<void> {
  await open(ctx, web, '/')
  await ctx.signIn(role, web.m)
  await expectPermission(web, state)
}

export async function pageText(web: Web): Promise<string> {
  return await web.web.evaluate(() => document.body.innerText)
}

/** Opens Account and waits for its notification switches. */
export async function openAccount(
  ctx: HarnessContext,
  web: Web
): Promise<void> {
  await open(ctx, web, '/account')
  await until(
    'Account’s notification switches',
    async () => await exists(web, `input[aria-label="${MESSAGES}"]`),
    60000
  )
}

export async function checked(web: Web, label: string): Promise<boolean> {
  // No ?. or ?? in the page: sucrase turns them into helpers it lacks.
  return await web.web.evaluate((name: string) => {
    const input = document.querySelector<HTMLInputElement>(
      `input[aria-label="${name}"]`
    )
    // eslint-disable-next-line @typescript-eslint/prefer-optional-chain -- sucrase turns ?. into a helper the page lacks
    return input != null && input.checked
  }, label)
}

/** Taps a switch. */
export async function flip(web: Web, label: string): Promise<void> {
  await web.m.tapOn({ css: `input[aria-label="${label}"]` })
}

/**
 * Waits, without a reload, for a switch to show `on`; answers how long it
 * took. Each read is a Mason round trip inside `WITHIN_MS`, so it logs how
 * many it made and their mean time: a missed window then says whether slow
 * reads (few, a long mean) or the app (many) missed it.
 */
export async function follows(
  web: Web,
  label: string,
  on: boolean,
  started = Date.now()
): Promise<number> {
  const what = `${label} ${on ? 'on' : 'off'}`
  let reads = 0
  let spent = 0
  try {
    await until(
      what,
      async () => {
        const asked = Date.now()
        try {
          return (await checked(web, label)) === on
        } finally {
          reads++
          spent += Date.now() - asked
        }
      },
      WITHIN_MS,
      100
    )
  } finally {
    console.log(
      `follows ${what}: ${reads} read(s), mean ${Math.round(spent / reads)} ms a read`
    )
  }
  return Date.now() - started
}

/** Account's section headers, top to bottom, among those the switches sit between. */
export async function sections(web: Web): Promise<string[]> {
  return await web.web.evaluate(() =>
    [...document.querySelectorAll('div')]
      .filter(node => node.childElementCount === 0)
      .map(node => String(node.textContent))
      .filter(title =>
        ['CHAT', 'NOTIFICATIONS', 'WALK-UP SONGS', 'API KEYS'].includes(title)
      )
  )
}

/** Whether the app's ask about notifications is on show. */
export async function askShown(web: Web): Promise<boolean> {
  return await exists(web, '[data-testid="notification-ask"]')
}

/** Waits for the ask, and answers what it says. */
export async function askText(web: Web): Promise<string> {
  return await until(
    'the notification ask',
    async () =>
      await web.web.evaluate(() => {
        const ask = document.querySelector<HTMLElement>(
          '[data-testid="notification-ask"]'
        )
        return ask == null ? undefined : ask.innerText
      }),
    90000
  )
}

/** Presses one of the ask's answers. */
export async function answerAsk(
  web: Web,
  id: 'continue' | 'not-now' | 'done'
): Promise<void> {
  await web.m.tapOn({ id: `notification-ask-${id}` })
}

/** Waits for the ask to go. */
export async function askGone(web: Web): Promise<void> {
  await until('the ask to go', async () => !(await askShown(web)), 60000)
}

/** Waits `ms`, then says whether the ask is on show. */
export async function askAfter(web: Web, ms: number): Promise<boolean> {
  await pause(ms)
  return await askShown(web)
}

/** Taps one of the app's tabs. */
export async function tab(web: Web, id: NavTabId): Promise<void> {
  await web.m.tapOn({ id: navTabId(id), timeout: 60000 })
}

/** This browser's ask record and switches for `userId`, as `localStorage` keeps them. */
export async function keptFor(
  web: Web,
  userId: string
): Promise<{ asked: string | null; switches: string | null }> {
  const { askedKey, switchesKey } =
    await import('../../../src/app/platform/notificationSwitches')
  return await web.web.evaluate(
    (asked: string, switches: string) => ({
      asked: window.localStorage.getItem(asked),
      switches: window.localStorage.getItem(switches)
    }),
    askedKey(userId),
    switchesKey(userId)
  )
}

/**
 * Answers `userId`'s RSVP on the event page on show, through its RSVP
 * sheet (`index` 0 yes, 1 maybe, 2 no), and closes the sheet with Done once
 * it has saved: the app never asks over the sheet.
 */
export async function rsvpInApp(
  web: Web,
  userId: string,
  index: number
): Promise<void> {
  const pill = `event-rsvp-${userId}-${index}`
  await web.m.tapOn({ id: 'event-replies-open', timeout: 60000 })
  await web.m.tapOn({ id: pill, timeout: 60000 })
  await until(
    'the RSVP saved',
    async () =>
      await web.web.evaluate((id: string) => {
        const answer = document.querySelector(`[data-testid="${id}"]`)
        return (
          // eslint-disable-next-line @typescript-eslint/prefer-optional-chain -- sucrase turns ?. into a helper the page lacks
          answer != null &&
          answer.getAttribute('aria-checked') === 'true' &&
          document.querySelector(
            '[data-testid="event-rsvp-modal"] [aria-busy="true"]'
          ) == null
        )
      }, pill)
  )
  await pause(1000)
  if (await askShown(web)) throw new Error('The ask came over the RSVP sheet')
  await web.m.tapOn({ text: '^Done$', childOf: { id: 'event-rsvp-modal' } })
}

/** One notification the page's service worker registration shows. */
export interface Shown {
  title: string
  body: string
  tag: string
}

/** What the page's service worker registration is showing now. */
export async function shown(web: Web): Promise<Shown[]> {
  return await web.web.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready
    return (await registration.getNotifications()).map(note => ({
      title: note.title,
      body: note.body,
      tag: note.tag
    }))
  })
}

/** TeamStation's own: a browser may add one of its own when a push shows nothing. */
export const ours = (notes: Shown[]): Shown[] =>
  notes.filter(
    note => note.tag.startsWith('chat:') || note.tag.startsWith('event:')
  )

/** The text a web push's service worker reads, from a captured push. */
export function webPayload(push: Pick<CapturedPush, 'payload'>): string {
  const payload = push.payload
  if (typeof payload === 'string') return payload
  const inner = (payload as { payload?: unknown } | null)?.payload
  if (typeof inner === 'string') return inner
  return JSON.stringify(payload)
}

/** The browser's push service, for the page's service worker on the stack's origin. */
export interface PushService {
  /** Hands a captured push to the service worker, as the push service would. */
  deliver: (push: Pick<CapturedPush, 'payload'>) => Promise<void>
  /**
   * The browser's `notificationclick` for the notification tagged `tag`:
   * a browser has no way to click one from a test.
   */
  tap: (tag: string) => Promise<void>
}

/** The stack's Web Push public key, or null when it serves none. */
export async function webPushKeyOf(
  ctx: Pick<HarnessContext, 'stack'>
): Promise<string | null> {
  const reply = await fetch(`${apiOf(ctx)}/push/web-key`)
  if (!reply.ok) return null
  const body = (await reply.json()) as { publicKey?: unknown }
  return typeof body.publicKey === 'string' && body.publicKey !== ''
    ? body.publicKey
    : null
}

export async function pushService(
  ctx: HarnessContext,
  web: WebSession
): Promise<PushService> {
  const origin = ctx.stack.origin.replace(/\/+$/, '')
  const page = pageFor(web, PUSH_DELIVERY_GAP)
  const cdp = await page.createCDPSession()
  let registrationId: string | undefined
  cdp.on('ServiceWorker.workerRegistrationUpdated', event => {
    for (const registration of event.registrations)
      if (!registration.isDeleted && registration.scopeURL === `${origin}/`)
        registrationId = registration.registrationId
  })
  await cdp.send('ServiceWorker.enable')
  try {
    await until('the service worker registration', () => registrationId, 60000)
  } catch (error) {
    // The app registers its worker only once the server gives a Web Push key.
    const key = await webPushKeyOf(ctx)
    throw new Error(
      key == null
        ? `${String(error)}: the stack serves no Web Push key (GET /api/v1/push/web-key), so no browser can subscribe`
        : String(error)
    )
  }
  return {
    deliver: async push => {
      await cdp.send('ServiceWorker.deliverPushMessage', {
        origin,
        registrationId: registrationId!,
        data: webPayload(push)
      })
    },
    tap: async tag => {
      const target = await page
        .browser()
        .waitForTarget(
          found =>
            String(found.type()) === 'service_worker' &&
            found.url().startsWith(`${origin}/`),
          { timeout: 30000 }
        )
      const worker = await target.worker()
      if (worker == null) throw new Error('No service worker is running')
      const said = await worker.evaluate(`(async () => {
        const notes = await self.registration.getNotifications({ tag: ${scriptLiteral(tag)} })
        if (notes.length === 0) return 'no notification tagged ' + ${scriptLiteral(tag)}
        const click = new NotificationEvent('notificationclick', { notification: notes[0] })
        // A script's own event may not wait; the browser's would.
        Object.defineProperty(click, 'waitUntil', { value: () => undefined })
        self.dispatchEvent(click)
        return 'clicked'
      })()`)
      if (said !== 'clicked') throw new Error(String(said))
    }
  }
}
