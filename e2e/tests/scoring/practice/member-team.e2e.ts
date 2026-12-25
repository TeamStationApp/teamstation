import { expect } from 'chai'

import {
  FREE_AGENTS,
  PLACEHOLDER_AWAY
} from '../../../../src/app/practice/placeholderTeams'
import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { stackSql } from '../../../rigs/coach/coachApp'
import { placeFielder, setTrajectory } from '../../../rigs/fieldPointer'
import {
  bat,
  canPitch,
  centre,
  discard,
  field,
  fillPlaceholders,
  labelled,
  lineup,
  openRosters,
  openSetup,
  type PracticeWeb,
  scoringMenu,
  signedInWeb,
  START,
  starters,
  startGame,
  summary,
  tested,
  turnTo,
  watchForWrites
} from '../../../rigs/scoring/practiceGame'

/**
 * A practice game with a team the person belongs to: whom its search and its
 * roster sheet offer, what a pretend change to the roster does, how every
 * sheet, menu and prompt it passes moves, and that the real team is as it was.
 */

/** The new player, and the free agent and the league's player who join him. */
const MADE = 'Kyle Schwarber'
const AGENT = FREE_AGENTS[0].shortName
const FOUND = 'Mookie B'

const SHEET = 'Scoring sheet'
const NO_MATCH = 'No players match'
const DRAGGED = tested('Roster dragged card')

/** The labels of what `css` names and is drawn, in page order. */
async function labels(p: PracticeWeb, css: string): Promise<string[]> {
  return await p.web.evaluate(
    selector =>
      Array.from(document.querySelectorAll(selector))
        .filter(node => node.checkVisibility())
        .map(node => String(node.getAttribute('aria-label'))),
    css
  )
}

/** The roster's cards on the Roster tab: each player's label. */
async function rosterCards(p: PracticeWeb): Promise<string[]> {
  const all = await labels(
    p,
    `${tested('Edit roster players')} [role="button"]`
  )
  return all.filter(
    label =>
      !['Create Player', 'Add Existing Player'].includes(label) &&
      !/lineup/i.test(label)
  )
}

/** Whom the open Add Existing Player search lists. */
async function offered(p: PracticeWeb): Promise<string[]> {
  const all = await labels(p, '[aria-label^="Choose "]')
  return all.map(label => label.slice('Choose '.length))
}

/** Opens Add Existing Player and waits for the free agents. */
async function search(p: PracticeWeb): Promise<void> {
  await p.click('Add Existing Player')
  await p.see('[aria-label^="Choose "]')
}

/** Closes the topmost sheet with its Cancel, and sees it slide out. */
async function cancels(
  p: PracticeWeb,
  label: string,
  part: string | RegExp = SHEET
): Promise<void> {
  await p.eases(label, async () => {
    await p.click('Cancel')
  }, [{ name: part, how: 'out' }])
}

/** Adds the person the search lists as `name` to the game. */
async function add(p: PracticeWeb, name: string): Promise<void> {
  await p.press(labelled(`Choose ${name}`))
  await p.click('Add as Pool Player')
  await p.gone(labelled('Add as Pool Player'))
}

/** The roster card whose label starts with `name`. */
const card = (name: string): string =>
  `${tested('Edit roster players')} [aria-label^=${JSON.stringify(name)}]`

/** Picks `name` for home, once the search offers the teams it should; keeps `shot` of it. */
async function pickTeam(
  p: PracticeWeb,
  name: string,
  others: { offered: string[]; not: string[] },
  shot?: string
): Promise<void> {
  await openSetup(p)
  await p.press(
    `${tested('practice-home')} [role="button"]`,
    'Tap to select team'
  )
  await p.see(labelled(name))
  const text = await p.web.evaluate(() => document.body.innerText)
  for (const team of others.offered) expect(text).includes(team)
  for (const team of others.not) expect(text).not.includes(team)
  if (shot != null) await p.shot(shot)
  await p.press(labelled(name))
  await p.gone(tested('practice-team-search'))
}

/** The rows of the real team that a change to it would touch. */
async function realTeam(ctx: HarnessContext, id: string): Promise<string> {
  const { rows } = await stackSql(
    ctx,
    `select m.user_id, m.jersey, m.positions, u.display_name, u.first_name, u.last_name
       from memberships m join users u on u.id = m.user_id
      where m.team_id = $1 order by m.user_id`,
    [id]
  )
  return JSON.stringify(rows)
}

/** Changes the team's roster every way the sheet offers, and reads it back. */
async function editRoster(p: PracticeWeb): Promise<void> {
  await openRosters(p)
  await turnTo(p, 'Home Team')
  await turnTo(p, 'Roster')
  expect(await rosterCards(p), 'the real team').to.have.length(1)

  await p.press(card('Clayton K'))
  await p.type('First Name', 'Sandy')
  await p.eases(
    'player-saved',
    async () => {
      await p.click('Save Player')
      await p.see(card('Sandy K'))
    },
    [{ name: SHEET, how: 'out' }]
  )

  await p.click('Create Player')
  const [first, last] = MADE.split(' ')
  await p.type('First Name', first)
  await p.type('Last Name', last)
  await p.type('Jersey Number', '12')
  await p.eases(
    'player-created',
    async () => {
      await p.click('Create Player')
      await p.see(card('Kyle S'))
    },
    [
      { name: SHEET, how: 'out' },
      // His card grows in, and pushes the two below it down.
      { name: 'Create Player', how: 'moves' }
    ]
  )

  await search(p)
  expect(await offered(p)).include.members(
    FREE_AGENTS.map(each => each.shortName)
  )
  await p.press(labelled('Search players'))
  await p.eases(
    'search-finds-nobody',
    async () => {
      await p.m.inputText({ text: 'zzzz' })
      await p.reads(NO_MATCH)
    },
    [
      { name: `Choose ${AGENT}`, how: 'out' },
      { name: new RegExp(`^${NO_MATCH}`), how: 'in' }
    ]
  )
  await p.eases(
    'search-finds-again',
    async () => {
      await p.click('Clear search')
      await p.see(labelled(`Choose ${AGENT}`))
    },
    [
      { name: new RegExp(`^${NO_MATCH}`), how: 'out' },
      { name: `Choose ${AGENT}`, how: 'in' }
    ]
  )
  await add(p, AGENT)
  await p.see(card(AGENT))

  await search(p)
  await p.press(labelled('Search players'))
  await p.m.inputText({ text: 'Mookie' })
  await p.see(labelled(`Choose ${FOUND}`))
  await add(p, FOUND)
  await p.see(card(FOUND))
  const cards = await rosterCards(p)
  expect(cards, cards.join(' | ')).to.have.length(4)
  await p.shot('edited-players')
  await p.click('Save Rosters')
  await p.gone(labelled('Save Rosters'))

  // Opened again: two of them take new numbers, and nobody here is offered.
  await openRosters(p)
  await turnTo(p, 'Home Team')
  await turnTo(p, 'Roster')
  for (const [name, number] of [
    ['Kyle S', '21'],
    [FOUND, '77']
  ]) {
    await p.press(card(name))
    await p.type('Jersey Number', number)
    await p.click('Save Player')
    await p.see(`${card(name)}[aria-label*="${number}"]`)
  }
  await search(p)
  const left = await offered(p)
  expect(left).not.includes(AGENT)
  await p.press(labelled('Search players'))
  await p.m.inputText({ text: 'Mookie' })
  await p.reads(NO_MATCH)
  await cancels(p, 'search-closes', 'Search players')
}

/** Works the lineup: tapped in, taken out, dragged, cleared and left. */
async function editLineup(p: PracticeWeb): Promise<string[]> {
  await turnTo(p, 'Lineup')
  expect(await lineup(p), 'nobody bats yet').deep.equals([])
  const bench = (
    await labels(p, '[aria-label^="Add "][aria-label$=" to Lineup"]')
  ).map(label => label.slice(4, -10))
  expect(bench).to.have.length(4)
  const [a, b, c, d] = bench
  await p.eases(
    'batter-added',
    async () => {
      await p.click(`Add ${a} to Lineup`)
      await p.see(labelled(`Reorder ${a}`))
    },
    [
      { name: `Reorder ${a}`, how: 'in' },
      { name: `Add ${b} to Lineup`, how: 'moves' }
    ]
  )
  await bat(p, [b, c])
  await p.eases(
    'batter-removed',
    async () => {
      await p.click(`Remove ${b}`)
      await p.see(labelled(`Add ${b} to Lineup`))
    },
    [{ name: `Reorder ${c}`, how: 'moves' }]
  )
  expect(await lineup(p)).deep.equals([a, c])
  await bat(p, [b])
  // Held over the first batter until the lift shows, then let go: his place
  // was made while he was held, and nothing moves a second time.
  const from = await centre(p, labelled(`Drag ${b}`))
  const over = await centre(p, labelled(`Reorder ${a}`))
  await p.m.pointerDown({ x: Math.round(from.x), y: Math.round(from.y) })
  // The lifted copy is hidden from assistive technology.
  await p.web.waitFor(
    css => document.querySelector(css) != null,
    { timeout: 5000 },
    DRAGGED
  )
  await p.m.pointerMove({
    x: Math.round(over.x),
    y: Math.round(over.y),
    steps: 12
  })
  await p.eases(
    'batter-dropped',
    async () => {
      await p.m.pointerUp({})
      await p.see(labelled(`Remove ${b}`))
    },
    [
      { name: `Reorder ${c}`, how: 'stays' },
      { name: 'Drop at end of lineup', how: 'stays' }
    ]
  )
  expect((await lineup(p)).slice().sort()).deep.equals([a, b, c].sort())
  expect((await lineup(p)).indexOf(b), 'he was dragged up').is.below(2)
  await p.eases(
    'lineup-cleared',
    async () => {
      await p.click('Clear Lineup')
      await p.see(labelled(`Add ${a} to Lineup`))
    },
    [{ name: `Add ${d} to Lineup`, how: 'moves' }]
  )
  await turnTo(p, 'Defense')
  await turnTo(p, 'Lineup')
  expect(await lineup(p)).deep.equals([])
  return bench
}

/** Home's four men and the Foxes' nine: enough to throw a pitch. */
async function fillSides(p: PracticeWeb, home: string[]): Promise<void> {
  await bat(p, home)
  await turnTo(p, 'Away Team')
  await bat(
    p,
    starters(PLACEHOLDER_AWAY).map(({ name }) => name)
  )
  await p.eases(
    'rosters-saved',
    async () => {
      await p.click('Save Rosters')
      await p.reads('Assign a pitcher')
    },
    [
      { name: SHEET, how: 'out' },
      { name: 'Instruction toast', how: 'in' }
    ]
  )
  await openRosters(p)
  await turnTo(p, 'Home Team')
  await turnTo(p, 'Defense')
  await p.click('Defense help')
  await p.see(tested('Help sheet text'))
  await p.eases(
    'help-closes',
    async () => {
      await p.click('Done')
    },
    [{ name: 'Help sheet text', how: 'out' }]
  )
  await field(p, [
    { spot: 'P', name: home[0] },
    { spot: 'C', name: home[1] },
    { spot: '1B', name: home[2] },
    { spot: 'SS', name: home[3] }
  ])
  await p.click('Save Rosters')
  await p.gone(labelled('Save Rosters'))
}

/** The menus over the deck, each from its button and back. */
async function menus(p: PracticeWeb): Promise<void> {
  await canPitch(p)
  await p.eases(
    'more-opens',
    async () => {
      await p.click('More')
      await p.see('[role="menuitem"][aria-label="Balk"], [role="menuitem"]')
    },
    [{ name: 'Put Batter on Base', how: 'in' }]
  )
  await p.eases(
    'more-submenu-opens',
    async () => {
      await p.click('Put Batter on Base')
    },
    [{ name: 'Second', how: 'in' }]
  )
  await p.eases(
    'more-closes',
    async () => {
      await p.m.pressKey({ key: 'Escape' })
    },
    [
      { name: 'Put Batter on Base', how: 'out' },
      { name: 'Second', how: 'out' }
    ]
  )
  await p.eases(
    'outcomes-open',
    async () => {
      await p.click('Swing in Play')
    },
    [{ name: 'Triple', how: 'in' }]
  )
  await p.eases(
    'outcomes-close',
    async () => {
      await p.m.pressKey({ key: 'Escape' })
    },
    [{ name: 'Triple', how: 'out' }]
  )
}

/** A single; what the toast asks changes as it is answered. */
async function single(p: PracticeWeb): Promise<void> {
  await p.click('Swing in Play')
  await p.eases(
    'prompt-comes',
    async () => {
      await p.click('Single')
      await p.reads('Tap or drag a player')
    },
    [{ name: 'Instruction toast', how: 'in' }]
  )
  await p.eases(
    'prompt-changes',
    async () => {
      await placeFielder(p.field, 'SS')
      await p.reads('Drag up and down')
    },
    [{ name: /^Drag up and down/, how: 'in' }]
  )
  await setTrajectory(p.field)
  await p.see(tested('scoring-done-pill'))
  await p.eases(
    'done-leaves',
    async () => {
      await p.press(tested('scoring-done-pill'))
      await p.gone(tested('scoring-done-pill'))
    },
    [
      { name: 'scoring-done-pill', how: 'out' },
      { name: 'Instruction toast', how: 'out' }
    ]
  )
  await canPitch(p)
}

/** Where the runner on first stands, by the plate he wears. */
const RUNNER = '[data-nameplate][data-position="R1"]'

interface Point {
  x: number
  y: number
}

/** Drags the man on first to Safe at `second`, and says it was a wild pitch. */
async function wildPitch(p: PracticeWeb, second: Point): Promise<void> {
  const from = await centre(p, RUNNER)
  const towards = (part: number): Point => ({
    x: from.x + (second.x - from.x) * part,
    y: from.y + (second.y - from.y) * part
  })
  await p.eases(
    'targets-come',
    async () => {
      await p.m.pointerDown({ x: from.x, y: from.y })
      for (let step = 1; step <= 8; step++)
        await p.m.pointerMove(towards(step / 8))
      await p.see(labelled('Safe drag target'))
    },
    [
      { name: 'Safe drag target', how: 'in' },
      { name: 'Out drag target', how: 'in' }
    ]
  )
  const safe = await centre(p, labelled('Safe drag target'))
  await p.m.pointerMove({ x: safe.x, y: safe.y })
  await p.eases(
    'targets-leave',
    async () => {
      await p.m.pointerUp({})
      await p.see(labelled('Wild Pitch'))
    },
    [
      { name: 'Safe drag target', how: 'out' },
      { name: 'Wild Pitch', how: 'in' }
    ]
  )
  await p.eases(
    'reason-to-pitch',
    async () => {
      await p.click('Wild Pitch')
      await p.see(labelled('Add a pitched ball to the count'))
    },
    [
      { name: 'Wild Pitch', how: 'out' },
      { name: 'Add a pitched ball to the count', how: 'in' }
    ]
  )
  await p.click('Add a pitched ball to the count')
  await canPitch(p)
  expect(await summary(p)).includes('1 balls')
}

/**
 * Place a Runner's targets over the bases, and the way out of them. Answers
 * where second base is drawn.
 */
async function placement(p: PracticeWeb): Promise<Point> {
  await p.click('More')
  await p.click('Place a Runner (Tiebreaker)')
  await p.see(labelled('Place runner on base'))
  await p.eases(
    'bases-offered',
    async () => {
      await p.click('Place runner on base')
      await p.see(labelled('Place runner on 1B'))
    },
    [
      { name: 'Place runner on 1B', how: 'in' },
      { name: 'Cancel runner placement', how: 'in' }
    ]
  )
  const second = await centre(p, labelled('Place runner on 2B'))
  await p.eases(
    'bases-withdrawn',
    async () => {
      await p.click('Cancel runner placement')
    },
    [
      { name: 'Place runner on 1B', how: 'out' },
      { name: 'Cancel runner placement', how: 'out' }
    ]
  )
  if ((await labels(p, labelled('Place runner on base'))).length > 0)
    await p.click('Cancel')
  await canPitch(p)
  return second
}

/** The history a held Undo opens over its scrim. */
async function history(p: PracticeWeb): Promise<void> {
  const undo = await centre(p, '[aria-label^="Undo "]')
  await p.eases(
    'history-opens',
    async () => {
      await p.m.pointerDown({ x: undo.x, y: undo.y })
      await p.see(tested('scoring-tag-history'))
      await p.m.pointerUp({})
    },
    [
      { name: 'scoring-tag-history', how: 'in' },
      { name: 'Dismiss scoring history', how: 'in' }
    ]
  )
  await p.eases(
    'history-closes',
    async () => {
      await p.m.pressKey({ key: 'Escape' })
    },
    [
      { name: 'scoring-tag-history', how: 'out' },
      { name: 'Dismiss scoring history', how: 'out' }
    ]
  )
}

/** Settings, pulled a little and then away; and Overrides with its wheel. */
async function sheets(p: PracticeWeb): Promise<void> {
  await scoringMenu(p, 'Settings')
  const handle = await centre(p, labelled('Pull down to close'))
  const pull = async (by: number): Promise<void> => {
    await p.m.pointerDown({ x: handle.x, y: handle.y })
    for (let step = 1; step <= 5; step++)
      await p.m.pointerMove({ x: handle.x, y: handle.y + (by * step) / 5 })
    // Held still, so letting go is not a throw.
    await new Promise(resolve => setTimeout(resolve, 300))
  }
  await pull(40)
  await p.eases(
    'settings-spring-back',
    async () => {
      await p.m.pointerUp({})
    },
    [{ name: SHEET, how: 'moves' }]
  )
  await p.see(labelled('Pull down to close'))
  await pull(320)
  await p.eases(
    'settings-pulled-away',
    async () => {
      await p.m.pointerUp({})
      await p.gone(labelled('Pull down to close'))
    },
    [{ name: SHEET, how: 'out' }]
  )

  await scoringMenu(p, 'Overrides')
  await p.click('Inning')
  await p.see(labelled('Done'))
  await p.eases(
    'wheel-closes',
    async () => {
      await p.click('Done')
    },
    [{ name: 'Done', how: 'out' }]
  )
  await cancels(p, 'overrides-close')
}

async function managesHisTeam(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<void> {
  const { nonce, ids } = world
  const falcons = `Ridgeview Falcons ${nonce}`
  const p = await signedInWeb(ctx, 'coach')
  const writes = await watchForWrites(ctx)
  const before = await realTeam(ctx, ids.falcons)
  await recordScreen(p.m, ctx.runDir, 'sheets-web-motion', async () => {
    await pickTeam(
      p,
      falcons,
      {
        offered: [`Ridgeview Owls ${nonce}`],
        not: ['Valley Bears', 'Hillcrest Hawks']
      },
      'team-search'
    )
    const row = await p.web.evaluate(selector => {
      const node = document.querySelector<HTMLElement>(selector)!
      return {
        words: node.innerText,
        icons: node.querySelectorAll('[data-testid="emblem"]').length
      }
    }, tested('practice-home'))
    expect(row.words).includes(falcons)
    expect(row.words).includes(`Fall Ball ${nonce}`)
    expect(row.words).includes(`Ridgeview Youth Baseball ${nonce}`)
    expect(row.icons, 'its icon').equals(1)
    await fillPlaceholders(p)
    await p.reads(START)
    await p.shot('setup-real-and-placeholder')
    await startGame(p)
    await p.reads('Assign a pitcher')

    await editRoster(p)
    const home = await editLineup(p)
    await fillSides(p, home)
    await menus(p)
    // A runner is placed only before a half inning's first pitch.
    const second = await placement(p)
    await single(p)
    await wildPitch(p, second)
    await history(p)
    await sheets(p)

    await scoringMenu(p, 'Exit Current Game')
    await p.see(labelled('Discard and Exit'))
    await cancels(p, 'exit-sheet-closes')
    await discard(p)
  })
  await writes.check()
  expect(await realTeam(ctx, ids.falcons), 'the real team').equals(before)
}

/** One who only belongs to his team is offered the free agents, and them alone. */
async function belongsToHis(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<void> {
  const p = await signedInWeb(ctx, 'heron')
  await pickTeam(p, `Lakeside Herons ${world.nonce}`, {
    offered: [],
    not: ['Ridgeview Falcons', 'Valley Bears']
  })
  await fillPlaceholders(p)
  await startGame(p)
  await openRosters(p)
  await turnTo(p, 'Home Team')
  await turnTo(p, 'Roster')
  await search(p)
  expect((await offered(p)).slice().sort()).deep.equals(
    FREE_AGENTS.map(each => each.shortName).sort()
  )
  await p.press(labelled('Search players'))
  await p.m.inputText({ text: 'Mookie' })
  await p.reads(NO_MATCH)
}

export default defineHarness({
  id: 'scoring/practice/member-team',
  title:
    'A practice game with a real team changes its copy only, and every sheet and menu eases',
  kind: 'e2e',
  covers: ['src/app/practice/**', 'src/app/scoring/**', 'src/app/field/**'],
  stack: 'isolated',
  fixtures: ['existing-player'],
  // It counts every row and request of its stack.
  exclusive: true,
  surfaces: {
    // The scoring screen draws in 3D.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 20,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'pick-and-change': async ctx => {
      const world = await ctx.fixture('existing-player')
      // He follows a team he does not belong to: practice never offers it.
      await stackSql(
        ctx,
        `insert into follows (user_id, group_type, group_id) values ($1, 'team', $2)`,
        [world.accounts.coach.userId, world.ids.bears]
      )
      await managesHisTeam(ctx, world)
      await belongsToHis(ctx, world)
    }
  }
})
