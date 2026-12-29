import { expect } from 'chai'
import { after, before, beforeEach, describe, it } from 'mocha'

import { HttpError } from '../../common/errors'
import {
  type SeasonPlayersWorld,
  seasonPlayersWorld
} from '../../test/seasonPlayersWorld'
import { createAssessment } from '../assessments/service'
import { atomic } from '../db/atomic'
import { inSeason, removeFromSeason, takeOutOfSeason } from '../seasons/players'
import { readDraftBoard } from './board'
import { placementAction, type PlacementReview } from './publication'
import { createDraft, editDraftSetup, previewImport } from './setup'
import { changeDraftState, confirmPick } from './turns'

/** A season's drafts take their players from it, and share its picks. */
describe('the drafts of a season share its players', function () {
  this.timeout(90000)
  let w: SeasonPlayersWorld
  let made = 0
  let team: string
  let hank: string
  let willie: string
  let mookie: string

  const versionOf = async (id: string): Promise<number> =>
    (
      await w.db
        .selectFrom('league_drafts')
        .select('version')
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    ).version
  const edit = async (
    id: string,
    action: string,
    data: Record<string, unknown>
  ): Promise<{ version: number; added?: number }> =>
    await editDraftSetup(w.db, w.admin, w.league, id, {
      version: await versionOf(id),
      action,
      ...data
    })
  /** A draft of the spring with one team, whose picks the admin makes. */
  const draft = async (
    name: string,
    players: string[] = []
  ): Promise<string> => {
    const id = `draft-${++made}`
    await createDraft(w.db, w.admin, w.league, {
      id,
      seasonId: w.spring,
      name
    })
    await edit(id, 'teams', { teamIds: [team], proxyTeamIds: [team] })
    for (const userId of players) await edit(id, 'addPlayer', { userId })
    return id
  }
  const change = async (
    id: string,
    action: string,
    pickId?: string
  ): Promise<string> =>
    (
      await changeDraftState(w.db, w.admin, w.league, id, {
        version: await versionOf(id),
        action,
        pickId
      })
    ).state
  const pick = async (id: string, playerId: string): Promise<string> => {
    const pickId = `pick-${++made}`
    await confirmPick(w.db, w.admin, w.league, id, {
      version: await versionOf(id),
      pickId,
      playerId,
      teamId: team,
      proxy: true
    })
    return pickId
  }
  const board = async (
    id: string
  ): Promise<Awaited<ReturnType<typeof readDraftBoard>>> =>
    await readDraftBoard(w.db, w.admin, w.league, id)
  const poolOf = async (id: string): Promise<string[]> =>
    (
      await w.db
        .selectFrom('draft_players')
        .select('user_id')
        .where('draft_id', '=', id)
        .orderBy('user_id')
        .execute()
    ).map(row => row.user_id)
  const refusal = async (run: Promise<unknown>): Promise<string> => {
    try {
      await run
    } catch (error) {
      if (!(error instanceof HttpError)) throw error
      return `${error.status} ${error.message}`
    }
    return 'accepted'
  }

  before(async () => {
    w = await seasonPlayersWorld()
    team = await w.team('Demo Hawks', w.league, w.springDivision)
  })
  after(async () => {
    await w?.close()
  })
  beforeEach(async () => {
    await w.db.deleteFrom('draft_placements').execute()
    await w.db.deleteFrom('draft_picks').execute()
    await w.db.deleteFrom('memberships').execute()
    ;[hank, willie, mookie] = await w.people([
      'Hank Aaron',
      'Willie Mays',
      'Mookie Betts'
    ])
    await w.db.deleteFrom('season_players').execute()
    await w.add(w.spring, [hank, willie, mookie])
    // Made by the league itself, so it may place them on its teams.
    await w.db
      .insertInto('league_pool_identities')
      .values(
        [hank, willie, mookie].map(id => ({ user_id: id, league_id: w.league }))
      )
      .execute()
  })

  it('adds those chosen, or everybody but some, and never one on a team, in the draft or picked', async () => {
    await w.play(team, [mookie])
    const [ernie] = await w.people(['Ernie Banks'])
    await w.add(w.spring, [ernie])
    const id = await draft('Majors')
    expect(
      (await edit(id, 'addFromSeason', { playerIds: [hank, mookie] })).added
    ).equals(1)
    expect(await poolOf(id)).deep.equals([hank])
    const { added } = await edit(id, 'addFromSeason', {
      all: true,
      exceptIds: [ernie]
    })
    expect(added).equals(1)
    expect(await poolOf(id)).deep.equals([hank, willie].sort())
    // Picked in one draft, a player is offered to no other of the season.
    await change(id, 'start')
    await pick(id, hank)
    const other = await draft('Minors')
    expect((await edit(other, 'addFromSeason', { all: true })).added).equals(2)
    expect(await poolOf(other)).deep.equals([willie, ernie].sort())
    const [stranger] = await w.people(['Joe Torre'])
    for (const [data, expected] of [
      [{ playerIds: [stranger] }, '409 A player you chose is no longer'],
      [{ playerIds: [] }, '400 '],
      [{ all: true, playerIds: [hank] }, '400 ']
    ] as const)
      expect(await refusal(edit(other, 'addFromSeason', data))).match(
        new RegExp('^' + expected)
      )
  })

  it('puts whoever is added by hand or by an import in the season, all in the same writes', async () => {
    const lakes = await w.team('Demo Lakes', w.league)
    const people = await w.people(
      Array.from({ length: 40 }, (_, i) => `Player${i} Demo`)
    )
    await w.play(lakes, people)
    const id = await draft('Majors', [people[0]])
    expect([...(await inSeason(w.db, w.spring, people))]).deep.equals([
      people[0]
    ])
    // Taken out again: adding who is there already puts nobody back.
    await atomic(w.db, async trx => {
      await removeFromSeason(trx, w.spring, [people[0]])
    })
    await edit(id, 'addPlayer', { userId: people[0] })
    expect((await inSeason(w.db, w.spring, people)).size).equals(0)

    const day = `day-${++made}`
    await createAssessment(w.db, w.admin, w.league, {
      id: day,
      seasonId: w.spring,
      name: 'Saturday'
    })
    await w.db
      .updateTable('league_assessments')
      .set({ state: 'open' })
      .where('id', '=', day)
      .execute()
    await w.db
      .insertInto('assessment_players')
      .values(people.map(userId => ({ assessment_id: day, user_id: userId })))
      .execute()
    const importing = async (
      target: string,
      playerIds: string[]
    ): Promise<number> => {
      const version = await versionOf(target)
      const before = w.counted.statements
      await editDraftSetup(w.counting, w.admin, w.league, target, {
        action: 'import',
        version,
        assessmentIds: [day],
        sourceVersions: { [day]: 0 },
        playerIds
      })
      return w.counted.statements - before
    }
    const few = await importing(await draft('Ten'), people.slice(0, 2))
    const many = await importing(id, people)
    expect(many).equals(few)
    expect((await poolOf(id)).length).equals(40)
    expect((await inSeason(w.db, w.spring, people)).size).equals(40)
    const links = await w.db
      .selectFrom('draft_player_sources')
      .select('user_id')
      .where('draft_id', '=', id)
      .execute()
    expect(links).length(40)
  })

  it('imports only from an assessment of its own season', async () => {
    const day = `day-${++made}`
    await createAssessment(w.db, w.admin, w.league, {
      id: day,
      seasonId: w.fall,
      name: 'Fall day'
    })
    const id = await draft('Majors')
    expect(
      await refusal(
        previewImport(w.db, w.admin, w.league, id, { assessmentIds: [day] })
      )
    ).equals('400 Choose assessments of this draft’s season')
  })

  it('goes on importing from an assessment it has players of, whatever season that is in', async () => {
    // As the upgrade leaves a tryout that drafts of two divisions shared.
    const day = `day-${++made}`
    await createAssessment(w.db, w.admin, w.league, {
      id: day,
      seasonId: w.spring,
      name: 'Shared tryout'
    })
    await w.db
      .updateTable('league_assessments')
      .set({ state: 'open' })
      .where('id', '=', day)
      .execute()
    const [first, second] = await w.people(['Ernie Banks', 'Ron Santo'])
    await w.db
      .insertInto('assessment_players')
      .values(
        [first, second].map(userId => ({ assessment_id: day, user_id: userId }))
      )
      .execute()
    const id = await draft('Minors')
    const importing = async (userId: string): Promise<unknown> =>
      await edit(id, 'import', {
        assessmentIds: [day],
        sourceVersions: { [day]: 0 },
        playerIds: [userId]
      })
    await importing(first)
    await w.db
      .updateTable('league_assessments')
      .set({ season_id: w.fall })
      .where('id', '=', day)
      .execute()
    const review = await previewImport(w.db, w.admin, w.league, id, {
      assessmentIds: [day]
    })
    expect(review.players.map(p => p.userId).sort()).deep.equals(
      [first, second].sort()
    )
    await importing(second)
    expect(await poolOf(id)).includes(second)
    expect(
      await refusal(
        previewImport(w.db, w.admin, w.league, await draft('Third'), {
          assessmentIds: [day]
        })
      )
    ).equals('400 Choose assessments of this draft’s season')
  })

  it('shows a player picked in another draft as that draft’s, refuses the pick, and offers them again after the undo', async () => {
    const majors = await draft('Majors', [hank, willie])
    const minors = await draft('Minors', [hank, mookie])
    await change(majors, 'start')
    await change(minors, 'start')
    const taken = await pick(majors, hank)
    const seen = await board(minors)
    expect(seen.unavailablePlayerIds).deep.equals([hank])
    expect(seen.pickedElsewhere).deep.equals([
      { userId: hank, draft: { id: majors, name: 'Majors' } }
    ])
    expect((await board(majors)).pickedElsewhere).deep.equals([])
    expect(await refusal(pick(minors, hank))).equals('409 Picked in Majors')
    await change(majors, 'undo', taken)
    expect((await board(minors)).unavailablePlayerIds).deep.equals([])
    await pick(minors, hank)
    expect(await refusal(pick(majors, hank))).equals('409 Picked in Minors')
  })

  it('knows a player by every account they have had', async () => {
    const [closed] = await w.people(['Henry Aaron'])
    await w.add(w.spring, [closed])
    const majors = await draft('Majors', [closed, willie])
    const minors = await draft('Minors', [hank, mookie])
    await change(majors, 'start')
    await change(minors, 'start')
    await pick(majors, closed)
    await w.merge(closed, hank)
    expect((await board(minors)).pickedElsewhere).deep.equals([
      { userId: hank, draft: { id: majors, name: 'Majors' } }
    ])
    expect(await refusal(pick(minors, hank))).equals('409 Picked in Majors')
  })

  it('refuses to take a picked player out of the season’s draft, and shows an unpicked one unavailable', async () => {
    const majors = await draft('Majors', [hank, willie])
    await change(majors, 'start')
    await atomic(w.db, async trx => {
      await removeFromSeason(trx, w.spring, [hank])
    })
    const seen = await board(majors)
    expect(seen.unavailablePlayerIds).deep.equals([hank])
    expect(seen.pickedElsewhere).deep.equals([])
    expect(await refusal(pick(majors, hank))).equals(
      '409 No longer in this season'
    )
    // The last one available ends the draft.
    await pick(majors, willie)
    expect((await board(majors)).state).equals('finished')
    expect(
      await refusal(
        atomic(w.db, async trx => {
          await takeOutOfSeason(trx, w.spring, [willie])
        })
      )
    ).equals('409 Picked in Majors. Undo that pick first')
  })

  it('cannot start with everybody picked elsewhere, and a published draft still holds its players', async () => {
    const majors = await draft('Majors', [hank])
    await change(majors, 'start')
    await pick(majors, hank)
    const minors = await draft('Minors', [hank])
    const refused = '409 Add at least one team and one available player'
    expect(await refusal(change(minors, 'start'))).equals(refused)
    const review = (await placementAction(
      w.db,
      w.admin,
      w.league,
      majors,
      'publish'
    )) as PlacementReview
    await placementAction(w.db, w.admin, w.league, majors, 'publish', {
      version: review.version,
      token: review.token
    })
    expect((await board(majors)).state).equals('published')
    expect(await refusal(change(minors, 'start'))).equals(refused)
    // Nor can they leave the season, and nobody is told to undo the pick.
    expect(
      await refusal(
        atomic(w.db, async trx => {
          await takeOutOfSeason(trx, w.spring, [hank])
        })
      )
    ).equals('409 Picked in Majors, which is published')
  })

  it('publishes nobody who is picked in two drafts of the season, and passes the claim on', async () => {
    const [closed] = await w.people(['Henry Aaron'])
    await w.add(w.spring, [closed])
    const majors = await draft('Majors', [closed])
    const minors = await draft('Minors', [hank])
    const third = await draft('Rookies', [hank, mookie])
    for (const id of [majors, minors, third]) await change(id, 'start')
    const first = await pick(majors, closed)
    await pick(minors, hank)
    await w.merge(closed, hank)
    for (const [id, other] of [
      [majors, 'Minors'],
      [minors, 'Majors']
    ])
      expect(
        await refusal(placementAction(w.db, w.admin, w.league, id, 'publish'))
      ).equals(
        `409 Hank Aaron is also picked in ${other}. Undo one of the picks before publishing.`
      )
    // As the migration leaves a double: only the earlier pick claims.
    await w.db
      .updateTable('draft_picks')
      .set({ season_id: null })
      .where('draft_id', '=', minors)
      .execute()
    await change(majors, 'undo', first)
    const claims = await w.db
      .selectFrom('draft_picks')
      .select(['draft_id', 'season_id'])
      .where('season_id', 'is not', null)
      .execute()
    expect(claims).deep.equals([{ draft_id: minors, season_id: w.spring }])
    expect(await refusal(pick(third, hank))).equals('409 Picked in Minors')
    const review = (await placementAction(
      w.db,
      w.admin,
      w.league,
      minors,
      'publish'
    )) as PlacementReview
    expect(review.rows.map(row => row.playerId)).deep.equals([hank])
  })

  it('stands by a publishing review when another draft picks from its pool', async () => {
    const majors = await draft('Majors', [hank, willie])
    const minors = await draft('Minors', [willie, mookie])
    await change(majors, 'start')
    await change(minors, 'start')
    await pick(majors, hank)
    await change(majors, 'finish')
    const review = (await placementAction(
      w.db,
      w.admin,
      w.league,
      majors,
      'publish'
    )) as PlacementReview
    expect(review.unpicked).equals(1)
    await pick(minors, willie)
    await placementAction(w.db, w.admin, w.league, majors, 'publish', {
      version: review.version,
      token: review.token
    })
    expect((await board(majors)).state).equals('published')
  })
})
