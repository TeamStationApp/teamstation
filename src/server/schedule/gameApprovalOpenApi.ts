import { OPEN_SIDE_NAME } from '../../common/openSides'
import { FIELD_SIZES } from '../../common/venues'
import { eventLocationProperties } from '../events/eventInfoOpenApi'

/** What a proposal and the scheduling answer say of an open side. */
const OPEN_SIDE_PROPOSAL =
  'A side may be null: open, its team not known yet (TBD). A team sender must ' +
  'hold a named side, so from a team only the opponent may be open; a division ' +
  'sender may leave either side or both open. Only the named teams consent: ' +
  'a game with both sides open asks none and is published on its hosting ' +
  "division's authority. Until the game's first scoring write, an edit may give " +
  'an open side a team, as a change of a side is proposed and approved; the ' +
  "game keeps its id, and the game's division may change a game with an open " +
  'side. A named side never becomes open; withdraw from the game instead. ' +
  "Answers give an open side the id '' and the name " +
  OPEN_SIDE_NAME +
  '.'

const sideProperty = {
  type: ['string', 'null'],
  description:
    "The side's team; null leaves the side open (TBD). An empty string is refused."
}

export function gameApprovalPaths(
  errorResponse: unknown
): Record<string, unknown> {
  const responses = {
    200: { description: 'Current game scheduling or approval state' },
    400: errorResponse,
    401: errorResponse,
    403: errorResponse,
    404: errorResponse,
    409: errorResponse,
    503: errorResponse
  }
  const pathId = (name: string): unknown => ({
    name,
    in: 'path',
    required: true,
    schema: { type: 'string' }
  })
  const jsonBody = (schema: unknown): unknown => ({
    required: true,
    content: { 'application/json': { schema } }
  })
  const paths: Record<string, unknown> = {
    '/game-requests': {
      post: {
        summary: 'Propose a new game or immutable material scheduling revision',
        security: [{ bearer: [] }],
        description:
          'An edit sender must administer an original or proposed participant. A direct or inherited hosting-division administrator may supply both team approvals when both proposed teams have active participation in that hosting division. Participation grants no general team management rights; visiting teams, inactive memberships and outside-division games keep their existing team approval requirements. Current roles and memberships are rechecked before publication. A hosting division administrator may also initiate a new game between visiting teams, contributing only team approvals they actually hold. Only the proposed home and away teams approve; inherited and placeholder-custodian authority counts. No separate hosting-division consent is required. Host-only authority cannot initiate edits to an accepted game. A submitted replacement of an unmanaged original team cancels the original event and reserves a distinct replacement ID; otherwise approved fields stay unchanged until consent. Retries preserve the same identities. Outside games keep divisionId null. Exhibition classification and timezone are independent of team identity. ' +
          OPEN_SIDE_PROPOSAL,
        requestBody: jsonBody({
          type: 'object',
          required: ['sender', 'game', 'idempotencyKey'],
          properties: {
            sender: {
              type: 'object',
              required: ['kind', 'id'],
              properties: {
                kind: { type: 'string', enum: ['team', 'division'] },
                id: { type: 'string' }
              }
            },
            game: {
              type: 'object',
              required: ['homeTeamId', 'awayTeamId', 'divisionId', 'startAt'],
              properties: {
                ...eventLocationProperties,
                homeTeamId: sideProperty,
                awayTeamId: sideProperty,
                divisionId: { type: ['string', 'null'] },
                startAt: { type: 'string', format: 'date-time' },
                venue: { type: ['string', 'null'] },
                outsideTournament: { type: ['string', 'null'] },
                fieldId: {
                  type: ['string', 'null'],
                  description:
                    'A registry field. Left out, an edit keeps the game’s field; null clears it. Setting one copies its venue, address and pin onto the game.'
                },
                fieldSize: {
                  type: ['string', 'null'],
                  enum: [...FIELD_SIZES, null],
                  description:
                    'The size the field is set up in; its only size when left out.'
                },
                status: { type: 'string', enum: ['scheduled', 'cancelled'] },
                exhibition: { type: 'boolean', default: false },
                timezone: {
                  type: 'string',
                  description:
                    'IANA display timezone; defaults to hosting division or UTC on creation.'
                }
              }
            },
            gameId: { type: 'string' },
            expected: { type: 'string', pattern: '^[a-f0-9]{64}$' },
            initiatingTeamId: { type: 'string' },
            idempotencyKey: { type: 'string', minLength: 8, maxLength: 120 }
          }
        }),
        responses: {
          ...responses,
          201: {
            description: 'One shared proposal and its current status/game ID'
          }
        }
      },
      get: {
        summary: 'Private pending or sender-declined schedule projections',
        security: [{ bearer: [] }],
        parameters: [
          {
            name: 'scopeKind',
            in: 'query',
            required: true,
            schema: { type: 'string', enum: ['team', 'division'] }
          },
          {
            name: 'scopeId',
            in: 'query',
            required: true,
            schema: { type: 'string' }
          }
        ],
        description:
          'Schedules mark unexpired pending proposals as Pending approval. New proposals reserve an event ID without publishing into scoring/media. Only the sender keeps a declined entry; deleting it preserves audit and every published game.',
        responses
      }
    },
    '/game-requests/{id}/schedule-entry': {
      delete: {
        summary: 'Hide only the selected inviting schedule declined projection',
        security: [{ bearer: [] }],
        parameters: [
          pathId('id'),
          {
            name: 'scopeKind',
            in: 'query',
            schema: { type: 'string', enum: ['division', 'team'] },
            description:
              'Defaults to the original sending scope when omitted with scopeId.'
          },
          {
            name: 'scopeId',
            in: 'query',
            schema: { type: 'string' },
            description:
              'The original sender or initiating team; current administration of this scope is required.'
          }
        ],
        responses
      }
    },
    '/games/{gameId}/scheduling': {
      get: {
        summary:
          'Current material scheduling version and effective change/withdraw capabilities',
        security: [{ bearer: [] }],
        parameters: [pathId('gameId')],
        description:
          "The game's teams, an open side's id `''`. For a game with an open " +
          'side, an administrator of its hosting division may change it too: ' +
          'canPropose is true for them, and withdrawTeamIds and ' +
          'administeredTeamIds list only the named teams they administer. ' +
          'canSwap says whether the caller may swap home and away at once, ' +
          'as a scorekeeper of either team may. It is false for everybody ' +
          'while a side is open: that swap is proposed and approved like any ' +
          'other change. ' +
          OPEN_SIDE_PROPOSAL,
        responses
      }
    },
    '/games/{gameId}/withdrawals': {
      post: {
        summary:
          'A current team admin withdraws that team at any time, including after final result',
        security: [{ bearer: [] }],
        parameters: [pathId('gameId')],
        requestBody: jsonBody({
          type: 'object',
          required: ['teamId'],
          properties: { teamId: { type: 'string' } }
        }),
        description:
          'Keeps the game ID, both team and host schedules, score, plays and media. Sets canceled/withdrawal with first committing team, user and timestamp, and closes pending revisions. No opposing/host consent. No automatic resurrection.',
        responses
      }
    }
  }
  for (const action of ['accept', 'decline', 'withdraw', 'resend'])
    paths[`/game-requests/{id}/${action}`] = {
      post: {
        summary: `${action} a shared seven-day game proposal`,
        security: [{ bearer: [] }],
        parameters: [pathId('id')],
        requestBody: jsonBody({
          type: 'object',
          properties: {
            idempotencyKey: { type: 'string', minLength: 8, maxLength: 120 }
          }
        }),
        responses: {
          ...responses,
          ...(action === 'resend'
            ? {
                201: {
                  description:
                    'New terms/deadline with old request atomically closed'
                }
              }
            : {})
        }
      }
    }
  return paths
}
