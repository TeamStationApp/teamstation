import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { makeId } from '../../../../src/common/ids'
import type { PracticePreview } from '../../../../src/common/practicePreviews'
import type { PracticeSettings } from '../../../../src/common/practiceSettings'
import type { SchedulePreview } from '../../../../src/common/schedulePreviews'
import type {
  ScheduleSettings,
  ScheduleSetup
} from '../../../../src/common/seasonScheduling'
import type { VenueDetail, VenueUse } from '../../../../src/common/venues'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { buildPracticeRun } from '../../../rigs/schedule/practiceRuns'
import {
  api,
  fillLabel,
  labelled,
  labelText,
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

export default defineHarness({
  id: 'schedule/auto-scheduler/venue-use',
  title:
    'A league uses a venue it has not claimed through its fields, for games and practices, and stops using one field at a time',
  kind: 'e2e',
  covers: [
    'src/app/screens/VenueScreen.tsx',
    'src/app/screens/FieldScreen.tsx',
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
    'field-switches': fieldSwitches
  }
})
