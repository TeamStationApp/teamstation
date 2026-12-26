import { assessmentStates } from '../../common/leagueAssessments'

const string = { type: 'string' }
const version = {
  type: 'integer',
  minimum: 0,
  description: 'Version last read by the caller. A stale change returns 409.'
}
const numberOrNull = { type: ['number', 'null'] }
const rubric = {
  type: 'array',
  maxItems: 26,
  items: {
    type: 'object',
    required: ['id', 'letter', 'name', 'description', 'type'],
    properties: {
      id: {
        type: 'string',
        description:
          'Stable within this assessment. A setup copy retains the field origin; an independent rating with the same ID remains distinct.'
      },
      letter: { type: 'string', pattern: '^[A-Z]$' },
      name: string,
      description: string,
      type: { type: 'string', enum: ['integer', 'decimal', 'text', 'formula'] },
      minimum: numberOrNull,
      maximum: numberOrNull,
      formula: { type: ['string', 'null'] }
    }
  }
}

function body(
  properties: Record<string, unknown>,
  required = Object.keys(properties)
): unknown {
  return {
    required: true,
    content: {
      'application/json': { schema: { type: 'object', properties, required } }
    }
  }
}
function query(name: string, schema: unknown, description: string): unknown {
  return { name, in: 'query', required: false, schema, description }
}

export function assessmentPaths(
  errorResponse: unknown
): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {}
  const root = '/leagues/{leagueId}/assessments'
  const one = root + '/{assessmentId}'
  function operation(
    path: string,
    method: string,
    summary: string,
    requestBody?: unknown,
    filters: unknown[] = [],
    csv = false
  ): void {
    const parameters: unknown[] = Array.from(
      path.matchAll(/\{(\w+)\}/g),
      match => ({ name: match[1], in: 'path', required: true, schema: string })
    )
    paths[path] ??= {}
    paths[path][method] = {
      summary,
      security: [{ bearer: [] }],
      parameters: [...parameters, ...filters],
      ...(requestBody == null ? {} : { requestBody }),
      responses: {
        [path === root && method === 'post' ? 201 : 200]: {
          description: 'Current assessment state or saved result',
          ...(csv
            ? {
                content: {
                  'application/json': { schema: { type: 'object' } },
                  'text/csv': { schema: string }
                }
              }
            : {})
        },
        400: errorResponse,
        401: errorResponse,
        403: errorResponse,
        404: errorResponse,
        409: errorResponse
      }
    }
  }
  const registrationPath = '/leagues/{leagueId}/player-registrations/{userId}'
  const properties = {
    birthDate: { type: ['string', 'null'], format: 'date' },
    version
  }
  for (const method of ['get', 'put']) {
    operation(
      registrationPath,
      method,
      method === 'get'
        ? 'Read an eligible player’s private league registration as a league administrator'
        : 'Correct or clear a private league birth date using the last read version',
      method === 'put' ? body(properties) : undefined,
      method === 'get'
        ? [
            {
              name: 'include',
              in: 'query',
              schema: { type: 'string', enum: ['player'] },
              description: 'Include the player name visible to the caller.'
            }
          ]
        : []
    )
    const entry = paths[registrationPath][method] as {
      description?: string
      responses: Record<number, unknown>
    }
    entry.description = `A league administrator’s API key may call it with \`league:${method === 'get' ? 'read' : 'write'}\`.`
    entry.responses[200] = {
      description: 'Private registration in this league',
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['birthDate', 'version'],
            properties:
              method === 'get'
                ? { ...properties, playerName: string }
                : properties
          }
        }
      }
    }
  }
  operation(
    root,
    'get',
    'List the assessments of the league: every one to its administrators, their own to an assessor, and 404 to anybody else, coaches included',
    undefined,
    [
      {
        name: 'state',
        in: 'query',
        required: false,
        schema: {
          type: 'array',
          items: { type: 'string', enum: [...assessmentStates] }
        },
        style: 'form',
        explode: true,
        description:
          'Only assessments in these states; repeat it for several. Left out, every state.'
      },
      query(
        'season',
        string,
        'Only assessments of this season of the league. Left out, every season’s.'
      )
    ]
  )
  const listed = paths[root].get as { responses: Record<number, unknown> }
  listed.responses[200] = {
    description: 'The assessments, newest first',
    content: {
      'application/json': {
        schema: {
          type: 'object',
          required: ['canAdmin', 'assessments'],
          properties: {
            canAdmin: { type: 'boolean' },
            season: {
              type: 'object',
              required: ['id', 'name'],
              properties: { id: string, name: string },
              description: 'The season asked for with `season`.'
            },
            assessments: {
              type: 'array',
              items: {
                type: 'object',
                required: [
                  'id',
                  'leagueId',
                  'season',
                  'name',
                  'state',
                  'version',
                  'createdAt',
                  'closedAt',
                  'closedBy',
                  'playerCount',
                  'assessorCount',
                  'assigned'
                ],
                properties: {
                  id: string,
                  leagueId: string,
                  season: {
                    type: 'object',
                    required: ['id', 'name'],
                    properties: { id: string, name: string }
                  },
                  name: string,
                  state: { type: 'string', enum: [...assessmentStates] },
                  version: { type: 'integer', minimum: 0 },
                  createdAt: { type: 'string', format: 'date-time' },
                  closedAt: { type: ['string', 'null'], format: 'date-time' },
                  closedBy: { type: ['string', 'null'] },
                  playerCount: { type: 'integer', minimum: 0 },
                  assessorCount: { type: 'integer', minimum: 0 },
                  assigned: {
                    type: 'boolean',
                    description:
                      'Whether the signed-in person is one of its assessors and may still rate.'
                  }
                }
              }
            }
          }
        }
      }
    }
  }
  operation(
    root,
    'post',
    'Create a named assessment in one of the league’s seasons, optionally copying a rubric with empty readings',
    body(
      {
        id: { type: 'string', pattern: '^[a-zA-Z0-9_-]{1,90}$' },
        seasonId: string,
        name: string,
        copyFrom: string
      },
      ['id', 'seasonId', 'name']
    )
  )
  operation(
    one,
    'get',
    'Read assessment setup, status, participants, rubric, capabilities and resume position'
  )
  operation(
    one,
    'patch',
    'Rename an assessment or change its state. Closing permanently freezes all edits',
    body(
      {
        version,
        name: string,
        state: { type: 'string', enum: ['open', 'closed'] }
      },
      ['version']
    )
  )
  operation(
    one + '/rubric',
    'put',
    'Save rating definitions with stable A–Z letters while the assessment is in setup; starting it locks them',
    body({ version, ratings: rubric })
  )
  operation(
    one + '/players/{userId}',
    'put',
    'Enroll a player or update their assessment-local tryout number',
    body({ version, number: { type: ['integer', 'null'], minimum: 0 } })
  )
  operation(
    one + '/players/{userId}',
    'delete',
    'Remove a player; one with saved readings or notes needs discardEntries, which deletes them too',
    body(
      {
        version,
        discardEntries: {
          type: 'boolean',
          description:
            'Delete the player’s saved readings, notes and inclusion switches with the player, in the same change'
        }
      },
      ['version']
    )
  )
  operation(
    one + '/assessors/{userId}',
    'put',
    'Assign an in-league sign-in account to this assessment',
    body({ version })
  )
  operation(
    one + '/assessors/{userId}',
    'delete',
    'Remove an assessor assignment',
    body({ version })
  )
  operation(
    one + '/numbering',
    'post',
    'Give unnumbered assessment players the lowest free tryout numbers, by last then first name; returns how many were numbered',
    body({ version })
  )
  operation(
    one + '/season-players',
    'post',
    'Add players of the assessment’s season to it: those named, or everybody it does not hold yet; returns how many joined',
    body(
      {
        version,
        playerIds: {
          type: 'array',
          items: string,
          minItems: 1,
          maxItems: 5000,
          description: 'Players of the season. Leave out with `all`.'
        },
        all: {
          type: 'boolean',
          description:
            'Everybody `GET /seasons/{seasonId}/players?forAssessment=` offers at that moment.'
        },
        exceptIds: {
          type: 'array',
          items: string,
          maxItems: 5000,
          description: 'With `all`, players to leave out.'
        }
      },
      ['version']
    )
  )
  operation(
    one + '/entries/{playerId}/{ratingId}',
    'put',
    'Save or clear the signed-in assessor’s own reading or note using its entry version',
    body(
      {
        version,
        value: { type: ['number', 'string', 'null'] },
        expectedAssessorId: {
          type: 'string',
          description:
            'Original assessor for queued edits. Must match the signed-in caller.'
        }
      },
      ['version', 'value']
    )
  )
  operation(
    one + '/inclusions/{playerId}/{assessorId}',
    'put',
    'Include or exclude one assessor for this player using the inclusion version',
    body({ version, included: { type: 'boolean' } })
  )
  operation(
    one + '/results',
    'get',
    'View shared assessment readings and authored notes, or export filtered results as a league admin',
    undefined,
    [
      query(
        'format',
        { type: 'string', enum: ['json', 'csv', 'csv-json'], default: 'json' },
        'Output format. Only a league admin can export CSV.'
      ),
      query(
        'search',
        { type: 'string', default: '' },
        'Filter export by either name or tryout number.'
      ),
      query(
        'coverage',
        {
          type: 'string',
          enum: ['all', 'complete', 'partial', 'unrated'],
          default: 'all'
        },
        'Filter exported players by numeric skills observed.'
      ),
      query(
        'sort',
        { type: 'string', default: 'number' },
        'Sort by number, firstName, lastName, observed, a rating ID or count/<ratingId>.'
      ),
      query(
        'descending',
        { type: 'string', enum: ['1'] },
        'Reverse the sort. Missing values stay last.'
      ),
      query(
        'mine',
        { type: 'string', enum: ['1'] },
        'Export the assigned caller’s individual readings.'
      ),
      query(
        'column',
        { type: 'array', items: string },
        'Repeat to choose exported columns. Default is all.'
      ),
      query(
        'player',
        { type: 'array', items: string },
        'Repeat to narrow the JSON answer to these players (at most 500). Not with CSV formats.'
      ),
      query(
        'assessor',
        { type: 'string', enum: ['me'] },
        'Narrow the JSON answer to the caller’s own readings, notes and averages. Not with CSV formats.'
      ),
      query(
        'since',
        string,
        'The `token` of the JSON answer already held, sent with the same filters. While nothing has changed since, the answer is `{ unchanged: true }` alone. Not with CSV formats.'
      )
    ],
    true
  )
  const people = one + '/people'
  operation(
    people,
    'get',
    'Read the picture and associations line of each of the assessment’s players or assessors, as Search draws them, for the Add players and Add assessors pages',
    undefined,
    [
      {
        name: 'role',
        in: 'query',
        required: true,
        schema: { type: 'string', enum: ['player', 'assessor'] },
        description: 'Whose details to read.'
      }
    ]
  )
  const read = paths[people].get as { responses: Record<number, unknown> }
  read.responses[200] = {
    description: 'Each listed person’s picture and associations line',
    content: {
      'application/json': {
        schema: {
          type: 'object',
          required: ['people'],
          properties: {
            people: {
              type: 'array',
              items: {
                type: 'object',
                required: ['userId', 'avatarUrl', 'associations'],
                properties: {
                  userId: string,
                  avatarUrl: { type: ['string', 'null'] },
                  associations: string
                }
              }
            }
          }
        }
      }
    }
  }
  const fields = {
    rowKey: { ...string, description: 'Stable source line or record key' },
    firstName: string,
    lastName: string,
    number: { type: ['integer', 'null'], minimum: 0 },
    birthDate: {
      type: ['string', 'null'],
      format: 'date',
      description:
        'Optional exact league registration birth date, YYYY-MM-DD, today or earlier. Omit to keep any saved date. A reviewed null clears it. Private to this league.'
    },
    candidateId: {
      ...string,
      description: 'Optional identity selected from eligible player search'
    }
  }
  operation(
    one + '/enrollment/preview',
    'post',
    'Review registration rows without writing. A single name field matches the visible name part. Provide both names or select a candidate when its initial is too broad. Returns each rowKey, privacy-formatted matches with userId and current enrollment, numberInUse, duplicateNumber, duplicateName, and a review token.',
    body({
      rows: {
        type: 'array',
        minItems: 1,
        maxItems: 50,
        items: { type: 'object', required: ['rowKey'], properties: fields }
      }
    })
  )
  operation(
    one + '/enrollment/commit',
    'post',
    'Enroll explicitly reviewed rows without changing team membership. Use a unique retry key for the batch. Repeat unchanged for its original response. A changed search, occupied number or changed registration date revision requires another preview. Keep the submitted birthDate from the private review, including omission or null.',
    body({
      key: string,
      rows: {
        type: 'array',
        minItems: 1,
        maxItems: 50,
        items: {
          type: 'object',
          required: ['rowKey', 'review', 'action'],
          properties: {
            ...fields,
            review: string,
            action: { type: 'string', enum: ['match', 'create', 'skip'] },
            userId: { ...string, description: 'Reviewed identity for match' }
          }
        }
      }
    })
  )
  return paths
}
