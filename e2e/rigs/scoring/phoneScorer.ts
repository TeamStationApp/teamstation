import { signedOutUnlessAs } from '../../core/accountSession'
import { launchAppFresh } from '../../core/cloudPhone'
import { BlockedError } from '../../core/result'
import type { HarnessContext, Surface } from '../../core/spec'
import { appLink } from '../app/pointAtStack'
import { clearSignInLimits, serverKeptOnHubPhone } from '../coach/coachApp'

/**
 * The scoring screen on a phone the run was handed: the develop app on an
 * iPhone or an Android phone, or the stack's web build in the phone's own
 * browser. Every step is a maestro-d command on that device; what the
 * server holds is read through its API.
 */

/** The app kind each app surface launches. */
export const APP_OF: Partial<Record<Surface, string>> = {
  'ios-app': 'teamstation-ios',
  'android-app': 'teamstation-android'
}

export interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

/** A node of maestro-d's normalized hierarchy. */
export interface Node {
  id?: string
  type?: string
  text?: string
  value?: string
  accessibilityText?: string
  enabled?: boolean
  visible?: boolean
  bounds?: Bounds
  children?: Node[]
}

export function flatten(node: Node): Node[] {
  return [node, ...(node.children ?? []).flatMap(flatten)]
}

export function labelOf(node: Node): string {
  return node.accessibilityText ?? node.text ?? ''
}

export function centre(b: Bounds): { x: number; y: number } {
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
}

export function pointOf(p: { x: number; y: number }): string {
  return `${Math.round(p.x)},${Math.round(p.y)}`
}

export const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

export interface PhoneScorer {
  m: any
  platform: 'ios' | 'android'
  /** Whether this is the phone's browser rather than the app. */
  browser: boolean
  nodes: () => Promise<Node[]>
  /** Opens an app path (`/games/<id>/score`) where this surface routes it. */
  open: (path: string) => Promise<void>
}

/** A game's scoring screen, as the app and the web route it. */
export function scorePath(gameId: string, score = true): string {
  return `/games/${encodeURIComponent(gameId)}${score ? '/score' : ''}`
}

/**
 * Signs `account` in on the device in `role`, through the real password
 * form: the app is cleared, pointed at the stack and launched fresh, or the
 * phone's browser opened on the stack's sign-in page.
 */
export async function openPhoneScorer(
  ctx: HarnessContext,
  account: string,
  role = 'device'
): Promise<PhoneScorer> {
  const origin = ctx.stack.origin
  await clearSignInLimits(ctx)
  const kind = APP_OF[ctx.surface]
  let m: any
  if (kind != null) {
    const appId = ctx.app(kind)
    m = ctx.attached(role)
    await launchAppFresh(m, { appId })
    // A clear forgets the server: the link points the app back at the stack.
    await serverKeptOnHubPhone(m, appId, origin)
  } else if (
    ctx.surface === 'web-safari-ios' ||
    ctx.surface === 'web-chrome-android'
  ) {
    m = await ctx.mobileBrowser(role, `${origin}/sign-in`)
    // Every scorer world's account is Bob Uecker, so the session Safari kept
    // from an earlier world or stack reads as this one's: sign it out.
    await signedOutUnlessAs(m, undefined)
  } else {
    throw new BlockedError(`${ctx.surface} is not a phone surface`)
  }
  await ctx.signIn(account, m)
  const browser = kind == null
  const nodes = async (): Promise<Node[]> => flatten(await m.hierarchy())
  return {
    m,
    platform:
      ctx.surface === 'android-app' || ctx.surface === 'web-chrome-android'
        ? 'android'
        : 'ios',
    browser,
    nodes,
    open: async path => {
      if (browser) {
        await m.openLink({ link: `${origin}${path}`, browser: true })
        return
      }
      // The develop build's own scheme: a phone with the stable app too
      // would otherwise ask which app opens it.
      await m.openLink({ link: appLink(path) })
      // The system asks once before a link opens the app it names.
      if ((await nodes()).some(node => labelOf(node) === 'Open'))
        await m.tapOn({ text: '^Open$' })
    }
  }
}

/**
 * Presses at `from`, holds `hold` ms, moves to `to` over `duration` ms and
 * lets go: a held drag, as the roster and the field take one.
 */
export async function heldDrag(
  m: any,
  from: { x: number; y: number },
  to: { x: number; y: number },
  hold = 1000,
  duration = 1500
): Promise<void> {
  await m.dragAndDrop({
    from: { point: pointOf(from) },
    to: { point: pointOf(to) },
    holdDuration: hold,
    duration
  })
}

/**
 * How far from the screen's top and bottom edges a swipe keeps its ends, in
 * screen units. A stroke that starts near the top pulls Android's
 * notification shade or quick settings down, and one near the bottom can
 * take the home gesture.
 */
export const SWIPE_EDGE_MARGIN = 100

/** The screen's height, from the hierarchy's Window node or its root. */
export function screenHeightOf(tree: Node | Node[]): number | undefined {
  const nodes = Array.isArray(tree) ? tree : flatten(tree)
  const window = nodes.find(
    node => node.type === 'Window' && node.bounds != null
  )?.bounds
  const height = window?.height ?? nodes[0]?.bounds?.height
  return height != null && height > 0 ? height : undefined
}

/**
 * `y` held at least `margin` from the screen's top and, when its height is
 * known, its bottom. A screen too short for both margins keeps a quarter of
 * its height at each edge.
 */
export function safeY(
  y: number,
  screenHeight?: number,
  margin = SWIPE_EDGE_MARGIN
): number {
  const edge =
    screenHeight == null ? margin : Math.min(margin, screenHeight / 4)
  const low = screenHeight == null ? Infinity : screenHeight - edge
  return Math.min(Math.max(y, edge), low)
}

/**
 * A vertical stroke from `from` to `to` moved clear of the screen's edges:
 * both ends shift together, so its direction and length stay, and only a
 * stroke longer than the safe band is shortened to it.
 */
export function safeStroke(
  from: number,
  to: number,
  screenHeight?: number,
  margin = SWIPE_EDGE_MARGIN
): [number, number] {
  const top = safeY(-Infinity, screenHeight, margin)
  const bottom = safeY(Infinity, screenHeight, margin)
  if (Math.abs(to - from) > bottom - top)
    return [safeY(from, screenHeight, margin), safeY(to, screenHeight, margin)]
  const high = Math.min(from, to)
  const low = Math.max(from, to)
  const shift = high < top ? top - high : low > bottom ? bottom - low : 0
  return [from + shift, to + shift]
}

/**
 * Swipes from `from` to `to`, in screen units (the hierarchy's: points on
 * iOS, pixels on Android), with both ends kept clear of the screen's top and
 * bottom edges (see `safeStroke`). maestro-d reads a swipe's `start` and
 * `end` strings as percentages of the screen, so the points go as
 * `startX`/`startY`/`endX`/`endY`, which it takes as they are. Without
 * `screenHeight` the hierarchy is read for it.
 */
export async function safeSwipe(
  m: any,
  from: { x: number; y: number },
  to: { x: number; y: number },
  options: { duration?: number; screenHeight?: number } = {}
): Promise<void> {
  const height =
    options.screenHeight ?? screenHeightOf((await m.hierarchy()) as Node)
  const [startY, endY] = safeStroke(from.y, to.y, height)
  await m.swipe({
    startX: Math.round(from.x),
    startY: Math.round(startY),
    endX: Math.round(to.x),
    endY: Math.round(endY),
    duration: options.duration ?? 250
  })
}

/**
 * A quick vertical swipe at `x`, from `from` to `to`, in screen units, kept
 * clear of the screen's edges as `safeSwipe` keeps it.
 */
export async function flick(
  m: any,
  x: number,
  from: number,
  to: number,
  duration = 250,
  screenHeight?: number
): Promise<void> {
  await safeSwipe(m, { x, y: from }, { x, y: to }, { duration, screenHeight })
}

/** Whether maestro-d reports the soft keyboard on screen. */
export async function keyboardShown(m: any): Promise<boolean> {
  const answer = (await m.keyboardVisible()) as {
    visible?: boolean
    data?: { visible?: boolean }
  }
  return (answer.data?.visible ?? answer.visible) === true
}

/** `until`'s failure when `check` never answered true in time. */
class UntilTimeout extends Error {}

/**
 * Polls `check` until it answers true, or fails with `message`. A read the
 * app's API client found offline (one request from the Mac lost on its way
 * to the stack) is a "not yet", named in the failure if it never clears.
 */
export async function until(
  check: () => Promise<boolean>,
  message: string,
  timeout = 20000,
  every = 250
): Promise<void> {
  const end = Date.now() + timeout
  let offline: unknown
  for (;;) {
    try {
      if (await check()) return
      offline = undefined
    } catch (error) {
      if ((error as { code?: unknown })?.code !== 'offline') throw error
      offline = error
    }
    if (Date.now() >= end)
      throw new UntilTimeout(
        offline == null
          ? message
          : `${message} (the last read: ${(offline as Error).message})`
      )
    await sleep(every)
  }
}

/**
 * Taps, then waits up to `wait` ms for `opened`; a tap that landed where
 * nothing answered (a 3D player still settling) is tried again, each time
 * at a point `tap` reads afresh, up to `attempts` taps in all. A check
 * that breaks, rather than answering false, stops the taps at once.
 */
export async function tapUntil(
  tap: () => Promise<void>,
  opened: () => Promise<boolean>,
  message: string,
  attempts = 3,
  wait = 5000,
  every = 250
): Promise<number> {
  for (let attempt = 1; ; attempt++) {
    await tap()
    try {
      await until(opened, message, wait, every)
      return attempt
    } catch (error) {
      if (!(error instanceof UntilTimeout)) throw error
      if (attempt >= attempts)
        throw new Error(`${error.message} (after ${attempts} taps)`, {
          cause: error
        })
    }
  }
}

export interface StackApi {
  token: string
  /** The app's own API client, signed in as the account. */
  client: any
}

/**
 * The stack's API as `account`, through the app's own client, signed in
 * once through the password exchange. `signIn` and `makeClient` are the
 * password fixtures' and the app's own, loaded when called.
 */
export async function apiAs(
  ctx: HarnessContext,
  account: { email: string; password: string },
  signIn?: (base: string, who: typeof account) => Promise<string>,
  makeClient?: (baseUrl: string, token: string) => any
): Promise<StackApi> {
  const baseUrl = `${ctx.stack.origin}/api/v1`
  const exchange =
    signIn ??
    (await import('../../../src/test/passwordFixtures')).signInTestAccount
  const token = await exchange(baseUrl, account)
  if (makeClient != null) return { token, client: makeClient(baseUrl, token) }
  const { TeamStationClient } = await import('../../../src/common/api')
  // The test's own reads wait on the stack's answer: the app's 10 s deadline
  // is for a phone's screen, and past it a busy stack read as offline.
  return {
    token,
    client: new TeamStationClient({
      baseUrl,
      token,
      requestDeadlineMs: 2 ** 31 - 1
    })
  }
}

/**
 * The game the server holds, replayed as the app's own scoring session
 * would open it, read-only: what a scenario checks the screen saved.
 * `context` is the world's teams and opening lineups (`ids.context`).
 */
export async function replayStored(
  stored: unknown,
  gameId: string,
  context: string
): Promise<any> {
  const { ScoringSession } = await import('../../../src/common/scoring/session')
  return await ScoringSession.open(
    {
      load: async () => stored as any,
      save: async () => {
        throw new Error('A replay of the stored game saves nothing')
      }
    },
    gameId,
    { gamePk: gameId, ...(JSON.parse(context) as object) } as any,
    { setTimer: () => null, clearTimer: () => undefined }
  )
}

/** What the scenarios compare before and after a gesture. */
export interface Proof {
  open: boolean
  bases: Array<number | null>
  score: number
  count: { balls: number; strikes: number; outs: number } | undefined
  times: string[] | undefined
}

/** A replayed session's open play, runners, visitors' runs, count and times. */
export async function proofOf(session: any): Promise<Proof> {
  const { baseIds } = await import('../../../src/common/scoring/lineup')
  const { storedRecordOf } = await import('../../../src/common/scoring/gumbo')
  const state = session.state
  return {
    open: state.pending != null,
    bases: baseIds(state),
    score: state.liveData.linescore.teams.away.runs,
    count: state.liveData.plays.currentPlay?.count,
    times: storedRecordOf(session.picture().current)?.actionTimes
  }
}
