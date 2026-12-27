import {
  savedPractices,
  weeklyHours
} from '../scheduler/schedulingSetupOpenApi'
import { timedBlackoutsSchema } from '../venues/venuesOpenApi'

/** The device builds the selected divisions' practices and the league admin reviews and publishes them. */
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
  const integer = { type: 'integer' }
  const date = { type: 'string', format: 'date' }
  const nullableDate = { type: ['string', 'null'], format: 'date' }
  const array = (items: unknown): Record<string, unknown> => ({
    type: 'array',
    items
  })
  const dictionary = (
    additionalProperties: unknown
  ): Record<string, unknown> => ({
    type: 'object',
    additionalProperties
  })
  const object = (
    properties: Record<string, unknown>,
    optional: string[] = []
  ): Record<string, unknown> => ({
    type: 'object',
    properties,
    required: Object.keys(properties).filter(name => !optional.includes(name))
  })
  const dates = dictionary(array(date))
  const availability = object(
    {
      startsOn: nullableDate,
      endsOn: nullableDate,
      timezone: string,
      hours: weeklyHours,
      windows: array(
        object({ from: date, until: date, hours: weeklyHours }, ['until'])
      ),
      blackouts: array(date),
      timedBlackouts: array(timedBlackoutsSchema.items)
    },
    ['windows', 'timedBlackouts']
  )
  const input = object(
    {
      divisions: array(
        object(
          {
            id: string,
            timezone: string,
            settings: savedPractices,
            teamIds: array(string),
            practiceDates: dates,
            occupiedPracticeDates: dates,
            publishedSlots: array(
              object({ teamId: string, fieldId: string, date, minute: integer })
            )
          },
          ['practiceDates', 'occupiedPracticeDates', 'publishedSlots']
        )
      ),
      fields: array(object({ id: string, name: string, availability })),
      fieldBusy: array(
        object(
          {
            fieldId: string,
            start: integer,
            end: integer,
            divisionId: string,
            teamId: string
          },
          ['divisionId', 'teamId']
        )
      ),
      softFieldBusy: {
        ...array(
          object({
            fieldId: string,
            start: integer,
            end: integer,
            ref: {
              ...string,
              description:
                'A token that holds only within this preview, naming no other league’s booking.'
            }
          })
        ),
        description:
          'Other leagues’ bookings a practice may be placed over where no free or shared time is left, ranked after every free and shared slot.'
      },
      practiceDayHolds: array(
        object({ teamId: string, start: integer, end: integer })
      ),
      gameDays: dates,
      gameDaysByTimezone: dictionary(dates),
      teamBusy: array(
        object(
          {
            teamIds: array(string),
            start: integer,
            end: integer,
            game: { type: 'boolean' },
            fieldId: string,
            divisionId: string
          },
          ['game', 'fieldId', 'divisionId']
        )
      ),
      headCoaches: dictionary(string),
      notBefore: integer,
      solverLimitMs: {
        ...integer,
        description:
          'How long the device may place practices before it asks the admin whether to go on: 30 s and a quarter of a second for each practice to place, from 60 000 to 600 000, or a test server’s limit for the league.'
      }
    },
    ['softFieldBusy', 'gameDaysByTimezone', 'practiceDayHolds']
  )
  const practice = {
    type: 'object',
    required: ['key', 'divisionId', 'teamId', 'fieldId', 'startAt', 'endAt'],
    properties: {
      key: string,
      divisionId: string,
      teamId: string,
      fieldId: string,
      startAt: dateTime,
      endAt: dateTime
    }
  }
  const shortfall = {
    type: 'object',
    required: [
      'divisionId',
      'teamId',
      'weekOf',
      'part',
      'wanted',
      'placed',
      'cause'
    ],
    properties: {
      divisionId: string,
      teamId: string,
      weekOf: { type: 'string', format: 'date' },
      part: { enum: ['weekdays', 'weekend'] },
      wanted: { type: 'integer' },
      placed: { type: 'integer' },
      cause: { enum: ['blackout', 'noFieldTime', 'teamBusy'] },
      timeLimit: {
        type: 'boolean',
        description:
          'True when the build stopped at its time limit before placing these.'
      }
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
      'divisionNames',
      'fieldNames',
      'timezones',
      'joinedTeamIds'
    ],
    properties: {
      ...result.properties,
      id: string,
      leagueId: string,
      status: { enum: ['open', 'published', 'discarded'] },
      teamNames: names,
      divisionNames: names,
      fieldNames: names,
      timezones: names,
      joinedTeamIds: {
        type: 'object',
        description:
          'For each placed practice, by its key, that joins a published practice of its division at the same field and start: the teams of those practices.',
        additionalProperties: array(string)
      },
      bookedOver: {
        type: 'object',
        description:
          'For each placed practice, by its key, booked over another league’s game or practice because no free or shared time was left: that league’s name and what it booked.',
        additionalProperties: object({
          league: string,
          kind: { enum: ['game', 'practice'] }
        })
      }
    }
  }
  const success = {
    200: {
      description:
        'The saved practice preview and the names of its fields, divisions and teams. Each field is named by its place label: its venue and name, as <venue>/<field>, or its venue’s name alone for a venue’s only field still named Main field.',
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
        summary: 'Prepare selected divisions for a practice build',
        security,
        description:
          'For an admin of the league, which needs a season (400 otherwise). The body must carry supportsRunInput: true, as the current app and web send it and as an API script that builds must: an older app’s builder reads one practice length, same day and sharing for the division, which now belong to each date window, so without it the request answers 410, “Update the app or open TeamStation on the web to build schedules.”',
        parameters: [path('leagueId')],
        requestBody: body({
          type: 'object',
          required: ['divisionIds', 'supportsRunInput'],
          properties: {
            supportsRunInput: {
              type: 'boolean',
              enum: [true],
              description:
                'The client builds from the current input, whose date windows hold their own practice settings. Without it the request answers 410.'
            },
            divisionIds: {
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
              'An id and a practice engine input. Outside team and coach identifiers are opaque tokens.',
            content: {
              'application/json': { schema: object({ id: string, input }) }
            }
          },
          410: {
            description:
              'Update the app or open TeamStation on the web to build schedules: the body lacks supportsRunInput.'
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
