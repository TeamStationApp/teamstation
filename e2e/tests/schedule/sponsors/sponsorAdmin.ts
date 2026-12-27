import { TeamStationClient } from '../../../../src/common/api'
import type { FixtureManifest } from '../../../../src/server/dev/fixtures/accounts'
import { keyboardShowing } from '../../../core/keyboard'
import { BlockedError } from '../../../core/result'
import type { HarnessContext } from '../../../core/spec'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import { apiToken } from '../../../rigs/media/recordingSeek'
import { recordGame } from '../../../rigs/media/sponsorRecordings'
import { stackApi, stackControl } from '../../../rigs/media/stackSpace'
import { navTop } from '../../../rigs/people/pinnedHeadLogic'
import { tapPoint } from '../../../rigs/tapPoint'

/**
 * What the `schedule/sponsors/*` admin specs share, on the web, the iPhone
 * app and the Android app: the `sponsors` world with its Yankees @ Red Sox
 * game recorded, so the American League has the "Home Plate" recording its
 * previews play, and the phone apps' League Settings and photo picker.
 *
 * Every scenario first records the game through the shared
 * `recordGame` (`e2e/rigs/media/sponsorRecordings.ts`), on the stack's own
 * Space through its control routes.
 */

export const LOGO_PREVIEW = 'sponsor-logo-preview'
export const REEL_PREVIEW = 'sponsor-reel-preview'

export interface League {
  world: FixtureManifest
  league: string
  api: TeamStationClient
}

/**
 * Seeds the `sponsors` world and records its Yankees @ Red Sox game, so the
 * American League has the "Home Plate" recording its previews play. The AL
 * admin's client reads back what the screens stored.
 */
export async function league(ctx: HarnessContext): Promise<League> {
  const world = await ctx.fixture('sponsors')
  await recordGame(stackControl(ctx), {
    gameId: world.ids.yankeesAtRedSox,
    startAt: new Date(Date.now() - 60 * 60_000)
  })
  const token = await apiToken(stackApi(ctx), world.accounts.alAdmin)
  const api = new TeamStationClient({ baseUrl: stackApi(ctx), token })
  return { world, league: world.ids.americanLeague, api }
}

/** The app kind and platform of an app scenario, refused on another surface. */
export function phoneOf(
  ctx: HarnessContext,
  surface: 'ios-app' | 'android-app'
): { platform: 'ios' | 'android'; appId: string } {
  if (ctx.surface !== surface)
    throw new BlockedError(`runs on ${surface}, not ${ctx.surface}`)
  return {
    platform: surface === 'ios-app' ? 'ios' : 'android',
    appId: ctx.app(
      surface === 'ios-app' ? 'teamstation-ios' : 'teamstation-android'
    )
  }
}

/**
 * Signs the AL admin in on the phone and opens League Settings, scrolled to
 * its Sponsor features row. `files` go into the phone's photo album first.
 */
export async function phoneSettings(
  ctx: HarnessContext,
  phone: { platform: 'ios' | 'android'; appId: string },
  setup: League,
  files: string[] = []
): Promise<any> {
  const device = await ctx.attach('phone', { appId: phone.appId })
  if (files.length > 0) await device.addMedia({ files })
  await device.launchApp({ appId: phone.appId, stopApp: true })
  await ctx.signIn('alAdmin', device)
  await openInApp(
    device,
    phone.appId,
    appLink(`groups/league/${setup.league}/settings`)
  )
  await device.scrollUntilVisible({
    element: { id: 'sponsor-features-row' },
    timeout: 30_000
  })
  return device
}

/** A node of the device's hierarchy, as far as the photo picker goes. */
interface PickerNode {
  id?: string
  type?: string
  text?: string
  accessibilityText?: string
  bounds?: { x: number; y: number; width: number; height: number }
  children?: PickerNode[]
}

type Placed = PickerNode & { bounds: NonNullable<PickerNode['bounds']> }

/** Every node of `tree` that has bounds, in tree order. */
function placed(tree: PickerNode | undefined): Placed[] {
  if (tree == null) return []
  const own = tree.bounds == null ? [] : [tree as Placed]
  return [...own, ...(tree.children ?? []).flatMap(placed)]
}

/** The labels a node reads as, its accessibility label first. */
function labels(node: PickerNode): string[] {
  return [node.accessibilityText, node.text].filter(
    (label): label is string => label != null && label !== ''
  )
}

/**
 * How the picker's own label of a grid cell starts: "Photo taken on …",
 * "Video taken on …", or iOS 27's "Photo, December 23, 4:15 PM". The date
 * that follows is worded by the phone's clock and language, so it is not read.
 */
const CELL = /^(Photo|Video)( taken|,) /
/** The iPhone picker's second tab, which only the picker draws. */
const IOS_TAB = 'Collections'
/** The title of iOS 27's limited-access card above the grid. */
const IOS_CARD_TITLE = 'Private Access to Photos'
/** The limited-access card's lines, on iOS and on Android ("only the photos you select"). */
const CARD_LINE = /Private Access to Photos|only the photos you select/i
/** What a card's close control reads as. */
const CLOSE = /^(Close|Dismiss|xmark|×)$/i

const middle = (node: Placed): { x: number; y: number } => ({
  x: node.bounds.x + node.bounds.width / 2,
  y: node.bounds.y + node.bounds.height / 2
})

/** The bottom of the limited-access card, or nothing when none is drawn. */
function cardBottom(nodes: Placed[]): number | undefined {
  const lines = nodes.filter(n => labels(n).some(l => CARD_LINE.test(l)))
  if (lines.length === 0) return undefined
  return Math.max(...lines.map(n => n.bounds.y + n.bounds.height))
}

/**
 * The grid's first cell, first by y then x: a node the picker labels as a
 * photo or video, below the limited-access card when one is drawn. On iOS
 * only an Image is a cell, as the grid itself reads every cell's label
 * joined by ", ", and only one with a size, on the screen and below the
 * picker's tabs: iOS also lists cells scrolled out of sight. The picker's
 * tabs and headings never read as a cell.
 */
function firstCell(
  nodes: Placed[],
  platform: 'ios' | 'android'
): Placed | undefined {
  const bottom = (n: Placed | undefined): number =>
    n == null ? -Infinity : n.bounds.y + n.bounds.height
  const below = Math.max(
    cardBottom(nodes) ?? -Infinity,
    platform === 'ios'
      ? bottom(nodes.find(n => labels(n).includes(IOS_TAB)))
      : -Infinity
  )
  const screen = nodes.find(n => n.type?.endsWith('Application') === true)
  const drawn = (n: Placed): boolean =>
    n.type?.endsWith('Image') === true &&
    n.bounds.width > 0 &&
    n.bounds.height > 0 &&
    (screen == null || middle(n).y < bottom(screen))
  return nodes
    .filter(
      n =>
        labels(n).some(l => CELL.test(l)) &&
        (platform !== 'ios' || drawn(n)) &&
        middle(n).y >= below
    )
    .sort((a, b) =>
      a.bounds.y !== b.bounds.y
        ? a.bounds.y - b.bounds.y
        : a.bounds.x - b.bounds.x
    )[0]
}

/**
 * The close control of iOS 27's "Private Access to Photos" card: a node
 * labelled as a close button in the title's row, else the rightmost small
 * node in that row to the title's right.
 */
function cardClose(nodes: Placed[]): Placed | undefined {
  const title = nodes.find(n =>
    labels(n).some(l => l.startsWith(IOS_CARD_TITLE))
  )
  if (title == null) return undefined
  const row = nodes.filter(n => {
    if (n === title) return false
    const { y } = middle(n)
    return (
      Math.abs(y - middle(title).y) <= Math.max(title.bounds.height, 24) &&
      n.bounds.height <= Math.max(title.bounds.height * 2, 48)
    )
  })
  const named = row.find(n => labels(n).some(l => CLOSE.test(l)))
  if (named != null) return named
  return row
    .filter(
      n =>
        n.bounds.x >= title.bounds.x + title.bounds.width &&
        n.bounds.width <= 64
    )
    .sort((a, b) => b.bounds.x - a.bounds.x)[0]
}

/**
 * Picks the album's newest item, the first cell of the system photo
 * picker's grid as its hierarchy names it, after closing iOS 27's
 * limited-access card when that hides the grid; tapping again while the
 * picker is still up. It never taps a fixed point: a picker that words its
 * cells otherwise fails with the labels it showed.
 */
export async function pickNewest(
  device: any,
  platform: 'ios' | 'android',
  waits = { settle: 2500, card: 1000, gone: 8000, look: 500 }
): Promise<void> {
  const sleep = async (ms: number): Promise<void> => {
    await new Promise(resolve => setTimeout(resolve, ms))
  }
  const shown = platform === 'ios' ? IOS_TAB : 'Photos'
  // Read from the whole screen: a lookup for the heading alone can still
  // report it while it leaves. An empty tree says nothing either way.
  const left = (nodes: Placed[]): boolean =>
    nodes.length > 0 &&
    firstCell(nodes, platform) == null &&
    !nodes.some(n => labels(n).includes(shown))
  await device.assertVisible({ text: shown, timeout: 30_000 })
  let seen: string[] = []
  let tapped = 0
  for (let attempt = 0; attempt < 4; attempt++) {
    // The grid's cells fill in after the picker slides up.
    await sleep(waits.settle)
    let nodes = placed(await device.hierarchy())
    if (tapped > 0 && left(nodes)) return
    if (platform === 'ios' && firstCell(nodes, platform) == null) {
      const close = cardClose(nodes)
      if (close != null) {
        await device.tapOn(tapPoint(middle(close)))
        await sleep(waits.card)
        nodes = placed(await device.hierarchy())
      }
    }
    seen = [...new Set(nodes.flatMap(labels))]
    const cell = firstCell(nodes, platform)
    if (cell == null) continue
    tapped++
    await device.tapOn(tapPoint(middle(cell)))
    // The picker slides away after the pick, for up to 8 s (a 2 s look saw
    // it mid-slide and tapped again into the app's page, run
    // g4s3-20261223-165400).
    const until = Date.now() + waits.gone
    do {
      await sleep(waits.look)
      if (left(placed(await device.hierarchy()))) return
    } while (Date.now() < until)
  }
  throw new Error(
    tapped === 0
      ? `The ${platform} photo picker showed no photo cell ("Photo taken on …" or "Photo, <date>, <time>"); its labels: ${JSON.stringify(seen)}`
      : `The ${platform} photo picker stayed up after ${tapped} taps on its first cell; its labels: ${JSON.stringify(seen)}`
  )
}

/**
 * Puts the number pad away and presses the form's Accept, once the button
 * has stopped moving clear of the app's floating tab bar. With the pad away
 * it can lie under the bar, where the driver still reads it as in view and a
 * press opens the tab above it (a Galaxy S23 landed on Schedule); with the
 * pad still up, a press there types a digit. Nothing on an iPhone's number
 * pad closes it, hideKeyboard included, but dragging the page does (the
 * app's Screen), so a pad still up after one hide is dragged away. Android's
 * hideKeyboard is a Back press, which leaves the screen when no keyboard is
 * up, so it is sent once at most, and never when the pad is known to be away.
 */
export async function pressAccept(device: any, settle = 250): Promise<void> {
  let last = ''
  let hidden = false
  let state = ''
  for (let look = 0; look < 12; look++) {
    if (look > 0) await new Promise(resolve => setTimeout(resolve, settle))
    const pad = await keyboardShowing(device)
    if (pad === true || (pad == null && !hidden)) {
      // From above the pad: a drag that starts on it moves nothing.
      if (hidden)
        await device.swipe({ start: '50%,45%', end: '50%,30%', duration: 400 })
      else await device.hideKeyboard().catch(() => undefined)
      hidden = true
      last = ''
      state = 'the keyboard is up'
      continue
    }
    const nodes = placed(await device.hierarchy())
    const accept = nodes.find(n => labels(n).includes('Accept'))
    if (
      accept == null ||
      accept.bounds.y + accept.bounds.height > navTop(nodes, Infinity)
    ) {
      await device.swipe({ start: '50%,70%', end: '50%,45%', duration: 400 })
      last = ''
      state = accept == null ? 'it is not listed' : 'it is under the tab bar'
      continue
    }
    const box = JSON.stringify(accept.bounds)
    if (box === last) {
      await device.tapOn(tapPoint(middle(accept)))
      return
    }
    last = box
    state = 'it is moving'
  }
  throw new Error(`Accept was never clear to press: ${state}`)
}
