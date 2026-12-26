import { appendFileSync, writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { TeamStationClient } from '../../../../src/common/api'
import type { ScoringSession } from '../../../../src/common/scoring/session'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import {
  phoneScreen,
  signedInPhone
} from '../../../rigs/platform/existingPlayerNative'
import {
  apiAs,
  centre,
  flatten,
  labelOf,
  type Node,
  sleep
} from '../../../rigs/scoring/phoneScorer'
import { openStoredSession } from '../runners/scoringWorld'

/**
 * A live game's Plays tab, opened on a phone again and again while the game
 * goes on: every time it opens at its newest play, its sections' strip under
 * the header, and stays at its end as the next one comes. The page's end is
 * asked for as the plays are laid out, which on a phone can be before they are
 * on the screen, so an opening fell short only now and then: one of them
 * proves little.
 *
 * An opening that falls short does not stop the run: all are named together.
 */

/** How many openings: enough to all but rule out a fault of 1 in 7. */
const OPENINGS = 20

const OPEN_MS = 60000
const ARRIVAL_MS = 15000
/** Past the glide to a new play, and the button's fade. */
const PLAYED_MS = 2000

interface Seen {
  /** The at-bats whose lines stand whole on the screen. */
  lines: number[]
  /** The button a page short of its end shows. */
  latest: boolean
  /** How far the middle of the sections' strip is below the header's Back. */
  strip?: number
}

/** The at-bat being played, as the server holds the game. */
function atBatOf(session: ScoringSession): number {
  const index = session.state.liveData.plays.currentPlay?.about.atBatIndex
  if (index == null) throw new Error('nobody is at bat in the stored game')
  return index
}

/** Strikes the batter out through the API, and answers the next at-bat. */
async function strikeOut(
  client: TeamStationClient,
  gameId: string
): Promise<number> {
  const { nextDecision } = await import('../../../../src/common/scoring/rules')
  const session = await openStoredSession(client, gameId)
  const batter = atBatOf(session)
  const take = (action: Parameters<ScoringSession['apply']>[0]): void => {
    const { problems } = session.apply(action)
    if (problems.length > 0)
      throw new Error(`${JSON.stringify(action)}: ${problems[0].message}`)
  }
  while (nextDecision(session.state) !== 'close')
    take({ type: 'pitch', call: 'S' })
  take({ type: 'gameFlow', kind: 'closePlay' })
  await session.flush()
  const next = atBatOf(await openStoredSession(client, gameId))
  if (next !== batter + 1) throw new Error(`at-bat ${next} follows ${batter}`)
  return next
}

async function openings(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('plays-game')
  const { client } = await apiAs(ctx, world.accounts.scorer)
  const { m, appId } = await signedInPhone(ctx, 'member')
  const gameId = world.ids.inProgress
  const faults: string[] = []
  const log = ctx.artifact('openings.log')
  writeFileSync(log, '')

  const seen = async (): Promise<Seen> => {
    const root = (await m.hierarchy()) as Node
    const height = phoneScreen(root)?.height ?? 0
    const nodes = flatten(root)
    const back = nodes.find(node => node.id === 'app-header-back')?.bounds
    const strip = nodes.find(node => labelOf(node) === 'Plays')?.bounds
    return {
      strip:
        back == null || strip == null
          ? undefined
          : Math.round(centre(strip).y - back.y - back.height),
      lines: nodes.flatMap(({ id, bounds }) => {
        const line = /^plays-line-(\d+)$/.exec(id ?? '')
        return line != null &&
          bounds != null &&
          bounds.height > 0 &&
          bounds.y >= 0 &&
          bounds.y + bounds.height <= height
          ? [Number(line[1])]
          : []
      }),
      latest: nodes.some(node => node.id === 'plays-latest')
    }
  }
  /** The page once `ready`, or as it last was when the time is up. */
  const waitFor = async (
    ready: (page: Seen) => boolean,
    ms: number
  ): Promise<Seen> => {
    const end = Date.now() + ms
    for (;;) {
      const page = await seen()
      if (ready(page) || Date.now() > end) return page
      await sleep(400)
    }
  }
  const check = async (what: string, atBat: number): Promise<void> => {
    await sleep(PLAYED_MS)
    const page = await seen()
    const short = page.latest || !page.lines.includes(atBat)
    const astray = page.strip == null || page.strip <= 0
    appendFileSync(
      log,
      `${new Date().toISOString()} ${what}: at-bat ${atBat}, ${JSON.stringify(page)}${short ? ' SHORT' : ''}${astray ? ' STRIP' : ''}\n`
    )
    if (!short && !astray) return
    if (short) faults.push(`${what}: at-bat ${atBat} is not at the page's end`)
    if (astray) faults.push(`${what}: the strip is not below the header`)
    writeFileSync(
      ctx.artifact(`${what.replaceAll(' ', '-')}.png`),
      await m.screenshot()
    )
  }

  let atBat = atBatOf(await openStoredSession(client, gameId))
  for (let n = 1; n <= OPENINGS; n++) {
    await openInApp(m, appId, appLink(`games/${gameId}?tab=plays`))
    const opened = await waitFor(page => page.lines.length > 0, OPEN_MS)
    if (opened.lines.length === 0)
      throw new Error(`opening ${n}: no play is shown`)
    await check(`opening ${n}`, atBat)
    atBat = await strikeOut(client, gameId)
    const next = atBat
    await waitFor(page => page.lines.includes(next), ARRIVAL_MS)
    await check(`play after opening ${n}`, atBat)
  }
  // In the message: chai cuts a list it compares.
  expect(
    faults.length,
    `of ${OPENINGS} openings and as many plays:\n${faults.join('\n')}`
  ).equals(0)
}

export default defineHarness({
  id: 'scoring/plays/opens-newest-phone',
  title:
    'A live game’s Plays tab opens at its newest play on a phone, twenty times over, and follows the play that comes after each',
  kind: 'e2e',
  covers: [
    'src/app/plays/**',
    'src/app/components/usePinnedHead.native.ts',
    'src/app/screens/GameScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['plays-game'],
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
  minutes: 15,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: { openings }
})
