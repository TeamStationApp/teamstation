import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import { HttpError } from '../../common/errors'
import type { DraftBoard } from '../../common/leagueDrafts'
import {
  type SeasonPlayersWorld,
  seasonPlayersWorld
} from '../../test/seasonPlayersWorld'
import { createAssessment } from '../assessments/service'
import type { Actor } from '../auth/sessions'
import { atomic } from '../db/atomic'
import { pollDraftBoard } from './board'
import { createDraft, editDraftSetup } from './setup'
import { changeDraftState, confirmPick, lockedDraft } from './turns'

/** An open board asks every few seconds: it reads again only what changed. */
describe('polling a draft’s board', function () {
  this.timeout(60000)
  let w: SeasonPlayersWorld
  let team: string
  let hank: string
  let willie: string
  let coach: Actor
  let id: string
  let other: string

  const versionOf = async (draft: string): Promise<number> =>
    (
      await w.db
        .selectFrom('league_drafts')
        .select('version')
        .where('id', '=', draft)
        .executeTakeFirstOrThrow()
    ).version
  const poll = async (
    actor: Actor,
    since?: unknown
  ): Promise<DraftBoard | { unchanged: true }> =>
    await pollDraftBoard(w.counting, actor, w.league, id, since)
  const whole = async (actor: Actor, since?: unknown): Promise<DraftBoard> => {
    const answer = await poll(actor, since)
    if ('unchanged' in answer) throw new Error('Nothing changed')
    return answer
  }
  const refusal = async (run: Promise<unknown>): Promise<number> => {
    try {
      await run
    } catch (error) {
      if (error instanceof HttpError) return error.status
      throw error
    }
    return 200
  }

  before(async () => {
    w = await seasonPlayersWorld()
    team = await w.team('Demo Hawks', w.league, w.springDivision)
    ;[hank, willie] = await w.people(['Hank Aaron', 'Willie Mays'])
    await w.add(w.spring, [hank, willie])
    const coachId = await w.person('Joe Torre', { login_enabled: true })
    coach = { userId: coachId, isAdmin: false, scopes: [] }
    await w.db
      .insertInto('scope_roles')
      .values({
        id: 'rol_poll_coach',
        user_id: coachId,
        scope_type: 'team',
        scope_id: team,
        role: 'coach',
        is_head_coach: true,
        granted_by: w.admin.userId
      })
      .execute()
    await createAssessment(w.db, w.admin, w.league, {
      id: 'poll-day',
      seasonId: w.spring,
      name: 'Saturday'
    })
    await w.db
      .insertInto('assessment_players')
      .values({ assessment_id: 'poll-day', user_id: hank })
      .execute()
    await w.db
      .insertInto('assessment_assessors')
      .values({ assessment_id: 'poll-day', user_id: w.admin.userId })
      .execute()
    await w.db
      .updateTable('league_assessments')
      .set({
        state: 'open',
        rubric: JSON.stringify([
          {
            id: 'arm',
            origin: 'poll-arm',
            letter: 'A',
            name: 'Arm',
            type: 'integer',
            description: '',
            minimum: 0,
            maximum: 5
          }
        ])
      })
      .where('id', '=', 'poll-day')
      .execute()
    await w.db
      .insertInto('assessment_entries')
      .values({
        assessment_id: 'poll-day',
        player_id: hank,
        assessor_id: w.admin.userId,
        rating_id: 'arm',
        reading: 1,
        version: 1
      })
      .execute()
    for (const name of ['Majors', 'Minors']) {
      const draft = `poll-${name}`
      await createDraft(w.db, w.admin, w.league, {
        id: draft,
        seasonId: w.spring,
        name
      })
      await editDraftSetup(w.db, w.admin, w.league, draft, {
        version: 0,
        action: 'teams',
        teamIds: [team],
        proxyTeamIds: [team]
      })
      await editDraftSetup(w.db, w.admin, w.league, draft, {
        version: 1,
        action: 'addFromSeason',
        all: true
      })
    }
    id = 'poll-Majors'
    other = 'poll-Minors'
    await w.db
      .insertInto('draft_player_sources')
      .values({ draft_id: id, assessment_id: 'poll-day', user_id: hank })
      .execute()
    for (const draft of [id, other])
      await changeDraftState(w.db, w.admin, w.league, draft, {
        version: await versionOf(draft),
        action: 'start'
      })
  })
  after(async () => {
    await w?.close()
  })

  it('is told that nothing changed, in fewer statements than a board takes', async () => {
    let from = w.counted.statements
    const board = await whole(w.admin)
    const read = w.counted.statements - from
    from = w.counted.statements
    expect(await poll(w.admin, board.token)).deep.equals({ unchanged: true })
    expect(w.counted.statements - from).lessThan(read / 2)
  })

  it('names the players to each reader as that reader may see them, from the same ratings', async () => {
    const namesFor = async (actor: Actor): Promise<string[]> =>
      (await whole(actor)).players.map(player => player.name).sort()
    // At the same moment, so that they share what is worked out.
    const [full, short] = await Promise.all([
      namesFor(w.admin),
      namesFor(coach)
    ])
    expect(full).deep.equals(['Hank Aaron', 'Willie Mays'])
    expect(short).deep.equals(['Hank A', 'Willie M'])
    const [mine, theirs] = [await whole(w.admin), await whole(coach)]
    expect(mine.players.map(p => p.combined)).deep.equals(
      theirs.players.map(p => p.combined)
    )
    expect(JSON.stringify(theirs)).not.contains('Aaron')
    // A token answers only for the reader it was sent to.
    expect((await whole(coach, mine.token)).players).length(2)
  })

  it('reads the board again after a rating, an inclusion, a league age cutoff, a pick here and a pick in another draft', async () => {
    const pick = async (draft: string, playerId: string): Promise<void> => {
      await confirmPick(w.db, w.admin, w.league, draft, {
        version: await versionOf(draft),
        pickId: `pick-${draft}`,
        playerId,
        teamId: team,
        proxy: true
      })
    }
    const changes: Array<[string, () => Promise<unknown>]> = [
      [
        'rating',
        async () =>
          await w.db
            .updateTable('assessment_entries')
            .set({ reading: 2, version: 2 })
            .where('assessment_id', '=', 'poll-day')
            .execute()
      ],
      [
        'inclusion',
        async () =>
          await w.db
            .insertInto('assessment_inclusions')
            .values({
              assessment_id: 'poll-day',
              player_id: hank,
              assessor_id: w.admin.userId,
              included: false,
              version: 1
            })
            .execute()
      ],
      [
        'cutoff',
        async () =>
          await w.db
            .updateTable('leagues')
            .set({ league_age_cutoff: '2027-08-31' })
            .where('id', '=', w.league)
            .execute()
      ],
      [
        'another draft',
        async () => {
          await pick(other, willie)
        }
      ],
      [
        'this draft',
        async () => {
          await pick(id, hank)
        }
      ]
    ]
    let board = await whole(w.admin)
    for (const [what, change] of changes) {
      expect(await poll(w.admin, board.token), what).deep.equals({
        unchanged: true
      })
      await change()
      const next = await whole(w.admin, board.token)
      expect({ ...next, token: '' }, what).not.deep.equals({
        ...board,
        token: ''
      })
      board = next
    }
    expect(board.pickedElsewhere).deep.equals([
      { userId: willie, draft: { id: other, name: 'Minors' } }
    ])
  })

  it('takes the same number of statements for forty teams and players as for a few', async () => {
    const cost = async (): Promise<number> => {
      const from = w.counted.statements
      await whole(w.admin)
      return w.counted.statements - from
    }
    // Its ratings are held after the first read of each size.
    await whole(w.admin)
    const few = await cost()
    const people = await w.people(
      Array.from({ length: 40 }, (_, i) => `Player${i} Demo`)
    )
    await w.add(w.spring, people)
    const teams: string[] = []
    for (let i = 0; i < 40; i++)
      teams.push(await w.team(`Demo Team ${i}`, w.league, w.springDivision))
    await w.db
      .insertInto('draft_players')
      .values(people.map(user => ({ draft_id: id, user_id: user })))
      .execute()
    await w.db
      .insertInto('draft_teams')
      .values(
        teams.map((teamId, i) => ({
          draft_id: id,
          team_id: teamId,
          position: i + 1
        }))
      )
      .execute()
    await whole(w.admin)
    expect(await cost()).equals(few)
    expect((await whole(w.admin)).teams).length(41)
  })

  it('does not wait for a write to the draft: the reader keeps their board, and has the new one after', async () => {
    const { token } = await whole(w.admin)
    let release = (): void => undefined
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    let holding = (): void => undefined
    const locked = new Promise<void>(resolve => {
      holding = resolve
    })
    const writing = atomic(w.db, async trx => {
      await lockedDraft(trx, w.league, id, true)
      await trx
        .updateTable('league_drafts')
        .set(eb => ({ name: 'Renamed', version: eb('version', '+', 1) }))
        .where('id', '=', id)
        .execute()
      holding()
      await held
    })
    await locked
    try {
      // Something else of the board has changed, and waits for the write too.
      await w.db
        .updateTable('assessment_entries')
        .set({ reading: 3, version: 3 })
        .where('assessment_id', '=', 'poll-day')
        .execute()
      expect(await poll(w.admin, token)).deep.equals({ unchanged: true })
    } finally {
      release()
      await writing
    }
    expect((await whole(w.admin, token)).name).equals('Renamed')
  })

  it('refuses a reader who lost the board, whatever token they hold, and a token that is none', async () => {
    const { token } = await whole(coach)
    for (const odd of ['', ['a', 'b']])
      expect(await refusal(poll(w.admin, odd))).equals(400)
    await w.db
      .deleteFrom('scope_roles')
      .where('id', '=', 'rol_poll_coach')
      .execute()
    expect(await refusal(poll(coach, token))).equals(404)
    expect(await refusal(poll(coach))).equals(404)
    expect(
      await refusal(
        pollDraftBoard(w.db, w.admin, w.league, 'no-such-draft', token)
      )
    ).equals(404)
  })
})
