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
import { asLeagueAgeCutoff } from './leagueAge'
import { type ProgramFilter, programQuery } from './leagueAssessmentClient'
import type {
  DraftBoard,
  DraftChoices,
  DraftDivision,
  DraftList,
  DraftPickOrder,
  DraftSummary,
  DraftTeamPage,
  ImportPreview
} from './leagueDrafts'
import { asSeasonRef } from './seasons'

type Request = <T>(
  method: string,
  path: string,
  cleaner: Cleaner<T>,
  body?: unknown
) => Promise<T>
const state = asLiteral('setup', 'live', 'paused', 'finished', 'published')
const summary = {
  id: asString,
  name: asString,
  leagueId: asString,
  season: asSeasonRef,
  state,
  version: asNumber,
  // A server from before pick orders ran every draft round robin.
  pickOrder: asOptional(asLiteral('snake', 'round_robin'), 'round_robin')
}
const nullableNumber = asEither(asNull, asNumber)
const nullableText = asEither(asNull, asString)
const metric = asObject({
  id: asString,
  name: asString,
  sources: asArray(
    asObject({
      assessmentId: asString,
      assessmentName: asString,
      definitionKey: asOptional(asString),
      rating: asObject({
        id: asString,
        letter: asString,
        name: asString,
        description: asString,
        type: asLiteral('integer', 'decimal', 'text', 'formula'),
        formula: asOptional(nullableText),
        minimum: asOptional(nullableNumber),
        maximum: asOptional(nullableNumber)
      })
    })
  )
})
const board: Cleaner<DraftBoard> = asObject({
  ...summary,
  token: asOptional(asString),
  canAdmin: asBoolean,
  unavailablePlayerIds: asOptional(asArray(asString), () => []),
  pickedElsewhere: asOptional(
    asArray(asObject({ userId: asString, draft: asSeasonRef })),
    () => []
  ),
  mappingWarnings: asOptional(asArray(asString), () => []),
  seasonYear: asOptional(asNumber),
  leagueAgeCutoff: asEither(asNull, asOptional(asLeagueAgeCutoff)),
  nextTeamId: nullableText,
  teams: asArray(
    asObject({
      teamId: asString,
      name: asString,
      managerId: nullableText,
      managerName: nullableText,
      affiliated: asOptional(asBoolean),
      allowProxy: asBoolean
    })
  ),
  picks: asArray(
    asObject({
      id: asString,
      teamId: asString,
      playerId: asString,
      originalPlayerId: asOptional(asString),
      turn: asNumber,
      at: asString,
      actorId: asString,
      proxy: asBoolean,
      undoneAt: nullableText,
      undoneBy: nullableText
    })
  ),
  mappings: asArray(
    asObject({
      assessmentId: asString,
      ratingId: asString,
      targetAssessmentId: asString,
      targetRatingId: asString,
      sourceDefinition: asOptional(asString),
      targetDefinition: asOptional(asString)
    })
  ),
  metrics: asArray(metric),
  players: asArray(
    asObject({
      userId: asString,
      name: asString,
      leagueAge: asEither(asNull, asOptional(asNumber)),
      sources: asArray(
        asObject({
          assessmentId: asString,
          assessmentName: asString,
          sourcePlayerId: asOptional(asString),
          number: nullableNumber,
          state: asOptional(asLiteral('setup', 'open', 'closed')),
          observations: asOptional(
            asArray(
              asObject({
                assessorId: asString,
                author: asString,
                included: asBoolean,
                scores: asObject(
                  asObject({
                    value: nullableNumber,
                    reason: asOptional(asLiteral('missing', 'zero'))
                  })
                )
              })
            ),
            () => []
          )
        })
      ),
      notes: asArray(
        asObject({
          assessmentId: asString,
          assessorId: asString,
          author: asString,
          sourcePlayerId: asOptional(asString),
          text: asString,
          included: asBoolean
        })
      ),
      combined: asObject(
        asObject({ value: nullableNumber, contributors: asNumber })
      )
    })
  ),
  editableSources: asArray(asObject({ id: asString, name: asString }))
})
const imported: Cleaner<ImportPreview> = asObject({
  sources: asArray(
    asObject({
      id: asString,
      name: asString,
      version: asNumber,
      state: asString
    })
  ),
  players: asArray(
    asObject({
      userId: asString,
      name: asString,
      inPool: asBoolean,
      sources: asArray(
        asObject({
          id: asString,
          number: nullableNumber,
          sourcePlayerId: asOptional(asString)
        })
      )
    })
  ),
  metrics: asArray(metric)
})
const placementReview = asObject({
  version: asNumber,
  token: asString,
  unpicked: asNumber,
  rows: asArray(
    asObject({
      pickId: asString,
      playerName: asString,
      teamName: asString,
      status: asLiteral('existing', 'add', 'approval'),
      recipients: asArray(asObject({ name: asString, sent: asBoolean }))
    })
  )
})
export type DraftPlacementPreview = ReturnType<typeof placementReview>
const featurePath = (mode: 'publish' | 'announce'): string =>
  mode === 'publish' ? '/publication' : '/announcements'
const changed = asObject({
  version: asNumber,
  state,
  userId: asOptional(asString)
})
const teamPage = asObject({
  items: asArray(
    asObject({
      id: asString,
      name: asString,
      sources: asArray(asString),
      imageUrl: nullableText,
      cityLine: nullableText,
      associations: asString
    })
  ),
  nextCursor: nullableText
})
const divisions: Cleaner<{ divisions: DraftDivision[] }> = asObject({
  divisions: asArray(
    asObject({
      id: asString,
      name: asString,
      logoUrl: nullableText,
      leaguePictureUrl: nullableText,
      teams: asArray(asObject({ id: asString, name: asString }))
    })
  )
})
const choices: Cleaner<DraftChoices> = asEither(
  asObject({
    teams: asArray(
      asObject({
        teamId: asString,
        imageUrl: nullableText,
        cityLine: nullableText,
        associations: asString
      })
    )
  }),
  asObject({
    players: asArray(
      asObject({
        userId: asString,
        avatarUrl: nullableText,
        associations: asString
      })
    )
  })
)
const root = (leagueId: string): string =>
  '/leagues/' + encodeURIComponent(leagueId) + '/drafts'
const one = (leagueId: string, id: string): string =>
  root(leagueId) + '/' + encodeURIComponent(id)
interface DraftPickInput {
  pickId: string
  version: number
  teamId: string
  playerId: string
  proxy: boolean
}
interface VersionedDraft {
  userId?: string
  state: DraftSummary['state']
  version: number
}
interface LeagueDraftClient {
  /** The league's drafts, or those of them `filter` keeps. */
  list: (
    leagueId: string,
    filter?: ProgramFilter<DraftSummary['state']>
  ) => Promise<DraftList>
  create: (
    leagueId: string,
    id: string,
    name: string,
    seasonId: string,
    pickOrder?: DraftPickOrder
  ) => Promise<{ id: string }>
  board: (leagueId: string, id: string) => Promise<DraftBoard>
  /** The board, or null when nothing changed since the one `token` came with. */
  boardSince: (
    leagueId: string,
    id: string,
    token: string
  ) => Promise<DraftBoard | null>
  /** The season's teams a draft may add, as Search draws them. */
  teams: (
    leagueId: string,
    seasonId: string,
    query: URLSearchParams
  ) => Promise<DraftTeamPage>
  /**
   * The draft's teams, or its pool's players, each with the picture and
   * lines Search draws it with, for draft setup's added rows.
   */
  choices: (
    leagueId: string,
    draftId: string,
    kind: 'team' | 'player'
  ) => Promise<DraftChoices>
  /** The divisions of the draft's season, each with its teams that may draft. */
  divisions: (leagueId: string, draftId: string) => Promise<DraftDivision[]>
  setup: (
    leagueId: string,
    id: string,
    version: number,
    action: string,
    data: Record<string, unknown>
  ) => Promise<VersionedDraft>
  importPreview: (
    leagueId: string,
    id: string,
    assessmentIds: string[]
  ) => Promise<ImportPreview>
  state: (
    leagueId: string,
    id: string,
    version: number,
    action: string,
    pickId?: string
  ) => Promise<VersionedDraft>
  review: (
    leagueId: string,
    id: string,
    mode: 'publish' | 'announce'
  ) => Promise<DraftPlacementPreview>
  confirmReview: (
    leagueId: string,
    id: string,
    mode: 'publish' | 'announce',
    version: number,
    token: string
  ) => Promise<{ version: number }>
  pick: (
    leagueId: string,
    id: string,
    data: DraftPickInput
  ) => Promise<VersionedDraft>
}
/** The read of a league's drafts, or those of them `filter` keeps. */
export function draftsPath(
  leagueId: string,
  filter: ProgramFilter<DraftSummary['state']> = {}
): string {
  return root(leagueId) + programQuery(filter)
}
export const asDraftList: Cleaner<DraftList> = asObject({
  canAdmin: asBoolean,
  season: asOptional(asSeasonRef),
  drafts: asArray(asObject(summary))
})
export function leagueDraftClient(request: Request): LeagueDraftClient {
  return {
    list: async (leagueId, filter = {}) =>
      await request('GET', draftsPath(leagueId, filter), asDraftList),
    create: async (leagueId, id, name, seasonId, pickOrder) =>
      await request('POST', root(leagueId), asObject({ id: asString }), {
        id,
        name,
        seasonId,
        ...(pickOrder != null && { pickOrder })
      }),
    board: async (leagueId, id) =>
      await request('GET', one(leagueId, id), board),
    boardSince: async (leagueId, id, token) => {
      const answer = await request(
        'GET',
        `${one(leagueId, id)}?since=${encodeURIComponent(token)}`,
        asEither(asObject({ unchanged: asLiteral(true) }), board)
      )
      return 'unchanged' in answer ? null : answer
    },
    teams: async (leagueId, seasonId, query) => {
      // By its string: React Native's URLSearchParams copies another
      // instance's own fields, which adds a stray key the server refuses.
      const q = new URLSearchParams(query.toString())
      q.set('draftLeague', leagueId)
      q.set('season', seasonId)
      return await request('GET', '/teams?' + q.toString(), teamPage)
    },
    choices: async (leagueId, draftId, kind) =>
      await request(
        'GET',
        one(leagueId, draftId) + '/choices?kind=' + encodeURIComponent(kind),
        choices
      ),
    divisions: async (leagueId, draftId) =>
      (await request('GET', one(leagueId, draftId) + '/divisions', divisions))
        .divisions,
    setup: async (leagueId, id, version, action, data) =>
      await request('PATCH', one(leagueId, id), changed, {
        action,
        version,
        ...data
      }),
    importPreview: async (leagueId, id, assessmentIds) =>
      await request('POST', one(leagueId, id) + '/import-preview', imported, {
        assessmentIds
      }),
    state: async (leagueId, id, version, action, pickId) =>
      await request('POST', one(leagueId, id) + '/state', changed, {
        version,
        action,
        pickId
      }),
    review: async (leagueId, id, mode) =>
      await request(
        'POST',
        one(leagueId, id) + featurePath(mode) + '/preview',
        placementReview,
        {}
      ),
    confirmReview: async (leagueId, id, mode, version, token) =>
      await request(
        'POST',
        one(leagueId, id) +
          featurePath(mode) +
          (mode === 'publish' ? '/commit' : '/send'),
        asObject({ version: asNumber }),
        { version, token }
      ),
    pick: async (leagueId, id, data) =>
      await request('POST', one(leagueId, id) + '/picks', changed, data)
  }
}
