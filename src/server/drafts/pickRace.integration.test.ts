import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import { HttpError } from '../../common/errors'
import {
  type SeasonPlayersWorld,
  seasonPlayersWorld
} from '../../test/seasonPlayersWorld'
import { lockPlayerEdits } from '../admin/people'
import { atomic } from '../db/atomic'
import { takeOutOfSeason } from '../seasons/players'
import { createDraft, editDraftSetup } from './setup'
import { changeDraftState, confirmPick, lockedDraft } from './turns'

/**
 * Two drafts of a season never hold the same player, however close together
 * they pick: each choice ends with one of them holding the player and the
 * other told where they are.
 */
describe('drafts of a season picking at the same moment', function () {
  this.timeout(120000)
  let w: SeasonPlayersWorld
  let team: string
  let made = 0

  const versionOf = async (id: string): Promise<number> =>
    (
      await w.db
        .selectFrom('league_drafts')
        .select('version')
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    ).version
  const started = async (name: string, players: string[]): Promise<string> => {
    const id = `race-${++made}`
    await createDraft(w.db, w.admin, w.league, {
      id,
      seasonId: w.spring,
      name
    })
    let version = 0
    for (const [action, data] of [
      ['teams', { teamIds: [team], proxyTeamIds: [team] }],
      ['addFromSeason', { playerIds: players }]
    ] as const)
      ({ version } = await editDraftSetup(w.db, w.admin, w.league, id, {
        version,
        action,
        ...data
      }))
    await changeDraftState(w.db, w.admin, w.league, id, {
      version,
      action: 'start'
    })
    return id
  }
  const pick = async (id: string, playerId: string): Promise<string> => {
    const pickId = `race-pick-${++made}`
    await confirmPick(w.db, w.admin, w.league, id, {
      version: await versionOf(id),
      pickId,
      playerId,
      teamId: team,
      proxy: true
    })
    return pickId
  }
  /** What each of these ends as: accepted, or the refusal's status and words. */
  const outcomes = async (runs: Array<Promise<unknown>>): Promise<string[]> =>
    (await Promise.allSettled(runs)).map(result => {
      if (result.status === 'fulfilled') return 'accepted'
      const error: unknown = result.reason
      if (!(error instanceof HttpError)) throw error
      return `${error.status} ${error.message}`
    })
  /** The drafts in which `userIds`, one person, stand picked. */
  const holders = async (userIds: string[]): Promise<string[]> =>
    (
      await w.db
        .selectFrom('draft_picks')
        .select('draft_id')
        .where('player_id', 'in', userIds)
        .where('undone_at', 'is', null)
        .execute()
    ).map(row => row.draft_id)
  const season = async (count: number): Promise<string[]> => {
    const people = await w.people(
      Array.from({ length: count }, (_, i) => `Player${++made} Demo${i}`)
    )
    await w.add(w.spring, people)
    return people
  }

  before(async () => {
    w = await seasonPlayersWorld()
    team = await w.team('Demo Hawks', w.league, w.springDivision)
  })
  after(async () => {
    await w?.close()
  })

  it('gives each of fifty players to one of the two, and tells the other where', async () => {
    const players = await season(52)
    const former = await season(25)
    // The majors hold half of them by an account that is merged since.
    const inMajors = players.map((id, i) => former[i] ?? id)
    const majors = await started('Majors', inMajors)
    const minors = await started('Minors', players)
    for (const [i, id] of former.entries()) await w.merge(id, players[i])
    const won = { [majors]: 0, [minors]: 0 }
    for (let i = 0; i < 50; i++) {
      const [first, second] = await outcomes([
        pick(majors, inMajors[i]),
        pick(minors, players[i])
      ])
      expect(
        [first, second].filter(end => end === 'accepted'),
        String(i)
      ).length(1)
      expect([first, second].find(end => end !== 'accepted')).equals(
        first === 'accepted' ? '409 Picked in Majors' : '409 Picked in Minors'
      )
      const held = await holders([inMajors[i], players[i]])
      expect(held).length(1)
      won[held[0]]++
    }
    expect(won[majors] + won[minors]).equals(50)
  })

  it('is held to one claim a player by the database itself', async () => {
    const [player, spare] = await season(2)
    const majors = await started('Majors', [player, spare])
    const minors = await started('Minors', [player, spare])
    await pick(majors, player)
    let refused: unknown
    try {
      await w.db
        .insertInto('draft_picks')
        .values({
          draft_id: minors,
          id: 'raw',
          season_id: w.spring,
          team_id: team,
          player_id: player,
          turn: 1,
          actor_id: w.admin.userId,
          proxy: true
        })
        .execute()
    } catch (error) {
      refused = error
    }
    expect((refused as { constraint: string }).constraint).equals(
      'draft_pick_season'
    )
  })

  it('ends an undo, a season removal and a merge beside a pick each in one state', async () => {
    const players = await season(24)
    const twins = await season(8)
    const majors = await started('Majors', [...players, ...twins])
    const minors = await started('Minors', players)
    for (let i = 0; i < 8; i++) {
      const [undone, taken, merged] = [i, i + 8, i + 16].map(at => players[at])
      const held = await pick(majors, undone)
      const [, again] = await outcomes([
        changeDraftState(w.db, w.admin, w.league, majors, {
          version: await versionOf(majors),
          action: 'undo',
          pickId: held
        }),
        pick(minors, undone)
      ])
      expect(await holders([undone])).deep.equals(
        again === 'accepted' ? [minors] : []
      )
      const [picked, removed] = await outcomes([
        pick(minors, taken),
        atomic(w.db, async trx => {
          await takeOutOfSeason(trx, w.spring, [taken])
        })
      ])
      expect([picked, removed].filter(end => end === 'accepted')).length(1)
      const [one, two] = await outcomes([
        pick(majors, twins[i]),
        pick(minors, merged),
        w.merge(twins[i], merged)
      ])
      // Two people when both were picked, or one held by one draft.
      expect([one, two]).includes('accepted')
    }
  })

  it('does not wait for another draft that is publishing', async () => {
    const [player, spare] = await season(2)
    const majors = await started('Majors', [spare])
    const minors = await started('Minors', [player, spare])
    let release = (): void => undefined
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    let holding = (): void => undefined
    const locked = new Promise<void>(resolve => {
      holding = resolve
    })
    // What a publish holds from its start to its end.
    const publishing = atomic(w.db, async trx => {
      await lockedDraft(trx, w.league, majors, true)
      await lockPlayerEdits(trx)
      holding()
      await held
    })
    await locked
    try {
      await pick(minors, player)
      expect(await holders([player])).deep.equals([minors])
    } finally {
      release()
      await publishing
    }
  })
})
