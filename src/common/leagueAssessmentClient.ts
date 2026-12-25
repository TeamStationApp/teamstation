import {
  asArray,
  asBoolean,
  asEither,
  asNull,
  asNumber,
  asObject,
  asOptional,
  asString,
  type Cleaner
} from 'cleaners'

import { asLiteral } from './asLiteral'
import type {
  EnrollmentDecision,
  RegistrationRow
} from './assessmentEnrollment'
import type { RatingDefinition } from './assessmentRubric'
import type {
  AssessmentDetail,
  AssessmentList,
  AssessmentPersonDetail,
  AssessmentResults,
  AssessmentState,
  AssessmentSummary
} from './leagueAssessments'
import { asSeasonRef, type SeasonPlayerChoice } from './seasons'

type Request = <T>(
  method: string,
  path: string,
  cleaner: Cleaner<T>,
  body?: unknown
) => Promise<T>
const nullableNumber = asEither(asNumber, asNull)
const nullableString = asEither(asString, asNull)
const person = { userId: asString, name: asString }
const player = {
  ...person,
  firstName: asString,
  lastName: asString,
  number: nullableNumber
}
const summary = {
  id: asString,
  leagueId: asString,
  season: asSeasonRef,
  name: asString,
  state: asLiteral('setup', 'open', 'closed'),
  version: asNumber,
  createdAt: asString,
  closedAt: nullableString,
  closedBy: nullableString,
  playerCount: asNumber,
  assessorCount: asNumber,
  assigned: asOptional(asBoolean)
}
const rating: Cleaner<RatingDefinition> = asObject({
  id: asString,
  letter: asString,
  name: asString,
  description: asString,
  type: asLiteral('integer', 'decimal', 'text', 'formula'),
  minimum: asOptional(nullableNumber),
  maximum: asOptional(nullableNumber),
  formula: asOptional(nullableString)
})
const asDetail: Cleaner<AssessmentDetail> = asObject({
  ...summary,
  rubric: asArray(rating),
  rubricLocked: asBoolean,
  canAdmin: asBoolean,
  assigned: asBoolean,
  myRatedPlayerCount: asOptional(asNumber),
  started: asBoolean,
  lastPlayerId: nullableString,
  lastRatingId: nullableString,
  players: asArray(asObject(player)),
  assessors: asArray(asObject(person))
})
/** Results as read, with what a poll sends back to ask only for a change. */
export type ReadResults = AssessmentResults & { token?: string }
const result: Cleaner<ReadResults> = asObject({
  // A server from before the token sends none.
  token: asOptional(asString),
  assessment: asDetail,
  players: asArray(
    asObject({
      ...player,
      observed: asNumber,
      combined: asObject(
        asObject({ value: nullableNumber, contributors: asNumber })
      ),
      observations: asArray(
        asObject({
          assessorId: asString,
          included: asBoolean,
          inclusionVersion: asNumber,
          scores: asObject(
            asObject({
              value: nullableNumber,
              reason: asOptional(asLiteral('missing', 'zero'))
            })
          ),
          note: nullableString,
          versions: asObject(asNumber)
        })
      )
    })
  )
})
const reg = asObject({
  rowKey: asString,
  firstName: asString,
  lastName: asString,
  number: nullableNumber,
  candidateId: asOptional(asString),
  birthDate: asEither(asNull, asOptional(asString)),
  review: asString,
  matches: asArray(
    asObject({
      userId: asString,
      name: asString,
      enrolled: asBoolean,
      sources: asOptional(asArray(asString)),
      number: nullableNumber
    })
  ),
  numberInUse: asBoolean,
  duplicateNumber: asBoolean,
  duplicateName: asBoolean
})
const page = asObject({
  items: asArray(
    asObject({ id: asString, name: asString, sources: asArray(asString) })
  ),
  nextCursor: nullableString
})
const people: Cleaner<{ people: AssessmentPersonDetail[] }> = asObject({
  people: asArray(
    asObject({
      userId: asString,
      avatarUrl: nullableString,
      associations: asString
    })
  )
})
const version = asObject({ version: asNumber })
const enc = encodeURIComponent
const collection = (league: string): string =>
  '/leagues/' + enc(league) + '/assessments'
const record = (league: string, id: string): string =>
  collection(league) + '/' + enc(id)
/** What narrows a list of a league's assessments or drafts. */
export interface ProgramFilter<State extends string> {
  /** Only those in this season. */
  season?: string
  /** Only those in one of these states. */
  state?: readonly State[]
}
/** `?season=s&state=a&state=b`, one state each asked for; nothing with none. */
export function programQuery({
  season,
  state = []
}: ProgramFilter<string>): string {
  const asked = [
    ...(season == null ? [] : ['season=' + enc(season)]),
    ...state.map(each => 'state=' + enc(each))
  ]
  return asked.length === 0 ? '' : '?' + asked.join('&')
}

/** The read of a league's assessments, or those of them `filter` keeps. */
export function assessmentsPath(
  league: string,
  filter: ProgramFilter<AssessmentState> = {}
): string {
  return collection(league) + programQuery(filter)
}
export const asAssessmentList: Cleaner<AssessmentList> = asObject({
  canAdmin: asBoolean,
  season: asOptional(asSeasonRef),
  assessments: asArray(asObject(summary))
})

// The request cleaners supply each endpoint's return type.
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
export function leagueAssessmentClient(request: Request) {
  return {
    /** The league's assessments, or those of them `filter` keeps. */
    list: async (
      league: string,
      filter: ProgramFilter<AssessmentState> = {}
    ): Promise<AssessmentList> =>
      await request('GET', assessmentsPath(league, filter), asAssessmentList),
    create: async (
      league: string,
      data: { id: string; seasonId: string; name: string; copyFrom?: string }
    ) =>
      await request(
        'POST',
        collection(league),
        asObject({ id: asString }),
        data
      ),
    detail: async (league: string, id: string) =>
      await request('GET', record(league, id), asDetail),
    /**
     * The assessment's results; with `players`, only those players' rows
     * (each sent as a repeated `player` filter).
     */
    results: async (league: string, id: string, players?: readonly string[]) =>
      await request(
        'GET',
        record(league, id) +
          '/results' +
          (players == null
            ? ''
            : '?' + players.map(player => 'player=' + enc(player)).join('&')),
        result
      ),
    /** The results, or null when nothing changed since those `token` came with. */
    resultsSince: async (
      league: string,
      id: string,
      token: string
    ): Promise<ReadResults | null> => {
      const answer = await request(
        'GET',
        record(league, id) + '/results?since=' + enc(token),
        asEither(asObject({ unchanged: asLiteral(true) }), result)
      )
      return 'unchanged' in answer ? null : answer
    },
    /** The assessment with every player, and of the readings only the caller's. */
    myResults: async (league: string, id: string) =>
      await request('GET', record(league, id) + '/results?assessor=me', result),
    /** Each added player's or assessor's picture and associations line. */
    people: async (
      league: string,
      id: string,
      role: 'player' | 'assessor'
    ): Promise<{ people: AssessmentPersonDetail[] }> =>
      await request(
        'GET',
        record(league, id) + '/people?role=' + enc(role),
        people
      ),
    update: async (
      league: string,
      id: string,
      data: {
        version: number
        name?: string
        state?: AssessmentSummary['state']
      }
    ) => await request('PATCH', record(league, id), version, data),
    rubric: async (
      league: string,
      id: string,
      data: { version: number; ratings: RatingDefinition[] }
    ) => await request('PUT', record(league, id) + '/rubric', version, data),
    participant: async (
      league: string,
      id: string,
      kind: 'players' | 'assessors',
      userId: string,
      remove: boolean,
      data: {
        version: number
        number?: number | null
        /** Removing a player: also delete their saved readings and notes. */
        discardEntries?: boolean
      }
    ) =>
      await request(
        remove ? 'DELETE' : 'PUT',
        record(league, id) + '/' + kind + '/' + enc(userId),
        version,
        data
      ),
    /** Adds players of the season: those named, or everybody but some. */
    addFromSeason: async (
      league: string,
      id: string,
      data: { version: number } & SeasonPlayerChoice
    ) =>
      await request(
        'POST',
        record(league, id) + '/season-players',
        asObject({ version: asNumber, added: asNumber }),
        data
      ),
    number: async (league: string, id: string, expected: number) =>
      await request(
        'POST',
        record(league, id) + '/numbering',
        asObject({ version: asNumber, numbered: asNumber }),
        { version: expected }
      ),
    entry: async (
      league: string,
      id: string,
      playerId: string,
      ratingId: string,
      value: number | string | null,
      expected: number,
      expectedAssessorId: string
    ) =>
      await request(
        'PUT',
        record(league, id) + '/entries/' + enc(playerId) + '/' + enc(ratingId),
        version,
        {
          version: expected,
          value,
          expectedAssessorId
        }
      ),
    include: async (
      league: string,
      id: string,
      playerId: string,
      assessorId: string,
      included: boolean,
      expected: number
    ) =>
      await request(
        'PUT',
        record(league, id) +
          '/inclusions/' +
          enc(playerId) +
          '/' +
          enc(assessorId),
        version,
        { version: expected, included }
      ),
    csv: async (league: string, id: string, q: URLSearchParams) =>
      await request(
        'GET',
        record(league, id) + '/results?' + q.toString(),
        asObject({ csv: asString })
      ),
    preview: async (league: string, id: string, rows: RegistrationRow[]) =>
      await request(
        'POST',
        record(league, id) + '/enrollment/preview',
        asObject({ rows: asArray(reg) }),
        { rows }
      ),
    enroll: async (
      league: string,
      id: string,
      key: string,
      rows: EnrollmentDecision[]
    ) =>
      await request(
        'POST',
        record(league, id) + '/enrollment/commit',
        version,
        { key, rows }
      ),
    search: async (
      league: string,
      role: 'player' | 'assessor',
      query: URLSearchParams
    ) => {
      // By its string: React Native's URLSearchParams copies another
      // instance's own fields, which adds a stray key the server refuses.
      const q = new URLSearchParams(query.toString())
      q.set('poolLeague', league)
      q.set('poolRole', role)
      return await request('GET', '/users?' + q.toString(), page)
    },
    priorTeams: async (league: string) =>
      await request(
        'GET',
        '/teams?poolLeague=' + enc(league),
        asArray(asObject({ id: asString, name: asString }))
      ),
    teams: async (league: string, season: string, query: URLSearchParams) => {
      const q = new URLSearchParams(query.toString())
      q.set('draftLeague', league)
      q.set('season', season)
      return await request('GET', '/teams?' + q.toString(), page)
    }
  }
}
