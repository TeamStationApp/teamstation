import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { eventually, readJson } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { clearSignInLimits } from '../../../rigs/coach/coachApp'
import { stackControl } from '../../../rigs/media/stackSpace'
import { cutNetwork, holdSearchSockets } from '../../../rigs/networkCut'
import { openWebScorer, type WebScorer } from '../../../rigs/scoring/webScorer'

/**
 * Home and away swapped with no signal behind a write the server will not
 * take: an existing player whose add it refuses, or anything while the
 * scorer may not score. Everything scored is sent once it can be, on the
 * right sides; a held game keeps its own; and a Reset and Swap that waited
 * never deletes what somebody else scored since.
 */

/** Owls who play for each side of the game here, beside those it has. */
const FALCONS = [
  'aaronJudge',
  'juanSoto',
  'shoheiOhtani',
  'bryceHarper',
  'treaTurner',
  'coreySeager',
  'marcusSemien',
  'joseAltuve'
]
const HERONS = [
  'alexBregman',
  'kyleTucker',
  'yordanAlvarez',
  'rafaelDevers',
  'peteAlonso',
  'franciscoLindor',
  'ronaldAcuna'
]

const count = (balls: number, strikes: number): string =>
  `[aria-label*=" ${balls} balls ${strikes} strikes"]`
const HELD = '[data-testid="heldGameMessage"]'
const SWAP_NOTICE = 'Home and away were swapped'

interface Swapping {
  ctx: HarnessContext
  world: FixtureManifest
  coach: WebScorer
  token: string
}

interface ServerGame {
  homeTeamId: string
  guestPlayers: Record<string, Array<{ shortName: string }>>
}
interface ServerEvents {
  generation: number
  currentPlay: { count: { balls: number; strikes: number } } | null
}

/** The world with nine players a side, its game open to the coach. */
async function begin(ctx: HarnessContext): Promise<Swapping> {
  const world = await ctx.fixture('existing-player')
  const control = stackControl(ctx)
  for (const [team, players] of [
    ['falcons', FALCONS],
    ['herons', HERONS]
  ] as const)
    await control.sql(
      'update memberships set team_id = $1 where team_id = $2 and user_id = any($3)',
      [world.ids[team], world.ids.owls, players.map(key => world.ids[key])]
    )
  await clearSignInLimits(ctx)
  const { signInTestAccount } =
    await import('../../../../src/test/passwordFixtures')
  const token = await signInTestAccount(
    `${ctx.stack.origin}/api/v1`,
    world.accounts.coach
  )
  const coach = await openWebScorer(ctx, 'coach', undefined, { world })
  await coach.go(`/games/${world.ids.game}/score`)
  await coach.page.waitForSelector('[aria-label="Open scoring menu"]', {
    timeout: 60000
  })
  await holdSearchSockets(coach.m)
  return { ctx, world, coach, token }
}

async function read<T>(s: Swapping, path: string): Promise<T> {
  return (await readJson(
    s.ctx.stack.origin,
    `/api/v1/games/${s.world.ids.game}${path}`,
    { headers: { authorization: `Bearer ${s.token}` } }
  )) as T
}

async function shown(
  { page }: WebScorer,
  css: string,
  timeout = 20000
): Promise<void> {
  await page.waitForSelector(css, { timeout })
}

async function says(
  { page }: WebScorer,
  text: string,
  timeout = 30000
): Promise<void> {
  await page.waitForFunction(
    `document.body.innerText.includes(${JSON.stringify(text)})`,
    { timeout }
  )
}

async function shot(s: Swapping, name: string): Promise<void> {
  await s.coach.m.takeScreenshot({ path: s.ctx.artifact(`${name}.png`) })
}

async function expectNotHeld({ coach }: Swapping): Promise<void> {
  expect(
    await coach.page.evaluate(
      `document.querySelector(${JSON.stringify(HELD)}) == null`
    ),
    'nothing is held'
  ).equals(true)
}

async function searchPlayer({ coach }: Swapping): Promise<void> {
  await coach.click('Add Existing Player')
  await coach.click('Search players')
  await coach.type('Mookie')
  await shown(coach, '[aria-label="Choose Mookie B"]', 30000)
}

/**
 * Finds Mookie Betts, an Owl, while there is still a signal: the phone then
 * lists them without one, each time the search opens.
 */
async function findPlayer(s: Swapping): Promise<void> {
  const { coach } = s
  await coach.click('Open scoring menu')
  await coach.click('Set Team Rosters')
  await coach.click('Home Team')
  await searchPlayer(s)
  await coach.click('Cancel')
}

/** Adds them to the Falcons, and saves the rosters with them in. */
async function addPlayer(s: Swapping): Promise<void> {
  const { coach } = s
  await searchPlayer(s)
  await coach.click('Choose Mookie B')
  await coach.click('Jersey Number')
  await coach.type('50')
  await coach.click('Add to Roster')
  await says(coach, 'Mookie B')
  await coach.click('Save Rosters')
  await shown(coach, '[aria-label="Ball"]:not([aria-disabled="true"])')
}

/** Meanwhile they join the Herons: the server refuses the coach's add. */
async function joinOpponents({ ctx, world }: Swapping): Promise<void> {
  await stackControl(ctx).sql(
    'update memberships set team_id = $1 where user_id = $2 and team_id = $3',
    [world.ids.herons, world.ids.mookieBetts, world.ids.owls]
  )
}

async function resetAndSwap({ coach }: Swapping): Promise<void> {
  await coach.click('Open scoring menu')
  await coach.click('Swap Home and Away')
  await coach.click('Reset and Swap')
  await shown(coach, count(0, 0))
}

/** Runs `work` while the coach may not score the game. */
async function withoutRight(
  { ctx, world }: Swapping,
  work: () => Promise<void>
): Promise<void> {
  const control = stackControl(ctx)
  const who = [world.accounts.coach.userId, world.ids.falcons]
  const { rows } = await control.sql(
    "update scope_roles set scope_id = 'team_none' where user_id = $1 and scope_id = $2 returning id",
    who
  )
  try {
    await work()
  } finally {
    await control.sql(
      'update scope_roles set scope_id = $1 where id = any($2)',
      [world.ids.falcons, (rows as Array<{ id: string }>).map(row => row.id)]
    )
  }
}

/** The game's own work held: a pitch refused, a Reset and Swap behind it. */
async function holdGame(s: Swapping): Promise<void> {
  const { coach } = s
  await cutNetwork(coach.m, true)
  await coach.click('Ball')
  await shown(coach, count(1, 0))
  await resetAndSwap(s)
  await coach.click('Called Strike')
  await shown(coach, count(0, 1))
  await withoutRight(s, async () => {
    await cutNetwork(coach.m, false)
    await shown(coach, HELD, 90000)
  })
}

/** The server's game: its home team, count and generation. */
async function expectServer(
  s: Swapping,
  home: 'falcons' | 'herons',
  balls: number,
  strikes: number,
  generation: number
): Promise<void> {
  await eventually(
    async () => {
      const game = await read<ServerGame>(s, '')
      const events = await read<ServerEvents>(s, '/events')
      expect(game.homeTeamId).equals(s.world.ids[home])
      expect(events.generation).equals(generation)
      expect(events.currentPlay?.count).include({ balls, strikes })
    },
    120000,
    1000
  )
}

/** One placeholder plays, for the Falcons and named after them. */
async function expectPlaceholder(s: Swapping): Promise<void> {
  const { guestPlayers } = await read<ServerGame>(s, '')
  const names = Object.values(guestPlayers)
    .flat()
    .map(guest => guest.shortName)
  expect(names).length(1)
  // A long name is cut to initials: Ridgeview Falcons, not Lakeside Herons.
  expect(names[0]).match(/^RF/i)
}

export default defineHarness({
  id: 'scoring/offline/swap-after-add',
  title:
    'Home and away swapped with no signal: everything is sent, or kept, and nobody loses plays',
  kind: 'e2e',
  covers: ['src/app/scoring/**', 'src/app/sync/**'],
  stack: 'isolated',
  fixtures: ['existing-player'],
  exclusive: false,
  surfaces: {
    // The scoring screen draws in 3D: the Mac's Chrome, with its GPU.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  // The scenarios cut each browser's own network themselves.
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'add-refused-then-swap': async ctx => {
      const s = await begin(ctx)
      const { coach } = s
      await findPlayer(s)
      await cutNetwork(coach.m, true)
      await addPlayer(s)
      await coach.click('Ball')
      await shown(coach, count(1, 0))
      await resetAndSwap(s)
      await coach.click('Ball')
      await coach.click('Called Strike')
      await shown(coach, count(1, 1))
      await joinOpponents(s)
      await cutNetwork(coach.m, false)
      await expectServer(s, 'herons', 1, 1, 1)
      await expectPlaceholder(s)
      await shown(coach, count(1, 1))
      await expectNotHeld(s)
      await shot(s, 'sent-after-swap')
    },
    'several-swaps': async ctx => {
      const s = await begin(ctx)
      const { coach } = s
      await findPlayer(s)
      await cutNetwork(coach.m, true)
      await addPlayer(s)
      for (let swap = 0; swap < 3; swap++) {
        await coach.click('Ball')
        await shown(coach, count(1, 0))
        await resetAndSwap(s)
      }
      await coach.click('Called Strike')
      await shown(coach, count(0, 1))
      await joinOpponents(s)
      await cutNetwork(coach.m, false)
      await expectServer(s, 'herons', 0, 1, 3)
      await expectPlaceholder(s)
      await expectNotHeld(s)
    },
    'held-second-scorer': async ctx => {
      const s = await begin(ctx)
      const { coach, world } = s
      await holdGame(s)
      const second = await openWebScorer(ctx, 'scorer', undefined, { world })
      await second.go(`/games/${world.ids.game}/score`)
      await shown(second, '[aria-label="Open scoring menu"]', 60000)
      await second.click('Ball')
      await expectServer(s, 'falcons', 1, 0, 0)
      // Their pitch is told to the held screen, which keeps its own.
      await new Promise(resolve => setTimeout(resolve, 3000))
      await shown(coach, HELD)
      await shown(coach, count(0, 1))
      expect(
        await coach.page.evaluate(
          `document.body.innerText.includes(${JSON.stringify(SWAP_NOTICE)})`
        )
      ).equals(false)
      await shot(s, 'held-second-scorer')

      await coach.click('Unsent changes')
      await coach.click('Try Again')
      await says(coach, "Not sent: This game's plays changed.", 60000)
      await expectServer(s, 'falcons', 1, 0, 0)
      await shot(s, 'held-plays-changed')

      await coach.click('Unsent changes')
      await coach.press(
        '[aria-label^="Use Server\'s Copy"]',
        "Use Server's Copy"
      )
      await coach.page.waitForSelector(HELD, { hidden: true, timeout: 30000 })
      await shown(coach, count(1, 0))
      await expectServer(s, 'falcons', 1, 0, 0)
    },
    'held-server-copy': async ctx => {
      const s = await begin(ctx)
      const { coach } = s
      await holdGame(s)
      // Taken at once: word of the coach's own swap can still be due, behind
      // the held notice. First it has faded from the page.
      await coach.page.waitForFunction(
        `!document.body.innerText.includes(${JSON.stringify(SWAP_NOTICE)})`,
        { timeout: 5000 }
      )
      await coach.m.evalBrowserScript({
        script: `window.__said = false; new MutationObserver(() => { if (document.body.innerText.includes(${JSON.stringify(SWAP_NOTICE)})) window.__said = true }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true }); return ''`
      })
      await coach.click('Unsent changes')
      await coach.press(
        '[aria-label^="Use Server\'s Copy"]',
        "Use Server's Copy"
      )
      await coach.page.waitForSelector(HELD, { hidden: true, timeout: 30000 })
      await shown(coach, count(0, 0))
      // A notice would come as the game opens again, or just after.
      await new Promise(resolve => setTimeout(resolve, 5000))
      expect(await coach.page.evaluate('window.__said')).equals(false)
      const game = await read<ServerGame>(s, '')
      expect(game.homeTeamId).equals(s.world.ids.falcons)
      expect((await read<ServerEvents>(s, '/events')).generation).equals(0)
    }
  }
})
