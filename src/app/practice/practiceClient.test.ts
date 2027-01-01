import { expect } from 'chai'
import { asArray } from 'cleaners'
import { describe, it } from 'mocha'

import {
  asRosterCandidate,
  type ExistingPlayerAnswer,
  type RosterEntry
} from '../../common/api'
import { HttpError } from '../../common/errors'
import { userIdOfGumbo } from '../../common/userId'
import { candidate } from '../../test/fakeCandidateClient'
import { candidatesKey } from '../sync/documentKeys'
import {
  FREE_AGENTS,
  PLACEHOLDER_AWAY,
  PLACEHOLDER_HOME
} from './placeholderTeams'
import { PracticeClient } from './practiceClient'
import {
  PRACTICE_CREATED_ID_BASE,
  PRACTICE_GAME_ID,
  type PracticeTeam
} from './practiceGame'

const APP = { baseUrl: 'https://api.example.test/api/v1', token: 'session' }

const entry = (
  userId: string,
  gumboId: number | null,
  shortName: string
): RosterEntry => ({
  ...PLACEHOLDER_HOME.roster[0],
  userId,
  gumboId,
  shortName
})
const BETTS = userIdOfGumbo(7001)
const NUMBERLESS = userIdOfGumbo(7002)

/** A real team, one of whose two players has no number of his own. */
const REAL: PracticeTeam = {
  id: 'team-real',
  name: 'Ridgeview Dodgers',
  logoUrl: null,
  affiliations: 'Fall 2026',
  placeholder: false,
  roster: [
    entry(BETTS, 7001, 'Mookie Betts'),
    entry(NUMBERLESS, null, 'Freddie Freeman')
  ]
}

interface Asked {
  method: string
  url: URL
  authorization: string | null
}

function practice(
  away: PracticeTeam,
  home: PracticeTeam,
  answer: (url: URL) => Response = () => {
    throw new TypeError('no connection')
  }
): { client: PracticeClient; asked: Asked[] } {
  const asked: Asked[] = []
  const client = new PracticeClient(APP, away, home, {
    fetch: async (input, init) => {
      const url = new URL(input as string)
      asked.push({
        method: init?.method ?? 'GET',
        url,
        authorization: new Headers(init?.headers).get('authorization')
      })
      return answer(url)
    }
  })
  return { client, asked }
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })

async function refusal(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (caught: unknown) {
    return caught
  }
  throw new Error('Expected a refusal')
}

/** Whom an add put in the game. */
function entryIn(answer: ExistingPlayerAnswer): RosterEntry {
  if (!('entry' in answer)) throw new Error('Nobody was added')
  return answer.entry
}

const PLAYER = {
  firstName: 'Shohei',
  lastName: 'Ohtani',
  jersey: '17',
  positions: ['P' as const],
  bats: 'left' as const,
  throws: 'right' as const
}

describe('Practice Scoring client', function () {
  it('answers the game, its rosters and no default lineup from memory', async function () {
    const { client, asked } = practice(PLACEHOLDER_AWAY, PLACEHOLDER_HOME)
    expect(await client.game(PRACTICE_GAME_ID)).includes({
      id: PRACTICE_GAME_ID,
      awayTeamId: PLACEHOLDER_AWAY.id,
      homeTeamId: PLACEHOLDER_HOME.id
    })
    for (const team of [PLACEHOLDER_AWAY, PLACEHOLDER_HOME]) {
      const roster = await client.roster(team.id)
      expect(roster.map(each => each.shortName)).deep.equals(
        team.roster.map(each => each.shortName)
      )
      expect((await client.defaultLineup(team.id)).lineup).equals(null)
    }
    expect(asked).deep.equals([])
  })

  it('makes a new player with a reserved number, on a team or as a guest', async function () {
    const { client, asked } = practice(PLACEHOLDER_AWAY, PLACEHOLDER_HOME)
    const added = await client.createRosterPlayer(PLACEHOLDER_HOME.id, PLAYER)
    const guest = await client.createGuestPlayer(PRACTICE_GAME_ID, 'away', {
      ...PLAYER,
      lastName: ''
    })
    expect(added).includes({
      gumboId: PRACTICE_CREATED_ID_BASE,
      userId: userIdOfGumbo(PRACTICE_CREATED_ID_BASE),
      shortName: 'Shohei Ohtani',
      jersey: '17',
      bats: 'left',
      throws: 'right'
    })
    expect(added.positions).deep.equals(['P'])
    expect(guest).includes({
      gumboId: PRACTICE_CREATED_ID_BASE + 1,
      shortName: 'Shohei'
    })
    expect(asked).deep.equals([])
  })

  it('asks the server whether it takes dictation, as the person signed in', async function () {
    const { client, asked } = practice(PLACEHOLDER_AWAY, PLACEHOLDER_HOME, () =>
      json({
        status: 'ok',
        version: '1',
        database: 'ok',
        migrations: 1,
        dictation: true
      })
    )
    expect((await client.health()).dictation).equals(true)
    expect(asked.map(({ url }) => url.href)).deep.equals([
      `${APP.baseUrl}/health`
    ])
    expect(asked[0].authorization).equals('Bearer session')
  })

  it('throws on every other call, and sends none of them', async function () {
    const { client, asked } = practice(REAL, PLACEHOLDER_HOME)
    for (const call of [
      client.myRoles(),
      client.game('another-game'),
      client.roster('another-team'),
      client.gameLineups(PRACTICE_GAME_ID),
      client.createRosterPlayer('another-team', PLAYER),
      client.createGuestPlayer('another-game', 'home', PLAYER)
    ])
      expect(String(await refusal(call))).includes(
        'Practice scoring does not ask'
      )
    expect(asked).deep.equals([])
  })

  it('finds the free agents of a placeholder team without the server', async function () {
    const { client, asked } = practice(REAL, PLACEHOLDER_HOME)
    const ask = { teamId: PLACEHOLDER_HOME.id, gameId: PRACTICE_GAME_ID }
    const all = await client.rosterCandidates(ask)
    expect(all.map(row => row.shortName)).deep.equals(
      FREE_AGENTS.map(agent => agent.shortName)
    )
    const wanted = FREE_AGENTS[0]
    const some = await client.rosterCandidates({ ...ask, q: wanted.shortName })
    expect(some.map(row => row.userId)).deep.equals([wanted.userId])
    expect(asked).deep.equals([])
  })

  it('adds whom the server finds for a real team, asked as the sheet asked but for the game', async function () {
    const { client, asked } = practice(REAL, PLACEHOLDER_HOME, () =>
      json([
        candidate('Mookie Betts', { userId: BETTS, gumboId: 7001 }),
        candidate('Freddie Freeman', { userId: NUMBERLESS })
      ])
    )
    const rows = await client.rosterCandidates({
      teamId: REAL.id,
      gameId: PRACTICE_GAME_ID,
      q: 'e',
      capped: true,
      limit: 20
    })
    expect(
      asked.map(({ method, url }) => method + ' ' + url.search)
    ).deep.equals(['GET ?forTeam=team-real&q=e&capped=1&limit=20'])
    // Somebody already in the game answers to the id the game has him by.
    const roster = await client.roster(REAL.id)
    expect(rows.slice(-2).map(row => row.userId)).deep.equals(
      roster.map(each => each.userId)
    )
    expect(roster.map(each => each.gumboId)).deep.equals([
      7001,
      PRACTICE_CREATED_ID_BASE
    ])
  })

  for (const [title, answer] of [
    ['a refusal', () => json({ error: 'Not found' }, 404)],
    ['no connection', undefined]
  ] as const)
    it(`keeps the free agents after ${title}, and is not offline`, async function () {
      const { client, asked } = practice(REAL, PLACEHOLDER_HOME, answer)
      const rows = await client.rosterCandidates({ teamId: REAL.id })
      expect(rows).lengthOf(FREE_AGENTS.length)
      expect(asked).lengthOf(1)
      expect(client.offline).equals(false)
    })

  for (const [code, status] of [
    ['unauthorized', 401],
    ['rateLimited', 429],
    ['internal', 500]
  ] as const)
    it(`tells a search the server fails with ${status}, whoever it would match`, async function () {
      const { client } = practice(REAL, PLACEHOLDER_HOME, () =>
        json({ code, message: 'Failed' }, status)
      )
      for (const q of [FREE_AGENTS[0].shortName, 'nobody'])
        expect(
          await refusal(client.rosterCandidates({ teamId: REAL.id, q })),
          q
        ).includes({ code })
    })

  it('has the free agents to list before a search answers, and to add', async function () {
    const { client, asked } = practice(REAL, PLACEHOLDER_HOME)
    const listed = async (key: string): Promise<string[] | undefined> =>
      (await client.cached(key, asArray(asRosterCandidate)))?.map(
        row => row.userId
      )
    const known = await listed(candidatesKey(REAL.id))
    expect(known).lengthOf(FREE_AGENTS.length)
    expect(await listed(candidatesKey(PLACEHOLDER_HOME.id))).deep.equals(known)
    expect(await listed(candidatesKey('another-team'))).equals(undefined)
    expect(await listed('home.lists')).equals(undefined)
    const added = entryIn(
      await client.addExistingRosterPlayer(REAL.id, {
        userId: known![0],
        jersey: '4',
        positions: []
      })
    )
    expect(added.shortName).equals(FREE_AGENTS[0].shortName)
    expect(asked).deep.equals([])
  })

  it('does not hide an answer it cannot read', async function () {
    const { client } = practice(REAL, PLACEHOLDER_HOME, () => json([{}]))
    const caught = await refusal(client.rosterCandidates({ teamId: REAL.id }))
    expect(caught).not.instanceOf(HttpError)
  })

  it('keeps one number for somebody without one, through a second search and the add', async function () {
    const judge = candidate('Aaron Judge', { bats: 'right', throws: 'right' })
    const { client } = practice(REAL, PLACEHOLDER_HOME, () => json([judge]))
    const find = async (): Promise<string> =>
      (await client.rosterCandidates({ teamId: REAL.id })).at(-1)!.userId
    const userId = await find()
    // The first reserved number went to the player on the copied roster.
    expect(userId).equals(userIdOfGumbo(PRACTICE_CREATED_ID_BASE + 1))
    expect(await find()).equals(userId)
    const body = { userId, jersey: '99', positions: ['RF' as const] }
    const added = entryIn(await client.addExistingRosterPlayer(REAL.id, body))
    expect(added).includes({
      userId,
      gumboId: PRACTICE_CREATED_ID_BASE + 1,
      shortName: judge.shortName,
      jersey: '99',
      bats: 'right'
    })
    const guest = entryIn(
      await client.addExistingGuest(PRACTICE_GAME_ID, 'away', body)
    )
    expect(guest.gumboId).equals(added.gumboId)
    expect(await find()).equals(userId)
  })

  it('refuses to add somebody no search found', async function () {
    const { client } = practice(REAL, PLACEHOLDER_HOME)
    expect(
      String(
        await refusal(
          client.addExistingRosterPlayer(REAL.id, {
            userId: BETTS,
            jersey: null,
            positions: []
          })
        )
      )
    ).includes('its search found')
  })
})
