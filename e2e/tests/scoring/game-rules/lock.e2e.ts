import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  expectIpride,
  openSession,
  readBack,
  rulesWorld,
  setLeagueLimit
} from './rulesApi'

/**
 * A game's Game Rules over the stack's API, from this process, signed in as
 * the `scoring-game` world's people: the rules a game resolves to are locked
 * at its first pitch, a save folded under rules the game no longer holds is
 * refused and rebased, readers are served them, and an app too old to know
 * them is told to update. No device or
 * browser is used, so every result is checked on the API's own answer.
 */

const SCORED = '/events'

/** A logged path without its query. */
const bare = (path: string): string => path.split('?')[0]

/** The league's home run limit before and after it changes, so games fold otherwise. */
const BEFORE = 1
const AFTER = 5

export default defineHarness({
  id: 'scoring/game-rules/lock',
  title:
    "A game's rules lock at its first pitch, refuse stale saves and are served to readers",
  kind: 'e2e',
  covers: [
    'src/server/gameRules/**',
    'src/server/routes/gameRules.ts',
    'src/server/events/postPlays.ts',
    'src/server/events/eventWrite.ts',
    'src/server/routes/groups.ts',
    'src/server/groups/publicSummary.ts',
    'src/server/routes/events.ts',
    'src/common/servedGameRules.ts'
  ],
  stack: 'isolated',
  fixtures: ['scoring-game'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 3,
  guards: [],
  faults: ['not-saved', 'wrong-data'],
  manual: false,
  scenarios: {
    'first-pitch-locks': async ctx => {
      const world = await rulesWorld(ctx, 'game-rules-lock.log')
      const game = world.games[0]
      await setLeagueLimit(world, BEFORE)
      await readBack(world, game, { limit: BEFORE, locked: false })
      const session = await openSession(world, game)
      expectIpride(session.rules(), BEFORE, "the session's rules")
      session.pitch('B')
      await session.flush()
      await readBack(world, game, { limit: BEFORE, locked: true })
      await setLeagueLimit(world, AFTER)
      // Locked at the first pitch: the league's change no longer reaches it.
      await readBack(world, game, { limit: BEFORE, locked: true })
      // An answer that comes after the first pitch is served what the game has.
      const choices = await world.call(
        'scorer',
        'PUT',
        `/games/${game}/rules/choices`,
        { homeRuns: 'lower' }
      )
      expect(choices.status, 'an answer after the first pitch').equals(200)
      expect(choices.body.locked, 'still locked').equals(true)
      expectIpride(choices.body.rules, BEFORE, "the answer's rules")
      expect(choices.body.rules.answer, 'no answer stored').equals(null)
      const stored = await world.call('scorer', 'GET', `/games/${game}/rules`)
      expect(stored.body, 'the rules read again').deep.equals(choices.body)
    },
    'stale-rules-refused': async ctx => {
      const world = await rulesWorld(ctx, 'game-rules-stale.log')
      const game = world.games[1]
      await setLeagueLimit(world, BEFORE)
      await readBack(world, game, { limit: BEFORE, locked: false })
      const session = await openSession(world, game)
      expectIpride(session.rules(), BEFORE, "the session's rules")
      session.pitch('B')
      await session.flush()
      await readBack(world, game, { limit: BEFORE, locked: true })
      // Another device takes the pitch back, which unlocks the game, the
      // league's rules change, and the game is scored again under them.
      const other = await openSession(world, game)
      other.undo()
      await other.flush()
      await readBack(world, game, { limit: BEFORE, locked: false })
      await setLeagueLimit(world, AFTER)
      const again = await openSession(world, game)
      expectIpride(again.rules(), AFTER, "the next session's rules")
      again.pitch('B')
      await again.flush()
      await readBack(world, game, { limit: AFTER, locked: true })
      const before = world.exchanges.length
      // The first session still holds the old rules: its next save is
      // refused, and it rebases.
      session.pitch('B')
      await session.flush()
      const saves = world.exchanges
        .slice(before)
        .filter(
          exchange =>
            exchange.method === 'POST' &&
            bare(exchange.path).endsWith(`/games/${game}${SCORED}`)
        )
      // The session may send its refused save again with its history, as
      // it does on any stale refusal, before it reads the game and rebases.
      expect(saves.length, 'the refused saves and the rebased one').within(2, 3)
      const refusals = saves.slice(0, -1)
      const rebased = saves[saves.length - 1]
      for (const refused of refusals) {
        expectIpride(refused.body.rules, BEFORE, 'the refused save')
        expect(refused.status, 'the refused save').equals(409)
        expect(refused.answer.code, 'the refusal').equals('conflict')
        expect(refused.answer.details.stale, 'the refusal').equals(true)
        expect(refused.answer.details.reason, 'the refusal').equals(
          'rulesChanged'
        )
        expectIpride(
          refused.answer.details.rules,
          AFTER,
          "the refusal's locked rules"
        )
      }
      const refusedAt = world.exchanges.indexOf(refusals[refusals.length - 1])
      const rebasedAt = world.exchanges.indexOf(rebased)
      expect(
        world.exchanges
          .slice(refusedAt, rebasedAt)
          .some(
            exchange =>
              exchange.method === 'GET' &&
              bare(exchange.path).endsWith(`/games/${game}`)
          ),
        'the game read again before the rebased save'
      ).equals(true)
      expectIpride(rebased.body.rules, AFTER, 'the rebased save')
      expect(rebased.status, 'the rebased save').equals(200)
      await readBack(world, game, { limit: AFTER, locked: true })
      const events = await world.call('scorer', 'GET', `/games/${game}/events`)
      expect(events.status, 'the plays read').equals(200)
      const pitches = (
        (events.body.currentPlay?.playEvents ?? []) as Array<{
          isPitch?: boolean
        }>
      ).filter(event => event.isPitch === true)
      expect(pitches.length, 'both pitches stored').equals(2)
      expectIpride(session.rules(), AFTER, "the session's rules")
    },
    'served-to-readers': async ctx => {
      const world = await rulesWorld(ctx, 'game-rules-served.log')
      const own = { set: 'ipride', homeRunLimit: 2 }
      const put = await world.call(
        'scorer',
        'PUT',
        `/groups/division/${world.division}`,
        { gameRules: own }
      )
      expect(put.status, "the division's rules saved").equals(200)
      for (const [path, name] of [
        [`/divisions/${world.division}`, /^Scoring Division /],
        [`/teams/${world.homeTeam}`, /^Hosts /]
      ] as const) {
        for (const who of ['viewer', 'scorer'] as const) {
          const read = await world.call(who, 'GET', path)
          expect(read.status, `${who} reads ${path}`).equals(200)
          expect(read.body.group?.name, `${who} reads its name`).match(name)
          const served = read.body.resolvedGameRules
          expect(served?.rules?.homeRunLimit, `${who}: the limit`).equals(2)
          expect(
            served.source.homeRunLimit,
            `${who}: where it came from`
          ).equals('division')
          expect(served.summary, `${who}: the summary`).a('string')
          if (who === 'viewer') {
            expect(
              read.body,
              'a member reads no stored rules'
            ).not.have.property('gameRules')
          } else {
            expect(
              read.body,
              'an administrator reads the stored rules'
            ).have.property('gameRules')
          }
        }
      }
      const division = await world.call(
        'scorer',
        'GET',
        `/divisions/${world.division}`
      )
      expect(
        division.body.gameRules,
        "the division's stored rules"
      ).deep.equals(own)
      const refused = await world.call(
        'viewer',
        'PUT',
        `/groups/division/${world.division}`,
        { gameRules: { set: 'baseball' } }
      )
      expect(refused.status, "a member's change").equals(403)
    },
    'older-app-updates': async ctx => {
      const world = await rulesWorld(ctx, 'game-rules-gate.log')
      const game = world.games[0]
      const plain = await world.call(
        'scorer',
        'GET',
        `/games/${game}${SCORED}`,
        undefined,
        8
      )
      expect(plain.status, 'a Baseball game at protocol 8').equals(200)
      await setLeagueLimit(world, BEFORE)
      await readBack(world, game, { limit: BEFORE, locked: false })
      const older = await world.call(
        'scorer',
        'GET',
        `/games/${game}${SCORED}`,
        undefined,
        8
      )
      expect(older.status, 'an app at protocol 8').equals(503)
      expect(older.body.details?.reason, 'an app at protocol 8').equals(
        'updateRequired'
      )
      expect(older.body.message, 'an app at protocol 8').equals(
        'Update TeamStation to score or replay this game.'
      )
      const current = await world.call(
        'scorer',
        'GET',
        `/games/${game}${SCORED}`,
        undefined,
        9
      )
      expect(current.status, 'an app at protocol 9').equals(200)
      await readBack(world, game, { limit: BEFORE, locked: false })
    }
  }
})
