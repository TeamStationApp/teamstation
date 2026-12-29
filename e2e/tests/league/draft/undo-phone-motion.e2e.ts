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
import { withReduceMotion } from '../../../rigs/app/tabBarMotion'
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

/** How many undos each scenario records. */
const ROUNDS = 10

/** The page reads the board every 4 s, and the rows then ease for 220 ms. */
const SEEN_MS = 5500

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** The labels that stand whole between the header and what is docked below. */
async function inBand(m: Phone): Promise<string[]> {
  const nodes = await shownNodes(m)
  const { top, bottom } = band(nodes)
  return nodes
    .filter(n => n.bounds!.y > top && n.bounds!.y + n.bounds!.height < bottom)
    .map(n => label(n).trim())
}

/** The patterns of `wanted` that no label in the band matches. */
async function outOfView(m: Phone, wanted: string[]): Promise<string[]> {
  const shown = await inBand(m)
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

/** Scrolls down the page until all of `wanted` stand in the band together. */
async function bringIntoView(m: Phone, wanted: string[]): Promise<void> {
  let missing = await outOfView(m, wanted)
  for (let attempt = 0; attempt < 24 && missing.length > 0; attempt++) {
    // Short steps, so that none takes the pool's end past the header.
    await m.swipe({ start: '45%, 60%', end: '45%, 50%', duration: 600 })
    await pause(400)
    missing = await outOfView(m, wanted)
  }
  expect(missing, 'not on the screen together').deep.eq([])
}

type SettingsNode = Awaited<ReturnType<typeof shownNodes>>[number] & {
  checked?: boolean
}

/** Android's own "Remove animations" switch, opened from Settings' first page. */
async function animationsSwitch(
  m: Phone
): Promise<{ on: boolean; point: string }> {
  const words = '^Remove animations$'
  const shows = async (): Promise<boolean> =>
    await m.assertVisible({ text: words, timeout: 1500 }).then(
      () => true,
      () => false
    )
  await m.launchApp({ appId: 'com.android.settings', stopApp: true })
  if (!(await shows())) {
    for (const text of ['^Accessibility$', '^Colou?r and motion$']) {
      await m.scrollUntilVisible({
        element: { text },
        direction: 'DOWN',
        timeout: 20000
      })
      await m.tapOn({ text })
    }
    await m.scrollUntilVisible({
      element: { text: words },
      direction: 'DOWN',
      timeout: 20000
    })
  }
  const nodes: SettingsNode[] = await shownNodes(m)
  const title = nodes.find(n => label(n).trim() === 'Remove animations')?.bounds
  // The row's switch is the one nearest its title, up or down the page.
  const [nearest] = nodes
    .filter(n => n.id?.endsWith('switch_widget') === true)
    .map(n => ({ node: n, away: Math.abs(n.bounds!.y - (title?.y ?? 0)) }))
    .sort((a, b) => a.away - b.away)
  const box = nearest?.node.bounds
  if (title == null || box == null || nearest.node.checked == null)
    throw new Error('Could not read the Remove animations switch')
  return {
    on: nearest.node.checked,
    point:
      Math.round(box.x + box.width / 2) +
      ',' +
      Math.round(box.y + box.height / 2)
  }
}

/**
 * `withReduceMotion` for an Android phone: turns "Remove animations" on in
 * its own Settings, and puts it back as it was found whatever `action` does.
 */
async function withAnimationsRemoved(
  m: Phone,
  appId: string,
  action: () => Promise<void>
): Promise<void> {
  const original = await animationsSwitch(m)
  const set = async (on: boolean): Promise<void> => {
    const now = await animationsSwitch(m)
    if (now.on !== on) await m.tapOn({ point: now.point })
    expect((await animationsSwitch(m)).on, 'Remove animations').eq(on)
    await m.launchApp({ appId, stopApp: false })
  }
  try {
    await set(true)
    await action()
  } finally {
    await set(original.on)
  }
}

/**
 * The league administrator watches a started draft on the phone while its
 * latest pick is made and undone from outside, `ROUNDS` times, each undo
 * recorded: the player's row comes back at the end of the pool as the pick's
 * row closes below it. One pick stands throughout, so the history never goes.
 * The recordings are judged frame by frame afterwards.
 */
async function undos(ctx: HarnessContext, reduced: boolean): Promise<void> {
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
  const [stands, ...rest] = room.players
  const [returns, above] = [...rest].sort((a, b) =>
    a.name < b.name ? 1 : a.name > b.name ? -1 : 0
  )
  const first = (name: string): string => name.split(' ')[0]
  const rowOf = (name: string): string =>
    `^Player details for ${first(name)}\\b`
  const older = `^1\\. ${first(stands.name)}\\b`
  const latest = `^2\\. ${first(returns.name)}\\b`

  await post('/state', { version: (await read()).version, action: 'start' })
  await pick(stands.id, 'phone-1')
  await launchAppFresh(m, { appId })
  await pointAtStack(m, ctx.stack.origin, appId)
  await ctx.signIn('ada', m)

  const rounds = async (): Promise<void> => {
    await openInApp(m, appId, appLink(room.path))
    await m.assertVisible({ text: '^Age draft$', timeout: 20000 })
    await turnOnPhone(m, 2, 'Draft Eagles')
    const log = [
      `$ npm run -s e2e -- run ${SPEC} --scenario ${reduced ? 'undo-reduced-motion' : 'undo'} --surface ${ctx.surface}`
    ]
    for (let round = 1; round <= ROUNDS; round++) {
      await pick(returns.id, `phone-2-${round}`)
      await pause(SEEN_MS)
      if (round === 1)
        await bringIntoView(m, [rowOf(above.name), latest, older])
      await atRest(m)
      expect(
        await outOfView(m, [rowOf(above.name), latest, older]),
        `round ${round}, before the undo: off the screen`
      ).deep.eq([])
      const name = `undo-${reduced ? 'reduced-' : ''}${String(round).padStart(2, '0')}`
      // Nothing reads the page meanwhile: a read holds up the frames it draws.
      const { startedAtMs } = await recordScreen(
        m,
        ctx.runDir,
        name,
        async () => {
          await pause(500)
          await post('/state', {
            version: (await read()).version,
            action: 'undo',
            pickId: `phone-2-${round}`
          })
          await pause(SEEN_MS)
        }
      )
      expect(
        await outOfView(m, [rowOf(returns.name), older]),
        `round ${round}, after the undo: off the screen`
      ).deep.eq([])
      await m.assertNotVisible({ text: latest, timeout: 5000 })
      log.push(`${name}: recorded from ${startedAtMs}`)
      writeFileSync(
        ctx.artifact(`undo${reduced ? '-reduced' : ''}-rounds.log`),
        log.join('\n') + '\n'
      )
    }
  }

  if (reduced) {
    if (ios) await withReduceMotion(m, appId, rounds)
    else await withAnimationsRemoved(m, appId, rounds)
    return
  }
  await rounds()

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
    'A pick undone on a phone brings the player back to the pool as its row leaves the history, recorded ten times',
  kind: 'e2e',
  covers: [
    'src/app/components/EasingRow.tsx',
    'src/app/components/MotionListCard.tsx',
    'src/app/drafts/DraftPool.tsx',
    'src/app/drafts/LeagueDraftScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
  exclusive: false,
  // Not `appearance`, though one scenario turns Reduce Motion on: that asks
  // Mason to set it and put it back, which it offers for hardly any phone.
  // This test does both itself, in the phone's own Settings.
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
  minutes: 14,
  guards: [],
  faults: ['app-crash'],
  manual: false,
  scenarios: {
    undo: async ctx => {
      await undos(ctx, false)
    },
    'undo-reduced-motion': async ctx => {
      await undos(ctx, true)
    }
  }
})
