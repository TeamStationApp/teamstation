import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { openSession, readBack, rulesWorld, setLeaguePreset } from './rulesApi'

/**
 * A game's Game Rules over the stack's API, from this process, signed in as
 * the `scoring-game` world's people: the rules a game resolves to are locked
 * at its first pitch, a save folded under rules the game no longer holds is
 * refused and rebased, an administrator re-applies them, readers are served
 * them, and an app too old to know them is told to update. No device or
 * browser is used, so every result is checked on the API's own answer.
 */

const SCORED = '/events'

/** A logged path without its query. */
const bare = (path: string): string => path.split('?')[0]

/** iPride C and A differ in their home-run limits, 1 and 5, so they fold otherwise. */
const C = 'ipride.C'
const A = 'ipride.A'

export default defineHarness({
  id: 'scoring/game-rules/lock',
  title:
    "A game's rules lock at its first pitch, refuse stale saves, re-apply for an administrator and are served to readers",
  kind: 'e2e',
  covers: [
    'src/server/gameRules/**',
    'src/server/routes/gameRules.ts',
    'src/server/events/postPlays.ts',
    'src/server/events/eventWrite.ts',
    'src/server/routes/groups.ts',
    'src/server/groups/publicSummary.ts',
    'src/server/routes/seasons.ts',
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
      await setLeaguePreset(world, C)
      await readBack(world, game, { presetId: C, locked: false })
      const session = await openSession(world, game)
      expect(session.rules()?.presetId, "the session's rules").equals(C)
      session.pitch('B')
      await session.flush()
      await readBack(world, game, { presetId: C, locked: true })
      await setLeaguePreset(world, A)
      // Locked at the first pitch: the league's change no longer reaches it.
      await readBack(world, game, { presetId: C, locked: true })
      const choices = await world.call(
        'scorer',
        'PUT',
        `/games/${game}/rules/choices`,
        { homeRuns: 'lower' }
      )
      expect(choices.status, 'choices after the first pitch').equals(409)
      expect(choices.body.code, 'choices after the first pitch').equals(
        'conflict'
      )
    },
    'stale-rules-refused': async ctx => {
      const world = await rulesWorld(ctx, 'game-rules-stale.log')
      const game = world.games[1]
      await setLeaguePreset(world, C)
      await readBack(world, game, { presetId: C, locked: false })
      const session = await openSession(world, game)
      expect(session.rules()?.presetId, "the session's rules").equals(C)
      session.pitch('B')
      await session.flush()
      await readBack(world, game, { presetId: C, locked: true })
      await setLeaguePreset(world, A)
      const reapply = await world.call(
        'scorer',
        'POST',
        `/games/${game}/rules/reapply`
      )
      expect(reapply.status, 'the re-apply').equals(200)
      expect(reapply.body.rules.presetId, 'the re-applied rules').equals(A)
      const before = world.exchanges.length
      // The session still holds C: its next save is refused, and it rebases.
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
        expect(refused.body.rules?.presetId, 'the refused save').equals(C)
        expect(refused.status, 'the refused save').equals(409)
        expect(refused.answer.code, 'the refusal').equals('conflict')
        expect(refused.answer.details.stale, 'the refusal').equals(true)
        expect(refused.answer.details.reason, 'the refusal').equals(
          'rulesChanged'
        )
        expect(
          refused.answer.details.rules.presetId,
          "the refusal's locked rules"
        ).equals(A)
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
      expect(rebased.body.rules?.presetId, 'the rebased save').equals(A)
      expect(rebased.status, 'the rebased save').equals(200)
      await readBack(world, game, { presetId: A, locked: true })
      const events = await world.call('scorer', 'GET', `/games/${game}/events`)
      expect(events.status, 'the plays read').equals(200)
      const pitches = (
        (events.body.currentPlay?.playEvents ?? []) as Array<{
          isPitch?: boolean
        }>
      ).filter(event => event.isPitch === true)
      expect(pitches.length, 'both pitches stored').equals(2)
      expect(session.rules()?.presetId, "the session's rules").equals(A)
    },
    'reapply-by-admin': async ctx => {
      const world = await rulesWorld(ctx, 'game-rules-reapply.log')
      const game = world.games[0]
      await setLeaguePreset(world, C)
      await readBack(world, game, { presetId: C, locked: false })
      const session = await openSession(world, game)
      session.pitch('B')
      await session.flush()
      await readBack(world, game, { presetId: C, locked: true })
      await setLeaguePreset(world, A)
      const viewer = await world.call(
        'viewer',
        'POST',
        `/games/${game}/rules/reapply`
      )
      expect(viewer.status, "a member's re-apply").equals(403)
      await readBack(world, game, { presetId: C, locked: true }, 'viewer')
      const admin = await world.call(
        'scorer',
        'POST',
        `/games/${game}/rules/reapply`
      )
      expect(admin.status, "the administrator's re-apply").equals(200)
      expect(admin.body.locked, "the administrator's re-apply").equals(true)
      expect(admin.body.rules.presetId, 'the re-applied rules').equals(A)
      await readBack(world, game, { presetId: A, locked: true })
    },
    'served-to-readers': async ctx => {
      const world = await rulesWorld(ctx, 'game-rules-served.log')
      const override = { overrides: { homeRunLimit: 2 } }
      const put = await world.call(
        'scorer',
        'PUT',
        `/groups/division/${world.division}`,
        { gameRules: override }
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
          ).deep.equals({ level: 'division', kind: 'override' })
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
      ).deep.equals(override)
      const refused = await world.call(
        'viewer',
        'PUT',
        `/groups/division/${world.division}`,
        { gameRules: { preset: C } }
      )
      expect(refused.status, "a member's change").equals(403)
    },
    'older-app-updates': async ctx => {
      const world = await rulesWorld(ctx, 'game-rules-gate.log')
      const [game, baseball] = world.games
      const set = await world.call('scorer', 'PUT', `/games/${game}/rules`, {
        gameRules: { preset: C }
      })
      expect(set.status, "the game's own rules saved").equals(200)
      await readBack(world, game, { presetId: C, locked: false })
      const older = await world.call(
        'scorer',
        'GET',
        `/games/${game}${SCORED}`,
        undefined,
        7
      )
      expect(older.status, 'an app at protocol 7').equals(503)
      expect(older.body.details?.reason, 'an app at protocol 7').equals(
        'updateRequired'
      )
      expect(older.body.message, 'an app at protocol 7').equals(
        'Update TeamStation to score or replay this game.'
      )
      const current = await world.call(
        'scorer',
        'GET',
        `/games/${game}${SCORED}`,
        undefined,
        8
      )
      expect(current.status, 'an app at protocol 8').equals(200)
      const plain = await world.call(
        'scorer',
        'GET',
        `/games/${baseball}${SCORED}`,
        undefined,
        7
      )
      expect(plain.status, 'a Baseball game at protocol 7').equals(200)
      await readBack(world, game, { presetId: C, locked: false })
    }
  }
})
