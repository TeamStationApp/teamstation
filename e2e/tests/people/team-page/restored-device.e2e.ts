import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { keyboardShowing } from '../../../core/keyboard'
import { eventually } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { typeIntoField } from '../../../core/typeInto'
import { scrollIntoClearView } from '../../../rigs/app/clearView'
import { navTabId } from '../../../rigs/app/navTab'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import {
  type Bounds,
  boundsOf,
  buttonAround,
  fieldSearchStep,
  fieldStep,
  flatten,
  keyboardAwayStep,
  middleOf,
  named,
  type Node,
  percentOf,
  rowHeight,
  tapStep,
  viewportOf,
  wordsOf
} from '../../../rigs/people/restoredDeviceLogic'
import { signOutFromAccount } from '../../../rigs/people/signOutPhone'

/**
 * The restored team page in the phone app: Home's team row opening the
 * five-section shell, the standings' placeholder key in both filters with
 * the name column frozen, gear-only management with Back leaving a typed
 * name unsaved, a visitor's restricted sections, the league and division
 * heroes' gears, and a game's settings: a swap canceled without a change, a
 * placeholder opponent made and kept by Demo Hawks, the original game
 * canceled for a distinct replacement, and Demo Hawks' withdrawal from it.
 * Each scenario seeds its own `team-restoration` world and signs its admin
 * in; what the scenarios saved is read back from the stack's database,
 * limited to the world's own teams.
 */

/**
 * Puts the keyboard away when one is known to be up (keyboardAwayStep). On
 * Android, hiding a keyboard that is already gone is a Back, which closes
 * the sheet the form is on.
 */
async function keyboardAway(
  m: any,
  where?: { android: boolean; modal: boolean }
): Promise<void> {
  if (keyboardAwayStep(await keyboardShowing(m), where) === 'hide')
    await m.hideKeyboard()
}

const WORLD = 'team-restoration'
/**
 * A badge at its row's top is above the row's middle by more than this, and
 * one under the name makes its row taller by more, in the tree's own unit.
 */
const BADGE_OFF = 2
const LONG_NAME = 'Christian Encarnacion-Strand'
/** What a visitor's Stats says in place of its players' figures. */
const MEMBERS_ONLY = '.*member of this team to see individual player stats.*'
/** The sign-in page's title, which a signed-out app opens on. */
const SIGNED_OUT = 'Sign in to TeamStation'

interface Phone {
  world: FixtureManifest
  ids: Record<string, string>
  hawks: string
  m: any
  /** Opens a page of the app by its own link, from a stopped app. */
  visit: (path: string) => Promise<void>
  /**
   * Taps the control `text` names once it is clear of header and tab bar,
   * and waits for the screen to settle unless `settle` is false: a tap whose
   * answer is a five-second notice checks it at once.
   */
  tap: (text: string, settle?: boolean) => Promise<void>
  teamTab: () => Promise<void>
  /** Types `value` into the field `label`, clearing what it held. */
  input: (label: string, value: string) => Promise<void>
  show: (text: string) => Promise<void>
  /** Back one screen: Android's Back, or the header's Back on iOS, which has none. */
  back: () => Promise<void>
}

function appKind(ctx: HarnessContext): string {
  return ctx.surface === 'android-app'
    ? 'teamstation-android'
    : 'teamstation-ios'
}

/** Seeds the world and signs its admin in on the phone. */
async function signedIn(ctx: HarnessContext): Promise<Phone> {
  const world = await ctx.fixture(WORLD)
  const { ids } = world
  const m = ctx.attached('phone')
  const appId = ctx.app(appKind(ctx))
  const show = async (text: string): Promise<void> => {
    await m.assertVisible({ text, timeout: 15000 })
  }
  const visit = async (path: string): Promise<void> => {
    await openInApp(m, appId, appLink(path))
    await m.waitForAnimationToEnd()
  }
  const hierarchy = async (): Promise<Node> => (await m.hierarchy()) as Node
  /**
   * The screen once it has stopped moving: two reads half a second apart
   * that agree. A cloud Android driver answers waitForAnimationToEnd at once,
   * so a control read while a scroll still runs is tapped where it was.
   */
  const still = async (): Promise<Node> => {
    let last = JSON.stringify(await hierarchy())
    for (let read = 0; read < 16; read++) {
      await new Promise(resolve => setTimeout(resolve, 500))
      const now = await hierarchy()
      const drawn = JSON.stringify(now)
      if (drawn === last) return now
      last = drawn
    }
    expect.fail('The screen never settled')
  }
  /**
   * Scrolls until `text` shows: down, and then up. iOS lists a form's
   * off-screen rows with their bounds, so `tapStep` swipes towards them;
   * Android's tree holds only what is on screen, so a control above the
   * fold (a game's teams, once the form was scrolled to Save) is found by
   * scrolling back up.
   */
  const scrollTo = async (text: string): Promise<void> => {
    const below: boolean = await m
      .scrollUntilVisible({
        element: { text },
        centerElement: true,
        timeout: 15000
      })
      .then(() => true)
      .catch(() => false)
    if (!below)
      await m.scrollUntilVisible({
        element: { text },
        direction: 'UP',
        centerElement: true,
        timeout: 15000
      })
  }
  const tap = async (text: string, settle = true): Promise<void> => {
    let before: Bounds | undefined
    for (let attempt = 0; attempt < 10; attempt++) {
      await m.waitForAnimationToEnd()
      const tree = await still()
      const step = tapStep(tree, text, before)
      before = undefined
      if (step.kind === 'hide-keyboard') {
        await keyboardAway(m)
        continue
      }
      if (step.kind === 'tap-text' || step.kind === 'tap-point') {
        // Native labels are not accessibility identifiers: a button is
        // tapped by its label, as WDA targets it; a section tab, whose name
        // the tab bar shares, where it is.
        await m.tapOn(
          step.kind === 'tap-text'
            ? { text, timeout: 15000 }
            : { point: step.point }
        )
        if (settle) await m.waitForAnimationToEnd()
        return
      }
      if (step.kind === 'swipe') {
        before = boundsOf(tree, text)
        await m.swipe({ start: step.start, end: step.end, duration: 400 })
      } else await scrollTo(text)
    }
    throw new Error(
      'Native control could not be positioned clear of header/nav: ' + text
    )
  }
  /** Taps the page's Team tab: the one in line with Stats, not the hero's kind pill, which reads Team too. */
  const teamTab = async (): Promise<void> => {
    await m.waitForAnimationToEnd()
    const nodes = flatten(await still())
    const row = nodes.find(n => named(n, 'Stats') && n.bounds != null)?.bounds
    const tab = nodes.find(
      n =>
        named(n, 'Team') &&
        n.bounds != null &&
        row != null &&
        Math.abs(n.bounds.y - row.y) < row.height
    )
    expect(tab, 'the Team tab, beside Stats').not.equals(undefined)
    await m.tapOn({ point: middleOf(tab!.bounds!) })
    await m.waitForAnimationToEnd()
  }
  /**
   * Brings the field labelled `label` onto the screen (fieldSearchStep):
   * up the page first, then down, failing with the field's name.
   */
  const reach = async (label: string): Promise<void> => {
    for (let swipes = 0; ; swipes++) {
      const step = fieldSearchStep(await still(), label, swipes)
      if (step.kind === 'found') return
      await m.swipe({ start: step.start, end: step.end, duration: 800 })
    }
  }
  const input = async (label: string, value: string): Promise<void> => {
    await reach(label)
    // An empty field has no Clear button.
    const filled: boolean = await m
      .assertVisible({ text: `Clear ${label}`, timeout: 1000 })
      .then(() => true)
      .catch(() => false)
    if (filled) await tap(`Clear ${label}`)
    // Clear may scroll the form; the field is found again.
    await reach(label)
    for (let attempt = 0; attempt < 8; attempt++) {
      await m.waitForAnimationToEnd()
      const step = fieldStep(await hierarchy(), label)
      if (step.kind === 'swipe') {
        await m.swipe({ start: step.start, end: step.end, duration: 400 })
        continue
      }
      // iOS names the field by its label: the core's typing focuses it, reads
      // the value back and types a dropped key again (iOS 27 drops keys under
      // a whole string). An Android field is tapped where it is, as its tree
      // reads it by its value.
      if (step.byLabel) {
        await typeIntoField(m, { id: label, name: label }, value)
        await show(value)
        return
      }
      await m.tapOn({ point: step.point })
      await m.waitForAnimationToEnd()
      try {
        await m.inputText({ text: value })
      } catch (error) {
        // This driver failure delivered no input; focus again.
        if (String(error).includes('no keyboard appeared') && attempt < 7)
          continue
        throw error
      }
      // The hierarchy leaves out a text field's value; the assertion reads it.
      await show(value)
      return
    }
    throw new Error(
      'Native input could not be positioned clear of header/nav/keyboard: ' +
        label
    )
  }

  await m.launchApp({ appId, stopApp: true })
  // Each run seeds its own admin, so a session from an earlier one goes.
  const signedOut: boolean = await m
    .assertVisible({ text: SIGNED_OUT, timeout: 12000 })
    .then(() => true)
    .catch(() => false)
  if (!signedOut) {
    await visit('account')
    await signOutFromAccount(m)
    await show(SIGNED_OUT)
  }
  await ctx.signIn('admin', m)
  const back = async (): Promise<void> => {
    if (ctx.surface === 'android-app') await m.back()
    else await m.tapOn({ text: '^Back$', timeout: 15000 })
    await m.waitForAnimationToEnd()
  }
  return {
    world,
    ids,
    hawks: ids.teamAName,
    m,
    visit,
    tap,
    teamTab,
    input,
    show,
    back
  }
}

/** The games and teams of the world, and the placeholders Demo Hawks keep. */
async function inspect(
  ctx: HarnessContext,
  ids: Record<string, string>
): Promise<{
  games: Array<Record<string, unknown>>
  teams: Array<Record<string, unknown>>
}> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError(
      "this stack has no control routes to read the games' saved state from"
    )
  const teamIds = [
    ids.teamA,
    ids.teamB,
    ids.comets,
    ids.owls,
    ids.foxes,
    ids.unscheduled,
    ids.visitors
  ]
  const games = await control.sql(
    `SELECT id, home_team_id, away_team_id, status, venue,
            cancellation_reason, withdrawn_by_team_id
       FROM games
      WHERE home_team_id = ANY($1::text[]) OR away_team_id = ANY($1::text[])
      ORDER BY id`,
    [teamIds]
  )
  const teams = await control.sql(
    `SELECT id, name, kind, custodian_type, custodian_id
       FROM teams
      WHERE id = ANY($1::text[])
         OR (custodian_type = 'team' AND custodian_id = $2)
      ORDER BY id`,
    [teamIds, ids.teamA]
  )
  return { games: games.rows, teams: teams.rows }
}

/** N1: Home's team row, the shell's tabs, the pending card, and both standings filters. */
async function homeShell(ctx: HarnessContext): Promise<void> {
  const p = await signedIn(ctx)
  const { m, ids, hawks } = p
  await p.show(`.*${hawks}.*`)
  await m.tapOn({ text: `${hawks}, ${ids.divisionAName} · 2–1–1` })
  await p.show('Team')
  await p.show('Stats')
  await p.show('GAME VIDEO LIBRARY')
  await ctx.checkpoint(
    'team-after',
    { expect: [{ text: 'GAME VIDEO LIBRARY' }, { text: 'Stats' }] },
    m
  )
  await p.tap('Schedule')
  await p.show('Pending approval')
  await p.teamTab()
  await p.tap('Stats')
  await p.tap('Videos')
  await p.visit(`groups/division/${ids.divisionA}`)
  await p.show('Standings')
  await ctx.checkpoint('ph-after', { expect: [{ text: 'Standings' }] }, m)
  await m.scrollUntilVisible({
    element: { text: '.*PH means placeholder team.*' },
    centerElement: true,
    timeout: 15000
  })
  await p.show('.*PH means placeholder team.*')
  const foxes = `Open ${ids.foxesName}`
  await m.scrollUntilVisible({
    element: { text: foxes },
    centerElement: true,
    timeout: 15000
  })
  const tree = (await m.hierarchy()) as Node
  const before = boundsOf(tree, foxes)
  expect(before, foxes).not.equals(undefined)
  const y = percentOf(before!.y + before!.height / 2, viewportOf(tree)!.height)
  // The table scrolls sideways; its name column stays where it was.
  for (let i = 0; i < 4; i++)
    await m.swipe({ start: `90%,${y}%`, end: `52%,${y}%`, duration: 400 })
  await p.show('Placeholder team')
  await ctx.checkpoint(
    'ph-scroll-after',
    {
      expect: [{ text: 'Placeholder team' }],
      readBack: async () => {
        expect(
          boundsOf((await m.hierarchy()) as Node, foxes)?.x,
          'the frozen name column'
        ).equals(before!.x)
      }
    },
    m
  )
  await p.tap('Include Exhibitions')
  await p.show('.625')
  await ctx.checkpoint('exhibitions', { expect: [{ text: '.625' }] }, m)
}

/**
 * N2: management behind the gear, its rows divided, Back leaving a typed name
 * unsaved, a name saved on its own and the page back on its tab; a visitor's
 * sections; and two divisions' People, a badge beside a short name at its
 * row's upper right, and under a name it does not fit beside.
 */
async function gearManagement(ctx: HarnessContext): Promise<void> {
  const p = await signedIn(ctx)
  const { m, ids, hawks } = p
  // The schedule can open at its next game, the hero scrolled away. Android
  // finds a text within a longer one, and "Demo Managed Field" is on screen
  // then: the gear is matched whole.
  const manage = async (): Promise<void> => {
    await m.scrollUntilVisible({
      element: { text: '^Manage$' },
      direction: 'UP',
      centerElement: true,
      timeout: 15000
    })
    await p.tap('Manage')
  }
  // Below the fold on a short screen once the hero is back in view.
  const pendingGame = async (): Promise<void> => {
    await m.scrollUntilVisible({
      element: { text: 'Pending approval' },
      timeout: 15000
    })
  }
  await p.visit(`teams/${ids.teamA}?tab=schedule`)
  await p.show(hawks)
  await manage()
  // The management section can start below the fold on a short screen, and
  // an Android tree holds only what is on it: down to it; input finds the
  // name field above it.
  await m.scrollUntilVisible({
    element: { text: 'TEAM MANAGEMENT' },
    timeout: 15000
  })
  // The whole card, for its picture: a phone's tree has no node for the
  // dividers between its rows.
  await m.scrollUntilVisible({
    element: { text: 'Create Player' },
    centerElement: true,
    timeout: 15000
  })
  await m.waitForAnimationToEnd()
  // Android stops as soon as its last row is on screen, under the tab bar.
  const card = (await m.hierarchy()) as Node
  const last = boundsOf(card, 'Create Player')
  const screen = viewportOf(card)
  if (
    last != null &&
    screen != null &&
    last.y + last.height > screen.height * 0.85
  ) {
    await m.swipe({ start: '50%,65%', end: '50%,45%', duration: 800 })
    await m.waitForAnimationToEnd()
  }
  await ctx.checkpoint(
    'team-management',
    {
      expect: [
        { text: 'Add Person to Team' },
        { text: 'Create Invite Link' },
        { text: 'Add Player' },
        { text: 'Create Player' }
      ]
    },
    m
  )
  await p.input('Name', 'Demo Preview Name')
  await keyboardAway(m)
  await p.back()
  await p.show(hawks)
  await pendingGame()
  await manage()
  await p.input('Name', 'Demo Renamed Hawks')
  await keyboardAway(m)
  await p.tap('Save name')
  await p.show('Name saved')
  await p.back()
  await p.show('Demo Renamed Hawks')
  await pendingGame()
  await ctx.checkpoint(
    'renamed',
    {
      expect: [{ text: 'Demo Renamed Hawks' }, { text: 'Pending approval' }],
      readBack: async () => {
        const { teams } = await inspect(ctx, ids)
        expect(teams.find(team => team.id === ids.teamA)?.name).equals(
          'Demo Renamed Hawks'
        )
      }
    },
    m
  )
  await manage()
  await p.input('Name', hawks)
  await keyboardAway(m)
  await p.tap('Save name')
  await p.show('Name saved')
  await p.back()
  await p.show(hawks)
  // A signed-in visitor gets the team's own page in its non-member view: it
  // opens on the video library, its people and schedule show, and its
  // players' stats are kept for members.
  await p.visit(`groups/team/${ids.visitors}`)
  await p.show('GAME VIDEO LIBRARY')
  await p.teamTab()
  await p.show('ADMINS')
  await p.tap('Schedule')
  await p.show('.*games, .* to play')
  await p.tap('Stats')
  await p.show(MEMBERS_ONLY)
  await ctx.checkpoint(
    'visitor-sections',
    { expect: [{ text: MEMBERS_ONLY }] },
    m
  )
  // The league's administrator is one in its divisions too, and a badge says
  // so. A name short enough for every phone, before a list of his is read.
  const rename = async (first: string, last: string): Promise<void> => {
    const control = ctx.stack.control
    if (control == null)
      throw new BlockedError(
        'this stack has no control routes to rename a person through'
      )
    await control.sql(
      'UPDATE users SET first_name = $2, last_name = $3, display_name = $4 WHERE id = $1',
      [p.world.accounts.admin.userId, first, last, `${first} ${last}`]
    )
  }
  await rename('Ty', 'Cobb')
  await p.visit(`groups/division/${ids.divisionA}?tab=people`)
  await p.show('ADMINS')
  // The whole label: the header's account button bears the name too.
  await m.scrollUntilVisible({
    element: { text: '^Ty Cobb$' },
    centerElement: true,
    timeout: 15000
  })
  await m.waitForAnimationToEnd()
  // iOS reads a row as one button, with no node for its badge: there the row's
  // height, below, tells a badge under the name from one beside it.
  let besideHeight: number | undefined
  const measured: string[] = []
  const measure = (tree: Node, name: string): number | undefined => {
    const height = rowHeight(tree, name)
    const badge = buttonAround(tree, 'League admin')
    measured.push(
      `${name}: row height ${height ?? 'not found'}, badge ${
        badge == null ? 'not in the tree' : JSON.stringify(badge)
      }`
    )
    writeFileSync(ctx.artifact('badge-rows.log'), measured.join('\n') + '\n')
    return height
  }
  await m.takeScreenshot({ path: ctx.artifact('badge-beside-name.png') })
  await ctx.checkpoint(
    'division-people',
    {
      expect: [{ text: '^Ty Cobb$' }],
      readBack: async () => {
        const tree = (await m.hierarchy()) as Node
        besideHeight = measure(tree, 'Ty Cobb')
        expect(besideHeight, "the short name's row").not.equals(undefined)
        const drawn = buttonAround(tree, 'League admin')
        if (drawn == null && ctx.surface === 'ios-app') return
        expect(drawn, 'the League admin badge in its row').not.equals(undefined)
        const middle = ({ y, height }: Bounds): number => y + height / 2
        expect(
          middle(drawn!.button) - middle(drawn!.text),
          "the badge's middle, above its row's"
        ).greaterThan(BADGE_OFF)
      }
    },
    m
  )
  // A name no phone has room for beside the badge, on a list not read before.
  await rename('Christian', 'Encarnacion-Strand')
  await p.visit(`groups/division/${ids.playoffs}?tab=people`)
  await p.show('ADMINS')
  await m.scrollUntilVisible({
    element: { text: `^${LONG_NAME}$` },
    centerElement: true,
    timeout: 15000
  })
  await m.waitForAnimationToEnd()
  await m.takeScreenshot({ path: ctx.artifact('badge-under-name.png') })
  await ctx.checkpoint(
    'badge-under-name',
    {
      expect: [{ text: `^${LONG_NAME}$` }],
      readBack: async () => {
        const tree = (await m.hierarchy()) as Node
        expect(
          measure(tree, LONG_NAME),
          "the long name's row, taller by its badge's line"
        ).greaterThan(besideHeight! + BADGE_OFF)
        const drawn = buttonAround(tree, 'League admin')
        if (drawn == null && ctx.surface === 'ios-app') return
        expect(drawn, 'the League admin badge in its row').not.equals(undefined)
        const name = wordsOf(tree, LONG_NAME)
        expect(name, 'the name in its row').not.equals(undefined)
        expect(drawn!.text.y, 'the badge, below the name').gte(
          name!.y + name!.height
        )
      }
    },
    m
  )
}

/** N3: the league and division heroes' gears, and the Unscheduled explanation. */
async function leagueDivisionHeroes(ctx: HarnessContext): Promise<void> {
  const p = await signedIn(ctx)
  const { m, ids } = p
  await m.tapOn({ id: navTabId('search') })
  await p.show('Discover')
  await p.visit(`groups/league/${ids.leagueA}`)
  await p.show('League settings')
  await p.tap('League settings')
  await p.show('Save name')
  await p.visit(`groups/division/${ids.divisionA}`)
  await p.tap('Division settings')
  await p.show('Save name')
  await p.visit(`groups/division/${ids.divisionA}?tab=teams`)
  await p.show('Teams')
  // The explanation itself, not its heading: brought clear of the tab bar
  // and the system bars, so the whole of it is read.
  const explained = await scrollIntoClearView(m, {
    text: '.*These teams are in the division.*'
  })
  console.log(
    `unscheduled: the explanation at y ${explained.y}–${explained.y + explained.height}`
  )
  await p.show('.*These teams are in the division.*')
  await ctx.checkpoint(
    'unscheduled',
    { expect: [{ text: '.*These teams are in the division.*' }] },
    m
  )
}

/**
 * Opens the team picker's placeholder form. Its row is under every suggested
 * team, and the stack suggests those of the other scenarios it has run.
 */
async function openPlaceholderForm(p: Phone): Promise<void> {
  await p.m.scrollUntilVisible({
    element: { text: 'Create Placeholder Team.*' },
    centerElement: true,
    maxScrolls: 60,
    timeout: 120000
  })
  await p.tap('Create Placeholder Team')
}

/**
 * N4: a game's own settings. A swap canceled changes nothing; Save says so
 * until its notice goes; a placeholder opponent canceled is not made, and one
 * saved is kept by Demo Hawks, cancels the original for a distinct
 * replacement, which Demo Hawks then withdraw from.
 */
async function settingsSwap(ctx: HarnessContext): Promise<void> {
  const p = await signedIn(ctx)
  const { m, ids, hawks } = p
  const android = ctx.surface === 'android-app'
  const eagles = ids.teamBName
  await p.visit(`games/${ids.managedGame}/settings`)
  await p.show('Swap home and away')
  const before = await inspect(ctx, ids)
  await p.tap('Swap home and away')
  await p.tap('Cancel')
  expect((await inspect(ctx, ids)).games).deep.equals(before.games)
  await p.visit(`games/${ids.managedGame}/settings`)
  await p.tap('Save', false)
  await p.show('Game changes saved')
  // The notice goes by itself. Read from the screen: Mason's Android
  // assertNotVisible reports an element that leaves during its lookup as
  // still there.
  await eventually(async () => {
    expect(JSON.stringify(await m.hierarchy())).not.includes(
      'Game changes saved'
    )
  }, 15000)
  await p.visit(`games/${ids.settingsGame}/settings`)
  await m.scrollUntilVisible({
    element: { text: 'Save' },
    centerElement: true,
    timeout: 15000
  })
  await p.show('Save')
  const count = (await inspect(ctx, ids)).teams.length
  await p.tap(eagles)
  await openPlaceholderForm(p)
  await p.show('TEAM NAME')
  await p.input('Team name', 'Demo iOS Preview')
  // The team selector is a full-screen modal: on Android no Back over it.
  // A tap on the caption puts Android's keyboard away; the first tap
  // elsewhere would only do that.
  if (android) await m.tapOn({ text: 'TEAM NAME', timeout: 15000 })
  await p.tap('Continue')
  await p.tap('Skip')
  await p.tap('Skip')
  // The last Skip closes the team selector, a modal with a Cancel of its
  // own: the form's Cancel, below, is reached once the selector is gone.
  await m.assertNotVisible({ id: 'team-selector', timeout: 15000 })
  await p.tap('Cancel')
  expect((await inspect(ctx, ids)).teams.length, 'no team made').equals(count)
  await p.visit(`games/${ids.settingsGame}/settings`)
  await p.show(eagles)
  await p.tap(eagles)
  await openPlaceholderForm(p)
  await p.show('TEAM NAME')
  await p.input('Team name', 'Demo iOS Opponent')
  // A tap on the caption puts Android's keyboard away; the first tap
  // elsewhere would only do that.
  if (android) await m.tapOn({ text: 'TEAM NAME', timeout: 15000 })
  await p.tap('Continue')
  await p.tap('Skip')
  await p.tap('Skip')
  await m.assertNotVisible({ id: 'team-selector', timeout: 15000 })
  await p.tap('Save', false)
  await p.show('Game changes saved')
  const saved = await inspect(ctx, ids)
  const placeholder = saved.teams.filter(
    team => team.name === 'Demo iOS Opponent'
  )
  expect(placeholder).length(1)
  expect(placeholder[0]).includes({
    kind: 'external',
    custodian_type: 'team',
    custodian_id: ids.teamA
  })
  expect(saved.games.find(game => game.id === ids.settingsGame)).includes({
    status: 'cancelled',
    cancellation_reason: 'replacement'
  })
  const replacement = saved.games.find(
    game => game.away_team_id === placeholder[0].id
  )!
  expect(replacement.id).not.equals(ids.settingsGame)
  await p.visit(`games/${String(replacement.id)}/settings`)
  // Game Settings names the team alone; "from game" is the schedule's own.
  await p.tap(`Withdraw ${hawks}`)
  await p.tap('Confirm withdrawal', false)
  await p.show('Game changes saved')
  // The notice animates out on its own, so what the checkpoint reads is the
  // game's page that Game Settings goes back to, which stays.
  await ctx.checkpoint(
    'withdrawn',
    {
      expect: [{ id: 'event-hero' }],
      readBack: async () => {
        expect(
          (await inspect(ctx, ids)).games.find(
            game => game.id === replacement.id
          )
        ).includes({
          status: 'cancelled',
          cancellation_reason: 'withdrawal',
          withdrawn_by_team_id: ids.teamA
        })
      }
    },
    m
  )
}

export default defineHarness({
  id: 'people/team-page/restored-device',
  title:
    'The restored team page in the phone app: shell, standings key, gear-only management, heroes and game settings',
  kind: 'e2e',
  covers: [
    'src/app/screens/TeamScreen.tsx',
    'src/app/screens/PublicTeamContent.tsx',
    'src/app/screens/HomeScreen.tsx',
    'src/app/screens/DivisionScreen.tsx',
    'src/app/screens/DivisionStandings.tsx',
    'src/app/screens/LeaguePage.tsx',
    'src/app/screens/ManagementCard.tsx',
    'src/server/schedule/gameApprovals.ts'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 15,
  guards: [],
  faults: ['api-500', 'api-hang', 'wrong-data', 'not-saved', 'app-crash'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'home-shell': homeShell,
    'gear-management': gearManagement,
    'league-division-heroes': leagueDivisionHeroes,
    'settings-swap': settingsSwap
  }
})
