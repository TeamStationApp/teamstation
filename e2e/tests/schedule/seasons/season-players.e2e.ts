import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { apiAs, fill, pathMatches, visit } from '../divisions/divisionWeb'
import {
  bringIntoView,
  hasNamed,
  into,
  labelled,
  labelsOnTop,
  motion,
  motionClean,
  offered,
  open,
  PHONE,
  pressNamed,
  type Seasonless,
  seasonlessOf,
  type Session,
  session,
  settle,
  shot,
  shows,
  topText,
  WORLD as SEASON_WORLD
} from './seasonlessWeb'

/**
 * A season's players, on the `season-players` world, in a browser (E1 and E2
 * of the Seasons to Divisions 3 plan):
 *
 * - `list-add-remove`: from the Season screen its league's admin opens
 *   Players and finds each of its 59 people once, those with a merged account
 *   too; searches a surname; adds a player of last fall with the arrow keys,
 *   which clears the search, and saves; takes him back; takes back one who is
 *   on a team, after a warning, who stays in it with his switch locked on. On a team's Add Existing Player the list and the form cross-fade.
 *   On the `seasonless-league` world: the Season screen's Players row, and
 *   Add Existing Player.
 * - `hidden-from-others`: signed out, as a coach and as a parent the season
 *   has no Players row, its address says who may see it, and the API answers
 *   neither a name nor a count.
 *
 * `list-add-remove-motion` takes the same steps with every state change in
 * `checkMotion`, each report and its strip in the run directory's `motion`,
 * and adds and removes once more with Reduce Motion.
 */

const WORLD = 'season-players'
const PLAYERS = 'Players, On a team or added to the season'
const REFUSED = 'Only this league’s administrators can see a season’s players.'
const SEARCH = 'Search players'
/** Those with an account merged into another. */
const MERGED = { kenGriffey: 'Ken Griffey', randyJohnson: 'Randy Johnson' }

interface Listed {
  userId: string
  name: string
  teams: unknown[]
  added: boolean
}

/** Everybody the API lists in Spring 2027 for its admin, every page. */
async function listed(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<{ people: Listed[]; total: number }> {
  const people: Listed[] = []
  let total = -1
  let cursor: string | null = null
  do {
    const reply = await apiAs(
      ctx,
      world,
      'leagueAdmin',
      'GET',
      `/seasons/${world.ids.spring2027}/players${
        cursor == null ? '' : `?cursor=${encodeURIComponent(cursor)}`
      }`
    )
    expect(reply.status, JSON.stringify(reply.body)).equals(200)
    people.push(...reply.body.items)
    if (reply.body.total != null) total = reply.body.total
    cursor = reply.body.nextCursor
  } while (cursor != null)
  return { people, total }
}

/** A row's switch, by its label: `Remove <name>` while on, else `Add <name>`. */
const switchCss = (label: string): string =>
  `[data-scene-role="top"] input[role="switch"][aria-label="${label}"]`

/** The switches on show that may be turned off, in page order. */
async function removable({ web }: Session): Promise<string[]> {
  return await web.web.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLInputElement>(
        '[data-scene-role="top"] input[role="switch"]'
      )
    ]
      .filter(node => node.checked && !node.disabled)
      .map(node => String(node.getAttribute('aria-label')))
  )
}

/** Types in the search and waits until its answer is drawn. */
async function search(s: Session, value: string, text: string): Promise<void> {
  await fill(s.web, SEARCH, value)
  await labelled(s.web, text)
  await settle(s.web)
}

/** Saves, which leaves for the season. */
async function save(s: Session, season: string): Promise<void> {
  await s.web.m.tapOn({ text: '^Save$' })
  await pathMatches(s.web, new RegExp(`^${season}$`))
  await offered(s.web, PLAYERS)
  await settle(s.web)
}

/** Adds Lou Gehrig by the keyboard, and takes him back, each change watched. */
async function addAndRemove(
  s: Session,
  world: FixtureManifest,
  frames: boolean
): Promise<void> {
  const { ctx, web } = s
  const gehrig = world.ids.louGehrig
  const season = `/seasons/${world.ids.spring2027}`
  await motion(s, 'search one who is not in the season', async () => {
    await fill(web, SEARCH, 'Gehrig')
    await labelled(web, 'Add Lou Gehrig')
  })
  await settle(web)
  await motion(
    s,
    'add him: the search clears and the list is back',
    async () => {
      await web.m.pressKey({ key: 'down' })
      await web.m.pressKey({ key: 'enter' })
      await labelled(web, 'Remove Lou Gehrig')
      await shows(web, 'Aaron Judge')
    }
  )
  expect(
    await web.web.evaluate(
      () =>
        document.querySelector<HTMLInputElement>(
          '[data-scene-role="top"] [data-testid="search-field-input"]'
        )!.value
    )
  ).equals('')
  if (frames) await shot(s, 'season-player-added.png')
  // Nothing is written before Save.
  expect((await listed(ctx, world)).total).equals(59)
  await save(s, season)
  const { people, total } = await listed(ctx, world)
  expect(total).equals(60)
  expect(people.find(one => one.userId === gehrig)).deep.include({
    added: true,
    teams: []
  })
  await pressNamed(web, PLAYERS)
  await shows(web, '60 players')
  await search(s, 'Gehrig', 'Remove Lou Gehrig')
  await web.m.tapOn({ css: switchCss('Remove Lou Gehrig') })
  await labelled(web, 'Add Lou Gehrig')
  await save(s, season)
  await eventually(async () => {
    const after = await listed(ctx, world)
    expect(after.total).equals(59)
    expect(after.people.some(one => one.userId === gehrig)).equals(false)
  })
  await pressNamed(web, PLAYERS)
  await shows(web, '59 players')
  await settle(web)
}

/**
 * The `season-players` world in the shape the season helpers take. A role is
 * signed in from the world seeded last, and `seasonless-league` has a
 * `leagueAdmin` too: that world is seeded only once this one is done with.
 */
function inWorld(
  ctx: HarnessContext,
  world: FixtureManifest,
  motion = false
): Seasonless {
  const n = (name: string): string => `${name} ${world.nonce}`
  return { ctx, world, ids: world.ids, n, motion }
}

async function listAddRemove(
  ctx: HarnessContext,
  checked: boolean
): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const { ids } = world
  const w = inWorld(ctx, world, checked)
  const s = await session(w, 'leagueAdmin', PHONE)
  const { web } = s
  await open(s, `/seasons/${ids.spring2027}`, 'Spring 2027')
  await bringIntoView(web, PLAYERS)
  await motion(
    s,
    'open Players',
    async () => {
      await pressNamed(web, PLAYERS)
      await shows(web, 'Spring 2027 · 59 players')
    },
    // The Season screen's own, taken off the page once Players covers it.
    [
      /^(hero-kind-pill|settings-pill-badge|settings-pill-header-action)$/,
      /^(Season|Season settings|settings|chevron_right)$/,
      /^(Sort|Sort divisions|Add Division)$/
    ]
  )
  await pathMatches(web, new RegExp(`^/seasons/${ids.spring2027}/players$`))
  await settle(web)
  await shot(s, 'season-players.png')

  // Each person once, whichever account a team or the season holds them by.
  const { people, total } = await listed(ctx, world)
  expect(total).equals(59)
  expect(people).has.length(59)
  expect(new Set(people.map(one => one.userId)).size).equals(59)
  expect(new Set(people.map(one => one.name)).size).equals(59)
  for (const [key, name] of Object.entries(MERGED))
    expect(people.find(one => one.name === name)).deep.include({
      userId: ids[key],
      added: true
    })

  await motion(s, 'search a surname', async () => {
    await fill(web, SEARCH, 'Griffey')
    await shows(web, 'Aaron Judge', true)
  })
  await settle(web)
  const found = await topText(web)
  expect(
    await labelsOnTop(web, label => /^(Add|Remove) Ken Griffey$/.test(label)),
    'Ken Griffey, once'
  ).deep.equals(['Remove Ken Griffey'])
  expect(found).includes('hawks').and.includes('majors')
  expect(await removable(s)).deep.equals(['Remove Ken Griffey'])
  await motion(s, 'a search that finds nobody', async () => {
    await fill(web, SEARCH, 'Zzz')
    await shows(web, 'Nothing matches.')
  })
  await fill(web, SEARCH, '')
  await shows(web, 'Aaron Judge')
  await settle(web)

  await addAndRemove(s, world, true)

  // Added and on a team: taken back, after a warning, he stays, locked on.
  await search(s, 'Griffey', 'Remove Ken Griffey')
  await web.m.tapOn({ css: switchCss('Remove Ken Griffey') })
  await labelled(web, 'Add Ken Griffey')
  await motion(s, 'ask before taking back one on a team', async () => {
    await web.m.tapOn({ text: '^Save$' })
    await shows(
      web,
      'They stay in the season while they are on one of its teams.'
    )
  })
  await shot(s, 'season-player-remove-warning.png')
  await pressNamed(web, 'Remove')
  await offered(web, PLAYERS)
  await pressNamed(web, PLAYERS)
  await shows(web, '59 players')
  await search(s, 'Griffey', 'Remove Ken Griffey')
  expect(await removable(s)).deep.equals([])
  await listAndForm(s, world)
  motionClean(s)

  if (checked) {
    const still = await session(w, 'leagueAdmin', PHONE, { reduced: true })
    await open(
      still,
      `/seasons/${ids.spring2027}/players`,
      'Spring 2027 · 59 players'
    )
    await addAndRemove(still, world, false)
    await listAndForm(still, world)
    motionClean(still)
    return
  }
  await refusals(ctx, world)
  await seasonAndTeamSettings(await seasonlessOf(ctx))
}

/** What the API refuses its admin, and what it answers twice the same. */
async function refusals(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<void> {
  const { ids } = world
  const path = `/seasons/${ids.spring2027}/players`
  const log: string[] = []
  const ask = async (
    role: string,
    method: string,
    at: string,
    body?: unknown
  ): Promise<Awaited<ReturnType<typeof apiAs>>> => {
    const reply = await apiAs(ctx, world, role, method, at, body)
    const sent = body == null ? '' : ` ${JSON.stringify(body)}`
    const answer = (JSON.stringify(reply.body) ?? '').slice(0, 300)
    log.push(`$ ${role}: ${method} ${at}${sent}`, `${reply.status} ${answer}`)
    return reply
  }
  const admin = 'leagueAdmin'
  expect((await ask(admin, 'GET', `${path}?limit=2`)).status).equals(200)
  const louGehrig = { userId: ids.louGehrig }
  expect((await ask(admin, 'POST', path, louGehrig)).status).equals(201)
  // Already there: the same person, and still one row.
  expect((await ask(admin, 'POST', path, louGehrig)).status).within(200, 201)
  expect((await listed(ctx, world)).total).equals(60)
  const gone = await ask(admin, 'DELETE', `${path}/${ids.louGehrig}`)
  expect(gone.status).within(200, 204)
  expect((await listed(ctx, world)).total).equals(59)
  // Not an account's id at all.
  const nobody = await ask(admin, 'POST', path, { userId: 'usr_nobody' })
  expect(nobody.status).within(400, 404)
  for (const role of ['coach', 'parent'])
    expect((await ask(role, 'GET', path)).status).equals(403)
  writeFileSync(ctx.artifact('season-players-api.log'), log.join('\n') + '\n')
}

/** Add Existing Player on a team: its list gives way to its form, and back. */
async function listAndForm(s: Session, world: FixtureManifest): Promise<void> {
  const { web } = s
  await open(
    s,
    `/groups/team/${world.ids.hawks}/settings/add-player`,
    'Add player'
  )
  // The first card: one below the fold would scroll the list as it is pressed.
  let first = ''
  await eventually(async () => {
    const labels = await labelsOnTop(web, label => label.startsWith('Choose '))
    expect(labels).not.has.length(0)
    first = labels[0]
  })
  await settle(web)
  await motion(s, 'choose a player: the list fades to the form', async () => {
    await pressNamed(web, first)
    await offered(web, 'Add to Roster')
  })
  await motion(s, 'Cancel: the form fades to the list', async () => {
    await pressNamed(web, 'Cancel')
    await labelled(web, 'Add to Roster', true)
  })
}

/** The base's before pictures' frames. */
async function seasonAndTeamSettings(w: Seasonless): Promise<void> {
  const s = await session(w, 'leagueAdmin', PHONE)
  const { web } = s
  await open(s, `/seasons/${w.ids.spring2027}`, 'Parent League')
  await offered(web, PLAYERS)
  await shot(s, 'season-screen-after.png')
  await open(
    s,
    `/groups/team/${w.ids.tigers}/settings/add-player`,
    'Add player'
  )
  await shot(s, 'team-add-player-after.png')
}

async function hiddenFromOthers(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const w = inWorld(ctx, world)
  const season = `/seasons/${world.ids.spring2027}`
  /** The season has no Players row, and its address no name nor count. */
  const hidden = async (s: Session): Promise<void> => {
    await open(s, season, 'Parent League')
    expect(await hasNamed(s.web, PLAYERS)).equals(false)
    expect(await topText(s.web)).not.includes('59 player')
    await visit(ctx, s.web, `${season}/players`)
    await shows(s.web, REFUSED)
    await settle(s.web)
    const text = await topText(s.web)
    expect(text).not.includes('59 player')
    expect(text).not.includes('hank aaron')
    expect(text).not.includes('mookie')
    expect(await hasNamed(s.web, 'Save')).equals(false)
  }
  for (const role of ['coach', 'parent']) {
    const s = await session(w, role, PHONE)
    await hidden(s)
    if (role === 'coach') await shot(s, 'season-players-refused.png')
    for (const [method, path, body] of [
      ['GET', `${season}/players`, undefined],
      ['GET', `/users?forSeason=${world.ids.spring2027}`, undefined],
      ['POST', `${season}/players`, { userId: world.ids.louGehrig }],
      ['DELETE', `${season}/players/${world.ids.hankAaron}`, undefined]
    ] as const) {
      const reply = await apiAs(ctx, world, role, method, path, body)
      expect(reply.status, `${role} ${method} ${path}`).equals(403)
      expect(JSON.stringify(reply.body)).not.match(/Aaron|Gehrig|"total"/)
    }
  }
  // Signed out.
  const web = await ctx.browser(PHONE)
  await web.m.openLink({ link: ctx.stack.origin + season })
  const out: Session = {
    ctx,
    web,
    checked: false,
    reduced: false,
    reports: []
  }
  await shows(web, 'Parent League')
  await settle(web)
  expect(await hasNamed(web, PLAYERS)).equals(false)
  const reply = await fetch(`${ctx.stack.origin}/api/v1${season}/players`)
  expect(reply.status).within(401, 403)
  expect(await reply.text()).not.match(/Aaron|"total"/)
  await into(web, 'Spring 2027')
  await shot(out, 'season-signed-out.png')
  // Nothing they sent changed it.
  expect((await listed(ctx, world)).total).equals(59)
}

export default defineHarness({
  id: 'schedule/seasons/season-players',
  title:
    'A season’s players: its league’s admin lists everybody once, searches, adds a player from the league and takes them back; nobody else sees a name or a count, on the web',
  kind: 'e2e',
  covers: [
    'src/app/screens/SeasonPlayersScreen.tsx',
    'src/app/assessments/PoolSearch.tsx',
    'src/app/screens/PersonSearchScene.tsx',
    'src/app/screens/AddPlayerScene.tsx',
    'src/app/screens/SeasonScreen.tsx',
    'src/app/components/CandidateCard.tsx',
    'src/app/components/InPlaceFade.tsx',
    'src/server/routes/seasons.ts',
    'src/server/seasons/players.ts',
    'src/server/users/seasonCandidates.ts',
    'src/server/users/namePages.ts',
    'src/migrate/migrations/158seasonPlayers.ts',
    'src/server/dev/fixtures/seasonPlayers.ts'
  ],
  stack: 'isolated',
  fixtures: [WORLD, SEASON_WORLD],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  faults: ['api-500', 'wrong-data', 'hidden-element', 'blank-screen'],
  manual: false,
  scenarios: {
    'list-add-remove': async ctx => {
      await listAddRemove(ctx, false)
    },
    'list-add-remove-motion': async ctx => {
      await listAddRemove(ctx, true)
    },
    'hidden-from-others': hiddenFromOthers
  }
})
