import { FIELD_SIZES } from '../../common/venues'

/** The Auto-Scheduler setup's paths, merged into `openApiDocument`. */
export function schedulingSetupPaths(
  errorResponse: unknown
): Record<string, unknown> {
  const errors = {
    400: errorResponse,
    401: errorResponse,
    403: errorResponse,
    404: errorResponse,
    409: errorResponse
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
  const weeklyHours = {
    type: 'array',
    description:
      'At most one range per weekday (0 is Sunday); times are HH:MM on 5-minute steps, in the division’s time zone.',
    items: {
      type: 'object',
      required: ['weekday', 'start', 'end'],
      properties: {
        weekday: { type: 'integer', minimum: 0, maximum: 6 },
        start: { type: 'string', pattern: '^\\d{2}:\\d{2}$' },
        end: { type: 'string', pattern: '^\\d{2}:\\d{2}$' }
      }
    }
  }
  const settings = {
    type: 'object',
    required: [
      'fieldSize',
      'gameMinutes',
      'bufferMinutes',
      'regularGames',
      'exhibitionGames',
      'doubleheaders',
      'startsOn',
      'endsOn'
    ],
    properties: {
      fieldIds: {
        type: 'array',
        maxItems: 100,
        items: { type: 'string' },
        description:
          'Explicit fields selected for this division; only matching sizes can be scheduled.'
      },
      fieldSize: { type: 'string', enum: [...FIELD_SIZES] },
      gameMinutes: {
        type: 'integer',
        minimum: 30,
        maximum: 600,
        multipleOf: 5
      },
      bufferMinutes: {
        type: 'integer',
        minimum: 0,
        maximum: 240,
        multipleOf: 5
      },
      regularGames: { type: 'integer', minimum: 0, maximum: 200 },
      exhibitionGames: { type: 'integer', minimum: 0, maximum: 200 },
      doubleheaders: {
        type: 'string',
        enum: ['never', 'ifNecessary', 'allowed']
      },
      maxGamesOnWeekdays: {
        type: 'integer',
        minimum: 0,
        maximum: 200,
        default: 1,
        description:
          'Maximum games per team across Monday–Friday of each week. Omitted on update preserves the saved value.'
      },
      maxGamesOnWeekend: {
        type: 'integer',
        minimum: 0,
        maximum: 200,
        default: 1,
        description:
          'Maximum games per team across Saturday–Sunday of each week. Omitted on update preserves the saved value.'
      },
      preferGameOn: {
        type: 'string',
        enum: ['weekend', 'weekdays'],
        default: 'weekend',
        description:
          'Preferred portion of the week; omitted on update preserves the saved value.'
      },
      startsOn: { type: 'string', format: 'date' },
      endsOn: { type: 'string', format: 'date' },
      blackouts: {
        type: 'array',
        items: { type: 'string', format: 'date' },
        maxItems: 366
      },
      windows: {
        type: 'array',
        maxItems: 20,
        description:
          'Periods of weekly game windows, one per from date; each is in force from its date through its until date, or, with none, until the next period or the division’s end. A day no period covers has no windows. Periods can’t overlap.',
        items: {
          type: 'object',
          required: ['from', 'hours'],
          properties: {
            from: { type: 'string', format: 'date' },
            until: {
              type: 'string',
              format: 'date',
              description:
                'The period’s last day, inclusive: on or after from, and before the next period’s from'
            },
            hours: weeklyHours
          }
        }
      }
    }
  }
  const setup = {
    200: {
      description:
        '{ leagueId, divisionIds, fieldIds, addedFieldIds, avoidHeadCoachConflicts (default true), divisions, fields }: the chosen divisions and fields, the fields added from other venues, none deleted, every division of the league with its settings and team counts, and the fields of the league’s venues, every added field and any other chosen field; each field has ours, true when the league owns its venue, and ownerNames, the leagues whose claims on the venue count, by name'
    },
    ...errors
  }
  const divisionSettings = {
    200: {
      description:
        '{ divisionId, saved, settings }: saved is false while the division reads as defaults'
    },
    ...errors
  }
  return {
    '/divisions/{divisionId}/schedule-settings': {
      get: {
        summary: 'Read a division’s scheduling settings',
        security: [{ bearer: [] }],
        description:
          'For an admin of the division’s league; 409 for a division with no league. A division never set up reads as its own dates, 120-minute games, a 15-minute buffer, no games, doubleheaders only if necessary, and no windows.',
        parameters: [pathId('divisionId')],
        responses: divisionSettings
      },
      put: {
        summary: 'Replace a division’s scheduling settings',
        security: [{ bearer: [] }],
        description: 'For an admin of the division’s league.',
        parameters: [pathId('divisionId')],
        requestBody: jsonBody(settings),
        responses: divisionSettings
      }
    },
    '/leagues/{leagueId}/schedule-setup': {
      get: {
        summary: 'Read the league’s Auto-Scheduler setup',
        security: [{ bearer: [] }],
        description: 'For a league admin.',
        parameters: [pathId('leagueId')],
        responses: setup
      },
      put: {
        summary:
          'Choose the divisions and fields of the league’s next schedule',
        security: [{ bearer: [] }],
        description:
          'For a league admin. Divisions must belong to the league; chosen fields must exist and not be deleted, at any venue, claimed or not. With removedFieldIds, addedFieldIds adds to the fields added from other venues and removedFieldIds takes fields off that list and off every division of the league (a field of the league’s own venues stays chosen), so a list read before another admin’s change cannot undo it. With addedFieldIds alone, as older clients send it, the list is replaced. Deleted or unknown added fields are dropped; listed fields stay in the setup whether chosen or not. Left out, they are kept.',
        parameters: [pathId('leagueId')],
        requestBody: jsonBody({
          type: 'object',
          oneOf: [
            { required: ['divisionIds', 'fieldIds'] },
            {
              required: ['avoidHeadCoachConflicts'],
              not: {
                anyOf: [
                  { required: ['divisionIds'] },
                  { required: ['fieldIds'] },
                  { required: ['addedFieldIds'] },
                  { required: ['removedFieldIds'] }
                ]
              }
            }
          ],
          properties: {
            divisionIds: {
              type: 'array',
              maxItems: 20,
              items: { type: 'string' }
            },
            fieldIds: {
              type: 'array',
              maxItems: 100,
              items: { type: 'string' }
            },
            avoidHeadCoachConflicts: {
              type: 'boolean',
              description:
                'Prevent overlapping games for teams with the same manager/head coach. Defaults to true and is preserved when omitted.'
            },
            addedFieldIds: {
              type: 'array',
              maxItems: 100,
              items: { type: 'string' },
              description:
                'With removedFieldIds, fields to add to the list; without, every field added from another venue, chosen or not, which the setup lists until it is removed'
            },
            removedFieldIds: {
              type: 'array',
              maxItems: 100,
              items: { type: 'string' },
              description:
                'Added fields to take off the list and off the league’s divisions. Given, addedFieldIds only adds.'
            }
          }
        }),
        responses: setup
      }
    }
  }
}
