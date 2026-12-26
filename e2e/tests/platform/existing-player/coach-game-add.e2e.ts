import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { keyboardShowing } from '../../../core/keyboard'
import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import {
  apiAs,
  boundsOf,
  flat,
  keyboardAwayForChoice,
  type Node,
  openRosters,
  phoneScreen,
  settle,
  signedInPhone,
  tap
} from '../../../rigs/platform/existingPlayerNative'
import { OFFLINE_LINE } from '../../../rigs/platform/offlineScreens'
import { clear, drop, whileShaped } from '../../../rigs/platform/phoneNetwork'

/**
 * An existing player added with the phone's link down, from Coach Game and
 * from the scoring screen's Set Team Rosters, on the TeamStation app: he is
 * listed at once, and who was told is said once the queued add reaches the
 * server. Each scenario seeds its own `existing-player` world and finds the
 * player online first, so the phone keeps him. The link is dropped through
 * Mason, and each recording runs from before that until the line has gone.
 *
 * Where things stood is compared last, so a run that fails there still has
 * the whole of its recording.
 */

const PLAYER = 'Mookie B'
/** His card on the roster, not the line that says he was added. */
const CARD = `${PLAYER}, .*`
const TOLD = new RegExp(`${PLAYER} was added\\. Their guardians were notified`)

/** How long the phone may take to find that its link is down, or back. */
const LINK_MS = 90000
/** How long the line that says who was told may stay up. */
const GONE_MS = 30000

type Box = NonNullable<Node['bounds']>

/** Where the node reading `pattern` is. */
async function placeOf(m: any, pattern: RegExp): Promise<Box> {
  const box = boundsOf(flat((await m.hierarchy()) as Node), pattern)
  if (box == null) throw new Error(`Nothing on screen reads ${String(pattern)}`)
  return box
}

/**
 * Taps the highest, or the lowest, node reading `label`: a sheet's Cancel is
 * above the one of the screen under it, and its button below its own title.
 */
async function tapOne(
  m: any,
  label: string,
  which: 'highest' | 'lowest'
): Promise<void> {
  const root = (await m.hierarchy()) as Node
  const screen = phoneScreen(root)
  const middles = flat(root)
    .filter(node =>
      [node.text, node.accessibilityText].some(said => said === label)
    )
    .flatMap(({ bounds }) =>
      bounds == null || bounds.height === 0
        ? []
        : [
            {
              x: Math.round(bounds.x + bounds.width / 2),
              y: Math.round(bounds.y + bounds.height / 2)
            }
          ]
    )
    .filter(
      ({ y }) => y > 0 && (screen == null || y < screen.y + screen.height)
    )
    .sort((a, b) => a.y - b.y)
  const point = which === 'highest' ? middles[0] : middles.at(-1)
  if (point == null) throw new Error(`No ${label} on screen`)
  await m.tapOn({ point: `${point.x},${point.y}`, retryTapIfNoChange: false })
  await settle(m)
}

/** Opens Add Existing Player from the roster and finds the player. */
async function findPlayer(ctx: HarnessContext, m: any): Promise<void> {
  await m.scrollUntilVisible({ element: { text: 'Add Existing Player' } })
  await tap(m, 'Add Existing Player')
  await tap(m, 'Search players')
  await m.inputText({ text: 'mookie' })
  await m.assertVisible({ text: `Choose ${PLAYER}`, timeout: 20000 })
  await keyboardAwayForChoice(ctx, m)
}

/** Finds him with the link up, so the phone keeps him, and closes the sheet. */
async function keepPlayer(ctx: HarnessContext, m: any): Promise<void> {
  await findPlayer(ctx, m)
  await tapOne(m, 'Cancel', 'highest')
  await m.assertVisible({ text: 'Add Existing Player', timeout: 15000 })
}

/** Adds him from the phone's own list, with the link down. */
async function addPlayer(ctx: HarnessContext, m: any): Promise<void> {
  await findPlayer(ctx, m)
  await tap(m, `Choose ${PLAYER}`)
  await m.assertVisible({ text: 'Add as Pool Player', timeout: 15000 })
  // The sheet opens on the jersey, whose keyboard can lie over its button.
  // On Android Back would close the sheet, so Enter ends the field there.
  if ((await keyboardShowing(m)) === true) {
    if (ctx.surface === 'ios-app') await m.hideKeyboard()
    else await m.pressKey({ key: 'Enter' })
    await settle(m)
  }
  await tapOne(m, 'Add to Roster', 'lowest')
  await m.scrollUntilVisible({ element: { text: CARD } })
}

/** The Falcons' roster, as the API has it, holds him. */
async function onServer(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<void> {
  const api = await apiAs(ctx, world.accounts.coach)
  await eventually(async () => {
    expect(
      JSON.stringify(
        await api(`/teams/${world.ids.falcons}/roster?includeFullNames=true`)
      )
    ).includes(world.ids.mookieBetts)
  }, 15000)
}

/** Where the screen's own control stood at three moments. */
interface Seen {
  online: Box
  told: Box
  after: Box
}

/**
 * Where the control `still` stood while the line saying who was told was up.
 * A toast stands five seconds and the scoring screen's line eight, so the
 * screen is read over and over until the line has gone. One reading holds both
 * the line and the control, and the last such is kept: by then Coach Game's
 * offline line, which eases shut over the control, has most likely ended.
 */
async function placeWhileTold(m: any, still: RegExp): Promise<Box> {
  let told: Box | undefined
  let failed: unknown
  let until = Date.now() + LINK_MS
  while (Date.now() < until) {
    let root: Node
    try {
      root = (await m.hierarchy()) as Node
    } catch (error) {
      // The link has just come back: a reading may fail, and the next not.
      failed = error
      await new Promise(resolve => setTimeout(resolve, 250))
      continue
    }
    const nodes = flat(root)
    const line = boundsOf(nodes, TOLD)
    const screen = phoneScreen(root)
    const shown =
      line != null &&
      (screen == null || line.y + line.height / 2 < screen.y + screen.height)
    if (!shown && told != null) return told
    const box = shown ? boundsOf(nodes, still) : undefined
    if (box == null) continue
    if (told == null) until = Date.now() + GONE_MS
    told = box
  }
  throw new Error(
    told == null
      ? `No reading held "${TOLD.source}" and ${String(still)} together`
      : `"${TOLD.source}" never went`,
    { cause: failed }
  )
}

/**
 * The add from before the link drops until its line has gone, recorded.
 * `still` is a control of the screen's own, which the line may not move;
 * `whileOffline` reads what else the screen shows with the link down.
 */
async function toldOnceSynced(
  ctx: HarnessContext,
  m: any,
  options: {
    name: string
    still: RegExp
    whileOffline?: () => Promise<void>
  }
): Promise<Seen> {
  const seen: Partial<Seen> = {}
  await recordScreen(m, ctx.runDir, options.name, async () => {
    seen.online = await placeOf(m, options.still)
    await drop(m)
    await addPlayer(ctx, m)
    await m.assertVisible({ text: OFFLINE_LINE, timeout: LINK_MS })
    await m.assertVisible({ text: CARD, timeout: 15000 })
    await settle(m)
    await options.whileOffline?.()
    await clear(m)
    seen.told = await placeWhileTold(m, options.still)
    await settle(m)
    seen.after = await placeOf(m, options.still)
  })
  return seen as Seen
}

/**
 * An iPhone reports whole points, and rounds the place of a control that never
 * moved a pixel one point apart between two readings: only that point passes.
 */
function stoodStill(box: Box, was: Box, what: string): void {
  for (const side of ['x', 'y', 'width', 'height'] as const)
    expect(box[side], `${what}: ${side}`).closeTo(was[side], 1)
}

function unmoved({ online, told, after }: Seen, what: string): void {
  stoodStill(told, online, `${what} with the line up`)
  stoodStill(after, online, `${what} once the add is in`)
}

export default defineHarness({
  id: 'platform/existing-player/coach-game-add',
  title:
    'A coach adds an existing player with no network, from Coach Game and from scoring, and is told who was notified once the add is sent, on the app',
  kind: 'e2e',
  covers: [
    'src/app/screens/CoachGameScreen.tsx',
    'src/app/scoring/ScoringNoticeBar.tsx',
    'src/app/sync/outbox.ts',
    'src/app/sync/useOffline.ts'
  ],
  stack: 'isolated',
  fixtures: ['existing-player'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [
        { role: 'phone', needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone', 'gpu'], simulator: 'never' }
      ]
    }
  },
  scenarioNeeds: {
    'told-after-offline': ['network-shaping'],
    'told-on-scoring-after-offline': ['network-shaping']
  },
  scenarioOn: {
    'told-on-scoring-after-offline': ['ios-app']
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'told-after-offline': async ctx => {
      const world = await ctx.fixture('existing-player')
      const { m, appId } = await signedInPhone(ctx, 'coach')
      await whileShaped(m, async () => {
        await openInApp(
          m,
          appId,
          appLink(`games/${world.ids.game}/coach/${world.ids.falcons}`)
        )
        await m.assertVisible({ text: 'Save Rosters', timeout: 60000 })
        await tap(m, '^Roster$')
        await keepPlayer(ctx, m)

        const pill = await toldOnceSynced(ctx, m, {
          name: 'coach-offline-add-told',
          still: /^Box Score$/,
          whileOffline: async () => {
            await m.assertNotVisible({ id: 'notice-toast', timeout: 3000 })
          }
        })
        await ctx.checkpoint('told-after-offline', {
          expect: [{ text: CARD }, { text: OFFLINE_LINE, absent: true }],
          readBack: async () => {
            await onServer(ctx, world)
          }
        })

        unmoved(pill, 'the Box Score pill')
      })
    },

    'told-on-scoring-after-offline': async ctx => {
      const world = await ctx.fixture('existing-player')
      const { m } = await signedInPhone(ctx, 'coach')
      await whileShaped(m, async () => {
        await openRosters(ctx, m, world)
        await tap(m, 'Home Team')
        await keepPlayer(ctx, m)
        const save = await toldOnceSynced(ctx, m, {
          name: 'scoring-offline-add-told',
          still: /^Save Rosters$/
        })
        await ctx.checkpoint('told-on-scoring-after-offline', {
          expect: [{ text: CARD }, { text: OFFLINE_LINE, absent: true }],
          readBack: async () => {
            await onServer(ctx, world)
          }
        })
        unmoved(save, 'Save Rosters')
      })
    }
  }
})
