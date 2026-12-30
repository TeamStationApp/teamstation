import { randomUUID } from 'node:crypto'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import type { MotionSamples } from '../../../core/motion'
import { eventually } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { expression, waitForExpression } from '../../../core/webReads'
import { appFetchThroughWindow } from '../../../rigs/appFetch'
import {
  addedIs,
  addOf,
  poolRows,
  remove,
  removeOf,
  saveIs,
  search,
  unlisted
} from '../../../rigs/league/assessmentPeople'
import {
  type Allowance,
  beforeItsEntrance,
  headerTitle,
  judged,
  labelFadesBack,
  pageCut,
  type Painted,
  recycledRow,
  resultsSwap,
  rowsCloseUp,
  sampled,
  scaledAway,
  tickerRestarts,
  underPlayers
} from '../../../rigs/league/playersMotion'
import { scriptLiteral } from '../../../rigs/pageScript'
import { apiAs, pathMatches, visit } from '../divisions/divisionWeb'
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
 * A season's players, on the `season-players` world, in a browser:
 *
 * - `list-add-remove`: from the Season screen its league's admin opens
 *   Players, the Add Players screen of assessments and drafts, and finds each
 *   of its 59 people once, those with a merged account too, whoever is there
 *   by a team alone locked on; searches the season and the rest of the
 *   league; adds a player of last fall by keyboard and leaves with Cancel,
 *   which writes nothing; is asked before the header's arrow or the
 *   browser's Back loses what is unsaved; adds two and takes back two in one Save, which asks
 *   about the one who is on a team; and keeps everything staged through a
 *   Save that fails. On a team's Add Existing Player the list and the form
 *   cross-fade. On the `seasonless-league` world: the Season screen's Players
 *   row, and Add Existing Player.
 * - `create-player`: a name nobody has is made from the search, with a birth
 *   date, and an assessment and a draft of the season find them; a name the
 *   league has shows its players first; and a create whose answer was lost
 *   makes one player when it is pressed again. Recorded.
 * - `hidden-from-others`: signed out, as a coach and as a parent the season
 *   has no Players row, its address says who may see it, and the API answers
 *   neither a name nor a count.
 *
 * `list-add-remove-motion` takes the same steps with every state change in
 * `checkMotion`, each report and its strip in the run directory's `motion`,
 * and adds and removes once more with Reduce Motion. A flag stands unless it
 * is one of the exact cases of `e2e/rigs/league/playersMotion.ts`, which the
 * run lists in `season-players-motion-accepted.log`.
 */

const WORLD = 'season-players'
const PLAYERS = 'Players, On a team or added to the season'
const REFUSED = 'Only this league’s administrators can see a season’s players.'
const SEARCH = 'Search players'
const STAYS = 'They stay in the season while they are on one of its teams.'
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

/** What the page has written to the season's players, and what to do to it. */
interface Writes {
  /** Each PATCH and POST sent, its method and body. */
  sent: Array<{ method: string; body: any }>
  /** Answers the next one 429 without sending it. */
  refuse: boolean
  /** Sends the next one, and loses its answer. */
  lose: boolean
}

/** Watches the open page's writes to a season's players, through its fetch. */
async function watchWrites(web: WebSession): Promise<void> {
  await appFetchThroughWindow({
    evaluate: async script => await expression(web, script)
  })
  await web.m.evalBrowserScript({
    script: `(function () {
      if (window.__seasonWrites) return
      var state = window.__seasonWrites = { sent: [], refuse: false, lose: false }
      var send = window.fetch.bind(window)
      window.fetch = function (input, init) {
        var url = new URL(String(input && input.url ? input.url : input), location.href)
        var method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase()
        if (method === 'GET' || !/\\/seasons\\/[^/]+\\/players$/.test(url.pathname))
          return send(input, init)
        state.sent.push({ method: method, body: JSON.parse(String(init.body)) })
        if (state.refuse) {
          state.refuse = false
          return Promise.resolve(new Response(
            JSON.stringify({ code: 'rateLimited', message: 'Too many requests. Try again soon.' }),
            { status: 429, headers: { 'content-type': 'application/json' } }
          ))
        }
        var answer = send(input, init)
        if (!state.lose) return answer
        state.lose = false
        return answer.then(function () { throw new TypeError('Failed to fetch') })
      }
    })()`
  })
}

async function writesOf(web: WebSession): Promise<Writes['sent']> {
  return await expression(web, 'window.__seasonWrites.sent')
}

async function nextWrite(
  web: WebSession,
  what: 'refuse' | 'lose'
): Promise<void> {
  await web.m.evalBrowserScript({
    script: `window.__seasonWrites.${what} = true`
  })
}

/** The names the list draws, top to bottom. */
async function drawn(web: WebSession): Promise<string[]> {
  return (await poolRows(web)).map(row => row.label.split(', ')[0])
}

/** Types in the search field and waits until `name` is listed, on or off. */
async function searchFor(
  s: Session,
  value: string,
  name: string,
  on: boolean
): Promise<void> {
  await search(s.web, SEARCH, value)
  await addedIs(s.web, name, on)
}

/** Opens Players from the Season screen beneath it. */
async function openPlayers(s: Session, players: number): Promise<void> {
  await bringIntoView(s.web, PLAYERS)
  await pressNamed(s.web, PLAYERS)
  await shows(s.web, `Spring 2027 · ${players} players`)
  await addedIs(s.web, 'Aaron Judge', true)
  await watchWrites(s.web)
}

/**
 * `motion`, taking off its report the flags `allowances` name: each is judged
 * by the change's own samples, logged in the run, and the others stand. A
 * name's long line starts its next pass in any of them.
 */
async function motionBut(
  s: Session,
  label: string,
  act: () => Promise<unknown>,
  allowances: () => Allowance[] = () => [],
  ignore: Parameters<typeof motion>[3] = []
): Promise<void> {
  const before = s.reports.length
  await motion(s, label, act, ignore)
  const report = s.reports[before]
  if (report === undefined) return
  const { samples } = JSON.parse(readFileSync(report.report, 'utf8')) as {
    samples: MotionSamples
  }
  const { stands, allowed } = judged(sampled(samples, report.flags), [
    tickerRestarts,
    ...allowances()
  ])
  s.reports[before] = { ...report, flags: stands }
  appendFileSync(
    s.ctx.artifact('season-players-motion-accepted.log'),
    `${report.label}: ${allowed.length} accepted, ${stands.length} stand\n` +
      allowed.map(flag => `  ${flag.kind}: ${flag.detail}\n`).join('')
  )
}

/**
 * Runs `act`, reading the shown text `words` once each frame is painted: its
 * width, and its opacity with what holds it. A message sent from a frame's
 * callback arrives after that frame's paint.
 */
async function paintedThrough(
  web: WebSession,
  words: string,
  act: () => Promise<unknown>
): Promise<Painted[]> {
  await web.m.evalBrowserScript({
    script: `(function () {
      var words = ${JSON.stringify(words)}
      var watch = window.__painted = { on: true, seen: [] }
      var channel = new MessageChannel()
      channel.port1.onmessage = function () {
        var found = null
        var nodes = document.querySelectorAll('div, span, h1, h2, h3')
        for (var i = 0; i < nodes.length && found === null; i++)
          if (nodes[i].childElementCount === 0 && nodes[i].textContent === words) found = nodes[i]
        if (found === null) return
        var opacity = 1
        for (var n = found; n !== null; n = n.parentElement)
          opacity *= Number(getComputedStyle(n).opacity)
        watch.seen.push([found.getBoundingClientRect().width, opacity])
      }
      var frame = function () {
        if (!watch.on) return
        channel.port2.postMessage(0)
        requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    })()`
  })
  await act()
  await settle(web)
  return await expression(
    web,
    '(function () { window.__painted.on = false; return window.__painted.seen })()'
  )
}

/** Adds and takes back, each change watched, and leaves nothing changed. */
async function stageAndCancel(
  s: Session,
  world: FixtureManifest
): Promise<void> {
  const { ctx, web } = s
  await motionBut(
    s,
    'search a surname',
    async () => {
      await search(web, SEARCH, 'Gehrig')
      await addedIs(web, 'Lou Gehrig', false)
    },
    () => [resultsSwap(s.reduced)]
  )
  await motionBut(
    s,
    'pick by keyboard: the search clears',
    async () => {
      await web.m.pressKey({ key: 'down' })
      await web.m.pressKey({ key: 'enter' })
      await addedIs(web, 'Lou Gehrig', true)
    },
    () => [resultsSwap(s.reduced)]
  )
  expect((await drawn(web))[0], 'the one added, first').equals('Lou Gehrig')
  expect(
    await expression(
      web,
      `document.activeElement !== null && document.activeElement.getAttribute('aria-label') === '${SEARCH}' && document.activeElement.value === ''`
    ),
    'the cursor stays in the empty search'
  ).equals(true)
  await saveIs(web, true)
  await motionBut(
    s,
    'switch him off: his row fades, the others move up',
    async () => {
      await remove(web, 'Lou Gehrig')
    },
    () => (s.reduced ? [recycledRow, rowsCloseUp] : [recycledRow])
  )
  await unlisted(web, 'Lou Gehrig')
  await saveIs(web, false)
  await motionBut(s, 'a search that finds nobody', async () => {
    await search(web, SEARCH, 'Zzz')
    await shows(web, 'Nothing matches.')
  })
  await motionBut(s, 'clear the search', async () => {
    await search(web, SEARCH, '')
    await addedIs(web, 'Aaron Judge', true)
  })
  await searchFor(s, 'Gehrig', 'Lou Gehrig', false)
  await web.m.tapOn({ css: addOf('Lou Gehrig'), timeout: 15000 })
  await addedIs(web, 'Lou Gehrig', true)
  await motionBut(
    s,
    'Cancel leaves',
    async () => {
      await pressNamed(web, 'Cancel')
      await pathMatches(web, new RegExp(`^/seasons/${world.ids.spring2027}$`))
    },
    () => (s.reduced ? [pageCut] : [underPlayers, headerTitle('Spring 2027')])
  )
  const { people, total } = await listed(ctx, world)
  expect(total, 'nothing was written').equals(59)
  expect(people.some(one => one.name === 'Lou Gehrig')).equals(false)
}

/** Back with something unsaved asks: Keep editing keeps it, Leave drops it. */
async function askedBeforeLeaving(
  s: Session,
  world: FixtureManifest
): Promise<void> {
  const { ctx, web } = s
  const question = 'Leave without saving?'
  const players = new RegExp(`^/seasons/${world.ids.spring2027}/players$`)
  await searchFor(s, 'Gehrig', 'Lou Gehrig', false)
  await web.m.tapOn({ css: addOf('Lou Gehrig'), timeout: 15000 })
  await addedIs(web, 'Lou Gehrig', true)
  let painted: Painted[] = []
  await motionBut(
    s,
    'Back asks before it leaves',
    async () => {
      painted = await paintedThrough(web, question, async () => {
        await pressNamed(web, 'Back')
        await shows(web, question)
      })
    },
    () => [beforeItsEntrance(painted)]
  )
  await shot(s, 'season-players-leave.png')
  await motionBut(
    s,
    'Keep editing: the question leaves',
    async () => {
      await pressNamed(web, 'Keep editing')
      await shows(web, question, true)
    },
    () => [scaledAway]
  )
  await pathMatches(web, players)
  await addedIs(web, 'Lou Gehrig', true)
  await web.m.evalBrowserScript({ script: 'history.back()' })
  await shows(web, question)
  await pathMatches(web, players)
  await settle(web)
  await pressNamed(web, 'Leave')
  await pathMatches(web, new RegExp(`^/seasons/${world.ids.spring2027}$`))
  await shows(web, question, true)
  await settle(web)
  expect((await listed(ctx, world)).total, 'nothing was written').equals(59)
}

/** Two added and two taken back in one Save, refused once and sent again. */
async function saveMany(s: Session, world: FixtureManifest): Promise<void> {
  const { ctx, web } = s
  const { ids } = world
  for (const [value, name] of [
    ['Gehrig', 'Lou Gehrig'],
    ['DiMaggio', 'Joe DiMaggio']
  ]) {
    await searchFor(s, value, name, false)
    await web.m.tapOn({ css: addOf(name), timeout: 15000 })
    await addedIs(web, name, true)
  }
  for (const [value, name] of [
    ['Aaron', 'Hank Aaron'],
    ['Griffey', 'Ken Griffey']
  ]) {
    await searchFor(s, value, name, true)
    await remove(web, name)
    await addedIs(web, name, false)
  }
  await search(web, SEARCH, '')
  await addedIs(web, 'Joe DiMaggio', true)
  expect((await drawn(web)).slice(0, 2)).deep.equals([
    'Joe DiMaggio',
    'Lou Gehrig'
  ])
  await nextWrite(web, 'refuse')
  const question = 'Remove Ken Griffey from this season?'
  let painted: Painted[] = []
  await motionBut(
    s,
    'Save asks about one who is on a team',
    async () => {
      painted = await paintedThrough(web, question, async () => {
        await pressNamed(web, 'Save')
        await shows(web, question)
      })
    },
    () => [labelFadesBack('Save'), beforeItsEntrance(painted)]
  )
  await shows(web, STAYS)
  await pressNamed(web, 'Remove')
  await shows(web, 'Too many requests. Try again soon.')
  await motionBut(
    s,
    'the question leaves',
    async () => {
      await pressNamed(web, 'Cancel')
      await shows(web, STAYS, true)
    },
    () => [scaledAway]
  )
  // Nothing was written, and everything is still staged.
  expect((await listed(ctx, world)).total).equals(59)
  await addedIs(web, 'Lou Gehrig', true)
  await unlisted(web, 'Hank Aaron')
  await saveIs(web, true)
  await pressNamed(web, 'Save')
  await shows(web, STAYS)
  await pressNamed(web, 'Remove')
  await pathMatches(web, new RegExp(`^/seasons/${ids.spring2027}$`))
  const sent = await writesOf(web)
  expect(
    sent.map(one => one.method),
    'one request a Save'
  ).deep.equals(['PATCH', 'PATCH'])
  expect(sent[1]).deep.equals(sent[0])
  expect(sent[0].body.add).has.members([ids.louGehrig, ids.joeDiMaggio])
  expect(sent[0].body.remove).has.members([ids.hankAaron, ids.kenGriffey])
  const { people, total } = await listed(ctx, world)
  expect(total).equals(60)
  const added = (id: string): boolean | undefined =>
    people.find(one => one.userId === id)?.added
  expect(added(ids.louGehrig)).equals(true)
  expect(added(ids.joeDiMaggio)).equals(true)
  expect(added(ids.hankAaron), 'out of the season').equals(undefined)
  expect(added(ids.kenGriffey), 'in it by his team alone').equals(false)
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
  await motionBut(
    s,
    'open Players',
    async () => {
      await pressNamed(web, PLAYERS)
      await shows(web, 'Spring 2027 · 59 players')
      await addedIs(web, 'Aaron Judge', true)
    },
    () => [headerTitle('Spring 2027')],
    // The Season screen's own, taken off the page once Players covers it.
    [
      /^(hero-kind-pill|settings-pill-badge|settings-pill-header-action)$/,
      /^(Season|Season settings|settings|chevron_right)$/,
      /^(Sort|Sort divisions|Add Division)$/
    ]
  )
  await pathMatches(web, new RegExp(`^/seasons/${ids.spring2027}/players$`))
  await settle(web)
  await watchWrites(web)
  await shot(s, 'season-players-after.png')
  await saveIs(web, false)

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

  await searchFor(s, 'Griffey', 'Ken Griffey', true)
  expect(await drawn(web), 'Ken Griffey, once').deep.equals(['Ken Griffey'])
  const found = await topText(web)
  expect(found).includes('hawks').and.includes('majors')
  const locked = async (name: string): Promise<boolean> =>
    await expression(
      web,
      `document.querySelector(${JSON.stringify(removeOf(name))}).disabled`
    )
  expect(await locked('Ken Griffey')).equals(false)
  await searchFor(s, 'Judge', 'Aaron Judge', true)
  expect(await locked('Aaron Judge'), 'there by a team alone').equals(true)
  await search(web, SEARCH, '')
  await addedIs(web, 'Bobby Witt', true)

  await stageAndCancel(s, world)
  await openPlayers(s, 59)
  await askedBeforeLeaving(s, world)
  await openPlayers(s, 59)
  await saveMany(s, world)
  await listAndForm(s, world)
  motionClean(s)

  if (checked) {
    const still = await session(w, 'leagueAdmin', PHONE, { reduced: true })
    // `saveMany` left 60. Lou Gehrig goes, to be added again, and Joe DiMaggio
    // stays: 59 once more. (Hank Aaron, on no team, left the league with the
    // season, so he can't be put back.)
    const back = await apiAs(
      ctx,
      world,
      'leagueAdmin',
      'DELETE',
      `/seasons/${ids.spring2027}/players/${ids.louGehrig}`
    )
    expect(back.status, JSON.stringify(back.body)).equals(204)
    expect((await listed(ctx, world)).total).equals(59)
    await open(still, `/seasons/${ids.spring2027}`, 'Spring 2027')
    await openPlayers(still, 59)
    await stageAndCancel(still, world)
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
  // As `saveMany` left it: 60, with neither of the two below.
  const louGehrig = { userId: ids.louGehrig }
  await ask(admin, 'DELETE', `${path}/${ids.louGehrig}`)
  await ask(admin, 'DELETE', `${path}/${ids.joeDiMaggio}`)
  expect((await listed(ctx, world)).total).equals(58)
  expect((await ask(admin, 'POST', path, louGehrig)).status).equals(201)
  // Already there: the same person, and still one row.
  expect((await ask(admin, 'POST', path, louGehrig)).status).within(200, 201)
  expect((await listed(ctx, world)).total).equals(59)
  const gone = await ask(admin, 'DELETE', `${path}/${ids.louGehrig}`)
  expect(gone.status).within(200, 204)
  expect((await listed(ctx, world)).total).equals(58)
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
  await motionBut(
    s,
    'choose a player: the list fades to the form',
    async () => {
      await pressNamed(web, first)
      await offered(web, 'Add to Roster')
    }
  )
  await motionBut(s, 'Cancel: the form fades to the list', async () => {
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

/** The value the create dialog's field labelled `label` holds. */
async function fieldReads(
  web: WebSession,
  label: string,
  value: string
): Promise<void> {
  await waitForExpression(
    web,
    `Array.from(document.querySelectorAll('input[aria-label="${label}"]')).some(function (n) {
      return n.getClientRects().length > 0 && n.value === ${scriptLiteral(value)}
    })`,
    { timeout: 15000 }
  )
}

/** Presses + with `name` in the search, and finds it in the form. */
async function openCreate(s: Session, name: string): Promise<void> {
  const [first, last] = name.split(' ')
  await search(s.web, SEARCH, name)
  await settle(s.web)
  await pressNamed(s.web, 'Create player')
  await fieldReads(s.web, 'First name', first)
  await fieldReads(s.web, 'Last name', last)
  await settle(s.web)
}

/** The season's people of this name, as the API lists them. */
async function named(
  ctx: HarnessContext,
  world: FixtureManifest,
  name: string
): Promise<Listed[]> {
  return (await listed(ctx, world)).people.filter(one => one.name === name)
}

async function createPlayer(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const { ids } = world
  const s = await session(inWorld(ctx, world), 'leagueAdmin', PHONE)
  const { web } = s
  const at = `/seasons/${ids.spring2027}/players`
  await open(s, at, 'Spring 2027 · 59 players')
  await watchWrites(web)

  await recordScreen(web.m, ctx.runDir, 'season-players', async () => {
    // Search, pick by keyboard, and switch one off.
    await searchFor(s, 'Berra', 'Yogi Berra', false)
    await web.m.pressKey({ key: 'down' })
    await web.m.pressKey({ key: 'enter' })
    await addedIs(web, 'Yogi Berra', true)
    await remove(web, 'Yogi Berra')
    await settle(web)

    // A name nobody has, with a birth date.
    await search(web, SEARCH, 'Satchel Paige')
    await shows(web, 'Nothing matches.')
    await openCreate(s, 'Satchel Paige')
    await web.m.tapOn({
      css: '[data-testid="registration-birth-date"]',
      timeout: 15000
    })
    await pressNamed(web, 'Use date')
    await settle(web)
    await pressNamed(web, 'Add to season')
    await addedIs(web, 'Satchel Paige', true)
    await shows(web, 'Spring 2027 · 60 players')
    expect((await drawn(web))[0]).equals('Satchel Paige')

    // A name the league has: its players first, then somebody else of it.
    await openCreate(s, 'Mel Ott')
    await pressNamed(web, 'Add to season')
    await shows(web, 'Choose the player to add')
    await settle(web)
    await shot(s, 'season-create-matches.png')
    await pressNamed(web, 'Create a different player')
    await shows(web, 'Choose the player to add', true)
    await shows(web, 'Spring 2027 · 61 players')
    await settle(web)
  })
  const [paige] = await named(ctx, world, 'Satchel Paige')
  expect(paige).deep.include({ added: true, teams: [] })
  const registration = await apiAs(
    ctx,
    world,
    'leagueAdmin',
    'GET',
    `/leagues/${ids.harbor}/player-registrations/${paige.userId}`
  )
  expect(registration.body.birthDate).match(/^\d{4}-\d\d-\d\d$/)
  const [ott] = await named(ctx, world, 'Mel Ott')
  expect(ott.userId, 'somebody else of the name').not.equals(ids.melOtt)

  // The answer to the first press is lost: pressing again makes one player.
  await openCreate(s, 'Rollie Fingers')
  const before = (await writesOf(web)).length
  await nextWrite(web, 'lose')
  await pressNamed(web, 'Add to season')
  await eventually(async () => {
    expect(await named(ctx, world, 'Rollie Fingers')).has.length(1)
  })
  await settle(web)
  await pressNamed(web, 'Add to season')
  await addedIs(web, 'Rollie Fingers', true)
  const sent = (await writesOf(web)).slice(before)
  expect(sent).has.length(2)
  expect(sent[1]).deep.equals(sent[0])
  expect(await named(ctx, world, 'Rollie Fingers')).has.length(1)
  // Created at once: there is nothing to save.
  await saveIs(web, false)
  await pressNamed(web, 'Cancel')

  // An assessment and a draft of the season offer who was made.
  for (const [kind, offer] of [
    ['assessments', 'forAssessment'],
    ['drafts', 'forDraft']
  ]) {
    const made = await apiAs(
      ctx,
      world,
      'leagueAdmin',
      'POST',
      `/leagues/${ids.harbor}/${kind}`,
      { id: randomUUID(), name: `Spring ${kind}`, seasonId: ids.spring2027 }
    )
    expect(made.status, JSON.stringify(made.body)).within(200, 201)
    const found = await apiAs(
      ctx,
      world,
      'leagueAdmin',
      'GET',
      `${at}?q=Paige&${offer}=${made.body.id}`
    )
    expect(found.body.items.map((one: Listed) => one.userId)).deep.equals([
      paige.userId
    ])
  }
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
    for (const control of ['Save', 'Create player'])
      expect(await hasNamed(s.web, control), control).equals(false)
  }
  for (const role of ['coach', 'parent']) {
    const s = await session(w, role, PHONE)
    await hidden(s)
    if (role === 'coach') await shot(s, 'season-players-refused.png')
    for (const [method, path, body] of [
      ['GET', `${season}/players`, undefined],
      ['GET', `/users?forSeason=${world.ids.spring2027}`, undefined],
      ['POST', `${season}/players`, { userId: world.ids.louGehrig }],
      [
        'POST',
        `${season}/players`,
        {
          name: { firstName: 'Rickey', lastName: 'Henderson' },
          operationId: 'not-theirs'
        }
      ],
      [
        'PATCH',
        `${season}/players`,
        { add: [], remove: [world.ids.hankAaron] }
      ],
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
    'A season’s players: its league’s admin lists everybody once, searches, adds and takes back players in one Save, and creates one; nobody else sees a name or a count, on the web',
  kind: 'e2e',
  covers: [
    'src/app/screens/SeasonPlayersScreen.tsx',
    'src/app/assessments/PoolSearch.tsx',
    'src/app/assessments/PlayerMatchReview.tsx',
    'src/app/assessments/PlayerRegistrationDialog.tsx',
    'src/app/screens/AddPlayerScene.tsx',
    'src/app/screens/SeasonScreen.tsx',
    'src/app/components/CandidateCard.tsx',
    'src/app/components/InPlaceFade.tsx',
    'src/server/routes/seasons.ts',
    'src/server/seasons/players.ts',
    'src/server/seasons/createPlayer.ts',
    'src/server/seasons/savePlayers.ts',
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
    'create-player': createPlayer,
    'hidden-from-others': hiddenFromOthers
  }
})
