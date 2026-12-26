import { draftStates } from '../../common/leagueDrafts'

const text = { type: 'string' }
const strings = { type: 'array', items: text, uniqueItems: true }
const version = { type: 'integer', minimum: 0 }
const season = {
  type: 'object',
  required: ['id', 'name'],
  properties: { id: text, name: text }
}
const pickOrder = {
  enum: ['snake', 'round_robin'],
  description:
    'snake (the default) reverses the team order every other round; round_robin starts every round with the first team.'
}

const boardContent = {
  'application/json': {
    schema: {
      type: 'object',
      properties: {
        pickOrder,
        leagueAgeCutoff: { type: ['string', 'null'], format: 'date' },
        season,
        seasonYear: {
          type: 'integer',
          description: 'The year the season is played in.'
        },
        players: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              leagueAge: {
                type: ['integer', 'null'],
                minimum: 0,
                description:
                  'Completed years on the league cutoff, or null when uncertain. Only the derived age is shared.'
              }
            }
          }
        }
      }
    }
  }
}

export function draftPaths(errorResponse: unknown): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {}
  const root = '/leagues/{leagueId}/drafts'
  const one = root + '/{draftId}'
  function route(
    path: string,
    method: string,
    summary: string,
    properties?: Record<string, unknown>,
    required = Object.keys(properties ?? {})
  ): void {
    paths[path] ??= {}
    paths[path][method] = {
      summary,
      security: [{ bearer: [] }],
      parameters: Array.from(path.matchAll(/\{(\w+)\}/g), m => ({
        name: m[1],
        in: 'path',
        required: true,
        schema: text
      })),
      ...(properties == null
        ? {}
        : {
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: { type: 'object', properties, required }
                }
              }
            }
          }),
      responses: {
        [method === 'post' && path === root ? 201 : 200]: {
          description: summary,
          ...(path === one && method === 'get' ? { content: boardContent } : {})
        },
        400: errorResponse,
        401: errorResponse,
        403: errorResponse,
        404: errorResponse,
        409: errorResponse
      }
    }
  }
  route(
    root,
    'get',
    'List drafts visible to this league administrator or participating Manager/Head Coach'
  )
  const listed = paths[root].get as { parameters: unknown[] }
  listed.parameters.push({
    name: 'state',
    in: 'query',
    required: false,
    schema: {
      type: 'array',
      items: { type: 'string', enum: [...draftStates] }
    },
    style: 'form',
    explode: true,
    description:
      'Only drafts in these states; repeat it for several. Left out, every state.'
  })
  listed.parameters.push({
    name: 'season',
    in: 'query',
    required: false,
    schema: text,
    description:
      'Only drafts of this season of the league. Left out, every season’s.'
  })
  route(
    root,
    'post',
    'Create a draft in one of the league’s seasons, for teams of any division of it',
    { id: text, name: text, seasonId: text, pickOrder },
    ['id', 'name', 'seasonId']
  )
  route(
    one,
    'get',
    'Read turn, order, pick history, participants, current source observations and editable-source warnings'
  )
  ;(paths[one].get as { parameters: unknown[] }).parameters.push({
    name: 'since',
    in: 'query',
    required: false,
    schema: text,
    description:
      'The `token` of the board already held. While nothing has changed since, the answer is `{ unchanged: true }` alone.'
  })
  const choices = one + '/choices'
  route(
    choices,
    'get',
    'Read the emblem, city line and associations of each draft team, or the picture and associations of each pool player, as Search draws them'
  )
  const nullableText = { type: ['string', 'null'] }
  const listOf = (
    properties: Record<string, unknown>
  ): Record<string, unknown> => ({
    type: 'array',
    items: { type: 'object', required: Object.keys(properties), properties }
  })
  const read = paths[choices].get as {
    parameters: unknown[]
    responses: Record<number, unknown>
  }
  read.parameters.push({
    name: 'kind',
    in: 'query',
    required: true,
    schema: { type: 'string', enum: ['team', 'player'] },
    description: 'The draft’s teams, or its pool’s players.'
  })
  read.responses[200] = {
    description: 'Each draft team’s or pool player’s picture and lines',
    content: {
      'application/json': {
        schema: {
          oneOf: [
            {
              type: 'object',
              required: ['teams'],
              properties: {
                teams: listOf({
                  teamId: text,
                  imageUrl: nullableText,
                  cityLine: nullableText,
                  associations: text
                })
              }
            },
            {
              type: 'object',
              required: ['players'],
              properties: {
                players: listOf({
                  userId: text,
                  avatarUrl: nullableText,
                  associations: text
                })
              }
            }
          ]
        }
      }
    }
  }
  const divisions = one + '/divisions'
  route(
    divisions,
    'get',
    'List the divisions of the draft’s season, each with its teams the draft may take, for the league’s administrators'
  )
  ;(
    paths[divisions].get as { responses: Record<number, unknown> }
  ).responses[200] = {
    description:
      'The season’s divisions in its order, their teams by name. A division with none is listed too.',
    content: {
      'application/json': {
        schema: {
          type: 'object',
          required: ['divisions'],
          properties: {
            divisions: listOf({
              id: text,
              name: text,
              logoUrl: nullableText,
              leaguePictureUrl: nullableText,
              teams: listOf({ id: text, name: text })
            })
          }
        }
      }
    }
  }
  route(
    one,
    'patch',
    'Change draft setup after reviewing the current version',
    {
      version,
      action: {
        enum: [
          'teams',
          'pickOrder',
          'import',
          'mappings',
          'addPlayer',
          'addFromSeason',
          'removePlayer'
        ],
        description:
          '`addFromSeason` adds players of the draft’s season: `playerIds`, or everybody `GET /seasons/{seasonId}/players?forDraft=` offers at that moment with `all`, but `exceptIds`. Answers how many as `added`. Whoever is added to the pool, by any action, joins the season.'
      },
      pickOrder,
      teamIds: strings,
      proxyTeamIds: strings,
      assessmentIds: strings,
      sourceVersions: { type: 'object', additionalProperties: version },
      playerIds: strings,
      all: { type: 'boolean' },
      exceptIds: strings,
      mappings: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            assessmentId: text,
            ratingId: text,
            targetAssessmentId: text,
            targetRatingId: text,
            sourceDefinition: text,
            targetDefinition: text
          }
        }
      },
      userId: text,
      matchUserId: {
        ...text,
        description:
          'Choose a current eligible exact match from a 409 or from GET /users with registrationFirstName and registrationLastName.'
      },
      registrationVersion: {
        ...version,
        description:
          'The current version of the chosen registration. Required when name.birthDate is supplied for that player.'
      },
      createDistinct: {
        type: 'boolean',
        enum: [true],
        description:
          'Explicitly create a different person with the same name. Mutually exclusive with matchUserId.'
      },
      operationId: {
        type: 'string',
        description:
          'Reuse this key when confirming or retrying the same named player. Successful confirmation binds the chosen identity or distinct creation to the key.'
      },
      name: {
        type: 'object',
        properties: {
          firstName: text,
          lastName: text,
          birthDate: {
            type: ['string', 'null'],
            format: 'date',
            description:
              'Optional private birth date for registration in this league.'
          }
        }
      }
    },
    ['version', 'action']
  )
  route(
    one + '/import-preview',
    'post',
    'Review unique source players and rating definitions before importing',
    { assessmentIds: strings }
  )
  route(
    one + '/state',
    'post',
    'Start, pause, resume or finish a draft, or undo the latest pick',
    {
      version,
      action: { enum: ['start', 'pause', 'resume', 'finish', 'undo'] },
      pickId: text
    },
    ['version', 'action']
  )
  route(
    one + '/picks',
    'post',
    'Confirm the current team’s reserved pick, or make an explicit administrator proxy pick',
    {
      version,
      pickId: text,
      playerId: text,
      teamId: text,
      proxy: { type: 'boolean' }
    },
    ['version', 'pickId', 'playerId', 'teamId']
  )
  route(
    one + '/publication/preview',
    'post',
    'Review existing placements, additions and approval requests before publishing'
  )
  route(
    one + '/publication/commit',
    'post',
    'Confirm the reviewed roster changes and retain outstanding approval requests',
    { version, token: text }
  )
  route(
    one + '/announcements/preview',
    'post',
    'Review family recipients for effective team placements'
  )
  route(
    one + '/announcements/send',
    'post',
    'Send the confirmed family announcements once per placement and recipient',
    { version, token: text }
  )
  return paths
}
