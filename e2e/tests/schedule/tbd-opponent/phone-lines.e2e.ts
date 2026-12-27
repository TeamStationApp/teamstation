import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { typeIntoField } from '../../../core/typeInto'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import {
  type Bounds,
  flatten,
  type Node,
  viewportOf
} from '../../../rigs/people/restoredDeviceLogic'
import {
  apiAs,
  lineUpGuests,
  proposed,
  scoreWalk,
  seeded,
  type StackApi,
  TBD
} from '../../../rigs/schedule/gameScene'

/**
 * What comes on a screen already showing in the phone apps, drawn with its
 * words. A phone lays a view out by its own rules, not a browser's: a line
 * that grows in from nothing (`Reveal`, `FadingReveal`) once stood open there
 * for good with nothing in it, so a team could not be withdrawn from a game
 * and a refused save said nothing, while every browser test passed. Each
 * scenario has a line come for the first time, go, and come again, and reads
 * where the phone drew it and what is in it.
 */

const REFUSED = 'The fixture refuses this. Try it again.'

interface Phone {
  world: FixtureManifest
  ids: Record<string, string>
  admin: StackApi
  m: any
  /** Opens a page of the app by its own link, from a stopped app. */
  visit: (path: string, sees: string) => Promise<void>
  /** The screen once two reads of it agree. */
  still: () => Promise<Node[]>
  /** Scrolls the page to its end. */
  toEnd: () => Promise<void>
  toTop: () => Promise<void>
  /** Types into the search field, clearing what it held. */
  search: (label: string, words: string) => Promise<void>
  /**
   * The view named `id` drawn open, all of its words within it: `words` are
   * some it must have. The page is scrolled to one at its foot, and not for
   * one at its top, which it may not have yet.
   */
  drawn: (
    id: string,
    words: string[],
    picture: string,
    at?: 'top' | 'foot'
  ) => Promise<void>
  gone: (id: string) => Promise<void>
}

interface Placed extends Node {
  id?: string
}

/** The least height, in points, of a line that can be read. */
const READABLE = 10

const wordsOf = (node: Placed): string =>
  node.text ?? node.accessibilityText ?? ''

/** Why the view named `id` is not on the screen with its words, or undefined. */
function undrawn(
  nodes: Placed[],
  id: string,
  words: string[]
): string | undefined {
  const box = nodes.find(node => node.id === id)?.bounds
  // Clear of the tab bar at the screen's foot.
  const foot = (viewportOf(nodes[0])?.height ?? Infinity) * 0.88
  if (box == null) return `${id} is not on the screen`
  if (box.height < READABLE) return `${id} is ${box.height} high`
  for (const part of words) {
    const drawn = nodes
      .filter(node => wordsOf(node).includes(part) && node.bounds != null)
      .map(node => node.bounds!)
    // The last of them in the view is the innermost, the text's own box; the
    // same words may stand elsewhere on the screen.
    const at = drawn.filter(node => within(node, box)).at(-1) ?? drawn.at(-1)
    if (at == null) return `${id}, ${box.height} high, has no “${part}”`
    if (at.height < READABLE) return `“${part}” is ${at.height} high in ${id}`
    if (!within(at, box))
      return `“${part}” at ${JSON.stringify(at)} is cut by ${id} at ${JSON.stringify(box)}`
    if (at.y + at.height > foot)
      return `“${part}” at ${JSON.stringify(at)} is past the foot of the screen`
  }
  return undefined
}

function within(inner: Bounds, outer: Bounds): boolean {
  return (
    inner.y >= outer.y - 1 &&
    inner.y + inner.height <= outer.y + outer.height + 1
  )
}

async function signedIn(ctx: HarnessContext, role: string): Promise<Phone> {
  const world = await seeded(ctx)
  const admin = await apiAs(ctx, world.accounts.divisionAdmin)
  const m = ctx.attached('phone')
  const appId = ctx.app(
    ctx.surface === 'android-app' ? 'teamstation-android' : 'teamstation-ios'
  )
  const nodes = async (): Promise<Placed[]> =>
    flatten((await m.hierarchy()) as Node)
  const still = async (): Promise<Placed[]> => {
    let last = ''
    for (let read = 0; read < 16; read++) {
      const now = await nodes()
      const drawn = JSON.stringify(now)
      if (drawn === last) return now
      last = drawn
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    throw new Error('The screen never settled')
  }
  const swipe = async (start: string, end: string): Promise<void> => {
    for (let i = 0; i < 6; i++) await m.swipe({ start, end, duration: 300 })
    await m.waitForAnimationToEnd()
  }
  const toEnd = async (): Promise<void> => {
    await swipe('50%,70%', '50%,25%')
  }
  await ctx.signIn(role, m)
  return {
    world,
    ids: world.ids,
    admin,
    m,
    still,
    toEnd,
    toTop: async () => {
      await swipe('50%,30%', '50%,75%')
    },
    visit: async (path, sees) => {
      await openInApp(m, appId, appLink(path))
      await m.assertVisible({ text: sees, timeout: 40_000 })
      await m.waitForAnimationToEnd()
    },
    search: async (label, words) => {
      if (words !== '') {
        // By its id: an Android field that holds text has no label in the tree.
        await typeIntoField(m, { id: 'search-field-input', name: label }, words)
        return
      }
      await m.tapOn({ text: 'Clear search', timeout: 10_000 })
    },
    drawn: async (id, words, picture, at = 'foot') => {
      const until = Date.now() + 15_000
      let why: string | undefined
      do {
        why = undrawn(await still(), id, words)
        // What came may have grown past the foot of the page.
        if (why != null && at !== 'top')
          await m.swipe({ start: '50%,65%', end: '50%,40%', duration: 300 })
      } while (why != null && Date.now() < until)
      writeFileSync(
        ctx.artifact(`${picture}.png`),
        Buffer.from(await m.screenshot())
      )
      if (why != null) throw new Error(why)
    },
    gone: async id => {
      const until = Date.now() + 15_000
      for (;;) {
        const at = (await still()).find(node => node.id === id)?.bounds
        if (at == null || at.height < 1) return
        if (Date.now() > until)
          throw new Error(`${id} never went: ${JSON.stringify(at)}`)
      }
    }
  }
}

/** Has the stack answer these requests with `REFUSED` while `run` runs. */
async function refusing(
  ctx: HarnessContext,
  method: 'GET' | 'POST',
  pattern: string,
  run: () => Promise<void>
): Promise<void> {
  const { control } = ctx.stack
  if (control == null)
    throw new BlockedError('this stack has no control routes')
  await control.call('PUT', 'refuse', {
    method,
    pattern,
    status: 409,
    body: { code: 'conflict', message: REFUSED }
  })
  try {
    await run()
  } finally {
    await control.call('PUT', 'refuse', null)
  }
}

/** Has a line come, go and come again, drawn each time. */
async function comesAgain(
  p: Phone,
  line: {
    id: string
    words: string[]
    come: () => Promise<void>
    go: () => Promise<void>
  }
): Promise<void> {
  await line.come()
  await p.drawn(line.id, line.words, `${line.id}-first`)
  await line.go()
  await p.gone(line.id)
  await line.come()
  await p.drawn(line.id, line.words, `${line.id}-again`)
}

/** Withdraw's question, and the withdrawal it confirms. */
async function withdraw(ctx: HarnessContext): Promise<void> {
  const p = await signedIn(ctx, 'ravensCoach')
  const { ravens, herons, division, ravensName } = p.ids
  const game = await proposed(
    p.admin,
    p.world,
    { kind: 'division', id: division },
    { home: ravens, away: herons },
    'withdraw'
  )
  await p.visit(`games/${game}/settings`, 'Swap home and away')
  await p.toEnd()
  await comesAgain(p, {
    id: 'game-withdrawal',
    words: ['Confirm withdrawal', 'Keep game'],
    come: async () => {
      await p.m.tapOn({ text: `Withdraw ${ravensName}`, timeout: 15_000 })
    },
    go: async () => {
      await p.m.tapOn({ text: 'Keep game', timeout: 15_000 })
    }
  })
  await p.m.tapOn({ text: 'Confirm withdrawal', timeout: 15_000 })
  await ctx.checkpoint(
    'withdrawn',
    {
      expect: [{ id: 'event-hero' }],
      readBack: async () => {
        expect((await p.admin.client.game(game)).status).equals('cancelled')
      }
    },
    p.m
  )
}

/** Create Game: who must approve, and the selectors' own lines. */
async function createGame(ctx: HarnessContext): Promise<void> {
  const p = await signedIn(ctx, 'ravensCoach')
  const { m } = p
  const { ravens, herons, heronsName } = p.ids
  await p.visit(`groups/team/${ravens}/create-game`, 'Swap home and away')
  const choose = async (row: string, choice: string): Promise<void> => {
    await p.toTop()
    await m.tapOn({ text: row, timeout: 15_000 })
    await m.assertVisible({ id: 'team-selector', timeout: 15_000 })
    await p.still()
    await m.tapOn({ id: choice, timeout: 15_000 })
    await m.assertNotVisible({ id: 'team-selector', timeout: 15_000 })
    await p.toEnd()
  }
  let row = 'Choose Away Team.*'
  await comesAgain(p, {
    id: 'game-approval-line',
    words: ['must approve this game.'],
    come: async () => {
      await choose(row, `team-result-${herons}`)
    },
    go: async () => {
      await choose(`${heronsName}, Away.*`, 'team-tbd')
      row = `${TBD}, Away.*`
    }
  })
  await p.toTop()
  await m.tapOn({ text: `${heronsName}, Away.*`, timeout: 15_000 })
  await m.assertVisible({ id: 'team-selector', timeout: 15_000 })
  await comesAgain(p, {
    id: 'team-unmatched',
    words: ['No teams match'],
    come: async () => {
      await p.search('Search all teams', 'Zzqx')
    },
    go: async () => {
      await p.search('Search all teams', '')
    }
  })
  await p.search('Search all teams', '')
  await p.gone('team-unmatched')
  await refusing(ctx, 'GET', '^/api/v1/teams$', async () => {
    await p.search('Search all teams', 'Her')
    await p.drawn(
      'team-error',
      ['Teams could not load. Try searching again.', 'Retry'],
      'team-error-first'
    )
  })
  await m.tapOn({ text: 'Retry', timeout: 15_000 })
  await p.gone('team-error')
  await m.tapOn({ text: 'Cancel team selector', timeout: 15_000 })
  await m.assertNotVisible({ id: 'team-selector', timeout: 15_000 })
  await p.toTop()
  await m.scrollUntilVisible({
    element: { id: 'game-field' },
    centerElement: true,
    timeout: 20_000
  })
  await m.tapOn({ id: 'game-field' })
  await m.assertVisible({ id: 'field-picker', timeout: 15_000 })
  await p.still()
  for (const [words, picture] of [
    ['Val', 'first'],
    ['Park', 'again']
  ]) {
    await refusing(ctx, 'GET', '^/api/v1/venues$', async () => {
      await p.search('Search venues', words)
      await p.drawn(
        'field-picker-error',
        ['Venues could not load. Try again.'],
        `field-picker-error-${picture}`
      )
    })
    await p.search('Search venues', 'Valley')
    await p.gone('field-picker-error')
  }
  await ctx.checkpoint('venues', { expect: [{ id: 'field-picker' }] }, m)
}

/** A save the server refuses: what it says, and Reload. */
async function refusedSave(ctx: HarnessContext): Promise<void> {
  const p = await signedIn(ctx, 'ravensCoach')
  const { ravens } = p.ids
  const coach = await apiAs(ctx, p.world.accounts.ravensCoach)
  const game = await proposed(
    coach,
    p.world,
    { kind: 'team', id: ravens },
    { home: ravens, away: null },
    'refused'
  )
  await p.visit(`games/${game}/settings`, 'Swap home and away')
  await refusing(ctx, 'POST', '^/api/v1/game-requests$', async () => {
    await comesAgain(p, {
      id: 'game-form-error',
      words: [REFUSED, 'Reload game settings'],
      come: async () => {
        await p.toEnd()
        await p.m.tapOn({ text: 'Save', timeout: 15_000 })
      },
      go: async () => {
        await p.m.tapOn({ text: 'Reload game settings', timeout: 15_000 })
        await p.m.assertVisible({ text: 'Save', timeout: 30_000 })
      }
    })
  })
  await ctx.checkpoint('refused', { expect: [{ text: 'Save' }] }, p.m)
}

/** The open-side sheet over Coach Game, its write refused and then taken. */
async function gateRefusal(ctx: HarnessContext): Promise<void> {
  const p = await signedIn(ctx, 'ravensCoach')
  const { ravens } = p.ids
  const coach = await apiAs(ctx, p.world.accounts.ravensCoach)
  const game = await proposed(
    coach,
    p.world,
    { kind: 'team', id: ravens },
    { home: ravens, away: null },
    'gate'
  )
  const action = 'Set lineup against TBD'
  await p.visit(`games/${game}/coach/${ravens}`, action)
  await refusing(ctx, 'POST', `^/api/v1/games/${game}/lineups$`, async () => {
    for (const time of ['first', 'again']) {
      await p.m.tapOn({ text: action, timeout: 15_000 })
      await p.drawn('open-side-problem', [REFUSED], `open-side-problem-${time}`)
    }
  })
  expect((await coach.client.game(game)).awayTeamId, 'still open').equals(null)
  await p.m.tapOn({ text: action, timeout: 15_000 })
  await p.m.assertNotVisible({ id: 'openSideGate', timeout: 30_000 })
  expect((await coach.client.game(game)).awayTeamId, 'filled').not.equals(null)
  await ctx.checkpoint('lineup', { expect: [{ text: '.*' }] }, p.m)
}

/** The game page as its first play comes, is taken back, and comes again. */
async function firstPlay(ctx: HarnessContext): Promise<void> {
  const p = await signedIn(ctx, 'ravensCoach')
  const { ravens } = p.ids
  const coach = await apiAs(ctx, p.world.accounts.ravensCoach)
  const scorer = await apiAs(ctx, p.world.accounts.ravensScorekeeper)
  const game = await proposed(
    coach,
    p.world,
    { kind: 'team', id: ravens },
    { home: ravens, away: null },
    'first-play'
  )
  await lineUpGuests(scorer, game, 'away', 'Guest')
  await p.visit(`games/${game}`, '.*Ravens.*')
  await p.gone('game-hero-stats')
  for (const time of ['first', 'again']) {
    await scoreWalk(scorer, game)
    await p.drawn(
      'game-hero-stats',
      ['R', 'H', 'E'],
      `hero-stats-${time}`,
      'top'
    )
    await p.drawn('game-hero-replay-place', [], `hero-replay-${time}`, 'top')
    if (time === 'again') break
    // Reset and Swap takes the plays away, and the stats with them.
    const { homeTeamId, awayTeamId } = await scorer.client.game(game)
    const { plays } = await scorer.client.gameScheduling(game)
    await scorer.client.swapGameSides(game, {
      homeTeamId: homeTeamId!,
      awayTeamId: awayTeamId!,
      playsDigest: plays!.playsDigest,
      generation: plays!.generation
    })
    await p.gone('game-hero-stats')
  }
  await ctx.checkpoint('scored', { expect: [{ id: 'game-hero-stats' }] }, p.m)
}

/** A team's proposals that could not be read, until they are. */
async function proposals(ctx: HarnessContext): Promise<void> {
  const p = await signedIn(ctx, 'divisionAdmin')
  await refusing(ctx, 'GET', '^/api/v1/game-requests$', async () => {
    await p.visit(`groups/team/${p.ids.ravens}/settings`, 'Team Settings')
    await p.toEnd()
    await p.drawn(
      'game-proposals-error',
      [REFUSED, 'Retry game proposals'],
      'game-proposals-error'
    )
  })
  await p.m.tapOn({ text: 'Retry game proposals', timeout: 15_000 })
  await p.gone('game-proposals-error')
  await ctx.checkpoint(
    'proposals',
    { expect: [{ text: 'Team Settings' }] },
    p.m
  )
}

/** A practice whose save is refused, twice. */
async function practice(ctx: HarnessContext): Promise<void> {
  const p = await signedIn(ctx, 'ravensCoach')
  const { m } = p
  await p.visit(`groups/team/${p.ids.ravens}/create-game`, 'Swap home and away')
  await m.tapOn({ text: 'Practice', timeout: 15_000 })
  await m.assertVisible({ text: 'Create Practice', timeout: 15_000 })
  await p.still()
  await refusing(ctx, 'POST', '^/api/v1/events$', async () => {
    for (const time of ['first', 'again']) {
      await p.toEnd()
      await m.tapOn({ text: 'Create event', timeout: 15_000 })
      await p.drawn('event-error', [REFUSED], `event-error-${time}`)
    }
  })
  await ctx.checkpoint('practice', { expect: [{ id: 'event-error' }] }, m)
}

/** The date dialog: a month, the months, and a year that is none. */
async function calendar(ctx: HarnessContext): Promise<void> {
  const p = await signedIn(ctx, 'ravensCoach')
  const { m } = p
  await p.visit(`groups/team/${p.ids.ravens}/create-game`, 'Swap home and away')
  await m.scrollUntilVisible({
    element: { id: 'event-schedule-date' },
    centerElement: true,
    timeout: 20_000
  })
  await m.tapOn({ id: 'event-schedule-date' })
  await m.assertVisible({ text: 'Choose date', timeout: 15_000 })
  for (const time of ['first', 'again']) {
    await m.tapOn({ id: 'calendar-month', timeout: 15_000 })
    await p.drawn('calendar-days', ['Jan', 'Dec'], `calendar-months-${time}`)
    await m.tapOn({ text: 'September', timeout: 15_000 })
    await p.drawn('calendar-days', ['28', '30'], `calendar-days-${time}`)
  }
  const nodes = await p.still()
  const screen = viewportOf(nodes[0])!
  const [previous, name, next] = [
    'Previous month',
    'Choose month: September',
    'Next month'
  ].map(label => nodes.find(node => wordsOf(node).startsWith(label))?.bounds)
  writeFileSync(
    ctx.artifact('month-controls.json'),
    JSON.stringify({ screen, previous, name, next })
  )
  expect(next!.x + next!.width, 'Next on the dialog').lessThan(screen.width)
  await ctx.checkpoint('calendar', { expect: [{ id: 'calendar-days' }] }, m)
}

/** The time zone picker: its search docked at the foot, over the keyboard. */
async function timeZone(ctx: HarnessContext): Promise<void> {
  const p = await signedIn(ctx, 'ravensCoach')
  const { m } = p
  await p.visit(`groups/team/${p.ids.ravens}/create-game`, 'Swap home and away')
  // The form opens with the row under the tab bar, where a tap takes the bar.
  for (let swipes = 0; ; swipes++) {
    const nodes: Placed[] = await p.still()
    const row = nodes.find(node => node.id === 'event-schedule-timezone')
    const at = row?.bounds?.y ?? Infinity
    if (at < viewportOf(nodes[0])!.height * 0.7) break
    expect(swipes, 'swipes to the time zone').below(6)
    await m.swipe({ start: '50%,65%', end: '50%,45%', duration: 300 })
  }
  await m.tapOn({ id: 'event-schedule-timezone' })
  await m.assertVisible({ text: 'Choose time zone', timeout: 15_000 })
  const field = async (): Promise<{ top: number; screen: number }> => {
    const nodes: Placed[] = await p.still()
    const at = nodes.find(node => node.id === 'search-field-input')?.bounds
    expect(at, 'the search').not.equals(undefined)
    return { top: at!.y, screen: viewportOf(nodes[0])!.height }
  }
  const docked = await field()
  expect(docked.top, 'docked at the foot').above(docked.screen * 0.8)
  writeFileSync(
    ctx.artifact('time-zone-docked.png'),
    Buffer.from(await m.screenshot())
  )
  await comesAgain(p, {
    // The stack finds its one city for whatever is typed.
    id: 'zone-attribution',
    words: ['Powered by Google'],
    come: async () => {
      await p.search('Find time zone', 'Zzqx')
    },
    go: async () => {
      await p.search('Find time zone', '')
    }
  })
  const raised = await field()
  expect(raised.top, 'over the keyboard').below(docked.top - 100)
  expect(raised.top, 'under the zones').above(raised.screen * 0.3)
  await p.search('Find time zone', '')
  await p.search('Find time zone', 'Honolulu')
  await p.gone('zone-loading')
  await m.tapOn({ text: 'Use time zone Pacific/Honolulu', timeout: 15_000 })
  await ctx.checkpoint(
    'time-zone',
    { expect: [{ text: 'Time zone: Pacific/Honolulu' }] },
    m
  )
}

export default defineHarness({
  id: 'schedule/tbd-opponent/phone-lines',
  title:
    'On a phone, every line, card and error that comes on a showing screen is drawn with its words, goes, and comes again',
  kind: 'e2e',
  covers: [
    'src/app/components/Reveal.tsx',
    'src/app/components/FadingText.tsx',
    'src/app/screens/GameFormScreen.tsx',
    'src/app/screens/TeamSelectorScene.tsx',
    'src/app/screens/FieldPickerScene.tsx',
    'src/app/screens/GroupGameSchedule.tsx',
    'src/app/screens/EventDetailsForm.tsx',
    'src/app/components/EventScheduleFields.tsx',
    'src/app/components/GameHeroCard.tsx',
    'src/app/scoring/OpenSideGate.tsx'
  ],
  stack: 'isolated',
  fixtures: ['tbd-opponent'],
  // It has the stack refuse requests, which every run on it would meet.
  exclusive: true,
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
  minutes: 8,
  guards: [],
  faults: ['blank-screen'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    withdraw,
    'create-game': createGame,
    'refused-save': refusedSave,
    'gate-refusal': gateRefusal,
    'first-play': firstPlay,
    proposals,
    practice,
    calendar,
    'time-zone': timeZone
  }
})
