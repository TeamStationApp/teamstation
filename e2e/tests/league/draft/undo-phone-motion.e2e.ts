import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { launchAppFresh } from '../../../core/cloudPhone'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import {
  appLink,
  openInApp,
  pointAtStack
} from '../../../rigs/app/pointAtStack'
import { stripTabs } from '../../../rigs/app/tabPillPhone'
import {
  band,
  type Phone,
  placesIn,
  shownNodes,
  tapRow,
  turnOnPhone
} from '../../../rigs/league/draftTurn'
import { seedAgeRoom } from '../../../rigs/league/leagueAgeDraft'
import { label } from '../../../rigs/people/pinnedHeadLogic'
import { apiGet, apiSignIn } from '../../../rigs/platform/nodeActivity'

const SPEC = 'e2e/tests/league/draft/undo-phone-motion.e2e.ts'

/** How many picks and undos are recorded. */
const ROUNDS = 10

/** How many of a team's first pick, with its own pill chosen. */
const OWN_ROUNDS = 3

/** The page reads the board every 4 s, and the rows then ease for 220 ms. */
const SEEN_MS = 5500

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * The labels that stand whole between the header and what is docked below, and
 * above the lowest `room` of that band's height.
 */
async function inBand(m: Phone, room: number): Promise<string[]> {
  const nodes = await shownNodes(m)
  const { top, bottom } = band(nodes)
  const end = bottom - room * (bottom - top)
  return nodes
    .filter(n => n.bounds!.y > top && n.bounds!.y + n.bounds!.height < end)
    .map(n => label(n).trim())
}

/** The patterns of `wanted` that no label in the band matches. */
async function outOfView(
  m: Phone,
  wanted: string[],
  room = 0
): Promise<string[]> {
  const shown = await inBand(m, room)
  return wanted.filter(
    pattern => !shown.some(words => new RegExp(pattern).test(words))
  )
}

/** Waits until two reads of the page, half a second apart, agree. */
async function atRest(m: Phone): Promise<void> {
  let last = placesIn(await shownNodes(m))
  for (let attempt = 0; attempt < 20; attempt++) {
    await pause(500)
    const now = placesIn(await shownNodes(m))
    if (now === last) return
    last = now
  }
  throw new Error('The page did not come to rest')
}

/**
 * Scrolls down the page until all of `wanted` stand in the band together, with
 * `room` of the band's height free below them.
 */
async function bringIntoView(
  m: Phone,
  wanted: string[],
  room = 0
): Promise<void> {
  let missing = await outOfView(m, wanted, room)
  for (let attempt = 0; attempt < 24 && missing.length > 0; attempt++) {
    // Short steps, so that none takes the pool's end past the header.
    await m.swipe({ start: '45%, 60%', end: '45%, 50%', duration: 600 })
    await pause(400)
    missing = await outOfView(m, wanted, room)
  }
  expect(missing, 'not on the screen together').deep.eq([])
}

/** Taps the history's pill `name`, of a strip that shows all of `names`. */
async function tapPill(m: Phone, name: string, names: string[]): Promise<void> {
  const tabs = stripTabs(await shownNodes(m), names)
  expect(
    tabs.map(tab => tab.name),
    'the pills shown'
  ).deep.eq(names)
  const { x, y, width, height } = tabs[names.indexOf(name)].box
  await m.tapOn({
    point: `${Math.round(x + width / 2)},${Math.round(y + height / 2)}`
  })
}

/**
 * The league administrator watches a started draft on the phone while picks
 * are made and undone from outside, each recorded: the first, which opens the
 * history; a team's first with its own pill chosen, which swaps "No picks yet."
 * for its card; and then a second, made and undone `ROUNDS` times, whose player
 * leaves the end of the pool and comes back there as the pick's row opens and
 * closes below. One pick stands throughout, so the history never goes. The
 * recordings are judged frame by frame afterwards.
 */
async function undo(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const room = await seedAgeRoom(ctx, world)
  const ios = ctx.surface === 'ios-app'
  const appId = ctx.app(ios ? 'teamstation-ios' : 'teamstation-android')
  const m = await ctx.attach('phone', {
    platform: ios ? 'ios' : 'android',
    appId
  })
  const token = await apiSignIn(ctx, world.accounts.ada)
  const board = `/leagues/${world.ids.league}/drafts/${room.draft}`
  const read = async (): Promise<{
    version: number
    nextTeamId: string | null
  }> => {
    const answer = await apiGet(ctx, token, board)
    expect(answer.status, 'board read').eq(200)
    return answer.body as { version: number; nextTeamId: string | null }
  }
  const post = async (
    path: string,
    body: Record<string, unknown>
  ): Promise<void> => {
    const answer = await fetch(`${ctx.stack.origin}/api/v1${board}${path}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify(body)
    })
    expect(answer.status, path + ' ' + JSON.stringify(body)).eq(200)
  }
  const pick = async (playerId: string, pickId: string): Promise<void> => {
    const { version, nextTeamId } = await read()
    await post('/picks', {
      version,
      teamId: nextTeamId,
      playerId,
      pickId,
      proxy: true
    })
  }

  // The pool lists them by name: the last of those left stands next to the
  // history, so its row and its pick's are on the screen together.
  const [stands, returns, above] = [...room.players].sort((a, b) =>
    a.name < b.name ? 1 : a.name > b.name ? -1 : 0
  )
  const first = (name: string): string => name.split(' ')[0]
  const rowOf = (name: string): string =>
    `^Player details for ${first(name)}\\b`
  const older = `^1\\. ${first(stands.name)}\\b`
  const latest = `^2\\. ${first(returns.name)}\\b`

  await post('/state', { version: (await read()).version, action: 'start' })
  await launchAppFresh(m, { appId })
  await pointAtStack(m, ctx.stack.origin, appId)
  await ctx.signIn('ada', m)

  await openInApp(m, appId, appLink(room.path))
  await m.assertVisible({ text: '^Age draft$', timeout: 20000 })
  await turnOnPhone(m, 1, 'Demo Hawks')
  const log = [
    `$ npm run -s e2e -- run ${SPEC} --scenario undo --surface ${ctx.surface}`
  ]
  /** Records `act`, with `before` on the screen as it starts, then `after`. */
  const recorded = async (
    name: string,
    before: string[],
    after: string[],
    act: () => Promise<void>
  ): Promise<void> => {
    await atRest(m)
    expect(
      await outOfView(m, before),
      name + ', before: off the screen'
    ).deep.eq([])
    // Nothing reads the page meanwhile: a read holds up the frames it draws.
    const { startedAtMs } = await recordScreen(
      m,
      ctx.runDir,
      name,
      async () => {
        await pause(500)
        await act()
        await pause(SEEN_MS)
      }
    )
    expect(await outOfView(m, after), name + ', after: off the screen').deep.eq(
      []
    )
    log.push(`${name}: recorded from ${startedAtMs}`)
    writeFileSync(ctx.artifact('rounds.log'), log.join('\n') + '\n')
  }
  const settings = '^Draft settings$'
  // The first pick opens the history, and the card of the viewer's own turn
  // above the pool: what is below goes down by nearly half the band.
  await bringIntoView(
    m,
    [rowOf(returns.name), rowOf(stands.name), settings],
    0.47
  )
  await recorded(
    'first-pick',
    [rowOf(returns.name), rowOf(stands.name), settings],
    [rowOf(returns.name), older, settings],
    async () => {
      await pick(stands.id, 'phone-1')
    }
  )
  const undoPick = async (pickId: string): Promise<void> => {
    await post('/state', {
      version: (await read()).version,
      action: 'undo',
      pickId
    })
  }
  const pills = ['All', 'Demo Hawks', 'Draft Eagles']
  const none = '^No picks yet\\.$'
  await bringIntoView(m, [rowOf(above.name), rowOf(returns.name), settings])
  await tapPill(m, 'Draft Eagles', pills)
  await m.assertVisible({ text: none, timeout: 10000 })
  await bringIntoView(m, [rowOf(above.name), rowOf(returns.name), settings])
  for (let round = 1; round <= OWN_ROUNDS; round++) {
    const unpicked = [rowOf(above.name), rowOf(returns.name), none, settings]
    const picked = [rowOf(above.name), latest, settings]
    await recorded(`own-pick-0${round}`, unpicked, picked, async () => {
      await pick(returns.id, `phone-own-${round}`)
    })
    await recorded(`own-undo-0${round}`, picked, unpicked, async () => {
      await undoPick(`phone-own-${round}`)
    })
  }
  await tapPill(m, 'All', pills)
  await m.assertVisible({ text: older, timeout: 10000 })
  await bringIntoView(m, [rowOf(above.name), rowOf(returns.name), older])
  for (let round = 1; round <= ROUNDS; round++) {
    const at = String(round).padStart(2, '0')
    const unpicked = [rowOf(above.name), rowOf(returns.name), older]
    const picked = [rowOf(above.name), latest, older]
    await recorded(`pick-${at}`, unpicked, picked, async () => {
      await pick(returns.id, `phone-2-${round}`)
    })
    await recorded(`undo-${at}`, picked, unpicked, async () => {
      await undoPick(`phone-2-${round}`)
    })
    await m.assertNotVisible({ text: latest, timeout: 5000 })
  }

  // The one pick left is undone on the board itself, for its words. Its button
  // is above the pool, so the history is off the screen as it goes.
  await tapRow(m, '^Undo latest pick$')
  await m.assertVisible({ text: '^Confirm undo$', timeout: 15000 })
  await m.tapOn({ text: '^Confirm undo$' })
  await turnOnPhone(m, 1, 'Demo Hawks')
  await ctx.checkpoint(
    'no-pick-left',
    {
      expect: [
        { text: '^6 available · 0 picked$', timeout: 20000 },
        { text: '^Pick history$', absent: true }
      ]
    },
    m
  )
  await tapRow(m, rowOf(stands.name))
  await m.assertVisible({ text: '.*Original readings', timeout: 15000 })
  await m.tapOn({ text: '^Done$' })
}

export default defineHarness({
  id: 'league/draft/undo-phone-motion',
  title:
    'A pick made and undone on a phone moves the player’s row and the pick’s together, each recorded ten times',
  kind: 'e2e',
  covers: [
    'src/app/components/EasingRow.tsx',
    'src/app/components/Expanding.tsx',
    'src/app/components/MotionListCard.tsx',
    'src/app/drafts/DraftPool.tsx',
    'src/app/drafts/LeagueDraftScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'never' }]
    },
    'android-app': {
      devices: [{ role: 'phone', needs: ['android-phone'], simulator: 'never' }]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 25,
  guards: [],
  faults: ['app-crash'],
  manual: false,
  scenarios: { undo }
})
