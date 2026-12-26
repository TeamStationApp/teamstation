import { expect } from 'chai'

import { launchAppFresh } from '../../../core/cloudPhone'
import { eventually } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { navTab } from '../../../rigs/app/navTab'
import {
  appLink,
  openInApp,
  pointAtStack
} from '../../../rigs/app/pointAtStack'
import { divisionOf, gameRow, rows, WORLD, worldCounts } from './divisionWeb'

/**
 * A division's pages and its game settings in the Android app, on the
 * `division-refinements` world, as `divisionGameRefinementsNative.e2e.ts`
 * drove them; the web's are `schedule/divisions/pages-and-game-settings`.
 *
 * - `division-pages` (N1): Search's Discover, the division's pending row
 *   opening its request, standings with exhibitions, the docked section
 *   strip and the table scrolling under a fixed name column, and the Teams
 *   tab's exhibition and unscheduled sections.
 * - `game-settings` (N2): a swap and a new placeholder opponent cancelled
 *   with nothing written, then saved as a replacement game that the app
 *   opens with the new opponent away and the home team kept, and that game
 *   withdrawn.
 */

/** A hierarchy node of the Android app. */
interface Node {
  type?: string
  text?: string
  id?: string
  bounds?: { x: number; y: number; width: number; height: number }
  children?: Node[]
}

function flatten(node: Node): Node[] {
  return [node, ...(node.children ?? []).flatMap(flatten)]
}

/** The division strip and the standings legend, the page's last line, where shown. */
async function stripAndEnd(
  m: any
): Promise<{ strip: Node | undefined; end: Node | undefined }> {
  const all = flatten(await m.hierarchy())
  return {
    strip: all.find(n => n.id?.endsWith('sticky-division-sections') === true),
    end: all.find(n => n.text?.startsWith('W: wins') === true)
  }
}

/**
 * Scrolls the division page up until its section strip docks: the strip stops
 * while the page goes on moving under it. A page that ends first, with the
 * strip still below where it docks, is shorter than this phone's screen
 * leaves room for (a taller cloud phone than the legacy's Pixel 8), so the
 * docking cannot be shown there.
 */
async function dockDivisionStrip(
  m: any
): Promise<Node & { bounds: NonNullable<Node['bounds']> }> {
  let before = await stripAndEnd(m)
  for (let swipe = 1; swipe <= 6; swipe++) {
    await m.swipe({ direction: 'UP', duration: 450 })
    const after = await stripAndEnd(m)
    if (after.strip?.bounds == null)
      throw new Error('Native division strip is missing')
    const stripMoved = after.strip.bounds.y !== before.strip?.bounds?.y
    const pageMoved =
      after.end?.bounds == null || after.end.bounds.y !== before.end?.bounds?.y
    if (!stripMoved && pageMoved)
      return after.strip as Node & { bounds: NonNullable<Node['bounds']> }
    if (!pageMoved) {
      if (after.strip.bounds.y < 400)
        return after.strip as Node & { bounds: NonNullable<Node['bounds']> }
      throw new BlockedError(
        `this phone's screen is taller than the division page needs, so the section strip cannot dock: the page ended with the strip at y ${after.strip.bounds.y} (docks below 400)`
      )
    }
    before = after
  }
  throw new Error(
    'The division page went on scrolling and the strip never docked'
  )
}

/**
 * Whether `node` is `text`, alone or as the first part of a row some
 * Android builds read as one node ("Demo Eagles, Away"), its title and
 * subtitle joined.
 */
function names(node: Node, text: string): boolean {
  return node.text === text || node.text?.startsWith(`${text}, `) === true
}

/**
 * The side `name`'s row on the game form shows: the subtitle under its title
 * (`GameFormScreen.tsx`'s team rows read "Home" or "Away", with
 * " · Placeholder" for a team outside the app), or after it where the row
 * is one node.
 */
function sideOf(nodes: Node[], name: string): string | undefined {
  const row = nodes.find(n => n.text?.startsWith(`${name}, `) === true)
  if (row?.text != null) return row.text.slice(name.length + 2)
  const title = nodes.find(n => n.text === name && n.bounds != null)?.bounds
  if (title == null) return undefined
  return nodes
    .filter(
      n =>
        n.bounds != null &&
        /^(Home|Away)( · Placeholder)?$/.test(n.text ?? '') &&
        n.bounds.y >= title.y + title.height / 2 &&
        n.bounds.y <= title.y + title.height * 3 &&
        Math.abs(n.bounds.x - title.x) <= title.height
    )
    .sort((a, b) => a.bounds!.y - b.bounds!.y)[0]?.text
}

/**
 * A container a tap is confined to, by its resource id: maestro-d's
 * `childOf` keeps the elements whose bounds lie inside the container's.
 */
interface Scope {
  id: string
}

/**
 * The division's own section strip (`StickySectionLayout.native.tsx` gives it
 * this test id; `DivisionPresentation.tsx` puts its `PillTabs` in it). Its
 * Schedule and Videos tabs share their names with the app's tab bar, which
 * comes first in the hierarchy, so a division tab is always tapped inside it.
 */
const DIVISION_SECTIONS: Scope = { id: 'sticky-division-sections' }

/** The strip's top is above this y while it is docked under the header. */
const STRIP_DOCKS_ABOVE = 400

/** The nodes inside `scope`'s bounds, as maestro-d's `childOf` keeps them. */
function inside(nodes: Node[], scope: Scope | undefined): Node[] {
  if (scope == null) return nodes
  const outer = nodes.find(n => n.id === scope.id && n.bounds != null)?.bounds
  if (outer == null) throw new Error('Native container missing: ' + scope.id)
  return nodes.filter(
    n =>
      n.bounds != null &&
      n.bounds.x >= outer.x &&
      n.bounds.y >= outer.y &&
      n.bounds.x + n.bounds.width <= outer.x + outer.width &&
      n.bounds.y + n.bounds.height <= outer.y + outer.height
  )
}

/** The Android app, launched fresh on the stack and signed in as the admin. */
async function androidApp(
  ctx: HarnessContext
): Promise<{ m: any; appId: string }> {
  const appId = ctx.app('teamstation-android')
  const m = await ctx.attach('phone', { appId })
  await launchAppFresh(m, { appId })
  await pointAtStack(m, ctx.stack.origin, appId)
  await ctx.signIn('admin', m)
  return { m, appId }
}

/**
 * The app's safe band between its header and its tab bar, from the hierarchy.
 * A division's section strip docked under the header counts as the header,
 * except for a tap inside the strip (`scope`): the page's own controls scroll
 * behind it, and a tap there presses one of its tabs.
 */
function band(
  nodes: Node[],
  scope?: Scope
): {
  top: number
  bottom: number
  width: number
  height: number
} {
  const width = Math.max(
    ...nodes.map(n => (n.bounds == null ? 0 : n.bounds.x + n.bounds.width))
  )
  const height = Math.max(
    ...nodes.map(n => (n.bounds == null ? 0 : n.bounds.y + n.bounds.height))
  )
  const top = Math.max(
    0,
    ...nodes
      .filter(
        n =>
          n.bounds != null &&
          n.bounds.y < height / 4 &&
          (n.text === 'Back' ||
            n.text?.startsWith('Account,') === true ||
            (scope?.id !== DIVISION_SECTIONS.id &&
              n.id === DIVISION_SECTIONS.id &&
              n.bounds.y < STRIP_DOCKS_ABOVE))
      )
      .map(n => n.bounds!.y + n.bounds!.height)
  )
  const bottom = Math.min(
    height,
    ...nodes
      .filter(
        n =>
          n.bounds != null &&
          n.bounds.y > height / 2 &&
          // The tab bar by its test id (`AppNavCapsule.tsx`): its labels are
          // also the division strip's Schedule and Videos tabs.
          n.id === 'tab-bar-capsule'
      )
      .map(n => n.bounds!.y)
  )
  return { top, bottom, width, height }
}

/**
 * Whether the division's section strip lies over a point this far down the
 * screen: docked under the header, it covers what scrolls beneath it, which
 * the hierarchy lists all the same.
 */
function underStrip(nodes: Node[], y: number): boolean {
  const strip = nodes.find(
    n => n.id === DIVISION_SECTIONS.id && n.bounds != null
  )?.bounds
  return strip != null && y > strip.y - 24 && y < strip.y + strip.height + 24
}

/**
 * Taps `text` once it sits clear of the header, the docked section strip and
 * the tab bar; with `scope`, only the `text` inside that container (a
 * division tab, never the tab bar's item of the same name).
 */
async function nativeTap(
  m: any,
  text: string,
  scope?: Scope,
  search: { maxScrolls: number; timeout: number } = {
    maxScrolls: 6,
    timeout: 7000
  }
): Promise<void> {
  const element = scope == null ? { text } : { text, childOf: scope }
  try {
    await m.scrollUntilVisible({
      element,
      centerElement: true,
      ...search
    })
  } catch {
    await m.scrollUntilVisible({
      element,
      centerElement: true,
      direction: 'UP',
      maxScrolls: 20,
      timeout: 15000
    })
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    const nodes = flatten(await m.hierarchy())
    const node = inside(nodes, scope).find(
      n => names(n, text) && n.bounds != null
    )
    if (node?.bounds == null) throw new Error('Native action missing: ' + text)
    const { top, bottom } = band(nodes, scope)
    const center = node.bounds.y + node.bounds.height / 2
    if (center < top + 24 || (scope == null && underStrip(nodes, center))) {
      await m.swipe({ start: '50%,35%', end: '50%,75%', duration: 400 })
      continue
    }
    if (center > bottom - 24) {
      await m.swipe({ start: '50%,75%', end: '50%,35%', duration: 400 })
      continue
    }
    // In a container, the one just found: a selector takes any text that
    // holds the word, so the "11 teams" of a header scrolled under the strip
    // can be tapped for the strip's Teams.
    if (scope == null) await m.tapOn({ ...element, timeout: 15000 })
    else {
      const x = Math.round(node.bounds.x + node.bounds.width / 2)
      await m.tapOn({ point: `${x},${Math.round(center)}` })
    }
    return
  }
  throw new Error('Native action is obscured by navigation: ' + text)
}

/**
 * Opens the placeholder form from the team picker. A tap while the picker
 * is still sliding up or loading its suggestions can leave it open (seen on
 * a Device Farm Pixel), so the picker is tapped again until the form's
 * heading shows, twice at most.
 */
async function openPlaceholderForm(m: any): Promise<void> {
  let missed: unknown
  for (let tap = 1; tap <= 2; tap++) {
<<<<<<< origin/develop
    // Under every suggested team, further than `nativeTap` looks.
    await m.scrollUntilVisible({
      element: { text: 'Create Placeholder Team' },
      centerElement: true,
      maxScrolls: 60,
      timeout: 120000
    })
    await nativeTap(m, 'Create Placeholder Team')
=======
    // Under up to 50 suggested teams, a card each.
    await nativeTap(m, 'Create Placeholder Team', undefined, {
      maxScrolls: 50,
      timeout: 90000
    })
>>>>>>> paul/schedulingImprovements
    try {
      await m.assertVisible({ text: 'TEAM NAME', timeout: 15000 })
      return
    } catch (error) {
      missed = error
    }
  }
  throw new Error(
    `Create Placeholder Team never opened the placeholder form: the team picker stayed after two taps (${String(missed)})`
  )
}

/** Types into the field under the heading `label`, then checks it held. */
async function nativeInput(
  m: any,
  label: string,
  value: string
): Promise<void> {
  await m.scrollUntilVisible({
    element: { text: label.toUpperCase() },
    centerElement: true,
    timeout: 15000
  })
  let focused = false
  for (let attempt = 0; attempt < 5; attempt++) {
    const nodes = flatten(await m.hierarchy())
    const heading = nodes.find(
      n => n.text === label.toUpperCase() && n.bounds != null
    )
    const field = nodes
      .filter(
        n =>
          n.type === 'EditText' &&
          n.bounds != null &&
          heading?.bounds != null &&
          n.bounds.y >= heading.bounds.y
      )
      .sort((a, b) => a.bounds!.y - b.bounds!.y)[0]
    if (field?.bounds == null) throw new Error('Native field missing: ' + label)
    const { top, bottom, width, height } = band(nodes)
    const center = field.bounds.y + field.bounds.height / 2
    if (center > bottom - 40) {
      await m.swipe({ start: '50%,75%', end: '50%,35%', duration: 400 })
      continue
    }
    if (center < top + 40) {
      await m.swipe({ start: '50%,35%', end: '50%,75%', duration: 400 })
      continue
    }
    await m.tapOn({
      point: `${(100 * (field.bounds.x + field.bounds.width / 2)) / width}%,${(100 * center) / height}%`
    })
    focused = true
    break
  }
  if (!focused) throw new Error('Native field obscured by navigation: ' + label)
  await m.eraseText({ characters: 250 })
  await m.inputText({ text: value })
  const entered = flatten(await m.hierarchy())
  expect(
    entered.some(n => n.type === 'EditText' && n.text === value),
    'Native field retains input: ' + label
  ).equals(true)
  // The field is in the team picker, a modal: hiding the keyboard is a Back
  // there, which closes it. A tap on the caption puts the keyboard away.
  await m.tapOn({ text: label.toUpperCase(), timeout: 15000 })
}

export default defineHarness({
  id: 'schedule/divisions/android-pages-and-game-settings',
  title:
    "A division's pages and its games' settings in the Android app: its schedule, standings, sections and teams, and a game replaced and withdrawn",
  kind: 'e2e',
  covers: [
    'src/app/screens/DivisionPresentation.tsx',
    'src/app/screens/DivisionStandings.tsx',
    'src/app/screens/DivisionScreen.tsx',
    'src/app/screens/EventSettingsScreen.tsx',
    'src/app/screens/GameFormScreen.tsx',
    'src/app/screens/PlaceholderTeamForm.tsx',
    'src/app/screens/NotificationsScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  exclusive: false,
  surfaces: {
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'division-pages': async ctx => {
      const s = await divisionOf(ctx)
      const { m, appId } = await androidApp(ctx)
      const open = async (path: string): Promise<void> => {
        await openInApp(m, appId, appLink(path))
      }
      await m.assertVisible({ text: 'Search', timeout: 15000 })
      await navTab(m, 'search')
      await m.assertVisible({ text: 'Discover', timeout: 15000 })
      await open(`/groups/division/${s.ids.division}`)
      await m.assertVisible({ text: 'In-Season', timeout: 15000 })
      await nativeTap(m, 'Schedule', DIVISION_SECTIONS)
      await nativeTap(m, 'Upcoming')
      // A division's header has a line for its league and one above its
      // counts, so the pending game can start below the fold.
      await m.scrollUntilVisible({
        element: { text: 'Pending approval' },
        centerElement: true,
        maxScrolls: 6,
        timeout: 15000
      })
      const pendingAction = flatten(await m.hierarchy()).find(
        n =>
          n.text?.includes(s.names.Visitors) === true &&
          n.text.includes('Pending approval')
      )
      if (pendingAction?.text == null)
        throw new Error('Native pending schedule action is missing')
      await nativeTap(m, pendingAction.text)
      await m.assertVisible({ text: 'Withdraw invitation', timeout: 15000 })
      await open(`/groups/division/${s.ids.division}`)
      await m.assertVisible({ text: 'In-Season', timeout: 15000 })
      await m.assertVisible({ text: 'Standings', timeout: 15000 })
      await nativeTap(m, 'Include Exhibitions')
      // Its team's row can stand below the fold.
      await m.scrollUntilVisible({ element: { text: '.625' }, timeout: 15000 })
      await m.assertVisible({ text: '.625', timeout: 15000 })
      const docked = await dockDivisionStrip(m)
      // Docked right under the header, whatever its height on this phone.
      const header = band(flatten(await m.hierarchy())).top
      expect(header).greaterThan(0)
      expect(docked.bounds.y).at.least(header - 1)
      expect(docked.bounds.y - header).lessThan(docked.bounds.height / 2)
      const nameBefore = flatten(await m.hierarchy()).find(
        n => n.text === s.names.Hawks
      )
      expect(nameBefore?.bounds).not.equals(undefined)
      await m.swipe({ direction: 'LEFT', duration: 450 })
      await m.assertVisible({ text: s.names.Hawks, timeout: 15000 })
      const afterTable = flatten(await m.hierarchy())
      const nameAfter = afterTable.find(n => n.text === s.names.Hawks)
      expect(nameAfter?.bounds).not.equals(undefined)
      expect(nameAfter?.bounds?.x).equals(nameBefore?.bounds?.x)
      expect(afterTable.some(n => n.text === 'Away')).equals(true)
      const strip = docked.bounds
      await m.swipe({
        startX: Math.round(strip.x + strip.width * 0.9),
        endX: Math.round(strip.x + strip.width * 0.1),
        startY: Math.round(strip.y + strip.height / 2),
        endY: Math.round(strip.y + strip.height / 2),
        duration: 450
      })
      // The strip's own Teams tab, in its row, wherever the swipe left it.
      const teamsTab = flatten(await m.hierarchy()).find(
        n =>
          n.text === 'Teams' &&
          n.bounds != null &&
          n.bounds.y >= strip.y &&
          n.bounds.y + n.bounds.height <= strip.y + strip.height
      )
      if (teamsTab?.bounds == null)
        throw new Error('Native Teams tab is missing after horizontal swipe')
      expect(teamsTab.bounds.x + teamsTab.bounds.width).at.most(
        strip.x + strip.width
      )
      await nativeTap(m, 'Teams', DIVISION_SECTIONS)
      await m.scrollUntilVisible({
        element: { text: 'EXHIBITION TEAMS' },
        centerElement: true,
        timeout: 15000
      })
      await m.assertVisible({ text: 'EXHIBITION TEAMS', timeout: 15000 })
      await m.scrollUntilVisible({
        element: { text: 'UNSCHEDULED' },
        centerElement: true,
        timeout: 15000
      })
      await ctx.checkpoint(
        'native-team-sections',
        {
          expect: [
            {
              text: "These teams are in the division but don't have scheduled games."
            }
          ]
        },
        m
      )
    },
    'game-settings': async ctx => {
      const s = await divisionOf(ctx)
      const { m, appId } = await androidApp(ctx)
      const open = async (path: string): Promise<void> => {
        await openInApp(m, appId, appLink(path))
      }
      const game = s.ids.game
      await open(`/games/${game}/settings`)
      await m.assertVisible({ text: 'Swap home and away', timeout: 15000 })
      const before = await gameRow(ctx, game)
      await nativeTap(m, 'Swap home and away')
      await nativeTap(m, 'Cancel')
      expect(await gameRow(ctx, game)).deep.equals(before)
      await open(`/games/${game}/settings`)
      await m.scrollUntilVisible({
        element: { text: 'Save' },
        centerElement: true,
        timeout: 15000
      })
      await m.assertVisible({ text: 'Save', timeout: 15000 })
      const count = (await worldCounts(s)).teams
      const preview = `Demo Native Preview ${s.world.nonce}`
      await nativeTap(m, s.names.Eagles)
      await openPlaceholderForm(m)
      await nativeInput(m, 'Team name', preview)
      await nativeTap(m, 'Continue')
      await nativeTap(m, 'Skip')
      await nativeTap(m, 'Skip')
      await nativeTap(m, 'Cancel')
      expect((await worldCounts(s)).teams).equals(count)
      const opponentName = `Demo Native Opponent ${s.world.nonce}`
      await open(`/games/${game}/settings`)
      await nativeTap(m, s.names.Eagles)
      await openPlaceholderForm(m)
      await nativeInput(m, 'Team name', opponentName)
      await nativeTap(m, 'Continue')
      await nativeTap(m, 'Skip')
      await nativeTap(m, 'Skip')
      await nativeTap(m, 'Save')
      await m.assertVisible({ text: 'Game changes saved', timeout: 15000 })
      await m.assertVisible({ text: opponentName, timeout: 15000 })
      await m.scrollUntilVisible({
        element: { text: 'Event settings' },
        direction: 'UP',
        centerElement: true,
        timeout: 15000
      })
      await m.assertVisible({ text: 'Event settings', timeout: 15000 })
      const placeholder = await rows(
        ctx,
        'select * from teams where name = $1',
        [opponentName]
      )
      expect(placeholder).length(1)
      expect(placeholder[0]).includes({
        kind: 'external',
        custodian_type: 'team',
        custodian_id: s.ids.Hawks
      })
      expect(await gameRow(ctx, game)).includes({
        status: 'cancelled',
        cancellation_reason: 'replacement'
      })
      const [newGame] = await rows(
        ctx,
        'select id from games where away_team_id = $1',
        [placeholder[0].id]
      )
      expect(newGame.id).not.equals(game)
      // Read from the screen: Mason's Android assertNotVisible reports an
      // element that leaves during its lookup as still there.
      await eventually(async () => {
        expect(JSON.stringify(await m.hierarchy())).not.includes(
          'Game changes saved'
        )
      }, 8000)
      // The app reads the replacement game: its form shows the new
      // placeholder opponent away and the division's home team kept.
      await open(`/games/${String(newGame.id)}/settings`)
      await m.assertVisible({ text: opponentName, timeout: 15000 })
      await eventually(async () => {
        const nodes = flatten(await m.hierarchy())
        expect(sideOf(nodes, opponentName), 'the new opponent').equals(
          'Away · Placeholder'
        )
        expect(sideOf(nodes, s.names.Hawks), 'the home team').equals('Home')
      }, 15000)
      await nativeTap(m, `Withdraw ${s.names.Hawks}`)
      await nativeTap(m, 'Confirm withdrawal')
      await ctx.checkpoint(
        'native-withdrawn',
        {
          expect: [{ text: 'Game changes saved' }],
          readBack: async () => {
            expect(await gameRow(ctx, String(newGame.id))).includes({
              status: 'cancelled',
              cancellation_reason: 'withdrawal',
              withdrawn_by_team_id: s.ids.Hawks
            })
          }
        },
        m
      )
    }
  }
})
