import { expect } from 'chai'

import type { TeamStationClient } from '../../../../src/common/api'
import type { FixtureManifest } from '../../../core/fixtures'
import type { HarnessContext } from '../../../core/spec'
import {
  label,
  type OfflinePhone,
  openOfflinePhone,
  pauseMs
} from '../../../rigs/platform/offlineScreens'
import { apiRequests, offlineSpec } from '../../../rigs/platform/offlineSpec'
import { clear, drop, whileShaped } from '../../../rigs/platform/phoneNetwork'
import { apiAs } from '../../../rigs/scoring/phoneScorer'
import { openStoredSession } from '../runners/scoringWorld'

/**
 * Reopen game on a phone, which keeps its own copy of a game it has opened:
 * a reopen replaces the finished copy with the game in progress, and with no
 * connection it is refused rather than queued.
 */

/** What the form says of a reopen with no connection (`OFFLINE_CREATE_MESSAGE`). */
const OFFLINE_MESSAGE = "Available when you're back online."
const OFFLINE_BANNER = /^offlineBanner$/

/** The scoring screen's account of the game: the score, the inning, the count. */
const SCORER_LINE =
  /\S.* \d+ · .* \d+ · \w+ \d+\w+ · \d+ balls \d+ strikes \d+ outs/

interface Reopening {
  phone: OfflinePhone
  client: TeamStationClient
  gameId: string
}

async function open(ctx: HarnessContext): Promise<Reopening> {
  const world: FixtureManifest = await ctx.fixture('reopen-games')
  const { client } = await apiAs(ctx, world.accounts.scorer)
  return {
    phone: await openOfflinePhone(ctx, 'scorer'),
    client,
    gameId: world.ids.recordedFinal
  }
}

/**
 * Scrolls the form down to a button and presses it. The form's last button
 * rests just clear of the floating tab bar, which this measures.
 */
async function press(phone: OfflinePhone, text: string): Promise<void> {
  const name = new RegExp(`^${text}$`)
  await phone.m.scrollUntilVisible({
    element: { text: `^${text}$` },
    direction: 'DOWN'
  })
  await pauseMs(500)
  let button = await phone.find(name)
  for (let i = 0; i < 3 && button != null; i++) {
    const tabs = await phone.find(/^tab-home$/)
    const { y = 0, height = 0 } = button.bounds ?? {}
    if (y + height <= (tabs?.bounds?.y ?? phone.screen.height)) break
    await phone.swipeUp(0.7, 0.45)
    button = await phone.find(name)
  }
  expect(button, text).not.equals(undefined)
  await phone.tapNode(button!)
  await pauseMs(700)
}

/** Opens Reopen game's confirmation from the gear on the game's page. */
async function openConfirmation({ phone, gameId }: Reopening): Promise<void> {
  await phone.openLink(`games/${gameId}`)
  await phone.tap(/^Event settings$/, 30000)
  expect(
    await phone.waitFor(/^Swap home and away$/, 30000),
    "the game's settings"
  ).not.equals(undefined)
  await press(phone, 'Reopen game')
  await phone.m.scrollUntilVisible({
    element: { text: '^Keep final$' },
    direction: 'DOWN'
  })
}

/** What the scoring screen says of the game, once it says `wanted`. */
async function scorerComesTo(
  phone: OfflinePhone,
  wanted: string
): Promise<void> {
  let last: string | undefined
  const end = Date.now() + 60000
  do {
    const nodes = await phone.nodes().catch(() => [])
    last = nodes
      .map(node => SCORER_LINE.exec(label(node))?.[0])
      .find(line => line != null)
    if (last === wanted) return
    await pauseMs(500)
  } while (Date.now() < end)
  expect(last, 'the scoring screen').equals(wanted)
}

/** The same account of the game the server holds. */
async function serverSays({ client, gameId }: Reopening): Promise<string> {
  const session = await openStoredSession(client, gameId)
  const line = session.state.liveData.linescore
  const { away, home } = session.state.gameData.teams
  return `${away.name} ${line.teams.away.runs} · ${home.name} ${line.teams.home.runs} · ${line.inningState} ${line.currentInningOrdinal} · ${line.balls} balls ${line.strikes} strikes ${line.outs} outs`
}

export default offlineSpec({
  id: 'scoring/end-game/reopen-game-phone',
  title:
    'A phone that holds a finished game reopens it onto the game in progress, and refuses to with no connection',
  covers: [
    'src/app/App.tsx',
    'src/app/screens/EventSettingsScreen.tsx',
    'src/app/screens/GameFormScreen.tsx',
    'src/app/sync/cachingClient.ts',
    'src/common/scoring/reopenEffect.ts',
    'src/server/games/reopenGame.ts'
  ],
  fixtures: ['reopen-games'],
  minutes: 10,
  scenarioNeeds: { offline: ['network-shaping'] },
  scenarios: {
    'stored-copy': async ctx => {
      const reopening = await open(ctx)
      const { phone, client, gameId } = reopening
      await phone.openLink(`games/${gameId}/score`)
      expect(
        await phone.waitFor(/^(Game over|Scoring is read-only)$/, 60000),
        'the finished game in scoring'
      ).not.equals(undefined)
      await openConfirmation(reopening)
      await press(phone, 'Confirm reopen')
      expect(
        await phone.waitFor(/^Ball$/, 60000),
        'the scoring controls'
      ).not.equals(undefined)
      await scorerComesTo(phone, await serverSays(reopening))
      expect(await phone.find(/^Game over$/), 'the finished copy').equals(
        undefined
      )
      await ctx.checkpoint(
        'reopened-on-the-phone',
        {
          expect: [{ text: '^Ball$' }],
          readBack: async () => {
            expect((await client.game(gameId)).status).equals('inProgress')
          }
        },
        phone.m
      )
    },
    offline: async ctx => {
      const reopening = await open(ctx)
      const { phone, client, gameId } = reopening
      await openConfirmation(reopening)
      let since = 0
      await whileShaped(phone.m, async () => {
        since = Date.now()
        await drop(phone.m)
        // Behind and back in front, the app asks the server and finds no
        // answer: from then on it knows that it is offline.
        await phone.m.pressKey({ key: 'home' })
        await pauseMs(2000)
        await phone.m.launchApp({ appId: phone.appId, stopApp: false })
        expect(
          await phone.waitFor(OFFLINE_BANNER, 90000),
          'the offline banner'
        ).not.equals(undefined)
        await press(phone, 'Confirm reopen')
        // The failure comes in above Save, over the card that stays open.
        await phone.m.scrollUntilVisible({
          element: { text: '^Reload game settings$' },
          direction: 'UP'
        })
        await ctx.checkpoint(
          'reopen-offline',
          { expect: [{ text: OFFLINE_MESSAGE }] },
          phone.m
        )
        await phone.m.scrollUntilVisible({
          element: { text: '^Confirm reopen$' },
          direction: 'DOWN'
        })
        await clear(phone.m)
        // Long enough for the app to come back online and send what it holds.
        await phone.gone(OFFLINE_BANNER, 60000)
        await pauseMs(10000)
      })
      const sent = (await apiRequests(ctx, since)).filter(
        ({ method, path }) => method === 'POST' && path.endsWith('/reopen')
      )
      expect(sent).deep.equals([])
      expect((await client.game(gameId)).status).equals('final')
    }
  }
})
