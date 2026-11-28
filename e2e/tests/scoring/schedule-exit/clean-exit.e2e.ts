import { strict as assert } from 'node:assert'

import { navTab } from '../../../../src/test/navTab.e2e'
import { BlockedError } from '../../../core/result'
import { defineHarness } from '../../../core/spec'
import { stackSql } from '../../../rigs/coach/coachApp'
import { SCORER_ROLE, textOf } from '../../../rigs/scoring/scorerSheets'
import {
  beginRoster,
  playsOf,
  type Roster
} from '../roster-edit/player-settings.e2e'

/**
 * Leaving scoring from Schedule, on Safari on an iPhone and in the develop
 * app on one: Exit Current Game, twice, brings Schedule back to its list
 * with no scoring screen left behind; a play whose save the server refuses
 * for now leaves without asking, waits on the phone's queue, and is sent
 * once the server answers.
 */

/** The upcoming game's row on Schedule: the world's Owls at Hawks. */
const GAME_LABEL = '.*Owls.*'

/**
 * Taps the Schedule or Videos tab. The app finds it by its stable test id
 * (`tab-<id>`), and checks it is then selected; Safari exposes the web page
 * through native accessibility, where the tab is found by its label.
 */
async function tab(run: Roster, id: 'schedule' | 'videos'): Promise<void> {
  const { s } = run
  if (s.native) {
    await navTab(s.m, id)
    return
  }
  const label = id === 'schedule' ? 'Schedule' : 'Videos'
  await s.shown(`^${label}$`, 15000)
  const target = (await s.nodes())
    .filter(node => textOf(node) === label && node.bounds != null)
    .sort((a, b) => b.bounds!.y - a.bounds!.y)[0]?.bounds
  assert(target != null, `The ${label} tab is there`)
  await s.point(target.x + target.width / 2, target.y + target.height / 2)
}

async function enter(run: Roster): Promise<void> {
  const { m } = run.s
  await run.s.shown('^Upcoming$', 15000)
  await m.tapOn({ text: GAME_LABEL, timeout: 15000 })
  await m.tapOn({ text: '^Score$', timeout: 15000 })
  await m.tapOn({ text: '^Full game scoring$', timeout: 15000 })
  await run.s.shown('^Open scoring menu$', 15000)
}

async function exit(run: Roster): Promise<void> {
  await run.s.m.tapOn({ text: '^Open scoring menu$', timeout: 15000 })
  await run.s.m.tapOn({ text: '^Exit Current Game$', timeout: 15000 })
}

async function revisit(run: Roster): Promise<void> {
  await tab(run, 'videos')
  await tab(run, 'schedule')
}

/** The pitches the server's copy of the game holds. */
async function pitches(run: Roster): Promise<number> {
  const { storedRecordOf } =
    await import('../../../../src/common/scoring/gumbo')
  return playsOf(await run.book()).flatMap(
    play =>
      storedRecordOf(play)?.actions.filter(action => action.type === 'pitch') ??
      []
  ).length
}

async function schedule(run: Roster): Promise<void> {
  await run.s.shown('^Upcoming$', 15000)
  await run.s.m.assertVisible({ text: GAME_LABEL, timeout: 15000 })
  await run.s.m.assertNotVisible({ text: '^Open scoring menu$' })
}

export default defineHarness({
  id: 'scoring/schedule-exit/clean-exit',
  title:
    'Exit Current Game returns Schedule to its list, and keeps an unsent play on the queue',
  kind: 'e2e',
  covers: [
    'src/app/scoring/ScoringScreen.tsx',
    'src/app/screens/GamesFeedScreen.tsx',
    'src/app/sync/useOffline.ts'
  ],
  stack: 'isolated',
  fixtures: ['roster-edit'],
  // It sets the stack's fault server, which every scenario on the stack sees.
  exclusive: true,
  surfaces: {
    // The scoring screen draws the field in 3D: a GPU, so a physical iPhone.
    'web-safari-ios': {
      devices: [
        { role: SCORER_ROLE, needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    },
    'ios-app': {
      devices: [
        { role: SCORER_ROLE, needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  // The scenario sets and clears `api-500` itself, as setup.
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'exit-to-list': async ctx => {
      const run = await beginRoster(ctx)
      const { s } = run
      // Schedule lists a member's games: the scorer joins the home team.
      const { makeId } = await import('../../../../src/common/ids')
      await stackSql(
        ctx,
        "insert into memberships (id, user_id, team_id, role, is_player, joined_at) values ($1, $2, $3, 'member', false, now())",
        [makeId('membership'), run.world.accounts.scorer.userId, run.teams.home]
      )
      await s.open('')
      await tab(run, 'schedule')
      for (let cycle = 1; cycle <= 2; cycle++) {
        await enter(run)
        await exit(run)
        await revisit(run)
        await schedule(run)
        if (cycle === 1) await s.capture('schedule')
      }
      // A save the server refuses for now: leaving never waits on the
      // server, so Exit asks nothing (only a save refused for good does). The
      // play stays on the phone's queue, said in the bottom strip, and is
      // sent once the server answers again.
      const setFault = ctx.stack.setFault
      if (setFault == null)
        throw new BlockedError('needs a stack whose fault server can be set')
      await enter(run)
      const pitchesBefore = await pitches(run)
      await setFault('api-500')
      const faulted = Date.now()
      let cleared = 0
      try {
        await s.m.tapOn({ text: '^Ball$', timeout: 15000 })
        await exit(run)
        await s.m.assertNotVisible({ text: '^Discard and Exit$' })
        await s.shown('^Sending 1 edit…$', 15000)
        await revisit(run)
        await schedule(run)
      } finally {
        await setFault(null)
        cleared = Date.now()
      }
      // The queue's longest wait is 15 s and a fifth (BACKOFF_MS, JITTER in
      // src/app/sync/outbox.ts): 60 s holds three of them.
      try {
        await s.m.assertNotVisible({
          text: '^Sending 1 edit…$',
          timeout: 60000
        })
      } catch (error) {
        // Every save the proxy refused is a 500 in its errors; one sent
        // after the fault cleared leaves none, only the pitch in the book.
        const sends = ((await ctx.stack.serverErrors(faulted)) ?? [])
          .filter(
            row =>
              row.method === 'POST' &&
              /^\/api\/v1\/games\/[^/]+\/events$/.test(row.path)
          )
          .map(row => `${((row.at - faulted) / 1000).toFixed(1)} s`)
        const landed = (await pitches(run)) > pitchesBefore
        throw new Error(
          `${(error as Error).message}: the play's save was refused at ${sends.length === 0 ? 'no time' : sends.join(', ')} after the fault was set, ` +
            `which cleared at ${((cleared - faulted) / 1000).toFixed(1)} s; ` +
            (landed
              ? 'the pitch is in the server’s book, so a send after the clear landed and the strip is stale'
              : 'the pitch is not in the server’s book, so nothing was sent after the clear'),
          { cause: error }
        )
      }
      await schedule(run)
    }
  }
})
