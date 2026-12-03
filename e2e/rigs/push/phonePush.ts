import { randomBytes } from 'node:crypto'

import { navTabId } from '../../../src/app/components/tabBarModel'
import type { TeamStationClient } from '../../../src/common/api'
import { launchAppFresh } from '../../core/cloudPhone'
import type { FixtureAccount, FixtureManifest } from '../../core/fixtures'
import { BlockedError } from '../../core/result'
import type { HarnessContext } from '../../core/spec'
import { appLink, pointAtStack } from '../app/pointAtStack'
import {
  type CapturedPush,
  capturedPushes,
  pushBody,
  pushesTo
} from './captured'
import {
  pause,
  type RegistrationRow,
  registrationWhere,
  switchesOf,
  until
} from './pushWorld'

/**
 * The phone's side of the notification scenarios, in the caller's build on a
 * leased phone pointed at the stack: the app's ask and the system's question,
 * Account's switches, signing in and out, the shade (Android) and the banner
 * (iOS) a notification shows in, and the one way a captured push reaches the
 * phone (`deliverToPhone`). Every step is a maestro-d command on the phone.
 */

export type PhonePlatform = 'ios' | 'android'

/** What these steps need of the attached maestro-d device. */
export interface PushPhone {
  launchApp: (options: Record<string, unknown>) => Promise<unknown>
  stopApp: (options: { appId: string }) => Promise<unknown>
  killApp: (options: { appId: string }) => Promise<unknown>
  openLink: (options: { link: string }) => Promise<unknown>
  openNotifications: () => Promise<unknown>
  tapOn: (options: Record<string, unknown>) => Promise<unknown>
  inputText: (options: { text: string }) => Promise<unknown>
  pressKey: (options: { key: string }) => Promise<unknown>
  scroll: (options: Record<string, unknown>) => Promise<unknown>
  scrollUntilVisible: (options: Record<string, unknown>) => Promise<unknown>
  assertVisible: (options: Record<string, unknown>) => Promise<unknown>
  assertNotVisible: (options: Record<string, unknown>) => Promise<unknown>
  extendedWaitUntil: (options: Record<string, unknown>) => Promise<unknown>
  hierarchy: () => Promise<unknown>
  state: () => Promise<unknown>
}

/** One element of the phone's hierarchy, as maestro-d reports it. */
interface PhoneNode {
  type?: string
  id?: string
  text?: string
  bounds?: { x: number; y: number; width: number; height: number }
  children?: PhoneNode[]
}

export const MESSAGES = 'Notify for direct messages and mentions'
export const RSVP_EVENTS = 'Notify for RSVPed events'
export const LEAGUE_MANAGEMENT = 'Notify for league management'
export const BLOCKED = 'Notifications are blocked by this device'
export const ASK_TITLE =
  "TeamStation would like to send you notifications for events you've RSVP'd to and for direct messages from other users"
export const ASK_CONTINUE = 'notification-ask-continue'
export const ASK_NOT_NOW = 'notification-ask-not-now'
/** The event page's RSVP sheet opener, and its sheet's buttons. */
export const REPLIES_OPEN = 'event-replies-open'
/** What an event page shows, whichever part of it is on screen. */
export const EVENT_SCREEN = 'RSVP|ARE YOU GOING\\?'
/** Texts Account shows, whichever part of it is on screen. */
export const ACCOUNT_SCREEN = `Account|Name|NAME|Sign out|${MESSAGES}`
/** The team practice `push-team` seeds. */
export const EVENT_TITLE = 'Batting cage'

/** Android's notification question, by its buttons' ids. */
export const ANDROID_ALLOW =
  'com.android.permissioncontroller:id/permission_allow_button'
export const ANDROID_DENY =
  'com.android.permissioncontroller:id/permission_deny_button'
/** iOS's notification question, by its buttons. */
export const IOS_ALLOW = '^Allow$'
export const IOS_DONT_ALLOW = '^Don’t Allow$'
/** The system settings apps a refused ask's Continue opens. */
export const SETTINGS_APP: Record<PhonePlatform, string> = {
  android: 'com.android.settings',
  ios: 'com.apple.Preferences'
}

/** Notifications not decided yet, wherever the driver applies permissions at launch. */
const NOT_ASKED = { notifications: 'unset' }

/** Pushes the stack captured this long before the scenario's clock still count. */
export const CLOCK_SLACK_MS = 2 * 60_000
/** The stack's primary sweeps reminders every five minutes; one sweep and a margin. */
export const REMINDER_WAIT_MS = 7 * 60_000

export const platformOf = (
  ctx: Pick<HarnessContext, 'surface'>
): PhonePlatform => (ctx.surface === 'ios-app' ? 'ios' : 'android')

export const appIdOf = (ctx: Pick<HarnessContext, 'surface' | 'app'>): string =>
  ctx.app(ctx.surface === 'ios-app' ? 'teamstation-ios' : 'teamstation-android')

export const escapeRegex = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** A maestro-d text pattern for a screen text that holds `text`. */
export const holding = (text: string): string => `.*${escapeRegex(text)}.*`

function flatten(node: PhoneNode | undefined): PhoneNode[] {
  return node == null
    ? []
    : [node, ...(node.children ?? []).flatMap(child => flatten(child))]
}

/** Every element on the phone's screen now. */
export async function nodesOn(m: PushPhone): Promise<PhoneNode[]> {
  return flatten((await m.hierarchy()) as PhoneNode)
}

/** Whether an element with the id `id` is on screen now. */
export async function onScreen(m: PushPhone, id: string): Promise<boolean> {
  return (await nodesOn(m)).some(node => node.id === id)
}

/** Whether `selector` shows within `timeout`. */
export async function shows(
  m: PushPhone,
  selector: Record<string, unknown>,
  timeout: number
): Promise<boolean> {
  return await m.assertVisible({ ...selector, timeout }).then(
    () => true,
    () => false
  )
}

/**
 * The app as on a fresh install, pointed at the stack: its state cleared,
 * then pointed back at the stack, then launched again with notifications
 * not decided (the pointing launch takes the driver's default permissions).
 */
export async function freshInstall(
  ctx: Pick<HarnessContext, 'stack'>,
  m: PushPhone,
  appId: string
): Promise<void> {
  await launchAppFresh(m, { appId, stopApp: true, permissions: NOT_ASKED })
  await pointAtStack(m, ctx.stack.origin, appId)
  await m.launchApp({ appId, stopApp: true, permissions: NOT_ASKED })
}

/**
 * Signs `role` in through the app's password form; on iOS, the offer to
 * save the password, which asks again until answered, is answered Not Now.
 */
export async function signInOnPhone(
  ctx: Pick<HarnessContext, 'signIn'>,
  m: PushPhone,
  platform: PhonePlatform,
  role: string
): Promise<FixtureAccount> {
  const account = await ctx.signIn(role, m)
  if (platform === 'ios' && (await shows(m, { text: '^Not Now$' }, 3000)))
    await m.tapOn({ text: '^Not Now$' })
  return account
}

/**
 * Opens the app's own link to `path`, where `screen` (a regex of a text it
 * shows) is the screen it opens. iOS can ask "Open in “TeamStation”?" first,
 * many seconds late on a busy phone: until the screen shows, for up to 20 s,
 * the question is looked for and answered.
 */
export async function openAppLink(
  m: PushPhone,
  platform: PhonePlatform,
  path: string,
  screen: string
): Promise<void> {
  await m.openLink({ link: appLink(path) })
  const shown = new RegExp(`^(?:${screen})$`)
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
    const texts = (await nodesOn(m)).map(node => node.text ?? '')
    if (
      platform === 'ios' &&
      texts.some(text => text === 'Open' || text.startsWith('Open in '))
    ) {
      await m.tapOn({ text: '^Open$' })
      return
    }
    if (texts.some(text => shown.test(text))) return
    await pause(500)
  }
  throw new Error(
    `${path} showed neither "${screen}" nor the question to open it`
  )
}

/** Opens Account and brings the three notification switches on screen. */
export async function openAccount(
  m: PushPhone,
  platform: PhonePlatform
): Promise<void> {
  await openAppLink(m, platform, 'account', ACCOUNT_SCREEN)
  // Down to Sign out, so none of the three switches is under the floating
  // tab bar.
  await m.scrollUntilVisible({ element: { text: 'Sign out' }, timeout: 30000 })
  await m.assertVisible({ text: RSVP_EVENTS })
  await m.assertVisible({ text: LEAGUE_MANAGEMENT })
}

/**
 * Taps the switch labelled `label`. On iOS the label beside a switch is not
 * part of it, so the switch is found by its name and tapped at its middle.
 */
export async function toggleSwitch(
  m: PushPhone,
  platform: PhonePlatform,
  label: string
): Promise<void> {
  if (platform === 'android') {
    await m.tapOn({ text: label })
    return
  }
  const found = await until(
    `the switch "${label}"`,
    async () =>
      (await nodesOn(m)).find(
        node =>
          node.type === 'Switch' && node.text === label && node.bounds != null
      )?.bounds
  )
  const { x, y, width, height } = found
  await m.tapOn({
    point: `${Math.round(x + width / 2)},${Math.round(y + height / 2)}`
  })
}

/** Whether the system's notification question is on screen. */
export async function systemAskShown(
  m: PushPhone,
  platform: PhonePlatform
): Promise<boolean> {
  return platform === 'android'
    ? await shows(m, { id: ANDROID_DENY }, 1000)
    : await shows(m, { text: IOS_DONT_ALLOW }, 1000)
}

/**
 * Answers the system's notification question. On Android by its button's
 * id. On iOS by its button's name; where SpringBoard's alert hides from the
 * hierarchy, its button is tapped where an iPhone shows it until the app's
 * `back` (an element id, or a switch's name for Account) is there again.
 */
export async function answerSystemAsk(
  m: PushPhone,
  platform: PhonePlatform,
  answer: 'allow' | 'deny',
  back: string
): Promise<void> {
  if (platform === 'android') {
    await m.tapOn({
      id: answer === 'allow' ? ANDROID_ALLOW : ANDROID_DENY,
      timeout: 30000
    })
    return
  }
  const button = answer === 'allow' ? IOS_ALLOW : IOS_DONT_ALLOW
  if (await shows(m, { text: button }, 5000)) {
    await m.tapOn({ text: button })
    return
  }
  const appBack = async (): Promise<boolean> =>
    (await nodesOn(m)).some(node => node.id === back || node.text === back)
  let answered = false
  for (let tries = 0; tries < 30; tries++) {
    await pause(1500)
    if (!(await appBack())) {
      await m.tapOn({ point: answer === 'allow' ? '68%,59%' : '32%,59%' })
      answered = true
      continue
    }
    if (answered) return
  }
  throw new Error(`iOS's notification question was not answered ${answer}`)
}

/**
 * Closes a debug build's LogBox toast ("Open debugger to view warnings."),
 * which, with a modal up, takes every touch on the screen: its × sits to the
 * right of its words. A release build shows none.
 */
export async function dismissLogBox(
  m: PushPhone,
  platform: PhonePlatform
): Promise<void> {
  if (platform === 'ios') return
  const toast = (await nodesOn(m)).find(
    node =>
      node.text?.startsWith('Open debugger to view warnings') === true &&
      node.bounds != null
  )?.bounds
  if (toast == null) return
  await m.tapOn({
    point: `${Math.round(toast.x + toast.width + toast.height * 0.65)},${Math.round(toast.y + toast.height / 2)}`
  })
  await pause(500)
}

/** Taps one of the app's ask's buttons. */
export async function answerAsk(
  m: PushPhone,
  platform: PhonePlatform,
  which: 'continue' | 'not-now'
): Promise<void> {
  await dismissLogBox(m, platform)
  await m.tapOn({ id: which === 'continue' ? ASK_CONTINUE : ASK_NOT_NOW })
}

/** Waits `ms`, then says whether the app's ask is on show. */
export async function askAfter(m: PushPhone, ms: number): Promise<boolean> {
  await pause(ms)
  return await onScreen(m, ASK_CONTINUE)
}

/**
 * Taps the Chat tab until Chat (its New message) or the ask shows: a tap as
 * the home screen is still settling after a sign-in can be lost.
 */
export async function chatTab(m: PushPhone): Promise<void> {
  for (let tries = 1; tries <= 3; tries++) {
    await m.tapOn({ id: navTabId('chat') })
    const deadline = Date.now() + 20000
    while (Date.now() < deadline) {
      if (
        (await nodesOn(m)).some(
          node => node.text === 'New message' || node.id === ASK_CONTINUE
        )
      )
        return
      await pause(1000)
    }
  }
  throw new Error('Chat did not open from its tab')
}

/**
 * Answers `userId`'s RSVP on the event page on show through its sheet
 * (`index` 0 yes, 1 maybe, 2 no), checks the ask did not come over the
 * sheet, and closes it with Done.
 */
export async function rsvpInApp(
  m: PushPhone,
  platform: PhonePlatform,
  userId: string,
  index: 0 | 1 | 2
): Promise<void> {
  await m.tapOn({ id: REPLIES_OPEN, timeout: 60000 })
  const button = `event-rsvp-${userId}-${index}`
  await m.extendedWaitUntil({ visible: { id: button }, timeout: 30000 })
  await dismissLogBox(m, platform)
  await m.tapOn({ id: button })
  await pause(2000)
  if (await onScreen(m, ASK_CONTINUE))
    throw new Error('The ask came over the RSVP sheet')
  await dismissLogBox(m, platform)
  await m.tapOn({ text: 'Done' })
}

/** Taps on Sign out before Account takes it as signing out. */
const SIGN_OUT_TRIES = 3

/**
 * Signs out from Account: down to Delete account, clear of the floating tab
 * bar that Account's longer page leaves over Sign out, then Sign out. A tap
 * while the page is still settling from the scroll is swallowed, so while
 * Account still shows, Sign out is tapped again, `SIGN_OUT_TRIES` at most.
 */
export async function signOut(
  m: PushPhone,
  platform: PhonePlatform
): Promise<void> {
  await openAccount(m, platform)
  await m.scrollUntilVisible({
    element: { text: 'Delete account' },
    timeout: 30000
  })
  await m.scroll({})
  for (let tries = 1; ; tries++) {
    await pause(1000)
    await m.assertVisible({ text: 'Sign out', timeout: 10000 })
    await m.tapOn({ text: 'Sign out' })
    if (await shows(m, { text: 'Use a password instead' }, 20000)) return
    const texts = (await nodesOn(m)).map(node => node.text ?? '')
    if (tries >= SIGN_OUT_TRIES || !texts.includes('Sign out')) {
      await m.assertVisible({ text: 'Use a password instead', timeout: 1000 })
      return
    }
  }
}

/** The app in front of the phone now, as maestro-d reads it. */
export async function inFront(m: PushPhone): Promise<string | undefined> {
  const state = (await m.state()) as { foregroundApp?: unknown } | undefined
  return typeof state?.foregroundApp === 'string'
    ? state.foregroundApp
    : undefined
}

/** `userId`'s newest registration on `platform`, once all three switches are on. */
export async function allSwitchesOn(
  ctx: Pick<HarnessContext, 'stack'>,
  userId: string,
  platform: PhonePlatform,
  timeoutMs = 60000
): Promise<RegistrationRow> {
  return await registrationWhere(
    ctx,
    userId,
    platform,
    `${userId}'s ${platform} registration with all three switches on`,
    row => switchesOf(row).every(on => on),
    timeoutMs
  )
}

/**
 * How many of `userId`'s registrations on `platform` the server would push
 * to now: not refused, under a session that is neither revoked nor expired
 * (`liveRegistration` in `src/server/push/send.ts`).
 */
export async function liveRegistrationCount(
  ctx: Pick<HarnessContext, 'stack'>,
  userId: string,
  platform: PhonePlatform
): Promise<number> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError('this stack has no control routes to read')
  const { rows } = await control.sql(
    `select count(*)::int as live
       from push_registrations r
       join auth_sessions s on s.id = r.session_id
      where r.user_id = $1 and r.platform = $2 and r.rejected_at is null
        and s.revoked_at is null and s.expires_at > now()`,
    [userId, platform]
  )
  return Number(rows[0]?.live ?? 0)
}

/**
 * Registers a phone of `platform` for `client`'s person under a token no
 * phone holds, with every switch on: the server pushes to it as to any
 * phone, so the push capture takes FCM or APNs messages that a refused or
 * signed-out phone can still be handed. Answers its registration id.
 */
export async function registerStandIn(
  client: TeamStationClient,
  platform: PhonePlatform
): Promise<string> {
  return await client.registerPush({
    platform,
    address:
      platform === 'ios'
        ? randomBytes(32).toString('hex')
        : `standin-${randomBytes(24).toString('base64url')}`,
    environment: 'production',
    messages: true,
    rsvpEvents: true,
    leagueManagement: true
  })
}

/** What a captured push tells the app: a chat wake, a reminder or a read. */
export interface PushBody {
  t?: string
  c?: string
  seq?: number
  dm?: boolean
  from?: string
  title?: string | null
  body?: string
  url?: string
  tag?: string
}

export const bodyOf = (push: CapturedPush): PushBody =>
  pushBody(push) as PushBody

/**
 * The message the server handed its sender, as the push capture took it:
 * FCM's carries `priority`, APNs's `pushType`, `priority` and `payload`.
 */
export function messageOf(push: CapturedPush): Record<string, any> {
  const { payload } = push
  return typeof payload === 'object' && payload != null
    ? (payload as Record<string, any>)
    : {}
}

/** The captured pushes to `to` since `since` that `match` accepts. */
export async function pushesMatching(
  ctx: Pick<HarnessContext, 'stack'>,
  since: number,
  to: string,
  match: (body: PushBody, push: CapturedPush) => boolean
): Promise<CapturedPush[]> {
  return pushesTo(await capturedPushes(ctx, since), to).filter(push =>
    match(bodyOf(push), push)
  )
}

/** Waits for the first captured push to `to` since `since` that `match` accepts. */
export async function nextPush(
  ctx: Pick<HarnessContext, 'stack'>,
  since: number,
  to: string,
  what: string,
  match: (body: PushBody, push: CapturedPush) => boolean,
  timeoutMs = 30000
): Promise<CapturedPush> {
  return await until(
    what,
    async () => (await pushesMatching(ctx, since, to, match))[0],
    timeoutMs,
    1000
  )
}

/** A chat wake for `conversation` after its message `afterSeq`. */
export const wakeFor =
  (conversation: string, afterSeq = -1) =>
  (body: PushBody): boolean =>
    body.t === 'chat' && body.c === conversation && (body.seq ?? -1) > afterSeq

/** The reminder for the event `event`. */
export const reminderFor =
  (event: string) =>
  (body: PushBody): boolean =>
    body.t === 'event' && JSON.stringify(body).includes(event)

/**
 * Hands a push the stack captured to the phone, as FCM or APNs would deliver
 * it. Every delivery in the phone scenarios comes through here; the push
 * capture takes pushes and delivers none, so until lane 0 fills this in,
 * every scenario that needs a push on the phone blocks here.
 */
export async function deliverToPhone(
  _ctx: Pick<HarnessContext, 'surface'>,
  _m: PushPhone,
  _push: CapturedPush
): Promise<void> {
  throw new BlockedError('lane 0: push-capture does not deliver')
}

/**
 * Delivers `push` and shows its notification: on Android in the shade, opened
 * once it holds `text`; on iOS as the banner, which slides in at the top.
 */
export async function showNotification(
  ctx: Pick<HarnessContext, 'surface'>,
  m: PushPhone,
  push: CapturedPush,
  text: string
): Promise<void> {
  await deliverToPhone(ctx, m, push)
  if (platformOf(ctx) === 'android') {
    await m.openNotifications()
    await m.extendedWaitUntil({ visible: { text }, timeout: 30000 })
    return
  }
  await pause(800)
}

/**
 * Taps the notification `showNotification` showed: on Android by its text,
 * on iOS where the banner shows, at once (looking it up in SpringBoard's
 * hierarchy can outlast it). Waits for `then`, which the tap opens.
 */
export async function tapNotification(
  ctx: Pick<HarnessContext, 'surface'>,
  m: PushPhone,
  text: string,
  then: string
): Promise<void> {
  if (platformOf(ctx) === 'android') await m.tapOn({ text })
  else await m.tapOn({ point: '50%,10%' })
  await m
    .extendedWaitUntil({ visible: { text: then }, timeout: 60000 })
    .catch((error: unknown) => {
      throw new Error(
        `Tapping the notification "${text}" did not open "${then}": ${String(error)}`
      )
    })
}

/** Whether a banner showing `text` comes within 10 s of delivering `push`. */
export async function bannerShown(
  ctx: Pick<HarnessContext, 'surface'>,
  m: PushPhone,
  push: CapturedPush,
  text: string
): Promise<boolean> {
  const seen = m.extendedWaitUntil({ visible: { text }, timeout: 10000 }).then(
    () => true,
    () => false
  )
  await pause(500)
  await deliverToPhone(ctx, m, push)
  return await seen
}

/**
 * Delivers each of `pushes` to a phone that must show nothing for them, and
 * checks none of `texts` shows: on Android in the shade, on iOS as a banner.
 */
export async function nothingShown(
  ctx: Pick<HarnessContext, 'surface'>,
  m: PushPhone,
  pushes: CapturedPush[],
  texts: string[]
): Promise<void> {
  if (platformOf(ctx) === 'ios') {
    for (const [index, push] of pushes.entries()) {
      const text = texts[Math.min(index, texts.length - 1)]
      if (await bannerShown(ctx, m, push, text))
        throw new Error(`A banner "${text}" showed`)
    }
    return
  }
  for (const push of pushes) await deliverToPhone(ctx, m, push)
  await pause(10000)
  await m.openNotifications()
  await pause(1500)
  for (const text of texts) await m.assertNotVisible({ text })
  await m.pressKey({ key: 'back' })
}

/** A phone signed in as the world's coach, chat set up and every switch on. */
export interface NotifiedPhone {
  world: FixtureManifest
  m: PushPhone
  appId: string
  platform: PhonePlatform
  coach: FixtureAccount
  sender: FixtureAccount
  /** The phone's registration, all three switches on. */
  registration: RegistrationRow
  /** Captured pushes from this moment on count (the stack's clock may differ). */
  since: number
}

/**
 * The phone ready to be notified, from a fresh install: the world seeded,
 * the coach signed in, Chat opened (which sets this phone up for chat), and
 * in Account the messages switch turned on (the system asks, answered
 * Allow), then the other two, with no blocked line. Waits for the phone's
 * registration with all three on. With `photograph`, Account before the
 * switches is a checkpoint with a golden (`account-before-switches`).
 */
export async function notifiedPhone(
  ctx: HarnessContext,
  options: { photograph?: boolean } = {}
): Promise<NotifiedPhone> {
  const since = Date.now() - CLOCK_SLACK_MS
  const world = await ctx.fixture('push-team')
  const platform = platformOf(ctx)
  const appId = appIdOf(ctx)
  const m = ctx.attached('phone') as PushPhone
  await freshInstall(ctx, m, appId)
  const coach = await signInOnPhone(ctx, m, platform, 'coach')
  const members = { id: `chat-conversation-${world.ids.members}` }
  await openAppLink(m, platform, 'chat', 'New message|Chat|CHAT')
  await m.extendedWaitUntil({ visible: members, timeout: 90000 })
  await openAccount(m, platform)
  if (options.photograph === true)
    await ctx.checkpoint('account-before-switches', {
      expect: [
        { text: MESSAGES },
        { text: RSVP_EVENTS },
        { text: LEAGUE_MANAGEMENT }
      ],
      golden: {}
    })
  await toggleSwitch(m, platform, MESSAGES)
  await answerSystemAsk(m, platform, 'allow', MESSAGES)
  await toggleSwitch(m, platform, RSVP_EVENTS)
  await toggleSwitch(m, platform, LEAGUE_MANAGEMENT)
  await m.assertNotVisible({ text: BLOCKED })
  const registration = await allSwitchesOn(ctx, coach.userId, platform)
  return {
    world,
    m,
    appId,
    platform,
    coach,
    sender: world.accounts.sender,
    registration,
    since
  }
}

/** A fresh stamp for this run's messages, so each is told apart from any other. */
export const stampNow = (): string => Date.now().toString(36)
