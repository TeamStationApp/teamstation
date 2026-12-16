import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { addDays, monthDay } from '../../../../src/common/calendarDates'
import {
  wallInstant,
  weekdayOf
} from '../../../../src/common/fieldAvailability'
import { gameCalendarDay } from '../../../../src/common/gameTime'
import { makeId } from '../../../../src/common/ids'
import type { LeagueFieldWindows } from '../../../../src/common/leagueFieldWindows'
import type { PracticePreview } from '../../../../src/common/practicePreviews'
import type { PracticeSettings } from '../../../../src/common/practiceSettings'
import type { SchedulePreview } from '../../../../src/common/schedulePreviews'
import type {
  ScheduleSettings,
  ScheduleSetup
} from '../../../../src/common/seasonScheduling'
import type {
  VenueDetail,
  VenueSummary,
  VenueUse
} from '../../../../src/common/venues'
import type { WindowPeriod } from '../../../../src/common/windowPeriods'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  buildPracticeRun,
  openPracticeWorld,
  selectSeasons
} from '../../../rigs/schedule/practiceRuns'
import {
  api,
  fillLabel,
  labelled,
  labelText,
  markLast,
  must,
  openedPreview,
  openPractices,
  openStageWeb,
  pageHolds,
  PHONE,
  sqlRows,
  stageNames,
  stagePaths,
  type StageWeb,
  type StageWorld,
  stageWorld,
  tapLabel,
  tapText
} from '../../../rigs/schedule/seasonStages'

/**
 * A league uses a venue it has not claimed through its fields: the venue's
 * one switch on a venue with one field, each field's switch on one with
 * more, the field's own on its screen, and a League row for an admin of
 * two such leagues. What a league uses is offered for its games and
 * practices, and builds place them there; what it stops using leaves every
 * season's choices.
 */

const VENUE = 'Use this venue for scheduling'
const FIELD = 'Use this field for scheduling'
const ANNEX = 'Harbor Annex'
const DIAMOND = 'Harbor Diamond'

/** Keeps the screen as a checkpoint left it. */
async function shot(
  ctx: HarnessContext,
  web: WebSession,
  file: string
): Promise<void> {
  await web.m.waitForAnimationToEnd()
  await web.m.takeScreenshot(ctx.artifact(`${file}.png`))
}

/** A second browser on a phone, signed in as `role`. */
async function second(
  ctx: HarnessContext,
  role: string
): Promise<{ web: WebSession }> {
  const web = await ctx.browser(PHONE)
  await web.m.openLink({ link: ctx.stack.origin + '/' })
  await ctx.signIn(role, web.m)
  return { web }
}

/** Waits until the screen on top holds `text`. */
async function topHolds(
  web: WebSession,
  text: string,
  timeout = 15000
): Promise<void> {
  await web.page.waitForFunction(
    (wanted: string) => {
      // No `??` or `?.` in here: this runs in the page, which has no helper
      // for them.
      let root: Element = document.body
      const scene = document.querySelector('[data-scene-role="top"]')
      if (scene !== null) root = scene
      return String((root as HTMLElement).innerText).includes(wanted)
    },
    { timeout },
    text
  )
}

/**
 * Brings the top screen's element whose own text is `text`, or a step header
 * `Step <n>: <text>`, to the top under the app's header, as the rig's
 * `scrollTo(…, 'start')` does, but only on the screen on top: a screen pushed
 * over another keeps the one beneath mounted, with texts of its own.
 */
async function toTop(web: WebSession, text: string): Promise<void> {
  const found = await web.page.evaluate((wanted: string) => {
    let root: Element = document.body
    const scene = document.querySelector('[data-scene-role="top"]')
    if (scene !== null) root = scene
    // The deepest element of any tag whose text is the wanted text: a title
    // may be a heading, and its text may sit in nested elements.
    const matches = [...root.querySelectorAll('*')].filter(item => {
      const own = String(item.textContent)
      return own === wanted || own.replace(/^Step \d+: /, '') === wanted
    })
    if (matches.length === 0) return false
    const node = matches[matches.length - 1]
    node.scrollIntoView({ block: 'start' })
    let scroller = node.parentElement
    while (scroller !== null && scroller.scrollHeight <= scroller.clientHeight)
      scroller = scroller.parentElement
    if (scroller !== null) scroller.scrollTop -= 72
    else window.scrollBy(0, -72)
    return true
  }, text)
  if (!found) throw new Error(`Nothing reads ${text} on the screen on top`)
  await web.m.waitForAnimationToEnd()
}

/**
 * Waits until the switch named so, outside a hidden scene, reads `on` with
 * no write of it in flight: a press shows its state at once and holds the
 * switch until the server answers.
 */
async function reads(
  web: WebSession,
  label: string,
  on: boolean,
  timeout = 15000
): Promise<void> {
  await web.page.waitForFunction(
    (wanted: string, value: boolean) =>
      [...document.querySelectorAll<HTMLInputElement>('input[role="switch"]')]
        .filter(
          node =>
            node.getAttribute('aria-label') === wanted &&
            node.closest('[aria-hidden="true"]') === null
        )
        .some(node => node.checked === value && !node.disabled),
    { timeout },
    label,
    on
  )
}

/** Turns the switch named so to `on`, and waits for the server's answer. */
async function turn(
  web: WebSession,
  label: string,
  on: boolean
): Promise<void> {
  await reads(web, label, !on)
  await tapLabel(web, label)
  await reads(web, label, on)
}

/** Opens a venue from the league's Field Manager, through its search. */
async function openVenue(
  world: StageWeb,
  venue: string,
  field: string
): Promise<void> {
  const { web, visit, ids } = world
  await visit(stagePaths(ids).fieldManager)
  await pageHolds(web, 'Field Manager')
  await fillLabel(web, 'Search venues', venue)
  await labelled(web, `Open ${venue}`)
  await tapLabel(web, `Open ${venue}`)
  await labelled(web, `Open ${field}`)
  await topHolds(web, field)
}

/** Opens Harbor Field from the league's Field Manager, through its search. */
async function openHarbor(world: StageWeb): Promise<void> {
  await openVenue(world, world.names.harbor, DIAMOND)
}

/** Opens the season's constraints, at its Step 4's field rows. */
async function stepFour(world: StageWeb): Promise<void> {
  const { web, visit, ids, names } = world
  await visit(stagePaths(ids).season(ids.season))
  await pageHolds(web, 'Step 4: Select fields to use')
  // The league's own field is always listed: the rows have drawn.
  await labelled(web, `${names.park}/Field 1`)
}

/** Opens the season's Schedule Practices, at its Step 1's field rows. */
async function practiceFields(world: StageWeb): Promise<void> {
  const { web, visit, ids, names } = world
  await visit(stagePaths(ids).season(ids.season))
  await pageHolds(web, 'Schedule practices')
  await openPractices(web)
  await pageHolds(web, 'Step 1: Select practice fields')
  await labelled(web, `${names.park}/Field 1`)
}

/**
 * Whether the season's Step 4 and Schedule Practices' Step 1 each offer
 * these fields, by their rows' names.
 */
async function offered(
  world: StageWeb,
  rows: Record<string, boolean>
): Promise<void> {
  await stepFour(world)
  for (const [row, there] of Object.entries(rows))
    await labelled(world.web, row, there)
  await practiceFields(world)
  for (const [row, there] of Object.entries(rows))
    await labelled(world.web, row, there)
}

/** The paths of the season's game and practice settings. */
function seasonPaths(world: StageWeb): { games: string; practices: string } {
  const season = `/seasons/${encodeURIComponent(world.ids.season)}`
  return {
    games: `${season}/schedule-settings`,
    practices: `${season}/practice-settings`
  }
}

/** The fields the season's games are chosen on, as the server reads them. */
async function gameFields(world: StageWeb): Promise<string[]> {
  const { settings } = await api<{ settings: ScheduleSettings }>(
    world.web,
    'GET',
    seasonPaths(world).games
  )
  return settings.fieldIds ?? []
}

/** Chooses the season's games' fields through the API. */
async function chooseGameFields(
  world: StageWeb,
  fieldIds: string[]
): Promise<void> {
  const path = seasonPaths(world).games
  const { settings } = await api<{ settings: ScheduleSettings }>(
    world.web,
    'GET',
    path
  )
  await api(world.web, 'PUT', path, { ...settings, fieldIds })
}

/** The fields the season's practices are chosen on. */
async function practiceFieldIds(world: StageWeb): Promise<string[]> {
  return (
    await api<PracticeSettings>(world.web, 'GET', seasonPaths(world).practices)
  ).fieldIds
}

/**
 * The season's practices on these fields: one hour, one a weekend, Saturdays
 * 09:00–12:00, for four weeks from the later of the season's start and the
 * Monday of this week, since a build skips every week already past.
 */
async function choosePracticeFields(
  world: StageWeb,
  fieldIds: string[]
): Promise<void> {
  const { settings } = await api<{ settings: ScheduleSettings }>(
    world.web,
    'GET',
    seasonPaths(world).games
  )
  const today = new Date()
  const monday = new Date(
    Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())
  )
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7))
  const from = [settings.startsOn, monday.toISOString().slice(0, 10)].sort()[1]
  const until = new Date(`${from}T00:00:00Z`)
  until.setUTCDate(until.getUTCDate() + 27)
  const practice: PracticeSettings = {
    fieldIds,
    practiceMinutes: 60,
    sameSlot: true,
    shareTeams: 0,
    blocks: [
      {
        from,
        until: until.toISOString().slice(0, 10),
        weekdayPractices: 0,
        weekendPractices: 1,
        hours: [{ weekday: 6, start: '09:00', end: '12:00' }]
      }
    ],
    blackouts: [],
    timedBlackouts: []
  }
  await api(world.web, 'PUT', seasonPaths(world).practices, practice)
}

/** The league's setup, as its admin reads it. */
async function setupOf(
  world: StageWeb,
  league: string
): Promise<ScheduleSetup> {
  return await api<ScheduleSetup>(
    world.web,
    'GET',
    `/leagues/${encodeURIComponent(league)}/schedule-setup`
  )
}

/** The setup's listed fields, by venue and name. */
function listed(setup: ScheduleSetup): string[] {
  return setup.fields.map(field => `${field.venueName}/${field.name}`)
}

/** Each field's name with how many of these were placed on it. */
function byField(
  placed: Array<{ fieldId: string }>,
  names: Record<string, string>
): string {
  const counts = new Map<string, number>()
  for (const { fieldId } of placed)
    counts.set(fieldId, (counts.get(fieldId) ?? 0) + 1)
  return [...counts]
    .map(([id, count]) => `${names[id] ?? id}: ${count}`)
    .join(', ')
}

/** Harbor's second field, added by a site administrator through the API. */
async function addAnnex(ctx: HarnessContext, harbor: string): Promise<string> {
  const site = await second(ctx, 'siteAdmin')
  const venue = await api<VenueDetail>(
    site.web,
    'POST',
    `/venues/${encodeURIComponent(harbor)}/fields`,
    { name: ANNEX, sizes: ['50/70'] }
  )
  return must(
    venue.fields.find(field => field.name === ANNEX)?.id,
    'Harbor Annex'
  )
}

/**
 * E11: Harbor Field and Bayside Lot, which nobody has claimed, used by the
 * `setup` league's admin, and each kind of build placing on what it uses.
 */
async function unclaimedVenue(ctx: HarnessContext): Promise<void> {
  const world = await openStageWeb(ctx, 'setup')
  const { web, ids, names, manifest } = world
  const harbor = must(ids.harborVenue, 'Harbor Field')
  const diamond = must(ids.harborDiamond, DIAMOND)
  const bayside = `Bayside Lot ${manifest.nonce}`
  const diamondRow = `${names.harbor}/${DIAMOND}`
  const annexRow = `${names.harbor}/${ANNEX}`
  const log: string[] = []
  const logSetup = async (): Promise<ScheduleSetup> => {
    const setup = await setupOf(world, ids.league)
    log.push(
      `$ GET /api/v1/leagues/${ids.league}/schedule-setup`,
      `fields: ${listed(setup).join(', ')}`
    )
    return setup
  }

  // One field: the venue's one switch, off, above the claim text, and the
  // field's row with no switch, keeping its chevron.
  await openHarbor(world)
  await ctx.checkpoint('venue-use-off', {
    readBack: async () => {
      await labelled(web, `Open ${DIAMOND}`)
      await reads(web, VENUE, false)
      await labelled(web, `Use ${DIAMOND} for scheduling`, false)
      await topHolds(
        web,
        'Claim this venue for your league to set up its available field times and to prevent conflicts with other leagues.'
      )
      expect(await labelText(web, `Open ${DIAMOND}`)).includes('chevron_right')
    }
  })
  await toTop(web, names.harbor)
  await shot(ctx, web, 'venue-claim-after')
  await turn(web, VENUE, true)
  expect(listed(await logSetup())).includes(diamondRow)
  await offered(world, { [diamondRow]: true })

  // A second field: each field's own switch, and no venue switch.
  const annex = await addAnnex(ctx, harbor)
  await openHarbor(world)
  await labelled(web, `Open ${ANNEX}`)
  await ctx.checkpoint('venue-fields', {
    readBack: async () => {
      await labelled(web, `Open ${DIAMOND}`)
      await labelled(web, `Open ${ANNEX}`)
      await labelled(web, VENUE, false)
      await reads(web, `Use ${DIAMOND} for scheduling`, true)
      await reads(web, `Use ${ANNEX} for scheduling`, false)
    }
  })
  await toTop(web, 'Fields')
  await shot(ctx, web, 'venue-fields-after')
  await turn(web, `Use ${ANNEX} for scheduling`, true)
  await reads(web, `Use ${DIAMOND} for scheduling`, true)
  expect(listed(await logSetup())).includes.members([diamondRow, annexRow])
  await offered(world, { [diamondRow]: true, [annexRow]: true })

  // The switches write only the league's list: the season's games are
  // chosen on the new field alone, which no hours of its own leave open.
  await chooseGameFields(world, [annex])
  expect(await gameFields(world)).deep.equals([annex])
  await world.visit(stagePaths(ids).scheduler)
  await pageHolds(web, 'Build schedule')
  await tapText(web, 'Build schedule')
  await pageHolds(web, 'These seasons already have 2 upcoming games')
  await tapLabel(web, 'Work around them')
  const gamePreview = await openedPreview(web)
  await pageHolds(web, 'Publish this option')
  const preview = await api<SchedulePreview>(
    web,
    'GET',
    `/schedule-previews/${encodeURIComponent(gamePreview)}`
  )
  expect(preview.options.length).greaterThan(0)
  const games = preview.options[0].games
  expect(games.length).greaterThan(0)
  expect(games.every(game => game.fieldId === annex)).equals(true)
  log.push(
    `$ GET /api/v1/schedule-previews/${gamePreview}`,
    `games by field: ${byField(games, { [annex]: ANNEX, [diamond]: DIAMOND })}`
  )

  // Its practices on Harbor Diamond alone.
  await choosePracticeFields(world, [diamond])
  expect(await practiceFieldIds(world)).deep.equals([diamond])
  const practices: PracticePreview = await buildPracticeRun(world)
  expect(practices.practices.length).greaterThan(0)
  expect(
    practices.practices.every(practice => practice.fieldId === diamond)
  ).equals(true)
  log.push(
    `$ GET /api/v1/practice-previews/${practices.id}`,
    `practices by field: ${byField(practices.practices, practices.fieldNames)}`
  )
  writeFileSync(ctx.artifact('venue-use-builds.log'), log.join('\n') + '\n')

  // Bayside Lot's only field is its sizeless Main field: the same card,
  // and, used, it is offered for practices by the venue's name.
  await openVenue(world, bayside, 'Main field')
  await reads(web, VENUE, false)
  await labelled(web, 'Use Main field for scheduling', false)
  await turn(web, VENUE, true)
  await practiceFields(world)
  await labelled(web, bayside)
}

/**
 * E12: Harbor's two fields used, chosen, and turned off one at a time; a
 * field's own switch; and the League row of an admin of two leagues.
 */
async function fieldSwitches(ctx: HarnessContext): Promise<void> {
  const world = await openStageWeb(ctx, 'setup')
  const { web, ids, names, manifest, visit } = world
  const harbor = must(ids.harborVenue, 'Harbor Field')
  const diamond = must(ids.harborDiamond, DIAMOND)
  const baseLeague = must(manifest.ids.baseLeague, 'the base league')
  const baseName = stageNames(manifest.nonce, 'base').league
  const diamondRow = `${names.harbor}/${DIAMOND}`
  const annexRow = `${names.harbor}/${ANNEX}`
  const annex = await addAnnex(ctx, harbor)
  const used = await api<VenueUse>(
    web,
    'PUT',
    `/leagues/${encodeURIComponent(ids.league)}/venues/${encodeURIComponent(harbor)}/use`,
    { addedFieldIds: [diamond, annex] }
  )
  expect(used.fieldIds).members([diamond, annex])
  await chooseGameFields(world, [diamond, annex])
  await choosePracticeFields(world, [diamond, annex])
  expect(await gameFields(world)).members([diamond, annex])
  expect(await practiceFieldIds(world)).members([diamond, annex])

  // The league's own park: no use card, no switch on its field. Opened by
  // its id: every stage has an Example Park of the same name.
  await visit(stagePaths(ids).venue)
  await labelled(web, 'Open Field 1')
  await topHolds(web, names.park)
  await labelled(web, VENUE, false)
  await labelled(web, 'Use Field 1 for scheduling', false)

  // One field off: it leaves every choice the season made.
  await openHarbor(world)
  await labelled(web, VENUE, false)
  await reads(web, `Use ${DIAMOND} for scheduling`, true)
  await turn(web, `Use ${ANNEX} for scheduling`, false)
  expect(await gameFields(world)).deep.equals([diamond])
  expect(await practiceFieldIds(world)).deep.equals([diamond])
  await offered(world, { [diamondRow]: true, [annexRow]: false })

  // The last off: Harbor is offered nowhere, and the setup lists neither.
  await openHarbor(world)
  await turn(web, `Use ${DIAMOND} for scheduling`, false)
  await offered(world, { [diamondRow]: false, [annexRow]: false })
  const none = await setupOf(world, ids.league)
  const left = none.fields.map(field => field.id)
  expect(left).not.includes(diamond)
  expect(left).not.includes(annex)
  expect(await gameFields(world)).deep.equals([])

  // A field's own switch reads and writes the same use.
  await openHarbor(world)
  await tapLabel(web, `Open ${DIAMOND}`)
  await topHolds(web, 'Field sizes')
  await turn(web, FIELD, true)
  await ctx.checkpoint('field-use', {
    readBack: async () => {
      await reads(web, FIELD, true)
    }
  })
  await shot(ctx, web, 'field-use-after')
  await tapText(web, 'Back')
  await labelled(web, `Open ${ANNEX}`)
  await reads(web, `Use ${DIAMOND} for scheduling`, true)
  await reads(web, `Use ${ANNEX} for scheduling`, false)

  // The admin also runs the base league, which does not own Harbor either,
  // and opens the venue from no league.
  await sqlRows(
    ctx,
    `insert into scope_roles (id, user_id, scope_type, scope_id, role, granted_at)
     values ($1, $2, 'league', $3, 'admin', now())`,
    [makeId('scopeRole'), manifest.accounts.setupAdmin.userId, baseLeague]
  )
  await visit(`/venues/${encodeURIComponent(harbor)}`)
  await labelled(web, `Open ${ANNEX}`)
  await topHolds(web, names.harbor)
  await ctx.checkpoint('venue-league-row', {
    readBack: async () => {
      await labelled(web, `League, ${baseName}`)
      await labelled(web, VENUE, false)
      await reads(web, `Use ${DIAMOND} for scheduling`, false)
      await reads(web, `Use ${ANNEX} for scheduling`, false)
    }
  })
  await toTop(web, names.harbor)
  await shot(ctx, web, 'venue-league-row-after')
  const base = await setupOf(world, baseLeague)
  await tapLabel(web, `League, ${baseName}`)
  await tapText(web, names.league)
  await labelled(web, `League, ${names.league}`)
  await reads(web, `Use ${DIAMOND} for scheduling`, true)
  await reads(web, `Use ${ANNEX} for scheduling`, false)
  await turn(web, `Use ${ANNEX} for scheduling`, true)
  const after = await setupOf(world, baseLeague)
  expect(after.addedFieldIds).deep.equals(base.addedFieldIds)
  expect(after.fieldIds).deep.equals(base.fieldIds)
  expect((await setupOf(world, ids.league)).addedFieldIds).members([
    diamond,
    annex
  ])

  // A field opened from there acts for the league the venue showed.
  await tapLabel(web, `Open ${ANNEX}`)
  await topHolds(web, `${names.league} hours`)
  await labelled(web, `League, ${names.league}`, false)
  await turn(web, FIELD, false)
  expect((await setupOf(world, ids.league)).addedFieldIds).deep.equals([
    diamond
  ])
  expect((await setupOf(world, baseLeague)).addedFieldIds).deep.equals(
    base.addedFieldIds
  )
}

/** The owned venue's one field, renamed so warnings read `<field> at <venue>`. */
const LANTERN = 'Lantern Diamond'
const SIZE = '50/70'
/** Every game here is 90 minutes, as both Regular seasons' settings play. */
const GAME_MINUTES = 90
const MINUTE_MS = 60_000
const WARNINGS = '[data-testid="event-field-warnings"]'

type PracticeWorld = Awaited<ReturnType<typeof openPracticeWorld>>
type BuiltGame = SchedulePreview['options'][number]['games'][number]

/**
 * Brings Event Info's field-warnings box to the top under the app's header,
 * as `toTop` brings a text, as `field-warnings.e2e.ts` frames it.
 */
async function warningsToTop(web: WebSession): Promise<void> {
  const found = await web.page.evaluate((css: string) => {
    let root: Element = document.body
    const scene = document.querySelector('[data-scene-role="top"]')
    if (scene !== null) root = scene
    const node = root.querySelector(css)
    if (node === null) return false
    node.scrollIntoView({ block: 'start' })
    let scroller = node.parentElement
    while (scroller !== null && scroller.scrollHeight <= scroller.clientHeight)
      scroller = scroller.parentElement
    if (scroller !== null) scroller.scrollTop -= 72
    else window.scrollBy(0, -72)
    return true
  }, WARNINGS)
  if (!found) throw new Error('No field-warnings box on the screen on top')
  await web.m.waitForAnimationToEnd()
}

/** Whether the check row named so, outside a hidden scene, is checked; null for none. */
async function checkedRow(
  web: WebSession,
  label: string
): Promise<boolean | null> {
  return await web.page.evaluate((wanted: string) => {
    const node = [...document.querySelectorAll('[aria-label]')].find(
      item =>
        item.getAttribute('aria-label') === wanted &&
        item.closest('[aria-hidden="true"]') === null
    )
    return node === undefined
      ? null
      : node.getAttribute('aria-checked') === 'true'
  }, label)
}

/** Whether the top screen shows `text` whole, inside the window. */
async function inView(web: WebSession, text: string): Promise<boolean> {
  return await web.page.evaluate((wanted: string) => {
    let root: Element = document.body
    const scene = document.querySelector('[data-scene-role="top"]')
    if (scene !== null) root = scene
    const matches = [...root.querySelectorAll('*')].filter(item =>
      String(item.textContent).includes(wanted)
    )
    if (matches.length === 0) return false
    const box = matches[matches.length - 1].getBoundingClientRect()
    return box.top >= 0 && box.bottom <= window.innerHeight
  }, text)
}

/** An instant's calendar day and 24-hour wall time in `zone`. */
function wallOf(instant: number, zone: string): { day: string; time: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      hour: '2-digit',
      minute: '2-digit'
    })
      .formatToParts(new Date(instant))
      .map(part => [part.type, part.value])
  )
  return {
    day: gameCalendarDay(new Date(instant).toISOString(), zone),
    time: `${parts.hour}:${parts.minute}`
  }
}

/**
 * The field's own windows, in the venue's zone, from the practice calendar's
 * first Monday: weekdays 15:00–21:00 and Saturdays 08:00–18:00. Saturday
 * closes before 19:00 plus a game, so a game at 19:00 is outside all of it.
 */
function fieldWindows(on: (date: string) => string): WindowPeriod[] {
  return [
    {
      from: on('2027-03-01'),
      hours: [
        ...[1, 2, 3, 4, 5].map(weekday => ({
          weekday,
          start: '15:00',
          end: '21:00'
        })),
        { weekday: 6, start: '08:00', end: '18:00' }
      ]
    }
  ]
}

interface OwnedField {
  /** League A, the owner: the `setup` stage, its admin on a browser of its own. */
  owner: StageWorld & { web: WebSession }
  venueId: string
  fieldId: string
  venueName: string
  /** The venue's zone, as the stack's Places stand-in answered it. */
  zone: string
}

/**
 * A venue of the scenario's own, made through the API from a scripted place
 * as `date-windows.e2e.ts` makes Willow Park, so no other scenario's venue
 * (Example Park, Harbor Field, Bayside Lot) is claimed: league A files its
 * claim with the venue, a site administrator approves it, and A renames the
 * Main field `Lantern Diamond` (a Main field takes its name only once a claim
 * counts), sets it up as 50/70 and gives it `fieldWindows`. The venue's zone
 * is read back rather than assumed: it is what the stack's Places stand-in
 * answers for a new place, not the seasons' zone.
 */
async function ownedField(
  ctx: HarnessContext,
  world: PracticeWorld
): Promise<OwnedField> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError('this stack has no control routes')
  const { manifest, on } = world
  const owner = {
    ...stageWorld(manifest, 'setup'),
    ...(await second(ctx, 'setupAdmin'))
  }
  const venueName = `Lantern Park ${manifest.nonce}`
  await control.call('PUT', 'places', {
    query: venueName,
    answer: {
      id: `e2e-lantern-park-${manifest.nonce}`,
      displayName: { text: venueName },
      formattedAddress: '7 Demo Way, Demo City',
      location: { latitude: 40.03, longitude: -75.2 },
      primaryType: 'park'
    }
  })
  const found = await api<{ items: VenueSummary[] }>(
    owner.web,
    'GET',
    `/venues?query=${encodeURIComponent(venueName)}`
  )
  const placeId = must(
    found.items.find(item => item.name === venueName)?.placeId,
    'the scripted place'
  )
  const filed = await api<VenueDetail>(owner.web, 'POST', '/venues', {
    placeId,
    leagueId: owner.ids.league
  })
  const venueId = must(filed.id ?? undefined, 'the new venue')
  const fieldId = must(filed.fields[0]?.id, 'its field')
  const claimId = must(
    filed.claims.find(claim => claim.leagueId === owner.ids.league)?.id,
    'league A’s claim'
  )
  const site = await second(ctx, 'siteAdmin')
  await api(
    site.web,
    'POST',
    `/venues/${encodeURIComponent(venueId)}/claims/${encodeURIComponent(claimId)}/decisions`,
    { decision: 'approve' }
  )
  const venue = await api<VenueDetail>(
    owner.web,
    'PUT',
    `/venues/${encodeURIComponent(venueId)}/fields/${encodeURIComponent(fieldId)}`,
    { name: LANTERN, sizes: [SIZE], windows: fieldWindows(on) }
  )
  expect(venue.owners.map(owned => owned.leagueId)).deep.equals([
    owner.ids.league
  ])
  expect(venue.fields.map(field => field.name)).deep.equals([LANTERN])
  const zone = must(venue.timezone ?? undefined, 'the venue’s zone')
  return { owner, venueId, fieldId, venueName, zone }
}

/**
 * A game published through the API as its season, as `field-warnings.e2e.ts`
 * books its second game: between two teams the season's league manages, so
 * the league's admin sending it publishes it at once. Its zone is the
 * venue's, so the Info tab reads the field's clock.
 */
async function publish(
  web: WebSession,
  place: OwnedField,
  game: {
    seasonId: string
    homeTeamId: string
    awayTeamId: string
    start: number
    key: string
  }
): Promise<string> {
  const sent = await api<{ gameId: string | null }>(
    web,
    'POST',
    '/game-requests',
    {
      sender: { kind: 'season', id: game.seasonId },
      game: {
        homeTeamId: game.homeTeamId,
        awayTeamId: game.awayTeamId,
        seasonId: game.seasonId,
        startAt: new Date(game.start).toISOString(),
        endAt: new Date(game.start + GAME_MINUTES * MINUTE_MS).toISOString(),
        timezone: place.zone,
        venue: null,
        outsideTournament: null,
        status: 'scheduled',
        fieldId: place.fieldId,
        fieldSize: SIZE
      },
      idempotencyKey: game.key
    }
  )
  return must(sent.gameId ?? undefined, `the published game ${game.key}`)
}

/** The field warnings Event Info answers for a game, as its box shows them. */
async function warningsOf(web: WebSession, gameId: string): Promise<string[]> {
  const info = await api<{ fieldWarnings?: Array<{ message: string }> }>(
    web,
    'GET',
    `/events/${encodeURIComponent(gameId)}/info`
  )
  return (info.fieldWarnings ?? []).map(warning => warning.message)
}

/**
 * A season's games on the field alone, from `from` to `until`, in `hours`,
 * and the league's run that season and field. A run reads a season's
 * windows on the field's own calendar, so its days and hours are the
 * venue's.
 */
async function gamesOnly(
  web: WebSession,
  league: string,
  season: string,
  fieldId: string,
  window: { from?: string; until?: string; hours: WindowPeriod['hours'] }
): Promise<void> {
  const path = `/seasons/${encodeURIComponent(season)}/schedule-settings`
  const { settings } = await api<{ settings: ScheduleSettings }>(
    web,
    'GET',
    path
  )
  const from = window.from ?? settings.startsOn
  const until = window.until ?? settings.endsOn
  await api(web, 'PUT', path, {
    ...settings,
    fieldIds: [fieldId],
    startsOn: from,
    endsOn: until,
    windows: [{ from, until, hours: window.hours }]
  })
  await api(
    web,
    'PUT',
    `/leagues/${encodeURIComponent(league)}/schedule-setup`,
    { seasonIds: [season], fieldIds: [fieldId] }
  )
}

/**
 * Saturdays from `from` to `until`, 10:00–11:30 on the venue's calendar:
 * one game each.
 */
function tenOn(
  from: string,
  until = from
): {
  from: string
  until: string
  hours: WindowPeriod['hours']
} {
  return {
    from,
    until,
    hours: [{ weekday: weekdayOf(from), start: '10:00', end: '11:30' }]
  }
}

/**
 * Builds the league's games from its scheduler page, working around the
 * games it has when it is asked, and answers the preview's first option's
 * games.
 */
async function buildGames(
  ctx: HarnessContext,
  web: WebSession,
  league: string
): Promise<{ id: string; games: BuiltGame[] }> {
  await web.m.openLink({
    link: `${ctx.stack.origin}/groups/league/${encodeURIComponent(league)}/scheduler`
  })
  await pageHolds(web, 'Build schedule')
  await tapText(web, 'Build schedule')
  // A league with upcoming games is asked what to do with them first.
  const until = Date.now() + 120000
  for (;;) {
    const path = await web.page.evaluate(() => location.pathname)
    if (/\/scheduler\/previews\/[^/]+$/.test(path)) break
    if (await markLast(web, '[role="button"]', 'Work around them')) {
      await tapText(web, 'Work around them')
      break
    }
    if (Date.now() >= until)
      throw new Error('The build opened no preview and asked nothing')
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  const id = await openedPreview(web)
  await pageHolds(web, 'Publish this option')
  const preview = await api<SchedulePreview>(
    web,
    'GET',
    `/schedule-previews/${encodeURIComponent(id)}`
  )
  return { id, games: preview.options[0]?.games ?? [] }
}

/** Publishes the preview the page shows, and waits for its answer. */
async function publishShown(web: WebSession): Promise<void> {
  await tapText(web, 'Publish this option')
  // The notice counts the games, "1 game" or "2 games", then says what next.
  await pageHolds(web, 'Choose Send notifications in the Auto-Scheduler')
}

/** The id of a season's one game on the field starting at `start`. */
async function gameAt(
  ctx: HarnessContext,
  season: string,
  fieldId: string,
  start: number
): Promise<string> {
  const rows = await sqlRows(
    ctx,
    'select id from games where season_id = $1 and field_id = $2 and start_at = $3',
    [season, fieldId, new Date(start).toISOString()]
  )
  expect(rows, `the game at ${new Date(start).toISOString()}`).length(1)
  return String(rows[0].id)
}

/** Whether a built game overlaps the 90 minutes from `start`. */
function overlaps(game: BuiltGame, start: number): boolean {
  return (
    Date.parse(game.startAt) < start + GAME_MINUTES * MINUTE_MS &&
    start < Date.parse(game.endAt)
  )
}

/**
 * E13: league A owns Lantern Park; league B, which does not, uses its one
 * field. B builds on A's times until it opens its own, a copy of A's, which
 * it widens. A's build places a game over B's G1 and publishes it: G1 is
 * booked over, B's G2 past A's Saturday hours is outside A's times, and A's
 * game has no warning. B's builds keep off A's games while there is room
 * and book over one when there is none, and B's practice build places its
 * one week's practice over A's game.
 */
async function ownerPriority(ctx: HarnessContext): Promise<void> {
  const world = await openPracticeWorld(ctx, { size: PHONE })
  const { web, ids, names, manifest, on, visit } = world
  const place = await ownedField(ctx, world)
  const { owner, venueId, fieldId, venueName, zone } = place
  const where = `${LANTERN} at ${venueName}`
  const ownerName = owner.names.league
  const log: string[] = [
    `A: ${ownerName}, owner of ${venueName}; B: ${names.league}; the venue's zone ${zone}`
  ]
  const onField = (games: BuiltGame[]): BuiltGame[] =>
    games.filter(game => game.fieldId === fieldId)
  const span = (game: BuiltGame): string =>
    `${game.startAt}–${game.endAt} ${game.homeTeamId} v ${game.awayTeamId}`

  // B, which does not own the venue, uses its field.
  await api(
    web,
    'PUT',
    `/leagues/${encodeURIComponent(ids.league)}/venues/${encodeURIComponent(venueId)}/use`,
    { addedFieldIds: [fieldId] }
  )
  // The Visitors leave both Regular seasons. A build gives every team the
  // same count of games, so a game goes into a narrow window only when it
  // raises that count: in A's season, where G1 and the second game leave
  // out the Foxes and the Rockets, one game does; in B's, where the Foxes
  // and the Rockets then play G1 here, two more do.
  for (const each of [world, owner])
    await api(
      each.web,
      'DELETE',
      `/seasons/${encodeURIComponent(each.ids.season)}/memberships/${encodeURIComponent(each.ids.team('Visitors'))}`
    )

  // B builds before it opens its times: its season's Saturdays on the field
  // run to 9:00 PM, yet its games keep to A's Saturday 08:00–18:00.
  const saturdays = [{ weekday: 6, start: '08:00', end: '21:00' }]
  await gamesOnly(web, ids.league, ids.season, fieldId, { hours: saturdays })
  const first = onField((await buildGames(ctx, web, ids.league)).games)
  expect(first.length).greaterThan(0)
  for (const game of first) {
    const start = wallOf(Date.parse(game.startAt), zone)
    const end = wallOf(Date.parse(game.endAt), zone)
    expect(weekdayOf(start.day), span(game)).equals(6)
    expect(end.day, span(game)).equals(start.day)
    expect(start.time >= '08:00' && end.time <= '18:00', span(game)).equals(
      true
    )
  }
  log.push(
    `B's build before opening its times: ${first.length} games on ${LANTERN}, each on a Saturday inside 08:00–18:00`
  )

  // B's admin opens the field from B's Auto-Scheduler, which stores B's
  // copy of A's times: its section shows them, with no Use league hours.
  const hoursPath = `/leagues/${encodeURIComponent(ids.league)}/fields/${encodeURIComponent(fieldId)}/league-hours`
  await visit(stagePaths(ids).fieldManager)
  await pageHolds(web, 'Field Manager')
  await fillLabel(web, 'Search venues', venueName)
  await labelled(web, `Open ${venueName}`)
  await tapLabel(web, `Open ${venueName}`)
  await labelled(web, `Open ${LANTERN}`)
  const copied = web.page.waitForResponse(
    response =>
      new URL(response.url()).pathname === `/api/v1${hoursPath}` &&
      response.request().method() === 'POST',
    { timeout: 30000 }
  )
  await tapLabel(web, `Open ${LANTERN}`)
  const answer = await copied
  expect(answer.status()).equals(200)
  const copy = (await answer.json()) as LeagueFieldWindows & {
    usesFieldTimes: boolean
  }
  await topHolds(web, `${names.league} hours`)
  expect(copy.usesFieldTimes).equals(false)
  expect((copy.windows ?? []).map(period => period.hours)).deep.equals(
    fieldWindows(on).map(period => period.hours)
  )
  const stored = await api<LeagueFieldWindows>(web, 'GET', hoursPath)
  expect(stored.windows).deep.equals(copy.windows)
  expect(await checkedRow(web, 'Use league hours')).equals(null)
  log.push(
    `$ GET /api/v1${hoursPath}`,
    `B's times, a copy of ${ownerName}’s: ${JSON.stringify(stored.windows)}; no Use league hours`
  )

  // B widens its Saturdays past A's, to 9:00 PM.
  const widened = (stored.windows ?? []).map(period => ({
    ...period,
    hours: period.hours.map(day =>
      day.weekday === 6 ? { ...day, end: '21:00' } : day
    )
  }))
  await api(web, 'PUT', hoursPath, {
    windows: widened,
    blackouts: stored.blackouts,
    timedBlackouts: stored.timedBlackouts,
    usesFieldTimes: false
  })

  // B publishes G1 at 10:00, inside A's Saturday hours, and G2 at 19:00, in
  // the part it widened. Each game here takes two teams no other game here
  // uses at its time.
  const saturday = on('2027-03-20')
  const ten = wallInstant(saturday, '10:00', zone)
  const g1 = await publish(web, place, {
    seasonId: ids.season,
    homeTeamId: ids.team('Foxes'),
    awayTeamId: ids.team('Rockets'),
    start: ten,
    key: `ps7-g1-${manifest.nonce}`
  })
  const g2 = await publish(web, place, {
    seasonId: ids.season,
    homeTeamId: ids.team('Comets'),
    awayTeamId: ids.team('Bears'),
    start: wallInstant(saturday, '19:00', zone),
    key: `ps7-g2-${manifest.nonce}`
  })

  // A's build, whose season allows only that Saturday's 10:00–11:30 on the
  // field, places its one game over G1, and A publishes it.
  await gamesOnly(
    owner.web,
    owner.ids.league,
    owner.ids.season,
    fieldId,
    tenOn(saturday)
  )
  const built = onField(
    (await buildGames(ctx, owner.web, owner.ids.league)).games
  )
  expect(built.map(game => Date.parse(game.startAt))).deep.equals([ten])
  await publishShown(owner.web)
  const ownerGame = await gameAt(ctx, owner.ids.season, fieldId, ten)
  log.push(
    `G1 ${g1} and G2 ${g2} published by B`,
    `${ownerName}’s build: ${span(built[0])}, published as ${ownerGame}`
  )

  const bookedOn = `${ownerName} booked a game over this one.`
  await visit(`/games/${encodeURIComponent(g1)}?tab=info`)
  await topHolds(web, bookedOn)
  await ctx.checkpoint(
    'booked-over',
    {
      readBack: async () => {
        expect(await warningsOf(web, g1)).deep.equals([bookedOn])
        expect(await warningsOf(owner.web, ownerGame)).deep.equals([])
        await topHolds(web, bookedOn)
      }
    },
    web.m
  )
  await warningsToTop(web)
  await shot(ctx, web, 'owner-priority-booked-over')
  log.push(
    `G1's warnings: ${JSON.stringify(await warningsOf(web, g1))}`,
    `${ownerName}’s game's warnings: ${JSON.stringify(await warningsOf(owner.web, ownerGame))}`
  )

  const outside = `Outside ${ownerName}’s times for ${where}.`
  await visit(`/games/${encodeURIComponent(g2)}?tab=info`)
  await topHolds(web, outside)
  await ctx.checkpoint(
    'outside-owner-times',
    {
      readBack: async () => {
        expect(await warningsOf(web, g2)).deep.equals([outside])
        await topHolds(web, outside)
      }
    },
    web.m
  )
  await warningsToTop(web)
  await shot(ctx, web, 'owner-priority-outside')
  log.push(`G2's warnings: ${JSON.stringify(await warningsOf(web, g2))}`)

  // A's games the next two Saturdays at 10:00, hours no game of B's holds.
  // With room for every game, B's build keeps off them.
  const firstSaturday = on('2027-03-27')
  const lastSaturday = on('2027-04-03')
  const held = [firstSaturday, lastSaturday].map(day =>
    wallInstant(day, '10:00', zone)
  )
  for (const [i, [home, away]] of [
    ['Hawks', 'Owls'],
    ['Foxes', 'Rockets']
  ].entries())
    await publish(owner.web, place, {
      seasonId: owner.ids.season,
      homeTeamId: owner.ids.team(home),
      awayTeamId: owner.ids.team(away),
      start: held[i],
      key: `ps7-owner-held-${i}-${manifest.nonce}`
    })
  await gamesOnly(web, ids.league, ids.season, fieldId, { hours: saturdays })
  const roomy = onField((await buildGames(ctx, web, ids.league)).games)
  expect(roomy.length).greaterThan(0)
  expect(
    roomy.filter(game => held.some(start => overlaps(game, start)))
  ).deep.equals([])
  log.push(
    `B's build with room: ${roomy.length} games on ${LANTERN}, none over ${ownerName}’s games at ${held.map(start => new Date(start).toISOString()).join(', ')}`
  )

  // When those games hold the only hours B's season allows, B's build books
  // over them for the two games it needs, and each of B's games says why.
  await gamesOnly(
    web,
    ids.league,
    ids.season,
    fieldId,
    tenOn(firstSaturday, lastSaturday)
  )
  const tight = onField((await buildGames(ctx, web, ids.league)).games)
  expect(
    tight.map(game => Date.parse(game.startAt)).sort((a, b) => a - b)
  ).deep.equals(held)
  await publishShown(web)
  const noTime = `Booked over ${ownerName}’s game: no free time was left.`
  for (const start of held) {
    const overGame = await gameAt(ctx, ids.season, fieldId, start)
    expect(await warningsOf(web, overGame)).deep.equals([noTime])
    log.push(
      `B's game over ${ownerName}’s at ${new Date(start).toISOString()}: ${overGame}, its warnings ${JSON.stringify(await warningsOf(web, overGame))}`
    )
  }

  // B's practice build: the Playoffs season alone (three teams), as the
  // before builds, on the field alone, one week with one weekday hour. The
  // hour is Wednesday 16:00–17:00 at the field; a block's hours are read in
  // the season's zone (UTC for Playoffs), so it is written there, the same
  // instants, on the same day.
  await selectSeasons(world, [ids.playoffs])
  const setup = await api<ScheduleSetup>(
    web,
    'GET',
    `/leagues/${encodeURIComponent(ids.league)}/schedule-setup`
  )
  const seasonZone = must(
    setup.seasons.find(season => season.id === ids.playoffs)?.timezone,
    'the Playoffs season’s zone'
  )
  const hour = wallInstant(on('2027-03-03'), '16:00', zone)
  const opens = wallOf(hour, seasonZone)
  const closes = wallOf(hour + 60 * MINUTE_MS, seasonZone)
  if (opens.day !== closes.day || opens.time >= closes.time)
    throw new Error(
      `The practice hour ${opens.day} ${opens.time}–${closes.time} crosses midnight in ${seasonZone}`
    )
  const weekday = weekdayOf(opens.day)
  const monday = addDays(opens.day, -((weekday + 6) % 7))
  const practices: PracticeSettings = {
    fieldIds: [fieldId],
    practiceMinutes: 60,
    sameSlot: true,
    shareTeams: 0,
    blocks: [
      {
        from: monday,
        until: addDays(monday, 6),
        hours: [{ weekday, start: opens.time, end: closes.time }],
        weekdayPractices: 1,
        weekendPractices: 0
      }
    ],
    blackouts: [],
    timedBlackouts: []
  }
  await api(
    web,
    'PUT',
    `/seasons/${encodeURIComponent(ids.playoffs)}/practice-settings`,
    practices
  )
  // An A game over that hour: Wednesday 16:00–17:30 at the field, inside its
  // weekday hours. Wednesday keeps clear of the Tuesday practice the Hawks'
  // head coach has with another team.
  await publish(owner.web, place, {
    seasonId: owner.ids.season,
    homeTeamId: owner.ids.team('Comets'),
    awayTeamId: owner.ids.team('Bears'),
    start: hour,
    key: `ps7-owner-wednesday-${manifest.nonce}`
  })
  const preview: PracticePreview = await buildPracticeRun(world)
  // One hour and no sharing: one team's practice is booked over A's game,
  // and the other two are short, as all three were before.
  const placed = preview.practices.filter(
    practice =>
      practice.fieldId === fieldId && Date.parse(practice.startAt) === hour
  )
  expect(placed).length(1)
  const week = preview.shortfalls.filter(line => line.part === 'weekdays')
  expect(week.length).greaterThan(0)
  const row = `Week of ${monthDay(week[0].weekOf)} · ${preview.teamNames[week[0].teamId]}`
  const practiceOver = `Booked over ${ownerName}’s game: no free time was left`
  await topHolds(web, practiceOver)
  await ctx.checkpoint(
    'practice-booked-over',
    {
      readBack: async () => {
        const read = await api<PracticePreview>(
          web,
          'GET',
          `/practice-previews/${encodeURIComponent(preview.id)}`
        )
        expect(read.practices.map(practice => practice.key)).deep.equals([
          placed[0].key
        ])
        expect(read.bookedOver).deep.equals({
          [placed[0].key]: { league: ownerName, kind: 'game' }
        })
        for (const line of read.shortfalls.filter(
          each => each.part === 'weekdays'
        )) {
          expect(line.weekOf).equals(monday)
          expect([line.placed, line.wanted]).deep.equals([0, 1])
        }
        await topHolds(web, row)
        await topHolds(web, practiceOver)
      }
    },
    web.m
  )
  await toTop(web, row)
  // The week's practices follow its shortfalls; the booked-over row must
  // show in the screenshot with them.
  // The week's heading is drawn in capitals.
  if (!(await inView(web, practiceOver)))
    await toTop(web, `WEEK OF ${monthDay(monday).toUpperCase()}`)
  await shot(ctx, web, 'practice-booked-over')
  log.push(
    `$ GET /api/v1/practice-previews/${preview.id}`,
    `B's practice build: ${preview.teamNames[placed[0].teamId]} ${placed[0].startAt}, bookedOver ${JSON.stringify(preview.bookedOver)}; ${week.length} weekday shortfalls`
  )
  writeFileSync(
    ctx.artifact('owner-priority-readbacks.log'),
    log.join('\n') + '\n'
  )
}

export default defineHarness({
  id: 'schedule/auto-scheduler/venue-use',
  title:
    'A league uses a venue it has not claimed through its fields, for games and practices, and stops using one field at a time',
  kind: 'e2e',
  covers: [
    'src/app/screens/VenueScreen.tsx',
    'src/app/screens/FieldScreen.tsx',
    'src/app/screens/EventInfoTab.tsx',
    'src/app/screens/PracticePreviewScreen.tsx',
    'src/server/venues/fieldWarnings.ts',
    'src/server/venues/leagueFieldWindows.ts',
    'src/server/routes/schedulingSetup.ts',
    'src/server/scheduler/setup.ts',
    'src/server/scheduler/practiceSettings.ts',
    'src/server/venues/venues.ts'
  ],
  stack: 'isolated',
  fixtures: ['auto-scheduler-season'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 20,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'unclaimed-venue': unclaimedVenue,
    'field-switches': fieldSwitches,
    'owner-priority': ownerPriority
  }
})
