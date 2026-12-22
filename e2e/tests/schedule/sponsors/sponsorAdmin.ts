import { TeamStationClient } from '../../../../src/common/api'
import type { FixtureManifest } from '../../../../src/server/dev/fixtures/accounts'
import { BlockedError } from '../../../core/result'
import type { HarnessContext } from '../../../core/spec'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import { apiToken } from '../../../rigs/media/recordingSeek'
import { recordGame } from '../../../rigs/media/sponsorRecordings'
import { stackApi, stackControl } from '../../../rigs/media/stackSpace'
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
 * The picker's own wording of one grid cell: "Photo taken on …", "Video
 * taken on …", or iOS 27's "Photo, December 23, 4:15 PM". Anchored at the
 * end, so the grid itself, which reads every cell's label joined by ", ",
 * is never taken for a cell.
 */
const CELL =
  /^(Photo|Video) taken on |^(Photo|Video), [A-Z][a-z]+ \d{1,2}(, \d{4})?, \d{1,2}:\d{2}\s?[AP]M$/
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
 * photo or video, below the limited-access card when one is drawn. The
 * picker's tabs and headings never read as a cell.
 */
function firstCell(nodes: Placed[]): Placed | undefined {
  const below = cardBottom(nodes) ?? -Infinity
  return nodes
    .filter(n => labels(n).some(l => CELL.test(l)) && middle(n).y >= below)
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
  platform: 'ios' | 'android'
): Promise<void> {
  const shown = platform === 'ios' ? 'Collections' : 'Photos'
  await device.assertVisible({ text: shown, timeout: 30_000 })
  let seen: string[] = []
  let tapped = 0
  for (let attempt = 0; attempt < 4; attempt++) {
    // The grid's cells fill in after the picker slides up.
    await new Promise(resolve => setTimeout(resolve, 2500))
    let nodes = placed(await device.hierarchy())
    if (platform === 'ios' && firstCell(nodes) == null) {
      const close = cardClose(nodes)
      if (close != null) {
        await device.tapOn(tapPoint(middle(close)))
        await new Promise(resolve => setTimeout(resolve, 1000))
        nodes = placed(await device.hierarchy())
      }
    }
    seen = [...new Set(nodes.flatMap(labels))]
    const cell = firstCell(nodes)
    if (cell == null) continue
    tapped++
    await device.tapOn(tapPoint(middle(cell)))
    // The picker slides away after the pick: it has gone once its heading
    // is not drawn for up to 8 s (a 2 s look saw it mid-slide and tapped
    // again into the app's page, run g4s3-20261223-165400).
    const gone: boolean = await device
      .assertNotVisible({ text: shown, timeout: 8_000 })
      .then(() => true)
      .catch(() => false)
    if (gone) return
  }
  throw new Error(
    tapped === 0
      ? `The ${platform} photo picker showed no photo cell ("Photo taken on …" or "Photo, <date>, <time>"); its labels: ${JSON.stringify(seen)}`
      : `The ${platform} photo picker stayed up after ${tapped} taps on its first cell; its labels: ${JSON.stringify(seen)}`
  )
}
