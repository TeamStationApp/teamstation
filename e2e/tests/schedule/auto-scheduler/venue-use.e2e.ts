import { readFileSync, writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { addDays, monthDay } from '../../../../src/common/calendarDates'
import type {
  ScheduleSettings,
  ScheduleSetup
} from '../../../../src/common/divisionScheduling'
import {
  wallInstant,
  weekdayOf
} from '../../../../src/common/fieldAvailability'
import { gameCalendarDay } from '../../../../src/common/gameTime'
import { makeId } from '../../../../src/common/ids'
import type { LeagueFieldWindows } from '../../../../src/common/leagueFieldWindows'
import {
  type LeagueTimes,
  leagueTimesSummary
} from '../../../../src/common/leagueTimesSummary'
import type { PracticePreview } from '../../../../src/common/practicePreviews'
import type { PracticeSettings } from '../../../../src/common/practiceSettings'
import type { SchedulePreview } from '../../../../src/common/schedulePreviews'
import type {
  VenueDetail,
  VenueSummary,
  VenueUse
} from '../../../../src/common/venues'
import type { WindowPeriod } from '../../../../src/common/windowPeriods'
import {
  MOTION_FRAMES_GAP,
  pageFor,
  REQUEST_HOLD_GAP
} from '../../../core/masonGap'
import {
  type Box,
  checkMotion,
  type MotionReport,
  type MotionSamples
} from '../../../core/motion'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { type PageRecording, recordPage } from '../../../core/video'
import type { HTTPRequest } from '../../../core/web'
import { overlayScrollbars } from '../../../rigs/motionSession'
import {
  api,
  apiCall,
  fillLabel,
  labelCss,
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
  type Stage,
  stageNames,
  stagePaths,
  type StageWeb,
  type StageWorld,
  stageWorld,
  tapLabel,
  tapText
} from '../../../rigs/schedule/divisionStages'
import {
  buildPracticeRun,
  openPracticeWorld,
  selectDivisions
} from '../../../rigs/schedule/practiceRuns'
import {
  at,
  chooseRange,
  DESKTOP,
  eachFrame,
  element,
  gone,
  leaveWeek,
  OPACITY,
  polled,
  readerOf,
  setDay,
  typeTime,
  weekSaved
} from '../../../rigs/schedule/schedulerSteps'

/**
 * A league uses a venue it has not claimed through its fields: the venue's
 * one switch on a venue with one field, each field's switch on one with
 * more, the field's own on its screen, and a League row for an admin of
 * two such leagues. A Google place nobody has registered is used the same way,
 * and becomes a venue on the same screen. What a league uses is offered for its games and
 * practices, and builds place them there; what it stops using leaves every
 * division's choices.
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
  await web.web.waitFor(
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
  const found = await web.web.evaluate((wanted: string) => {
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
  await web.web.waitFor(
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

/** Opens the division's constraints, at its Step 3's field rows. */
async function fieldsStep(world: StageWeb): Promise<void> {
  const { web, visit, ids, names } = world
  await visit(stagePaths(ids).division(ids.division))
  await pageHolds(web, 'Step 3: Select fields to use')
  // The league's own field is always listed: the rows have drawn.
  await labelled(web, `${names.park}/Field 1`)
}

/** Opens the division's Schedule Practices, at its Step 1's field rows. */
async function practiceFields(world: StageWeb): Promise<void> {
  const { web, visit, ids, names } = world
  await visit(stagePaths(ids).division(ids.division))
  await pageHolds(web, 'Schedule practices')
  await openPractices(web)
  await pageHolds(web, 'Step 1: Select practice fields')
  await labelled(web, `${names.park}/Field 1`)
}

/**
 * Whether the division's Step 3 and Schedule Practices' Step 1 each offer
 * these fields, by their rows' names.
 */
async function offered(
  world: StageWeb,
  rows: Record<string, boolean>
): Promise<void> {
  await fieldsStep(world)
  for (const [row, there] of Object.entries(rows))
    await labelled(world.web, row, there)
  await practiceFields(world)
  for (const [row, there] of Object.entries(rows))
    await labelled(world.web, row, there)
}

/** The paths of the division's game and practice settings. */
function divisionPaths(world: StageWeb): { games: string; practices: string } {
  const division = `/divisions/${encodeURIComponent(world.ids.division)}`
  return {
    games: `${division}/schedule-settings`,
    practices: `${division}/practice-settings`
  }
}

/** The fields the division's games are chosen on, as the server reads them. */
async function gameFields(world: StageWeb): Promise<string[]> {
  const { settings } = await api<{ settings: ScheduleSettings }>(
    world.web,
    'GET',
    divisionPaths(world).games
  )
  return settings.fieldIds ?? []
}

/** Chooses the division's games' fields through the API. */
async function chooseGameFields(
  world: StageWeb,
  fieldIds: string[]
): Promise<void> {
  const path = divisionPaths(world).games
  const { settings } = await api<{ settings: ScheduleSettings }>(
    world.web,
    'GET',
    path
  )
  await api(world.web, 'PUT', path, { ...settings, fieldIds })
}

/** The fields the division's practices are chosen on. */
async function practiceFieldIds(world: StageWeb): Promise<string[]> {
  return (
    await api<PracticeSettings>(
      world.web,
      'GET',
      divisionPaths(world).practices
    )
  ).fieldIds
}

/**
 * The division's practices on these fields: one hour, one a weekend, Saturdays
 * 09:00–12:00 unless `times` says otherwise, for four weeks from the later of
 * the division's start and the Monday of this week, since a build skips every
 * week already past. Answers the four weeks' first and last day.
 */
async function choosePracticeFields(
  world: StageWeb,
  fieldIds: string[],
  times: Pick<
    PracticeSettings['blocks'][number],
    'weekdayPractices' | 'weekendPractices' | 'hours'
  > = {
    weekdayPractices: 0,
    weekendPractices: 1,
    hours: [{ weekday: 6, start: '09:00', end: '12:00' }]
  }
): Promise<{ from: string; until: string }> {
  const { settings } = await api<{ settings: ScheduleSettings }>(
    world.web,
    'GET',
    divisionPaths(world).games
  )
  const today = new Date()
  const monday = new Date(
    Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())
  )
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7))
  const from = [settings.startsOn, monday.toISOString().slice(0, 10)].sort()[1]
  const until = addDays(from, 27)
  const practice: PracticeSettings = {
    fieldIds,
    blocks: [
      {
        from,
        until,
        ...times,
        practiceMinutes: 60,
        sameSlot: true,
        shareTeams: 0
      }
    ],
    blackouts: [],
    timedBlackouts: [],
    teamPreferences: {}
  }
  await api(world.web, 'PUT', divisionPaths(world).practices, practice)
  return { from, until }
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

  // The switches write only the league's list: the division's games are
  // chosen on the new field alone, which no hours of its own leave open.
  await chooseGameFields(world, [annex])
  expect(await gameFields(world)).deep.equals([annex])
  await world.visit(stagePaths(ids).scheduler)
  await pageHolds(web, 'Build schedule')
  await tapText(web, 'Build schedule')
  await pageHolds(web, 'These divisions already have 2 upcoming games')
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

  // One field off: it leaves every choice the division made.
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
  await topHolds(web, 'League time windows')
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
/** Every game here is 90 minutes, as both Regular divisions' settings play. */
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
  const found = await web.web.evaluate((css: string) => {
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
  return await web.web.evaluate((wanted: string) => {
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
  return await web.web.evaluate((wanted: string) => {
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
 * answers for a new place, not the divisions' zone.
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
 * A game published through the API as its division, as `field-warnings.e2e.ts`
 * books its second game: between two teams the division's league manages, so
 * the league's admin sending it publishes it at once. Its zone is the
 * venue's, so the Info tab reads the field's clock.
 */
async function publish(
  web: WebSession,
  place: OwnedField,
  game: {
    divisionId: string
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
      sender: { kind: 'division', id: game.divisionId },
      game: {
        homeTeamId: game.homeTeamId,
        awayTeamId: game.awayTeamId,
        divisionId: game.divisionId,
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
 * A division's games on the field alone, from `from` to `until`, in `hours`,
 * and the league's run that division and field. A run reads a division's
 * windows on the field's own calendar, so its days and hours are the
 * venue's.
 */
async function gamesOnly(
  web: WebSession,
  league: string,
  division: string,
  fieldId: string,
  window: { from?: string; until?: string; hours: WindowPeriod['hours'] }
): Promise<void> {
  const path = `/divisions/${encodeURIComponent(division)}/schedule-settings`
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
    { divisionIds: [division], fieldIds: [fieldId] }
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
    const { value: next, failed } = await polled(async () => {
      const path = await web.web.evaluate(() => location.pathname)
      if (/\/scheduler\/previews\/[^/]+$/.test(path)) return 'preview'
      return (await markLast(web, '[role="button"]', 'Work around them'))
        ? 'asked'
        : null
    })
    if (next === 'asked') await tapText(web, 'Work around them')
    if (next != null) break
    if (Date.now() >= until)
      throw new Error(`The build opened no preview and asked nothing${failed}`)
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

/** The id of a division's one game on the field starting at `start`. */
async function gameAt(
  ctx: HarnessContext,
  division: string,
  fieldId: string,
  start: number
): Promise<string> {
  const rows = await sqlRows(
    ctx,
    'select id from games where division_id = $1 and field_id = $2 and start_at = $3',
    [division, fieldId, new Date(start).toISOString()]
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
  const world = await openPracticeWorld(ctx, {
    size: PHONE,
    observeNetwork: 'bodies'
  })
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
  // The Visitors leave both Regular divisions. A build gives every team the
  // same count of games, so a game goes into a narrow window only when it
  // raises that count: in A's division, where G1 and the second game leave
  // out the Foxes and the Rockets, one game does; in B's, where the Foxes
  // and the Rockets then play G1 here, two more do.
  for (const each of [world, owner])
    await api(
      each.web,
      'DELETE',
      `/divisions/${encodeURIComponent(each.ids.division)}/memberships/${encodeURIComponent(each.ids.team('Visitors'))}`
    )

  // B builds before it opens its times: its division's Saturdays on the field
  // run to 9:00 PM, yet its games keep to A's Saturday 08:00–18:00.
  const saturdays = [{ weekday: 6, start: '08:00', end: '21:00' }]
  await gamesOnly(web, ids.league, ids.division, fieldId, { hours: saturdays })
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

  // B's admin opens the field from B's Auto-Scheduler. B has no times of its
  // own there yet, so the field's list offers it Add time windows, which
  // opens B's screen and stores B's copy of A's times: the screen shows
  // them, with no Use league hours.
  const hoursPath = `/leagues/${encodeURIComponent(ids.league)}/fields/${encodeURIComponent(fieldId)}/league-hours`
  await visit(stagePaths(ids).fieldManager)
  await pageHolds(web, 'Field Manager')
  await fillLabel(web, 'Search venues', venueName)
  await labelled(web, `Open ${venueName}`)
  await tapLabel(web, `Open ${venueName}`)
  await labelled(web, `Open ${LANTERN}`)
  await tapLabel(web, `Open ${LANTERN}`)
  const addForB = `${ADD_TIMES} for ${names.league}`
  await labelled(web, addForB)
  const since = await web.network.mark()
  await tapLabel(web, addForB)
  const answer = await web.network.waitForResponse(
    { url: `/api/v1${hoursPath}`, method: 'POST' },
    { since, need: 'body' }
  )
  expect(answer.response.status).equals(200)
  const copy = web.network.json(answer) as LeagueFieldWindows & {
    usesFieldTimes: boolean
  }
  await topHolds(web, 'Step 1: Date windows')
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

  // On its screen, B widens its Saturdays past A's, to 9:00 PM.
  const firstCopied = (stored.windows ?? [])[0]
  if (firstCopied == null) throw new Error('B’s copy has no window')
  const weekB = `League hours from ${longDay(firstCopied.from)}`
  await typeTime(web.m, readerOf(web), `${weekB}: Saturday ends`, '9pm')
  await leaveWeek(web.m)
  await weekSaved(readerOf(web))
  const widened = await api<LeagueFieldWindows>(web, 'GET', hoursPath)
  expect(
    (widened.windows ?? []).map(period =>
      period.hours.find(day => day.weekday === 6)
    ),
    'B’s Saturdays end at 9:00 PM'
  ).deep.equals(
    (stored.windows ?? []).map(period => {
      const saturday = period.hours.find(day => day.weekday === 6)
      return saturday == null ? undefined : { ...saturday, end: '21:00' }
    })
  )
  log.push(
    `B widened its Saturdays on its screen: ${JSON.stringify(widened.windows)}`
  )

  // B publishes G1 at 10:00, inside A's Saturday hours, and G2 at 19:00, in
  // the part it widened. Each game here takes two teams no other game here
  // uses at its time.
  const saturday = on('2027-03-20')
  const ten = wallInstant(saturday, '10:00', zone)
  const g1 = await publish(web, place, {
    divisionId: ids.division,
    homeTeamId: ids.team('Foxes'),
    awayTeamId: ids.team('Rockets'),
    start: ten,
    key: `ps7-g1-${manifest.nonce}`
  })
  const g2 = await publish(web, place, {
    divisionId: ids.division,
    homeTeamId: ids.team('Comets'),
    awayTeamId: ids.team('Bears'),
    start: wallInstant(saturday, '19:00', zone),
    key: `ps7-g2-${manifest.nonce}`
  })

  // A's build, whose division allows only that Saturday's 10:00–11:30 on the
  // field, places its one game over G1, and A publishes it.
  await gamesOnly(
    owner.web,
    owner.ids.league,
    owner.ids.division,
    fieldId,
    tenOn(saturday)
  )
  const built = onField(
    (await buildGames(ctx, owner.web, owner.ids.league)).games
  )
  expect(built.map(game => Date.parse(game.startAt))).deep.equals([ten])
  await publishShown(owner.web)
  const ownerGame = await gameAt(ctx, owner.ids.division, fieldId, ten)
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
      divisionId: owner.ids.division,
      homeTeamId: owner.ids.team(home),
      awayTeamId: owner.ids.team(away),
      start: held[i],
      key: `ps7-owner-held-${i}-${manifest.nonce}`
    })
  await gamesOnly(web, ids.league, ids.division, fieldId, { hours: saturdays })
  const roomy = onField((await buildGames(ctx, web, ids.league)).games)
  expect(roomy.length).greaterThan(0)
  expect(
    roomy.filter(game => held.some(start => overlaps(game, start)))
  ).deep.equals([])
  log.push(
    `B's build with room: ${roomy.length} games on ${LANTERN}, none over ${ownerName}’s games at ${held.map(start => new Date(start).toISOString()).join(', ')}`
  )

  // When those games hold the only hours B's division allows, B's build books
  // over them for the two games it needs, and each of B's games says why.
  await gamesOnly(
    web,
    ids.league,
    ids.division,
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
    const overGame = await gameAt(ctx, ids.division, fieldId, start)
    expect(await warningsOf(web, overGame)).deep.equals([noTime])
    log.push(
      `B's game over ${ownerName}’s at ${new Date(start).toISOString()}: ${overGame}, its warnings ${JSON.stringify(await warningsOf(web, overGame))}`
    )
  }

  // B's practice build: the Playoffs division alone (three teams), as the
  // before builds, on the field alone, one week with one weekday hour. The
  // hour is Wednesday 16:00–17:00 at the field; a block's hours are read in
  // the division's zone (UTC for Playoffs), so it is written there, the same
  // instants, on the same day.
  await selectDivisions(world, [ids.playoffs])
  const setup = await api<ScheduleSetup>(
    web,
    'GET',
    `/leagues/${encodeURIComponent(ids.league)}/schedule-setup`
  )
  const divisionZone = must(
    setup.divisions.find(division => division.id === ids.playoffs)?.timezone,
    'the Playoffs division’s zone'
  )
  const hour = wallInstant(on('2027-03-03'), '16:00', zone)
  const opens = wallOf(hour, divisionZone)
  const closes = wallOf(hour + 60 * MINUTE_MS, divisionZone)
  if (opens.day !== closes.day || opens.time >= closes.time)
    throw new Error(
      `The practice hour ${opens.day} ${opens.time}–${closes.time} crosses midnight in ${divisionZone}`
    )
  const weekday = weekdayOf(opens.day)
  const monday = addDays(opens.day, -((weekday + 6) % 7))
  const practices: PracticeSettings = {
    fieldIds: [fieldId],
    blocks: [
      {
        from: monday,
        until: addDays(monday, 6),
        hours: [{ weekday, start: opens.time, end: closes.time }],
        weekdayPractices: 1,
        weekendPractices: 0,
        practiceMinutes: 60,
        sameSlot: true,
        shareTeams: 0
      }
    ],
    blackouts: [],
    timedBlackouts: [],
    teamPreferences: {}
  }
  await api(
    web,
    'PUT',
    `/divisions/${encodeURIComponent(ids.playoffs)}/practice-settings`,
    practices
  )
  // An A game over that hour: Wednesday 16:00–17:30 at the field, inside its
  // weekday hours. Wednesday keeps clear of the Tuesday practice the Hawks'
  // head coach has with another team.
  await publish(owner.web, place, {
    divisionId: owner.ids.division,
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

/** The field screen's last section: every league's times for the field. */
const TIMES = 'League time windows'
/** What the list's Add reads, whatever league it adds times for. */
const ADD_TIMES = 'Add time windows'
const DAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday'
]

/** A calendar date as a window's week and a blackout's Remove name it. */
function longDay(date: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    dateStyle: 'full'
  }).format(new Date(date + 'T12:00:00Z'))
}

/** An "HH:MM" as a week's block reads it: `3:00 PM`. */
function clock(time: string): string {
  const hour = Number(time.slice(0, 2))
  return `${hour % 12 === 0 ? 12 : hour % 12}:${time.slice(3, 5)} ${hour < 12 ? 'AM' : 'PM'}`
}

/** Each day's block of a week with these hours, by its accessible name. */
function blockNames(week: string, hours: WindowPeriod['hours']): string[] {
  return hours.map(
    day =>
      `${week}: ${DAY_NAMES[day.weekday]}, ${clock(day.start)} to ${clock(day.end)}`
  )
}

/** Windows as compared: each `until` written out, each window's hours by day. */
function compared(windows: WindowPeriod[] | null): unknown {
  return windows == null
    ? null
    : windows.map(window => ({
        from: window.from,
        until: window.until ?? null,
        hours: [...window.hours].sort((a, b) =>
          a.weekday !== b.weekday
            ? a.weekday - b.weekday
            : a.start.localeCompare(b.start)
        )
      }))
}

/** A stage's admin on a phone browser of its own, with the stage's pages. */
async function stageBrowser(
  ctx: HarnessContext,
  manifest: StageWorld['manifest'],
  stage: Stage
): Promise<StageWeb> {
  const world = stageWorld(manifest, stage)
  const { web } = await second(ctx, world.admin)
  return {
    ...world,
    web,
    visit: async (path: string): Promise<void> => {
      await web.m.openLink({ link: ctx.stack.origin + path })
    }
  }
}

/**
 * Opens Lantern Diamond from the league's Field Manager, through its search
 * as the league's admin finds a venue it does not own, and waits for its
 * league times list.
 */
async function openLantern(world: StageWeb, venueName: string): Promise<void> {
  await openVenue(world, venueName, LANTERN)
  await tapLabel(world.web, `Open ${LANTERN}`)
  await topHolds(world.web, TIMES)
}

/** Waits until the browser is at `path`. */
async function atPath(web: WebSession, path: string): Promise<void> {
  await web.web.waitFor(
    (wanted: string) => location.pathname === wanted,
    { timeout: 15000 },
    path
  )
}

/** The phone's calendar day, which the list reads each window's year against. */
async function phoneToday(web: WebSession): Promise<string> {
  return await web.web.evaluate(() => {
    const now = new Date()
    return [now.getFullYear(), now.getMonth() + 1, now.getDate()]
      .map(part => String(part).padStart(2, '0'))
      .join('-')
  })
}

/** The text of the screen on top, as a person reads it. */
async function topText(web: WebSession): Promise<string> {
  return await web.web.evaluate(() => {
    let root: Element = document.body
    const scene = document.querySelector('[data-scene-role="top"]')
    if (scene !== null) root = scene
    return String((root as HTMLElement).innerText)
  })
}

/** The headings of the screen on top. */
async function topHeadings(web: WebSession): Promise<string[]> {
  return await web.web.evaluate(() => {
    let root: Element = document.body
    const scene = document.querySelector('[data-scene-role="top"]')
    if (scene !== null) root = scene
    return [...root.querySelectorAll('[role="heading"]')].map(node =>
      String(node.textContent)
    )
  })
}

/** A button or switch on the screen on top. */
interface Part {
  /** Its accessible name, or its text when it has none. */
  name: string
  text: string
  locked: boolean
  /** It holds a league's tile. */
  tile: boolean
  /** It is a section header's small action, not a pill of its own. */
  headerAction: boolean
}

/** Every button and switch of the screen on top, top down. */
async function topParts(web: WebSession): Promise<Part[]> {
  return await web.web.evaluate(() => {
    let root: Element = document.body
    const scene = document.querySelector('[data-scene-role="top"]')
    if (scene !== null) root = scene
    return [...root.querySelectorAll('[role="button"], [role="switch"]')]
      .filter(node => node.closest('[aria-hidden="true"]') === null)
      .map(node => ({
        name: node.hasAttribute('aria-label')
          ? String(node.getAttribute('aria-label'))
          : String(node.textContent).trim(),
        text: String(node.textContent),
        locked: node.getAttribute('aria-disabled') === 'true',
        tile: node.querySelector('[data-testid="emblem"]') !== null,
        headerAction:
          node.querySelector('[data-testid="settings-pill-header-action"]') !==
          null
      }))
  })
}

/** The parts whose names start with `start`. */
function named(parts: Part[], start: string): Part[] {
  return parts.filter(part => part.name.startsWith(start))
}

/** The list's rows of these leagues, top down: each row's name starts with its league's. */
async function leagueRows(web: WebSession, leagues: string[]): Promise<Part[]> {
  return (await topParts(web)).filter(part =>
    leagues.some(league => part.name.startsWith(`${league}, `))
  )
}

/** The names of the open sheet's buttons, under its title `title`. */
async function sheetChoices(web: WebSession, title: string): Promise<string[]> {
  return await web.web.evaluate((wanted: string) => {
    const titles = [...document.querySelectorAll('*')].filter(
      node =>
        String(node.textContent) === wanted &&
        node.closest('[aria-hidden="true"]') === null
    )
    if (titles.length === 0) return []
    // The title's nearest box that holds buttons is the sheet's.
    let box: Element | null = titles[titles.length - 1]
    while (box !== null && box.querySelector('[role="button"]') === null)
      box = box.parentElement
    if (box === null) return []
    return [...box.querySelectorAll('[role="button"]')].map(node =>
      node.hasAttribute('aria-label')
        ? String(node.getAttribute('aria-label'))
        : String(node.textContent).trim()
    )
  }, title)
}

/**
 * Whether the parts of a league's screen are locked, as `locked` says: its
 * week's Remove and day switches, its two Add pills and its blackout's
 * Remove, each there exactly once.
 */
function lockedAs(
  parts: Part[],
  week: string,
  blackouts: string[],
  locked: boolean
): void {
  const locks = (start: string): boolean[] =>
    named(parts, start).map(part => part.locked)
  expect(locks(`Remove ${week}`), 'the window’s Remove').deep.equals([locked])
  expect(locks(`${week}: `), 'the week’s day switches').deep.equals(
    DAY_NAMES.map(() => locked)
  )
  expect(locks('Add date window'), 'Add date window').deep.equals([locked])
  expect(locks('Add blackout dates'), 'Add blackout dates').deep.equals([
    locked
  ])
  for (const day of blackouts)
    expect(locks(`Remove blackout ${longDay(day)}`), day).deep.equals([locked])
}

/**
 * E20: every league's times for Lantern Diamond, last on its screen. League
 * A (the `setup` stage's) owns Lantern Park and has a row for the field
 * narrower than the field's own windows; league B (the `practice` stage's,
 * its admin the screenshotted browser) has times of its own, as the before
 * seeds them. B's admin reads both rows; A's admin reads B's times on B's
 * screen, read-only; league C (the `games` stage's) adds its own, a copy of
 * the owners' times that A's later change to the field does not reach, and
 * narrows it; an admin of two leagues with no row chooses which to add for;
 * the venue has no such list; and the read route answers anyone signed in
 * and refuses anyone signed out.
 */
async function leagueTimeWindows(ctx: HarnessContext): Promise<void> {
  const world = await openPracticeWorld(ctx, { size: PHONE })
  const { web, ids, names, manifest, on } = world
  const place = await ownedField(ctx, world)
  const { venueId, fieldId, venueName } = place
  const owner: StageWeb = {
    ...place.owner,
    visit: async (path: string): Promise<void> => {
      await place.owner.web.m.openLink({ link: ctx.stack.origin + path })
    }
  }
  const fieldPath = `/venues/${encodeURIComponent(venueId)}/fields/${encodeURIComponent(fieldId)}`
  const timesPath = `${fieldPath}/league-times`
  const hoursPath = (league: string): string =>
    `/leagues/${encodeURIComponent(league)}/fields/${encodeURIComponent(fieldId)}/league-hours`
  const screenPath = (league: string): string =>
    `${fieldPath}/leagues/${encodeURIComponent(league)}`
  const where = `Times for ${LANTERN} at ${venueName}`
  const log: string[] = []
  const note = (...lines: string[]): void => {
    log.push(...lines)
    writeFileSync(ctx.artifact('league-times.log'), log.join('\n') + '\n')
  }

  // The before's seed. A's row, narrower than the field's: weekdays
  // 17:00–20:00, Saturdays 09:00–14:00.
  const ownerRow = await api<LeagueFieldWindows>(
    owner.web,
    'PUT',
    hoursPath(owner.ids.league),
    {
      windows: [
        {
          from: on('2027-03-01'),
          hours: [
            ...[1, 2, 3, 4, 5].map(weekday => ({
              weekday,
              start: '17:00',
              end: '20:00'
            })),
            { weekday: 6, start: '09:00', end: '14:00' }
          ]
        }
      ],
      blackouts: [],
      timedBlackouts: []
    }
  )
  // B's times: Tuesdays and Thursdays 17:00–20:00 and Saturday mornings,
  // to the end of June, with one blackout Saturday.
  const leagueRow = await api<LeagueFieldWindows>(
    web,
    'PUT',
    hoursPath(ids.league),
    {
      windows: [
        {
          from: on('2027-03-01'),
          until: on('2027-06-30'),
          hours: [
            { weekday: 2, start: '17:00', end: '20:00' },
            { weekday: 4, start: '17:00', end: '20:00' },
            { weekday: 6, start: '08:00', end: '12:00' }
          ]
        }
      ],
      blackouts: [on('2027-04-17')],
      timedBlackouts: []
    }
  )
  const leagueA = owner.names.league
  const leagueB = names.league
  const today = await phoneToday(web)
  const rowA = `${leagueA}, Owner, ${leagueTimesSummary(ownerRow.windows, today)}`
  const rowB = `${leagueB}, ${leagueTimesSummary(leagueRow.windows, today)}`
  // The rows' times in short: one window's dates and its days a week.
  expect(rowA).matches(/^.+, Owner, From .+ · 6 days a week$/)
  expect(rowB).matches(/^.+, .+ – .+ · 3 days a week$/)
  const week = `League hours from ${longDay(on('2027-03-01'))}`

  // B's admin opens the field from B's Field Manager, as the before does:
  // League time windows last, A's row first and marked, then B's.
  await openLantern(world, venueName)
  await labelled(web, rowA)
  await labelled(web, rowB)
  await ctx.checkpoint(
    'league-times-list',
    {
      readBack: async () => {
        const rows = await leagueRows(web, [leagueA, leagueB])
        expect(rows.map(row => row.name)).deep.equals([rowA, rowB])
        expect(
          rows.map(row => row.tile),
          'each row with its league’s tile'
        ).deep.equals([true, true])
        expect(rows[0].text, 'A marked').includes('Owner')
        expect(rows[1].text, 'B unmarked').not.includes('Owner')
        expect(rows[1].text, 'B’s times in short').includes(
          leagueTimesSummary(leagueRow.windows, today)
        )
        const shown = await topText(web)
        expect(shown).includes(TIMES)
        // The list is the screen's last section: no section comes after it.
        expect(
          shown.slice(shown.lastIndexOf(TIMES) + TIMES.length),
          'nothing after the list'
        ).not.match(/Step \d+:|Date windows|Blackout dates/)
        // No league hours section above it.
        for (const gone of [
          `${leagueA} hours`,
          `${leagueB} hours`,
          'Use league hours',
          'League blackout dates'
        ])
          expect(shown, gone).not.includes(gone)
        const read = await api<LeagueTimes>(web, 'GET', timesPath)
        expect(
          read.leagues.map(league => [league.name, league.owner])
        ).deep.equals([
          [leagueA, true],
          [leagueB, false]
        ])
        expect(compared(read.leagues[0].windows)).deep.equals(
          compared(ownerRow.windows)
        )
        expect(
          compared(read.leagues[0].windows),
          'A’s row narrower than the field'
        ).not.deep.equals(compared(read.fieldWindows))
        expect(compared(read.leagues[1].windows)).deep.equals(
          compared(leagueRow.windows)
        )
        expect(read.leagues[1].blackouts).deep.equals(leagueRow.blackouts)
      }
    },
    web.m
  )
  await toTop(web, TIMES)
  await shot(ctx, web, 'league-times-after')

  // A's admin taps B's row: B's own screen, which only B's admins change.
  await openLantern(owner, venueName)
  await labelled(owner.web, rowB)
  await tapLabel(owner.web, rowB)
  await atPath(owner.web, screenPath(ids.league))
  await topHolds(owner.web, `Only ${leagueB}’s admins can change these times.`)
  const hoursB = leagueRow.windows?.[0]?.hours ?? []
  for (const block of blockNames(week, hoursB)) await labelled(owner.web, block)
  // Until the screen has slid in, the one it covers is drawn too.
  await owner.web.m.waitForAnimationToEnd()
  await ctx.checkpoint(
    'league-field-times-read-only',
    {
      readBack: async () => {
        expect(await topHeadings(owner.web)).includes(leagueB)
        const shown = await topText(owner.web)
        expect(shown).includes(where)
        expect(shown).includes(
          `Only ${leagueB}’s admins can change these times.`
        )
        expect(shown).includes('Date windows')
        expect(shown).includes('Blackout dates')
        expect(shown, 'its steps unnumbered').not.match(/Step \d+:/)
        expect(shown).not.includes('Use league hours')
        for (const block of blockNames(week, hoursB))
          await labelled(owner.web, block)
        lockedAs(await topParts(owner.web), week, leagueRow.blackouts, true)
      }
    },
    owner.web.m
  )
  await shot(ctx, owner.web, 'league-field-times-read-only')

  // League C has no row: its admin gets one Add, named for C, a pill of its
  // own under the rows; the section's header has no action.
  const games = await stageBrowser(ctx, manifest, 'games')
  const leagueC = games.names.league
  const addForC = `${ADD_TIMES} for ${leagueC}`
  await openLantern(games, venueName)
  await labelled(games.web, rowA)
  await labelled(games.web, rowB)
  await labelled(games.web, addForC)
  const listed = await topParts(games.web)
  expect(
    named(listed, ADD_TIMES).map(part => [
      part.name,
      part.text,
      part.headerAction
    ]),
    'one Add, a pill of its own'
  ).deep.equals([[addForC, ADD_TIMES, false]])
  const placeOf = (name: string): number =>
    listed.findIndex(part => part.name.startsWith(name))
  expect(
    [rowA, rowB, addForC].map(placeOf).every(place => place >= 0),
    'the rows and the Add'
  ).equals(true)
  expect(placeOf(addForC), 'the Add under the rows').greaterThan(
    Math.max(placeOf(rowA), placeOf(rowB))
  )
  const unset = await api<LeagueTimes>(games.web, 'GET', timesPath)
  expect(unset.viewerLeagues.map(league => league.name)).deep.equals([leagueC])
  expect(compared(unset.fieldWindows), 'the field’s windows').deep.equals(
    compared(fieldWindows(on))
  )
  // C's screen opens on its copy of the owners' times: the field's
  // windows, not A's narrower row.
  await tapLabel(games.web, addForC)
  await atPath(games.web, screenPath(games.ids.league))
  await topHolds(games.web, 'Step 1: Date windows')
  const copied = await api<LeagueFieldWindows>(
    games.web,
    'GET',
    hoursPath(games.ids.league)
  )
  const copyWindows = copied.windows ?? []
  const firstCopied = copyWindows[0]
  if (firstCopied == null) throw new Error(`${leagueC}’s copy has no window`)
  const weekC = `League hours from ${longDay(firstCopied.from)}`
  const hoursC = firstCopied.hours
  for (const block of blockNames(weekC, hoursC))
    await labelled(games.web, block)
  await ctx.checkpoint(
    'league-field-times',
    {
      readBack: async () => {
        expect(compared(copied.windows), 'the owners’ times').deep.equals(
          compared(unset.fieldWindows)
        )
        expect(compared(copied.windows), 'not A’s row').not.deep.equals(
          compared(ownerRow.windows)
        )
        expect(await topHeadings(games.web)).includes(leagueC)
        const shown = await topText(games.web)
        expect(shown).includes(where)
        expect(shown).includes('Step 1: Date windows')
        expect(shown).includes('Step 2: Blackout dates')
        expect(shown).not.includes('admins can change these times')
        expect(shown).not.includes('Use league hours')
        for (const block of blockNames(weekC, hoursC))
          await labelled(games.web, block)
        lockedAs(await topParts(games.web), weekC, copied.blackouts, false)
      }
    },
    games.web.m
  )
  await shot(ctx, games.web, 'league-field-times')
  note(
    `C’s copy of the owners’ times, stored when ${leagueC}’s screen opened:`,
    `$ GET /api/v1${hoursPath(games.ids.league)}`,
    JSON.stringify(copied)
  )

  // Back on the field, C's row is listed, between the owner and B by name,
  // and C has no Add left.
  await tapText(games.web, 'Back')
  const rowC = `${leagueC}, ${leagueTimesSummary(copied.windows, today)}`
  await labelled(games.web, rowC)
  expect(
    (await leagueRows(games.web, [leagueA, leagueB, leagueC])).map(
      row => row.name
    )
  ).deep.equals([rowA, rowC, rowB])
  await labelled(games.web, addForC, false)

  // A narrows the field's weekdays to close at 19:00: C's copy keeps the
  // times it was given.
  const narrowed = fieldWindows(on).map(window => ({
    ...window,
    hours: window.hours.map(day =>
      day.weekday === 6 ? day : { ...day, end: '19:00' }
    )
  }))
  await api<VenueDetail>(owner.web, 'PUT', fieldPath, { windows: narrowed })
  const kept = await api<LeagueFieldWindows>(
    games.web,
    'GET',
    hoursPath(games.ids.league)
  )
  const afterChange = await api<LeagueTimes>(games.web, 'GET', timesPath)
  expect(compared(afterChange.fieldWindows), 'A’s change').deep.equals(
    compared(narrowed)
  )
  expect(compared(kept.windows), 'C’s copy kept').deep.equals(
    compared(copied.windows)
  )
  expect(
    compared(
      afterChange.leagues.find(league => league.leagueId === games.ids.league)
        ?.windows ?? null
    ),
    'C’s row in the read route'
  ).deep.equals(compared(copied.windows))
  note(
    `${leagueA} narrows ${LANTERN}’s weekdays to 15:00–19:00:`,
    `$ PUT /api/v1${fieldPath}`,
    JSON.stringify({ windows: narrowed }),
    `$ GET /api/v1${hoursPath(games.ids.league)}`,
    JSON.stringify(kept),
    `$ GET /api/v1${timesPath}`,
    `fieldWindows ${JSON.stringify(afterChange.fieldWindows)}`
  )

  // C narrows its own window on its screen: Wednesday off.
  await tapLabel(games.web, rowC)
  await atPath(games.web, screenPath(games.ids.league))
  for (const block of blockNames(weekC, hoursC))
    await labelled(games.web, block)
  const wednesday = `${weekC}: Wednesday`
  await tapLabel(games.web, wednesday)
  await element(
    readerOf(games.web),
    `${labelCss(wednesday)}[aria-checked="false"]`
  )
  await weekSaved(readerOf(games.web))
  const saved = await api<LeagueFieldWindows>(
    games.web,
    'GET',
    hoursPath(games.ids.league)
  )
  expect(compared(saved.windows), 'C’s narrowed window').deep.equals(
    compared(
      copyWindows.map(window => ({
        ...window,
        hours: window.hours.filter(day => day.weekday !== 3)
      }))
    )
  )
  // C's row now says so: one day fewer.
  const rowCNarrowed = `${leagueC}, ${leagueTimesSummary(saved.windows, today)}`
  note(
    `${leagueC} turns Wednesday off on its screen:`,
    `$ GET /api/v1${hoursPath(games.ids.league)}`,
    JSON.stringify(saved)
  )

  // An admin of two leagues with no row: the `park` stage's admin, also
  // made an admin of the `fields` stage's league as the stages make their
  // admins, one `scope_roles` row. Its Add opens a sheet of both.
  const fieldsLeague = stageWorld(manifest, 'fields')
  await sqlRows(
    ctx,
    `insert into scope_roles (id, user_id, scope_type, scope_id, role, granted_at)
     values ($1, $2, 'league', $3, 'admin', now())`,
    [
      makeId('scopeRole'),
      manifest.accounts.parkAdmin.userId,
      fieldsLeague.ids.league
    ]
  )
  const two = await stageBrowser(ctx, manifest, 'park')
  const sheetTitle = `${ADD_TIMES} for`
  await openLantern(two, venueName)
  await labelled(two.web, rowCNarrowed)
  await labelled(two.web, ADD_TIMES)
  expect(
    named(await topParts(two.web), ADD_TIMES).map(part => [
      part.name,
      part.text,
      part.headerAction
    ]),
    'one Add, a pill of its own'
  ).deep.equals([[ADD_TIMES, ADD_TIMES, false]])
  await tapLabel(two.web, ADD_TIMES)
  await pageHolds(two.web, sheetTitle)
  const leagues = [
    leagueA,
    leagueB,
    leagueC,
    fieldsLeague.names.league,
    two.names.league
  ]
  expect(
    (await sheetChoices(two.web, sheetTitle)).filter(choice =>
      leagues.includes(choice)
    ),
    'both of the admin’s leagues, by name'
  ).deep.equals([fieldsLeague.names.league, two.names.league])
  await tapText(two.web, 'Cancel')
  await two.web.web.waitFor(
    (title: string) => !String(document.body.innerText).includes(title),
    { timeout: 15000 },
    sheetTitle
  )

  // The venue has no league times list: league times are per field.
  await tapText(two.web, 'Back')
  await labelled(two.web, `Open ${LANTERN}`)
  await two.web.web.waitFor(
    (label: string) => {
      const scene = document.querySelector('[data-scene-role="top"]')
      return (
        scene !== null &&
        scene.querySelector(`[aria-label="${label}"]`) !== null
      )
    },
    { timeout: 15000 },
    `Open ${LANTERN}`
  )
  expect(await topText(two.web), 'the venue').not.includes(TIMES)
  expect(named(await topParts(two.web), ADD_TIMES), 'the venue').deep.equals([])

  // The read route answers anyone signed in, and refuses anyone signed out.
  const signedIn = await apiCall(two.web, 'GET', timesPath)
  expect(signedIn.status).equals(200)
  const answer = signedIn.body as LeagueTimes
  expect(
    answer.leagues.map(league => [league.name, league.owner, league.canEdit])
  ).deep.equals([
    [leagueA, true, false],
    [leagueC, false, false],
    [leagueB, false, false]
  ])
  expect(answer.viewerLeagues.map(league => league.name)).deep.equals([
    fieldsLeague.names.league,
    two.names.league
  ])
  const out = await ctx.browser(PHONE)
  await out.m.openLink({ link: ctx.stack.origin + '/' })
  const signedOut = await apiCall(out, 'GET', timesPath)
  expect(signedOut.status, 'signed out').equals(401)
  note(
    `Signed in, as the admin of ${fieldsLeague.names.league} and ${two.names.league}:`,
    `$ GET /api/v1${timesPath}`,
    `${signedIn.status} ${JSON.stringify(signedIn.body)}`,
    'Signed out:',
    `$ GET /api/v1${timesPath}`,
    `${signedOut.status} ${JSON.stringify(signedOut.body)}`
  )
}

/** A Google place of one run's own. */
interface OwnPlace {
  id: string
  name: string
  /** Its name with its town: words that stand whole in neither its name nor its address. */
  words: string
}

/**
 * Has the stack's Google stand-in answer a place of this run's own, by a name
 * only it searches for: the stand-in's usual place is every scenario's on the
 * stack, and `giveBack` would take it from one still running.
 */
async function ownPlace(ctx: HarnessContext, nonce: string): Promise<OwnPlace> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError('this stack has no control routes')
  const place = {
    id: `e2e-neutral-field-${nonce}`,
    name: `Neutral Field ${nonce}`,
    words: `Neutral Field ${nonce} Springfield`
  }
  for (const query of [place.name, place.words])
    await control.call('PUT', 'places', {
      query,
      answer: {
        id: place.id,
        displayName: { text: place.name },
        formattedAddress: '100 Neutral Way, Springfield, IL 62701, USA',
        location: { latitude: 39.8, longitude: -89.65 },
        primaryType: 'stadium'
      }
    })
  return place
}

/**
 * Has `answer` take the page's own API requests that `matches` names, while
 * `act` runs. In the page, not on the stack, whose refusal and delay are one
 * for every scenario on it.
 */
async function answering(
  web: WebSession,
  matches: (method: string, path: string) => boolean,
  answer: (request: HTTPRequest) => Promise<void>,
  act: () => Promise<void>
): Promise<void> {
  const intercept = (request: HTTPRequest): void => {
    if (request.isInterceptResolutionHandled()) return
    const { pathname } = new URL(request.url())
    const taken = matches(request.method(), pathname)
      ? answer(request)
      : request.continue()
    // A request the page gave up is nobody's to answer.
    taken.catch(() => undefined)
  }
  const page = pageFor(web, REQUEST_HOLD_GAP)
  await page.setRequestInterception(true)
  page.on('request', intercept)
  try {
    await act()
  } finally {
    page.off('request', intercept)
    await page.setRequestInterception(false)
  }
}

const LOADING = 'Loading venue'
/** What a request the stack refuses says. */
const REFUSED = 'The server is busy. Try again.'
/** What a use of the league's own venue is told. */
const OWNED = 'This venue is already your league’s.'

/**
 * Gives the run's place back: a venue made of it before keeps its rows under
 * another place and name, and nobody has registered the place.
 */
async function giveBack(ctx: HarnessContext, place: OwnPlace): Promise<void> {
  await sqlRows(
    ctx,
    `update venues set google_place_id = google_place_id || ':' || id,
            name = name || ' ' || id
     where google_place_id = $1`,
    [place.id]
  )
}

/** The place's venues, each with its live fields and how many claims it has. */
async function registry(
  ctx: HarnessContext,
  place: OwnPlace
): Promise<Array<{ id: string; fields: string[]; claims: number }>> {
  const rows = await sqlRows(
    ctx,
    `select v.id,
            array(select f.id from venue_fields f
                  where f.venue_id = v.id and f.deleted_at is null) as fields,
            (select count(*)::int from venue_claims c where c.venue_id = v.id) as claims
     from venues v where v.google_place_id = $1`,
    [place.id]
  )
  return rows as Array<{ id: string; fields: string[]; claims: number }>
}

/**
 * The setup's rows for a field: one for a league that uses it. A field with
 * no size is for practices alone, so the setup's `addedFieldIds`, its choice
 * for games, leaves it out.
 */
function rowsOf(setup: ScheduleSetup, field: string): string[] {
  return setup.fields
    .filter(({ id }) => id === field)
    .map(({ venueName, name }) => `${venueName}/${name}`)
}

/** Watches the page for a venue's loading state from now until it is asked. */
async function watchLoading(web: WebSession): Promise<() => Promise<boolean>> {
  await web.web.evaluate((label: string) => {
    const seen = { loading: false }
    const look = (): void => {
      if (document.querySelector(`[aria-label="${label}"]`) !== null)
        seen.loading = true
    }
    look()
    new MutationObserver(look).observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-label']
    })
    Object.assign(window, { venueLoading: seen })
  }, LOADING)
  return async () =>
    await web.web.evaluate(
      () =>
        (window as unknown as { venueLoading: { loading: boolean } })
          .venueLoading.loading
    )
}

/**
 * Records the page as `file` while `act` runs, and puts it together however
 * that ends: a film lost fails the scenario, but never hides why `act` did.
 */
async function filmed(
  ctx: HarnessContext,
  web: WebSession,
  file: string,
  act: () => Promise<void>
): Promise<void> {
  const recording = await recordPage(web, ctx.artifact(file))
  try {
    await act()
    await new Promise(resolve => setTimeout(resolve, 600))
  } catch (error) {
    await recording.stopAfterFailure()
    throw error
  }
  await recording.stop()
}

/**
 * A Google place nobody has claimed, used by the `practice` stage's league
 * through the same switch: it becomes a venue on the same screen, its Main
 * field takes the league's times and a practice, and turned off it stays
 * registered.
 */
async function unclaimedPlace(ctx: HarnessContext): Promise<void> {
  const world = await openPracticeWorld(ctx, {
    size: PHONE,
    observeNetwork: 'bodies'
  })
  const { web, ids, names, visit, manifest } = world
  const place = await ownPlace(ctx, manifest.nonce)
  const log: string[] = []
  const placeUse = (league: string): string =>
    `/leagues/${encodeURIComponent(league)}/places/${place.id}/use`
  const openPlace = async (): Promise<void> => {
    await visit(stagePaths(ids).fieldManager)
    await pageHolds(web, 'Field Manager')
    await fillLabel(web, 'Search venues', place.words)
    await tapLabel(web, `Open ${place.name}`)
  }
  await giveBack(ctx, place)
  await openPlace()
  await at(readerOf(web), new RegExp(`^/venues/place/${place.id}$`))
  await reads(web, VENUE, false)
  await ctx.checkpoint(
    'unclaimed-place',
    {
      readBack: async () => {
        await topHolds(web, 'Unclaimed')
        await topHolds(web, 'Claim this venue for your league')
        expect((await topParts(web)).map(part => part.name)).not.includes(
          'Open Main field'
        )
        expect(await registry(ctx, place)).deep.equals([])
      }
    },
    web.m
  )
  await shot(ctx, web, 'unclaimed-place-after')

  // On: the place is a venue with its one field, claimed by nobody.
  await turn(web, VENUE, true)
  const venuePath = await at(readerOf(web), /^\/venues\/ven_[^/]+$/)
  await labelled(web, 'Open Main field')
  const [venue, ...others] = await registry(ctx, place)
  const field = must(venue?.fields[0], 'its Main field')
  await ctx.checkpoint(
    'unclaimed-place-used',
    {
      readBack: async () => {
        expect(others).deep.equals([])
        expect(venuePath).equals(`/venues/${venue.id}`)
        expect(venue).deep.equals({ id: venue.id, fields: [field], claims: 0 })
        await topHolds(web, 'Claim this venue for your league')
        await topHolds(web, 'Fields')
        expect(rowsOf(await setupOf(world, ids.league), field)).deep.equals([
          `${place.name}/Main field`
        ])
      }
    },
    web.m
  )
  await shot(ctx, web, 'unclaimed-place-used')

  // Back from the field is the same screen, never a venue loading again.
  await tapLabel(web, 'Open Main field')
  await topHolds(web, 'League time windows')
  const loading = await watchLoading(web)
  await filmed(ctx, web, 'unclaimed-place-back.mp4', async () => {
    await web.web.evaluate(() => {
      history.back()
    })
    await at(readerOf(web), /^\/venues\/ven_[^/]+$/)
    await topHolds(web, place.name)
    await reads(web, VENUE, true)
    await new Promise(resolve => setTimeout(resolve, 800))
    await web.web.evaluate(() => {
      history.back()
    })
    await at(readerOf(web), /\/scheduler\/fields$/)
    await topHolds(web, 'Field Manager')
  })
  expect(await loading(), 'a loading venue on the way back').equals(false)

  // The league's own times for the field: Tuesdays 4 to 7 PM.
  const { from, until } = await choosePracticeFields(world, [field], {
    weekdayPractices: 1,
    weekendPractices: 0,
    hours: [{ weekday: 2, start: '15:00', end: '21:00' }]
  })
  await openPlace()
  await tapLabel(web, 'Open Main field')
  await tapLabel(web, `${ADD_TIMES} for ${names.league}`)
  await topHolds(web, 'Step 1: Date windows')
  // They start as the field's own, open every day: its dates give way to these.
  const hoursPath = `/leagues/${encodeURIComponent(ids.league)}/fields/${encodeURIComponent(field)}/league-hours`
  const copied = await api<LeagueFieldWindows>(web, 'GET', hoursPath)
  for (const { from: start } of copied.windows ?? []) {
    const remove = `Remove League hours from ${longDay(start)}`
    await tapLabel(web, remove)
    await labelled(web, remove, false)
  }
  await tapText(web, 'Add date window')
  await chooseRange(web.m, readerOf(web), from, until)
  const week = `League hours from ${longDay(from)}`
  for (const day of DAY_NAMES) {
    const button = labelCss(`${week}: ${day}`)
    await element(readerOf(web), button)
    const open = await web.web.evaluate((css: string) => {
      const node = document.querySelector(css)
      return node !== null && node.getAttribute('aria-checked') === 'true'
    }, button)
    if (day !== 'Tuesday' && open) {
      await tapLabel(web, `${week}: ${day}`)
      await element(readerOf(web), `${button}[aria-checked="false"]`)
    }
  }
  await setDay(web.m, readerOf(web), week, 'Tuesday', '16:00', '19:00')
  await weekSaved(readerOf(web))
  const saved = await api<LeagueFieldWindows>(web, 'GET', hoursPath)
  expect(saved.windows).deep.equals([
    { from, until, hours: [{ weekday: 2, start: '16:00', end: '19:00' }] }
  ])

  // Its practices are built there, inside those times.
  const zone = must(
    (await api<VenueDetail>(web, 'GET', venuePath)).timezone ?? undefined,
    'the venue’s zone'
  )
  await selectDivisions(world, [ids.division])
  const built = await buildPracticeRun(world)
  expect(built.practices.length).greaterThan(0)
  for (const practice of built.practices) {
    expect(practice.fieldId).equals(field)
    const starts = wallOf(Date.parse(practice.startAt), zone)
    const ends = wallOf(Date.parse(practice.endAt), zone)
    expect(weekdayOf(starts.day), practice.startAt).equals(2)
    expect(starts.time >= '16:00' && ends.time <= '19:00').equals(true)
  }
  // A venue's only Main field reads as the venue.
  await topHolds(web, place.name)
  await web.web.evaluate((name: string) => {
    const row = [...document.querySelectorAll('*')].find(
      node =>
        node.children.length === 0 && String(node.textContent).includes(name)
    )
    if (row !== undefined) row.scrollIntoView({ block: 'center' })
  }, place.name)
  await web.m.waitForAnimationToEnd()
  await shot(ctx, web, 'unclaimed-place-build')

  // The route as another person, another league and a key get it.
  const note = async (
    who: string,
    as: WebSession,
    method: string,
    path: string
  ): Promise<{ status: number; body: unknown }> => {
    const answer = await apiCall(as, method, path)
    log.push(
      `${who}:`,
      `$ ${method} /api/v1${path}`,
      `${answer.status} ${JSON.stringify(answer.body)}`
    )
    return answer
  }
  const again = await note(
    'The league’s admin, again',
    web,
    'PUT',
    placeUse(ids.league)
  )
  expect(again).deep.equals({
    status: 200,
    body: { venueId: venue.id, fieldId: field }
  })
  const setup = await setupOf(world, ids.league)
  expect(rowsOf(setup, field)).length(1)
  log.push(
    `$ GET /api/v1/leagues/${ids.league}/schedule-setup`,
    `fields, this one's rows: ${JSON.stringify(rowsOf(setup, field))}`
  )
  const stranger = await stageBrowser(ctx, manifest, 'games')
  expect(
    (
      await note(
        'Another league’s admin',
        stranger.web,
        'PUT',
        placeUse(ids.league)
      )
    ).status
  ).equals(403)
  const made = await api<{ secret: string }>(web, 'POST', '/me/api-keys', {
    name: 'Schedule key',
    permissions: ['schedule:write']
  })
  const keyed = await fetch(
    `${ctx.stack.origin}/api/v1${placeUse(ids.league)}`,
    { method: 'PUT', headers: { authorization: `Bearer ${made.secret}` } }
  )
  const keyedBody = await keyed.text()
  log.push(
    'A key of the league’s admin with schedule:write:',
    `$ PUT /api/v1${placeUse(ids.league)}`,
    `${keyed.status} ${keyedBody}`
  )
  // A key does what its person can: the same use, and nothing added twice.
  expect(keyed.status, keyedBody).equals(200)
  expect(JSON.parse(keyedBody)).deep.equals(again.body)
  expect((await setupOf(world, ids.league)).fields).deep.equals(setup.fields)
  expect(await registry(ctx, place)).deep.equals([
    { id: venue.id, fields: [field], claims: 0 }
  ])
  writeFileSync(
    ctx.artifact('unclaimed-place-routes.log'),
    log.join('\n') + '\n'
  )

  // Off, on a screen that loads afresh: the league's no more, still a venue.
  await openPlace()
  await turn(web, VENUE, false)
  await ctx.checkpoint('unclaimed-place-off', {
    readBack: async () => {
      expect(rowsOf(await setupOf(world, ids.league), field)).deep.equals([])
      expect(await registry(ctx, place)).deep.equals([
        { id: venue.id, fields: [field], claims: 0 }
      ])
    }
  })

  // Nobody's again, found by its name and town, used, and one Back: the Field
  // Manager searches for the same words again, and lists it as the venue.
  await giveBack(ctx, place)
  await openPlace()
  await turn(web, VENUE, true)
  const next = await at(readerOf(web), /^\/venues\/ven_[^/]+$/)
  const since = await web.network.mark()
  await web.web.evaluate(() => {
    history.back()
  })
  await at(readerOf(web), /\/scheduler\/fields$/)
  const searched = await web.network.waitForResponse(
    {
      url: '/api/v1/venues?',
      where: request => {
        const url = new URL(request.url)
        return (
          url.pathname === '/api/v1/venues' &&
          url.searchParams.get('query') === place.words
        )
      }
    },
    { since, timeout: 15000, need: 'body' }
  )
  const { items } = web.network.json(searched) as { items: VenueSummary[] }
  expect(items.map(({ id, placeId }) => [id, placeId])).deep.equals([
    [next.slice('/venues/'.length), place.id]
  ])
  await topHolds(web, place.name)
  await ctx.checkpoint('unclaimed-place-listed', {}, web.m)
  await shot(ctx, web, 'unclaimed-place-listed')
  await tapLabel(web, `Open ${place.name}`)
  expect(await at(readerOf(web), /^\/venues\//)).equals(next)
  await reads(web, VENUE, true)
}

/** Runs one state change: filmed, or under the motion check. */
type Step = (
  name: string,
  act: () => Promise<void>,
  /**
   * What the change must have drawn, from what was sampled, `between` being
   * the fewest samples of a fade partway (`eased`).
   */
  drew?: (samples: MotionSamples, between: number) => void
) => Promise<void>

/** Each sampled place of the elements named so, in order. */
function placesOf(samples: MotionSamples, label: string): Box[] {
  const tracks = Object.entries(samples.tracks)
    .filter(([, track]) => track.label === label)
    .map(([id]) => id)
  return samples.frames.flatMap(frame =>
    tracks.flatMap(id => {
      const box = frame.boxes?.[id]
      return box === undefined ? [] : [box]
    })
  )
}

/** These stood where they were in every frame. */
function stood(samples: MotionSamples, labels: string[]): void {
  for (const label of labels) {
    const tops = placesOf(samples, label).map(box => box[1])
    expect(tops.length, `${label} sampled`).greaterThan(0)
    expect(Math.max(...tops) - Math.min(...tops), `${label} moved`).lessThan(1)
  }
}

/** This came or went over several frames, not in one, which has none partway. */
function eased(samples: MotionSamples, label: string, between = 3): void {
  const faint = placesOf(samples, label).filter(
    box => box[4] > 0.02 && box[4] < 0.95
  )
  expect(faint.length, `${label} in between`).greaterThanOrEqual(between)
}

/**
 * This grew to its size over several frames, about one centre, as a dialog
 * with no anchor opens: the motion check reads each frame of that as a jump.
 */
function grew(samples: MotionSamples, label: string): void {
  const drawn = placesOf(samples, label).filter(box => box[4] > 0.02)
  const widths = drawn.map(box => box[2])
  const full = widths[widths.length - 1]
  expect(full, `${label} drawn`).greaterThan(0)
  expect(widths[0], `${label} starts small`).lessThan(full / 2)
  expect(
    widths.filter(width => width < full * 0.95).length,
    `${label} in between`
  ).greaterThanOrEqual(3)
  widths.slice(1).forEach((width, i) => {
    expect(width, `${label} only grows`).greaterThanOrEqual(widths[i] - 0.5)
    expect(width - widths[i], `${label} in one frame`).lessThan(full / 3)
  })
}

/** What each dialog the scenario opens holds, which grows with it. */
const DIALOGS: Record<string, Array<string | RegExp>> = {
  'venue-field-opened': [
    'Add field',
    'FIELD NAME',
    'Field name',
    /^The sizes it can be set up in/,
    'T-ball',
    '46/60 MP',
    '46/60',
    '50/70',
    '55/80',
    '60/90',
    'check-box',
    'Cancel'
  ],
  'venue-switch-time-opened': [
    'Size switch time',
    /^The minutes it takes/,
    'MINUTES',
    'Minutes',
    'Clear Minutes',
    'close',
    'Save',
    'Cancel'
  ]
}

/**
 * This went faint as a write held it, with no frame that took it more
 * than a third of an opacity: the motion check flags what appears or leaves,
 * not a step between two opacities both of which can be seen. A check that
 * films (`MOTION_FILM=1`), whose slow frames take such steps themselves, is
 * passed over.
 */
function dimmed(samples: MotionSamples, label: string, between: number): void {
  if (between < 3) return
  const tracks = Object.entries(samples.tracks)
    .filter(([, track]) => track.label === label)
    .map(([id]) => id)
  let lowest = 1
  for (const id of tracks) {
    let last: number | undefined
    for (const frame of samples.frames) {
      if (frame.gone?.includes(id) === true) last = undefined
      const box = frame.boxes?.[id]
      if (box === undefined) continue
      const now = box[4]
      if (last !== undefined && last > 0.02 && now > 0.02)
        expect(Math.abs(now - last), `${label} ${last} → ${now}`).lessThan(0.3)
      last = now
      if (now > 0.02) lowest = Math.min(lowest, now)
    }
  }
  expect(lowest, `${label} held`).lessThan(0.55)
}

/** This stood at its full strength in every frame, a write out or not. */
function lit(samples: MotionSamples, label: string): void {
  const strengths = placesOf(samples, label).map(box => box[4])
  expect(strengths.length, `${label} sampled`).greaterThan(0)
  expect(Math.min(...strengths), `${label} at its faintest`).equals(1)
}

/** One crossed to the other in one place, wherever that moved to. */
function together(samples: MotionSamples, old: string, next: string): void {
  const apart = samples.frames.flatMap(frame => {
    const [from, to] = [old, next].map(label =>
      placesOf({ ...samples, frames: [frame] }, label)
    )
    return from.flatMap(a => to.map(b => Math.abs(a[1] - b[1])))
  })
  expect(apart.length, `${old} over ${next}`).greaterThan(0)
  expect(Math.max(...apart), `${old} apart from ${next}`).lessThan(2)
}

function neverLoading(samples: MotionSamples): void {
  expect(Object.values(samples.tracks).map(track => track.label)).not.includes(
    LOADING
  )
}

/**
 * Runs a page's changes as films: each change named in `films` alone, and
 * each reel from its first change to its last.
 */
async function film(
  ctx: HarnessContext,
  web: WebSession,
  films: Record<string, string>,
  reels: Array<{ file: string; first: string; last: string }>,
  changes: (web: WebSession, step: Step) => Promise<void>
): Promise<void> {
  let reel: PageRecording | undefined
  try {
    await changes(web, async (name, act) => {
      const starts = reels.find(each => each.first === name)
      if (starts !== undefined)
        reel = await recordPage(web, ctx.artifact(starts.file))
      if (films[name] === undefined) await act()
      else await filmed(ctx, web, films[name], act)
      await web.m.waitForAnimationToEnd()
      if (reels.some(each => each.last === name)) {
        const ended = reel
        reel = undefined
        await ended?.stop()
      }
    })
  } catch (error) {
    await reel?.stopAfterFailure()
    throw error
  }
  await reel?.stop()
}

/** The size a page is checked at, and whether with Reduce Motion. */
interface Setting {
  size: { width: number; height: number }
  reduced: boolean
}

/**
 * Runs a page's changes, each under the motion check, at a phone's and a
 * desktop's size, with motion on and with Reduce Motion, signed in as
 * `account`; then no change may have drawn a flag, or nothing at all.
 */
async function checkEach(
  ctx: HarnessContext,
  checkpoint: string,
  account: string,
  {
    strips,
    ignore
  }: {
    /** The changes whose strips are kept as proof, on the phone. */
    strips: string[]
    /** What else a change's flags may name. */
    ignore: (name: string, reduced: boolean) => Array<string | RegExp>
  },
  changes: (web: WebSession, step: Step, setting: Setting) => Promise<void>
): Promise<void> {
  const reports: MotionReport[] = []
  // What a change did not draw as it should, all told at the end with the
  // flags.
  const undrawn: string[] = []
  for (const [size, where] of [
    [PHONE, 'phone'],
    [DESKTOP, 'desktop']
  ] as const)
    for (const reduced of [false, true]) {
      const web = await ctx.browser(size, {
        reducedMotion: reduced,
        // Without it `answering` takes none of the page's requests.
        observeNetwork: true
      })
      await web.m.openLink({ link: ctx.stack.origin + '/' })
      await ctx.signIn(account, web.m)
      const step: Step = async (name, act, drew) => {
        const strip = where === 'phone' && !reduced && strips.includes(name)
        const report = await overlayScrollbars(
          web,
          async () =>
            await checkMotion(
              pageFor(web, MOTION_FRAMES_GAP),
              `${name}-${where}${reduced ? '-reduced' : ''}`,
              act,
              {
                dir: ctx.artifact('motion'),
                reducedMotion: reduced,
                stripAlways: strip,
                ignore: [
                  // A sheet's modal is a transparent frame the size of the
                  // window, there at once while its sheet slides and its
                  // scrim fades.
                  '[dialog]',
                  // Every pill button has this name, so one that comes as
                  // another goes is taken for it, moved. The words in each
                  // are still checked.
                  'settings-pill-button',
                  // The editor's sections grow past this title in a frame,
                  // as its fade ends. The row under it is still checked.
                  'Venue settings',
                  // The room a dialog's refusal takes draws nothing itself.
                  // With Reduce Motion it stands at once; its words fade.
                  ...(reduced ? ['refusal-room'] : []),
                  ...ignore(name, reduced)
                ]
              }
            )
        )
        reports.push(report)
        const { samples } = JSON.parse(readFileSync(report.report, 'utf8')) as {
          samples: MotionSamples
        }
        if (drew === undefined || reduced) return
        try {
          // Slowed by its film, such a run samples a fade once or twice.
          drew(samples, report.filmed === true ? 1 : 3)
        } catch (error) {
          undrawn.push(`${report.label}: ${String(error)}`)
        }
      }
      await changes(web, step, { size, reduced })
    }
  await ctx.checkpoint(checkpoint, {
    readBack: async () => {
      expect(
        reports.flatMap(report =>
          report.flags.map(flag => `${report.label}: ${flag.detail}`)
        ),
        'motion flags'
      ).deep.equals([])
      expect(undrawn, 'motion missed').deep.equals([])
      expect(
        reports.filter(report => !report.changed).map(report => report.label),
        'changes never seen'
      ).deep.equals([])
    }
  })
}

/** The smallest phone, whose window the Add field dialog fills. */
const SMALL = { width: 320, height: 640 }
const LONG_REFUSAL =
  'A field of this name was at this venue before, and its past games still show it. Choose another name, such as the name with a number after it, and try again.'
const SHORT_REFUSAL = 'Choose another name.'

/** Where one part of the refused dialog stands in the window. */
interface Span {
  top: number
  bottom: number
}

/** The refused dialog: its scroll view, its words and its button. */
interface Refused {
  view: Span
  message: Span
  action: Span
  scrolled: number
}

/** A line of the dialog in one frame: how opaque, and how much of it is not cut. */
interface Line {
  top: number
  faint: number
  whole: number
}
interface DialogFrame {
  t: number
  title: Line | null
  sizes: Line | null
  cancel: Line | null
  words: Line | null
}
const DIALOG_FRAME = `() => {
  const dialog = document.querySelector('[role="dialog"]')
  if (dialog === null) return null
  const opacity = ${OPACITY}
  const line = is => {
    const node = [...dialog.querySelectorAll('*')].find(each =>
      is(each) && each.closest('[aria-hidden="true"]') === null)
    if (node === undefined) return null
    const { top, bottom, height } = node.getBoundingClientRect()
    let from = top, to = bottom
    for (let at = node.parentElement; at !== null; at = at.parentElement) {
      if (getComputedStyle(at).overflowY === 'visible') continue
      const box = at.getBoundingClientRect()
      from = Math.max(from, box.top)
      to = Math.min(to, box.bottom)
    }
    return { top, faint: opacity(node), whole: Math.max(0, to - from) / height }
  }
  const says = words => each => each.childElementCount === 0 && each.textContent.startsWith(words)
  return {
    t: performance.now(),
    title: line(each => each.getAttribute('role') === 'heading'),
    sizes: line(says('The sizes it can be set up in')),
    cancel: line(says('Cancel')),
    words: line(each => each.getAttribute('role') === 'alert')
  }
}`
const DIALOG_LINES = ['title', 'sizes', 'cancel'] as const

/** A line that went more than 8 px in one frame while it could be seen. */
function jumps(frames: DialogFrame[]): string[] {
  return DIALOG_LINES.flatMap(name =>
    frames.slice(1).flatMap((frame, i) => {
      const [was, now] = [frames[i][name], frame[name]]
      if (was === null || now === null) return []
      const by = Math.abs(now.top - was.top)
      return by > 8 && Math.min(was.faint, now.faint) > 0.35
        ? [`${name} went ${by} px at ${was.faint} → ${now.faint}`]
        : []
    })
  )
}

/** A line that moved, or was cut more than as the frames began. */
function cut(frames: DialogFrame[]): string[] {
  return DIALOG_LINES.flatMap(name => {
    const lines = frames.flatMap(frame => frame[name] ?? [])
    const [first] = lines
    return lines.flatMap(line =>
      Math.abs(line.top - first.top) > 1 || line.whole < first.whole - 0.02
        ? [`${name} at ${line.top}, ${line.whole} of it, from ${first.top}`]
        : []
    )
  })
}

/**
 * On the smallest phone a field refused at length scrolls its dialog to why
 * and to the button pressed, which its own words would push out of the
 * window, with motion on and with Reduce Motion, which scrolls it out of
 * sight. Where all of it fits, nothing scrolls. With Reduce Motion, trying
 * again moves and cuts nothing, and a shorter refusal leaves no gap.
 */
async function refusedInView(
  ctx: HarnessContext,
  account: string,
  claimed: (web: WebSession) => Promise<string>
): Promise<void> {
  const seen: Record<string, unknown> = {}
  for (const [size, where] of [
    [SMALL, 'narrow'],
    [PHONE, 'phone']
  ] as const)
    for (const reduced of [false, true]) {
      const mode = `${where}${reduced ? '-reduced' : ''}`
      const web = await ctx.browser(size, {
        reducedMotion: reduced,
        observeNetwork: true
      })
      await web.m.openLink({ link: ctx.stack.origin + '/' })
      await ctx.signIn(account, web.m)
      const venueId = await claimed(web)
      await web.m.openLink({ link: `${ctx.stack.origin}/venues/${venueId}` })
      await labelled(web, 'Add field')
      await tapLabel(web, 'Add field')
      await fillLabel(web, 'Field name', 'North diamond')
      await web.m.waitForAnimationToEnd()
      // At its end already, so the press does not scroll to its button.
      await web.web.evaluate(() => {
        const dialog = document.querySelector('[role="dialog"]')
        for (const node of dialog === null ? [] : dialog.querySelectorAll('*'))
          if (getComputedStyle(node).overflowY === 'auto')
            node.scrollTop = node.scrollHeight
      })
      /** Presses the button, whose write is refused `ms` later; every frame of it. */
      const refused = async (
        ms: number,
        message = LONG_REFUSAL
      ): Promise<DialogFrame[]> => {
        let done = (): void => undefined
        const answered = new Promise<void>(resolve => {
          done = resolve
        })
        let frames: DialogFrame[] = []
        await answering(
          web,
          (verb, path) => verb === 'POST' && path.endsWith('/fields'),
          async request => {
            await new Promise(resolve => setTimeout(resolve, ms))
            await request.respond({
              status: 409,
              contentType: 'application/json',
              body: JSON.stringify({ code: 'conflict', message })
            })
            done()
          },
          async () => {
            frames = await eachFrame(readerOf(web), DIALOG_FRAME, async () => {
              await tapText(web, 'Add field')
              await answered
              await web.web.waitFor(
                (words: string) =>
                  [...document.querySelectorAll('[role="alert"]')].some(
                    node => node.textContent === words
                  ),
                { timeout: 15000 },
                message
              )
              await web.m.waitForAnimationToEnd()
              await new Promise(resolve => setTimeout(resolve, 1000))
            })
          }
        )
        return frames
      }
      /** Where the words and the button stand in the dialog's window. */
      const placed = async (): Promise<Refused | null> =>
        await web.web.evaluate(() => {
          const dialog = document.querySelector('[role="dialog"]')
          const words =
            dialog === null ? null : dialog.querySelector('[role="alert"]')
          if (dialog === null || words === null) return null
          let scroller = words.parentElement
          while (
            scroller !== null &&
            getComputedStyle(scroller).overflowY !== 'auto'
          )
            scroller = scroller.parentElement
          const button = [...dialog.querySelectorAll('[role="button"]')]
            .filter(node => node.textContent === 'Add field')
            .pop()
          if (scroller === null || button === undefined) return null
          const [view, message, action] = [scroller, words, button].map(
            node => {
              const { top, bottom } = node.getBoundingClientRect()
              return { top, bottom }
            }
          )
          return { view, message, action, scrolled: scroller.scrollTop }
        })
      const first = await refused(0)
      const at = await placed()
      if (at === null) throw new Error('the refused dialog was not found')
      await shot(ctx, web, `venue-dialog-refused-${mode}`)
      const again = reduced ? await refused(600) : []
      // One line where there were several: it takes its own room, no more.
      if (reduced) await refused(600, SHORT_REFUSAL)
      const short = reduced ? await placed() : null
      seen[mode] = { ...at, first, again, short }
      writeFileSync(
        ctx.artifact('venue-dialog-refused.json'),
        JSON.stringify(seen)
      )
      // The smallest had to scroll, so this shows it did.
      if (size === SMALL) expect(at.scrolled, 'scrolled').greaterThan(0)
      else expect(at.scrolled, 'scrolled').equals(0)
      expect(at.message.top, 'the words').greaterThanOrEqual(at.view.top - 1)
      expect(at.action.bottom, 'the button').lessThanOrEqual(at.view.bottom + 1)
      if (!reduced) continue
      expect(jumps(first), `jumped, ${mode}`).deep.equals([])
      const words = first.flatMap(frame => frame.words?.faint ?? [])
      const dips = words.filter(
        (faint, i) => i > 0 && faint < words[i - 1] - 0.01
      )
      if (size === SMALL) expect(dips.length, 'scrolled unseen').greaterThan(0)
      else expect(dips, 'dipped with nothing to scroll').deep.equals([])
      expect(again.length, 'tried again').greaterThan(10)
      expect(cut(again), `cut, ${mode}`).deep.equals([])
      if (short === null) throw new Error('the short refusal was not found')
      expect(
        short.action.top - short.message.bottom,
        `under a short refusal, ${mode}`
      ).closeTo(at.action.top - at.message.bottom, 1)
    }
}

/**
 * Every change a use or a claim of a Google place makes on its page, each
 * filmed once on a phone, then under the motion check at a phone's and a
 * desktop's size, with motion on and with Reduce Motion: the use refused, the
 * use whose venue cannot load, the use, the claim after it and with none
 * before it, a field refused in its dialog, and an admin of two leagues'
 * choices.
 */
async function unclaimedPlaceMotion(ctx: HarnessContext): Promise<void> {
  const phone = await openPracticeWorld(ctx, {
    size: PHONE,
    observeNetwork: true
  })
  const { ids, names, manifest } = phone
  const other = stageWorld(manifest, 'games')
  const place = await ownPlace(ctx, manifest.nonce)
  const placePath = `/venues/place/${place.id}?leagueId=${encodeURIComponent(ids.league)}`
  /** Refuses the page's requests to `pattern` while `act` runs. */
  const refusing = async (
    web: WebSession,
    method: string,
    pattern: RegExp,
    act: () => Promise<void>
  ): Promise<void> => {
    let refused = 0
    await answering(
      web,
      (verb, path) => verb === method && pattern.test(path),
      async request => {
        refused++
        await request.respond({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ code: 'unavailable', message: REFUSED })
        })
      },
      act
    )
    expect(refused, `${method} ${pattern.source} refused`).greaterThan(0)
  }
  const alerted = async (web: WebSession): Promise<void> => {
    await web.web.waitFor(
      (words: string) =>
        [...document.querySelectorAll('[role="alert"]')].some(node =>
          String(node.textContent).includes(words)
        ),
      { timeout: 15000 },
      REFUSED
    )
  }

  /** The whole run of changes on one page, each through `step`. */
  const changes = async (web: WebSession, step: Step): Promise<void> => {
    const visit = async (path: string): Promise<void> => {
      await web.m.openLink({ link: ctx.stack.origin + path })
    }
    // The place, nobody's again, with its switch, its claim and what is
    // under them on show.
    const open = async (path = placePath): Promise<void> => {
      await giveBack(ctx, place)
      await visit(path)
      await reads(web, VENUE, false)
      await toTop(web, place.name)
    }
    const press = async (): Promise<void> => {
      await tapLabel(web, VENUE)
    }

    await open()
    await refusing(
      web,
      'PUT',
      /^\/api\/v1\/leagues\/[^/]+\/places\/[^/]+\/use$/,
      async () => {
        await step(
          'unclaimed-place-refused',
          async () => {
            await press()
            await alerted(web)
            await reads(web, VENUE, false)
          },
          samples => {
            stood(samples, [place.name, VENUE, 'Claim', 'Map'])
          }
        )
      }
    )
    expect(new URL(await web.web.url()).pathname).equals(
      `/venues/place/${place.id}`
    )
    expect(await registry(ctx, place)).deep.equals([])
    await gone(readerOf(web), REFUSED)

    await refusing(web, 'GET', /^\/api\/v1\/venues\/[^/]+$/, async () => {
      await step(
        'unclaimed-place-load-refused',
        async () => {
          await press()
          await alerted(web)
        },
        neverLoading
      )
    })
    // On still, and held, until the venue comes.
    expect(
      await web.web.evaluate(
        (css: string) => {
          const node = document.querySelector<HTMLInputElement>(css)
          return node === null ? null : [node.checked, node.disabled]
        },
        `input${labelCss(VENUE)}`
      )
    ).deep.equals([true, true])
    await step(
      'unclaimed-place-load-retried',
      async () => {
        await tapText(web, 'Retry')
        await labelled(web, 'Open Main field')
        await reads(web, VENUE, true)
        await gone(readerOf(web), REFUSED)
      },
      neverLoading
    )

    await open()
    await step(
      'unclaimed-place-use',
      async () => {
        await press()
        await labelled(web, 'Open Main field')
        await reads(web, VENUE, true)
      },
      (samples, between) => {
        neverLoading(samples)
        stood(samples, [place.name, VENUE, 'Claim'])
        eased(samples, 'Fields', between)
      }
    )
    const claim = async (name: string): Promise<void> => {
      const path = new URL(await web.web.url()).pathname
      await step(
        name,
        async () => {
          await tapText(web, 'Claim')
          await topHolds(web, 'Claim pending')
          await labelled(web, 'Add field')
        },
        (samples, between) => {
          neverLoading(samples)
          stood(samples, [place.name])
          eased(samples, 'Claim', between)
        }
      )
      const now = await at(readerOf(web), /^\/venues\/ven_[^/]+$/)
      if (path.startsWith('/venues/ven_')) expect(now).equals(path)
      await gone(readerOf(web), 'Claimed. The claim is approved')
    }
    await claim('unclaimed-place-claim')

    // A field refused, on the venue just claimed.
    await tapLabel(web, 'Add field')
    await fillLabel(web, 'Field name', 'North diamond')
    await web.m.waitForAnimationToEnd()
    await refusing(
      web,
      'POST',
      /^\/api\/v1\/venues\/[^/]+\/fields$/,
      async () => {
        await step('venue-dialog-refused', async () => {
          await tapText(web, 'Add field')
          await alerted(web)
        })
      }
    )
    expect(
      await web.web.evaluate(
        (words: string) =>
          [...document.querySelectorAll('[role="alert"]')].filter(node =>
            String(node.textContent).includes(words)
          ).length,
        REFUSED
      ),
      'said once'
    ).equals(1)
    await labelled(web, 'Field name')
    expect((await registry(ctx, place))[0]?.fields).length(1)
    await tapText(web, 'Cancel')
    await gone(readerOf(web), REFUSED)

    await open()
    await claim('unclaimed-place-claim-unused')

    // An admin of two leagues, from no league.
    const role = makeId('scopeRole')
    await sqlRows(
      ctx,
      `insert into scope_roles (id, user_id, scope_type, scope_id, role, granted_at)
       values ($1, $2, 'league', $3, 'admin', now())`,
      [role, manifest.accounts[phone.admin].userId, other.ids.league]
    )
    try {
      await open(`/venues/place/${place.id}`)
      const [first, next] = [names.league, other.names.league].sort((a, b) =>
        a.localeCompare(b)
      )
      const sheet = async (title: string, up: boolean): Promise<void> => {
        await web.web.waitFor(
          (words: string, there: boolean) =>
            [...document.querySelectorAll('[role="dialog"]')].some(node =>
              String(node.textContent).includes(words)
            ) === there,
          { timeout: 15000 },
          title,
          up
        )
      }
      await step('venue-league-opened', async () => {
        await tapLabel(web, `League, ${first}`)
        await sheet(next, true)
      })
      await step('venue-league-chosen', async () => {
        await tapText(web, next)
        await labelled(web, `League, ${next}`)
        await sheet(next, false)
      })
      await step('venue-claim-for-opened', async () => {
        await tapText(web, 'Claim')
        await sheet('Claim for', true)
      })
      await step('venue-claim-for-cancelled', async () => {
        await tapText(web, 'Cancel')
        await sheet('Claim for', false)
      })
      await step('venue-claim-for-reopened', async () => {
        await tapText(web, 'Claim')
        await sheet('Claim for', true)
      })
      await step('venue-claim-for-chosen', async () => {
        await tapText(web, names.league)
        await topHolds(web, 'Claim pending')
        await sheet('Claim for', false)
      })
    } finally {
      await sqlRows(ctx, 'delete from scope_roles where id = $1', [role])
    }
  }

  // Filmed first, on the phone, with motion on.
  await film(
    ctx,
    phone.web,
    {
      'unclaimed-place-refused': 'unclaimed-place-refused.mp4',
      'unclaimed-place-use': 'unclaimed-place-use.mp4',
      'unclaimed-place-claim': 'unclaimed-place-claim.mp4',
      'venue-dialog-refused': 'venue-dialog-refused.mp4'
    },
    [
      {
        file: 'unclaimed-place-load-refused.mp4',
        first: 'unclaimed-place-load-refused',
        last: 'unclaimed-place-load-retried'
      },
      {
        file: 'venue-league-sheets.mp4',
        first: 'venue-league-opened',
        last: 'venue-claim-for-chosen'
      }
    ],
    changes
  )

  // Another league's claim, approved while the place is open here: the use
  // answers for the venue as it stands now.
  await giveBack(ctx, place)
  await phone.visit(placePath)
  await reads(phone.web, VENUE, false)
  const filed = await api<VenueDetail>(phone.web, 'POST', '/venues', {
    placeId: place.id,
    leagueId: ids.league
  })
  await sqlRows(
    ctx,
    `update venue_claims set status = 'approved', decided_at = now()
     where venue_id = $1`,
    [filed.id]
  )
  await tapLabel(phone.web, VENUE)
  await pageHolds(phone.web, OWNED)
  await reads(phone.web, VENUE, false)
  const conflict = await apiCall(
    phone.web,
    'PUT',
    `/leagues/${encodeURIComponent(ids.league)}/places/${place.id}/use`
  )
  expect(conflict.status).equals(409)
  writeFileSync(
    ctx.artifact('unclaimed-place-conflict.log'),
    [
      'The admin of a league whose claim on the place was approved:',
      `$ PUT /api/v1/leagues/${ids.league}/places/${place.id}/use`,
      `${conflict.status} ${JSON.stringify(conflict.body)}`
    ].join('\n') + '\n'
  )

  await refusedInView(ctx, phone.admin, async web => {
    await giveBack(ctx, place)
    const venue = await api<VenueDetail>(web, 'POST', '/venues', {
      placeId: place.id,
      leagueId: ids.league
    })
    return must(venue.id ?? undefined, 'the claimed venue')
  })

  // Then under the check, in each of the four settings.
  await checkEach(
    ctx,
    'unclaimed-place-motion',
    phone.admin,
    {
      strips: ['unclaimed-place-use', 'unclaimed-place-claim'],
      ignore: (name, reduced) =>
        // With Reduce Motion, the frame that brings a claimed venue's
        // sections can outlast the 80 ms Map fades out in.
        reduced && /-claim(-unused|-for-chosen)?$/.test(name)
          ? ['Map', 'pin-map']
          : []
    },
    async (web, step, { size, reduced }) => {
      if (size === DESKTOP && !reduced) {
        await giveBack(ctx, place)
        await web.m.openLink({ link: ctx.stack.origin + placePath })
        await reads(web, VENUE, false)
        await shot(ctx, web, 'unclaimed-place-after-desktop')
      }
      await changes(web, step)
    }
  )
}

/** The field the scenario adds, and the name that sorts it past Main field. */
const ADDED = 'Field 2'
const RENAMED = 'North field'

/**
 * What the rows, dialogs and first load of a venue do on its page, each
 * filmed or checked as the place's changes above are: a field added, renamed
 * on its own screen and deleted, a size checked and unchecked, the size
 * switch time saved, the claim withdrawn, and a request declined by a site
 * administrator.
 */
async function venueMotion(ctx: HarnessContext): Promise<void> {
  const phone = await openPracticeWorld(ctx, {
    size: PHONE,
    observeNetwork: true
  })
  const { ids, manifest } = phone
  const place = await ownPlace(ctx, manifest.nonce)
  /**
   * Holds each request of a venue the page makes, by default each read, for
   * `ms` while `act` runs.
   */
  const holding = async (
    web: WebSession,
    ms: number,
    act: () => Promise<void>,
    method = 'GET'
  ): Promise<void> => {
    await answering(
      web,
      (verb, path) => verb === method && path.startsWith('/api/v1/venues/'),
      async request => {
        await new Promise(resolve => setTimeout(resolve, ms))
        await request.continue()
      },
      act
    )
  }
  /**
   * Has a sheet's DELETE answered once the word its button fades out has gone.
   * Answered in the last frame of that fade, the sheet slides one step with
   * the word and then without it, which the motion check takes for a jump.
   */
  const answeredLate = async (
    web: WebSession,
    act: () => Promise<void>
  ): Promise<void> => {
    await holding(web, 500, act, 'DELETE')
  }
  /** The place's venue, used by the league and claimed by it, still pending. */
  const claimed = async (web: WebSession): Promise<string> => {
    await giveBack(ctx, place)
    await api(
      web,
      'PUT',
      `/leagues/${encodeURIComponent(ids.league)}/places/${place.id}/use`
    )
    const venue = await api<VenueDetail>(web, 'POST', '/venues', {
      placeId: place.id,
      leagueId: ids.league
    })
    return must(venue.id ?? undefined, 'the claimed venue')
  }
  const sheet = async (
    web: WebSession,
    words: string,
    up: boolean
  ): Promise<void> => {
    await web.web.waitFor(
      (wanted: string, there: boolean) =>
        [...document.querySelectorAll('[role="dialog"]')].some(node =>
          String(node.textContent).includes(wanted)
        ) === there,
      { timeout: 15000 },
      words,
      up
    )
  }

  /** How opaque Delete Main field was drawn, partway, in each setting. */
  const fades: Record<string, number[]> = {}
  /** The admin's changes on one page, each through `step`. */
  const changes = async (
    web: WebSession,
    step: Step,
    setting?: Setting
  ): Promise<void> => {
    const venueId = await claimed(web)
    const path = `/venues/${venueId}?leagueId=${encodeURIComponent(ids.league)}`
    const fields = async (): Promise<string[]> =>
      (
        await api<VenueDetail>(
          web,
          'GET',
          `/venues/${encodeURIComponent(venueId)}`
        )
      ).fields.map(field => field.name)

    // Held long enough for the page to open and rest on its spinner.
    await holding(web, 8000, async () => {
      await web.m.openLink({ link: ctx.stack.origin + path })
      await labelled(web, LOADING)
      await step(
        'venue-first-load',
        async () => {
          await labelled(web, 'Open Main field')
          await labelled(web, LOADING, false)
        },
        samples => {
          eased(samples, LOADING)
          eased(samples, 'Open Main field')
        }
      )
    })

    await reads(web, VENUE, true)
    await toTop(web, place.name)
    await step(
      'venue-field-opened',
      async () => {
        await tapLabel(web, 'Add field')
        await labelled(web, 'Field name')
      },
      samples => {
        for (const label of ['FIELD NAME', 'Cancel']) grew(samples, label)
      }
    )
    await fillLabel(web, 'Field name', ADDED)
    await step(
      'venue-size-checked',
      async () => {
        await tapLabel(web, SIZE)
        await web.m.waitForAnimationToEnd()
        await tapLabel(web, SIZE)
      },
      (samples, between) => {
        eased(samples, '✓', between)
      }
    )
    await tapLabel(web, '46/60')
    await web.m.waitForAnimationToEnd()
    await step(
      'venue-field-added',
      async () => {
        // Answered once what it holds has gone all the way faint.
        await holding(
          web,
          500,
          async () => {
            await tapText(web, 'Add field')
            await labelled(web, `Open ${ADDED}`)
          },
          'POST'
        )
        await labelled(web, 'Delete Main field')
        await sheet(web, 'The sizes it can be set up in', false)
      },
      (samples, between) => {
        stood(samples, [place.name])
        for (const label of [ADDED, VENUE]) eased(samples, label, between)
        dimmed(samples, 'Add Photo', between)
        // The date editors' own can't be pressed meanwhile, and look as they did.
        lit(samples, 'Add date window')
      }
    )
    expect(await fields()).deep.equals([ADDED, 'Main field'])
    await gone(readerOf(web), `${ADDED} added.`)

    // Renamed on its own screen: Back shows the old name until the load.
    await tapLabel(web, `Open ${ADDED}`)
    await topHolds(web, TIMES)
    await fillLabel(web, 'Field name', RENAMED)
    await tapText(web, 'Save name')
    await pageHolds(web, 'Name saved.')
    await gone(readerOf(web), 'Name saved.')
    await holding(web, 8000, async () => {
      await web.web.evaluate(() => {
        history.back()
      })
      await at(readerOf(web), /^\/venues\/ven_[^/]+$/)
      await topHolds(web, place.name)
      await web.m.waitForAnimationToEnd()
      await toTop(web, place.name)
      await labelled(web, `Open ${ADDED}`)
      await step(
        'venue-field-renamed',
        async () => {
          await labelled(web, `Open ${RENAMED}`)
        },
        (samples, between) => {
          for (const label of [ADDED, RENAMED]) eased(samples, label, between)
          together(samples, ADDED, RENAMED)
          const tops = placesOf(samples, 'Main field').map(box => box[1])
          expect(tops[0] - tops[tops.length - 1], 'Main field up').greaterThan(
            20
          )
        }
      )
    })

    await step('venue-field-delete-asked', async () => {
      await tapLabel(web, `Delete ${RENAMED}`)
      await sheet(web, `Delete ${RENAMED}?`, true)
    })
    await toTop(web, place.name)
    await step(
      'venue-field-deleted',
      async () => {
        await answeredLate(web, async () => {
          await tapText(web, 'Delete')
          await labelled(web, `Open ${RENAMED}`, false)
        })
        await reads(web, VENUE, true)
        await sheet(web, `Delete ${RENAMED}?`, false)
      },
      (samples, between) => {
        stood(samples, [place.name])
        for (const label of [RENAMED, VENUE]) eased(samples, label, between)
        // The sheet's, held while its write is out.
        dimmed(samples, 'Cancel', between)
      }
    )
    expect(await fields()).deep.equals(['Main field'])

    // Main field's Delete fades in for 160 ms, too few frames of a page every
    // element of which is measured: added to once more, it is watched alone,
    // the write let through after the press and the load after the dialog, so
    // neither the driver nor the dialog's slide takes the page's frames.
    if (setting !== undefined) {
      await gone(readerOf(web), `${ADDED} added.`)
      await toTop(web, place.name)
      await tapLabel(web, 'Add field')
      await fillLabel(web, 'Field name', ADDED)
      await web.m.waitForAnimationToEnd()
      let letGo = (): void => undefined
      const pressed = new Promise<void>(resolve => {
        letGo = resolve
      })
      let drawn: number[] = []
      await answering(
        web,
        (_verb, path) => path.startsWith('/api/v1/venues/'),
        async request => {
          if (request.method() === 'GET')
            await new Promise(resolve => setTimeout(resolve, 1000))
          else await pressed
          await request.continue()
        },
        async () => {
          drawn = await eachFrame<number>(
            readerOf(web),
            `() => {
          const node = document.querySelector('[aria-label="Delete Main field"]')
          return node === null ? null : ${OPACITY}(node)
        }`,
            async () => {
              await tapText(web, 'Add field')
              letGo()
              await web.web.waitFor(
                () =>
                  document.querySelector('[aria-label="Delete Main field"]') !==
                  null,
                { timeout: 15000, pollMs: 250 }
              )
              await new Promise(resolve => setTimeout(resolve, 600))
            }
          )
        }
      )
      fades[
        `${setting.size === PHONE ? 'phone' : 'desktop'}${setting.reduced ? '-reduced' : ''}`
      ] = drawn.filter(faint => faint > 0.02 && faint < 0.95)
      const added = (
        await api<VenueDetail>(web, 'GET', `/venues/${venueId}`)
      ).fields.find(field => field.name === ADDED)
      await api(
        web,
        'DELETE',
        `/venues/${venueId}/fields/${must(added?.id, ADDED)}`
      )
      await web.m.openLink({ link: ctx.stack.origin + path })
      await reads(web, VENUE, true)
    }

    const minutes = (await api<VenueDetail>(web, 'GET', `/venues/${venueId}`))
      .sizeSwitchMinutes
    const line = (count: number): string =>
      `${count} minutes to change a field from one size to another`
    await toTop(web, 'Venue settings')
    await step(
      'venue-switch-time-opened',
      async () => {
        await tapLabel(web, 'Change size switch time')
        await sheet(web, 'The minutes it takes', true)
      },
      samples => {
        for (const label of ['MINUTES', 'Cancel']) grew(samples, label)
      }
    )
    await step('venue-switch-time-cancelled', async () => {
      await tapText(web, 'Cancel')
      await sheet(web, 'The minutes it takes', false)
    })
    await tapLabel(web, 'Change size switch time')
    await fillLabel(web, 'Minutes', String(minutes + 15))
    await web.m.waitForAnimationToEnd()
    await step(
      'venue-switch-time-saved',
      async () => {
        await tapText(web, 'Save')
        await sheet(web, 'The minutes it takes', false)
        await topHolds(web, line(minutes + 15))
      },
      samples => {
        eased(samples, line(minutes))
        eased(samples, line(minutes + 15))
      }
    )
    await gone(readerOf(web), 'Size switch time saved.')

    await step('venue-withdraw-asked', async () => {
      await tapLabel(web, `Withdraw ${phone.names.league}`)
      await sheet(web, `Withdraw ${phone.names.league}?`, true)
    })
    await toTop(web, place.name)
    await step(
      'venue-claim-withdrawn',
      async () => {
        await answeredLate(web, async () => {
          await tapText(web, 'Withdraw')
          await topHolds(web, 'Claim this venue for your league')
        })
        await sheet(web, `Withdraw ${phone.names.league}?`, false)
      },
      samples => {
        stood(samples, [place.name])
        eased(samples, 'Claim')
      }
    )
    await topHolds(web, 'Unclaimed')
  }

  // Two other leagues ask to co-own the venue; a site administrator declines
  // one.
  const others = (['base', 'games'] as const).map(stage =>
    stageWorld(manifest, stage)
  )
  const requested = async (): Promise<string> => {
    const venueId = await claimed(phone.web)
    await sqlRows(
      ctx,
      `update venue_claims set status = 'approved', decided_at = now()
       where venue_id = $1`,
      [venueId]
    )
    const role = makeId('scopeRole')
    for (const other of others) {
      await sqlRows(
        ctx,
        `insert into scope_roles (id, user_id, scope_type, scope_id, role, granted_at)
         values ($1, $2, 'league', $3, 'admin', now())`,
        [role, manifest.accounts[phone.admin].userId, other.ids.league]
      )
      try {
        await api(
          phone.web,
          'POST',
          `/venues/${encodeURIComponent(venueId)}/claims`,
          { leagueId: other.ids.league }
        )
      } finally {
        await sqlRows(ctx, 'delete from scope_roles where id = $1', [role])
      }
    }
    return venueId
  }
  const decline = async (web: WebSession, step: Step): Promise<void> => {
    const venueId = await requested()
    await web.m.openLink({ link: `${ctx.stack.origin}/venues/${venueId}` })
    const [first, next] = others.map(other => other.names.league)
    await labelled(web, `Decline ${first}`)
    await labelled(web, `Decline ${next}`)
    // Short of the page's end, which the row's going would scroll back up.
    await toTop(web, 'Venue settings')
    await step(
      'venue-request-declined',
      async () => {
        // Answered once what it holds has gone all the way faint.
        await holding(
          web,
          500,
          async () => {
            await tapLabel(web, `Decline ${first}`)
            await labelled(web, `Decline ${first}`, false)
          },
          'POST'
        )
      },
      (samples, between) => {
        eased(samples, `Decline ${first}`)
        dimmed(samples, `Decline ${next}`, between)
        lit(samples, 'Add blackout dates')
      }
    )
    await labelled(web, `Decline ${next}`)
  }

  await film(
    ctx,
    phone.web,
    { 'venue-switch-time-saved': 'venue-switch-time.mp4' },
    [
      {
        file: 'venue-field-rows.mp4',
        first: 'venue-field-opened',
        last: 'venue-field-deleted'
      }
    ],
    changes
  )
  // A header's count changes as it does on every screen.
  const counts = [/^\d+$/]
  await checkEach(
    ctx,
    'venue-motion',
    phone.admin,
    {
      strips: [
        'venue-field-added',
        'venue-field-deleted',
        'venue-field-renamed',
        'venue-size-checked'
      ],
      // With Reduce Motion a dialog fades in, and all of it is checked.
      ignore: (name, reduced) => [
        ...counts,
        ...(reduced ? [] : (DIALOGS[name] ?? []))
      ]
    },
    changes
  )
  writeFileSync(
    ctx.artifact('venue-field-fades.json'),
    JSON.stringify(fades, null, 2)
  )
  await ctx.checkpoint('venue-field-fades', {
    readBack: async () => {
      expect(Object.keys(fades)).length(4)
      for (const [where, partway] of Object.entries(fades))
        expect(
          partway.length,
          `Delete Main field in between, ${where}`
        ).greaterThanOrEqual(3)
    }
  })
  await checkEach(
    ctx,
    'venue-request-motion',
    'siteAdmin',
    { strips: [], ignore: () => counts },
    decline
  )
}

export default defineHarness({
  id: 'schedule/auto-scheduler/venue-use',
  title:
    'A league uses a venue it has not claimed through its fields, for games and practices, and stops using one field at a time',
  kind: 'e2e',
  covers: [
    'src/app/screens/VenueScreen.tsx',
    'src/app/components/useConfirmedAction.tsx',
    'src/app/components/EasedHolds.tsx',
    'src/app/components/CheckRow.tsx',
    'src/app/navigation/screenIdentity.ts',
    'src/app/screens/FieldScreen.tsx',
    'src/app/screens/EventInfoTab.tsx',
    'src/app/screens/PracticePreviewScreen.tsx',
    'src/app/screens/LeagueTimeWindowsList.tsx',
    'src/app/screens/LeagueFieldTimesScreen.tsx',
    'src/server/venues/fieldWarnings.ts',
    'src/server/venues/leagueFieldWindows.ts',
    'src/server/venues/leagueTimes.ts',
    'src/server/routes/schedulingSetup.ts',
    'src/server/scheduler/setup.ts',
    'src/server/scheduler/practiceSettings.ts',
    'src/server/venues/venues.ts'
  ],
  stack: 'isolated',
  fixtures: ['auto-scheduler-division'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 30,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'unclaimed-venue': unclaimedVenue,
    'field-switches': fieldSwitches,
    'owner-priority': ownerPriority,
    'league-time-windows': leagueTimeWindows,
    'unclaimed-place': unclaimedPlace,
    'unclaimed-place-motion': unclaimedPlaceMotion,
    'venue-motion': venueMotion
  }
})
