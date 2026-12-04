/** The device builds the selected seasons' practices and the league admin reviews and publishes them. */
export function practicePreviewPaths(
  errorResponse: unknown
): Record<string, unknown> {
  const path = (name: string): Record<string, unknown> => ({
    name,
    in: 'path',
    required: true,
    schema: { type: 'string' }
  })
  const security = [{ bearer: [] }]
  const errors = {
    400: errorResponse,
    401: errorResponse,
    403: errorResponse,
    404: errorResponse,
    409: errorResponse
  }
  const body = (schema: unknown): Record<string, unknown> => ({
    required: true,
    content: { 'application/json': { schema } }
  })
  const string = { type: 'string' }
  const dateTime = { type: 'string', format: 'date-time' }
  const practice = {
    type: 'object',
    required: ['key', 'seasonId', 'teamId', 'fieldId', 'startAt', 'endAt'],
    properties: {
      key: string,
      seasonId: string,
      teamId: string,
      fieldId: string,
      startAt: dateTime,
      endAt: dateTime
    }
  }
  const shortfall = {
    type: 'object',
    required: [
      'seasonId',
      'teamId',
      'weekOf',
      'part',
      'wanted',
      'placed',
      'cause'
    ],
    properties: {
      seasonId: string,
      teamId: string,
      weekOf: { type: 'string', format: 'date' },
      part: { enum: ['weekdays', 'weekend'] },
      wanted: { type: 'integer' },
      placed: { type: 'integer' },
      cause: { enum: ['blackout', 'noFieldTime', 'teamBusy'] }
    }
  }
  const result = {
    type: 'object',
    required: ['practices', 'shortfalls'],
    properties: {
      practices: { type: 'array', items: practice },
      shortfalls: { type: 'array', items: shortfall }
    }
  }
  const names = { type: 'object', additionalProperties: string }
  const view = {
    ...result,
    required: [
      ...result.required,
      'id',
      'leagueId',
      'status',
      'teamNames',
      'seasonNames',
      'fieldNames',
      'timezones'
    ],
    properties: {
      ...result.properties,
      id: string,
      leagueId: string,
      status: { enum: ['open', 'published', 'discarded'] },
      teamNames: names,
      seasonNames: names,
      fieldNames: names,
      timezones: names
    }
  }
  const success = {
    200: {
      description:
        'The saved practice preview and the names of its fields, seasons and teams.',
      content: { 'application/json': { schema: view } }
    },
    ...errors
  }
  const removed = {
    204: { description: 'The practice preview was discarded.' },
    ...errors
  }
  const base = { security, parameters: [path('id')] }
  return {
    '/leagues/{leagueId}/practice-previews/preparations': {
      post: {
        summary: 'Prepare selected seasons for a practice build',
        security,
        parameters: [path('leagueId')],
        requestBody: body({
          type: 'object',
          required: ['seasonIds'],
          properties: {
            seasonIds: {
              type: 'array',
              items: string,
              minItems: 1,
              maxItems: 20
            }
          }
        }),
        responses: {
          201: {
            description:
              'An id and a practice engine input. Outside team and coach identifiers are opaque tokens.'
          },
          ...errors
        }
      }
    },
    '/practice-previews/{id}/result': {
      put: {
        ...base,
        summary: 'Save the device’s practice placements and shortfalls',
        requestBody: body(result),
        responses: success
      }
    },
    '/practice-previews/{id}/preparation': {
      delete: {
        ...base,
        summary: 'Abandon an unfinished practice build',
        responses: removed
      }
    },
    '/practice-previews/{id}': {
      get: { ...base, summary: 'Read a practice preview', responses: success },
      delete: {
        ...base,
        summary: 'Discard an open practice preview',
        responses: removed
      }
    },
    '/practice-previews/{id}/publications': {
      post: {
        ...base,
        summary: 'Recheck and publish the open practice preview',
        responses: success
      }
    }
  }
}
