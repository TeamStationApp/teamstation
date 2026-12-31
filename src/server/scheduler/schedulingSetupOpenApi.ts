import { FIELD_RANK } from '../../common/autoScheduler/fieldRanks'
import {
  INTERLEAGUE_GAMES,
  MAX_CROSS_GROUPS,
  MAX_RUN_LEAGUES
} from '../../common/divisionScheduling'
import {
  MAX_SHARE_TEAMS,
  PRACTICE_MINUTES,
  WINDOW_PRACTICE
} from '../../common/practiceSettings'
import { TEAM_TINTS } from '../../common/teamTints'
import { FIELD_SIZES, MAX_VENUE_USE_FIELDS } from '../../common/venues'
import { timedBlackoutsSchema } from '../venues/venuesOpenApi'

export const weeklyHours = {
  type: 'array',
  description:
    'At most one range per weekday (0 is Sunday); times are HH:MM on 5-minute steps, in local time.',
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

/** A division's priority on each field, for games or for practices. */
const fieldRanks = (what: string): Record<string, unknown> => ({
  type: 'object',
  description: `The division’s priority on each field for ${what}, by field id; the higher number has the first claim. A field left out has 1. Omitted on update preserves the saved numbers.`,
  additionalProperties: {
    type: 'number',
    minimum: FIELD_RANK.min,
    maximum: FIELD_RANK.max,
    description: 'With at most one decimal.'
  }
})

/** What each practice date window sets for the practices in its dates. */
const windowPractice = {
  practiceMinutes: {
    type: 'integer',
    description: 'How long the window’s practices are.',
    minimum: PRACTICE_MINUTES.min,
    maximum: PRACTICE_MINUTES.max,
    multipleOf: 30,
    default: WINDOW_PRACTICE.practiceMinutes
  },
  sameSlot: {
    type: 'boolean',
    description: 'Prefer the same day, time and field each week.',
    default: WINDOW_PRACTICE.sameSlot
  },
  shareTeams: {
    type: 'integer',
    description:
      'How many other teams of the division may share one practice slot.',
    minimum: 0,
    maximum: MAX_SHARE_TEAMS,
    default: WINDOW_PRACTICE.shareTeams
  }
}

/** The same values for the whole division, as older apps read and send them. */
function divisionWide(description: string): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(windowPractice).map(([name, schema]) => [
      name,
      { ...schema, deprecated: true, description }
    ])
  )
}

const practiceSettings = {
  type: 'object',
  properties: {
    fieldIds: { type: 'array', items: { type: 'string' }, default: [] },
    blocks: {
      type: 'array',
      maxItems: 20,
      items: {
        type: 'object',
        required: [
          'from',
          'until',
          'hours',
          'weekdayPractices',
          'weekendPractices'
        ],
        properties: {
          from: { type: 'string', format: 'date' },
          until: { type: 'string', format: 'date' },
          hours: {
            ...weeklyHours,
            description: 'Practice hours use 30-minute steps in local time.'
          },
          weekdayPractices: { type: 'integer', minimum: 0, maximum: 7 },
          weekendPractices: { type: 'integer', minimum: 0, maximum: 2 },
          ...windowPractice
        }
      }
    },
    blackouts: {
      type: 'array',
      items: { type: 'string', format: 'date' },
      maxItems: 366,
      default: []
    },
    timedBlackouts: { ...timedBlackoutsSchema, default: [] },
    fieldRanks: fieldRanks('practices'),
    teamPreferences: {
      type: 'object',
      description:
        'Teams’ preferred practice times by team id, at most one a weekday. A team outside the division is dropped.',
      additionalProperties: {
        type: 'array',
        maxItems: 7,
        items: {
          type: 'object',
          required: ['weekday', 'on', 'start', 'end'],
          properties: {
            weekday: {
              type: 'integer',
              minimum: 0,
              maximum: 6,
              description: '0 is Sunday.'
            },
            on: {
              type: 'boolean',
              description: 'Off keeps the time and prefers nothing.'
            },
            start: { type: 'string', pattern: '^\\d{2}:(00|30)$' },
            end: {
              type: 'string',
              pattern: '^\\d{2}:(00|30)$',
              description: 'After start; 24:00 is the day’s end.'
            }
          }
        }
      }
    }
  }
}

/**
 * What a save takes: what it leaves out of a window keeps that of the stored
 * window with the same first day, else takes the older division-wide value,
 * and preferences and field priorities it leaves out stay as stored.
 */
const sentPractices = {
  ...practiceSettings,
  properties: {
    ...practiceSettings.properties,
    ...divisionWide(
      'From apps before each window had its own: for the windows that leave it out and are new.'
    )
  }
}

export const savedPractices = {
  ...practiceSettings,
  required: [
    'fieldIds',
    'blocks',
    'blackouts',
    'timedBlackouts',
    'teamPreferences'
  ]
}

/** What a league's run takes in beside its own season: `CrossSchedule`. */
export const crossSchedule = {
  type: 'object',
  description:
    'The leagues added to the league’s next schedule, its division groups, and whether a game between divisions counts in both. Left out of it, leagues and groups are none and countInBoth is true.',
  properties: {
    leagues: {
      type: 'array',
      maxItems: MAX_RUN_LEAGUES - 1,
      items: {
        type: 'object',
        required: ['leagueId', 'seasonId'],
        properties: {
          leagueId: { type: 'string' },
          seasonId: {
            type: 'string',
            description:
              'The season it is scheduled in: a league with none has no place in a run.'
          }
        }
      }
    },
    groups: {
      type: 'array',
      maxItems: MAX_CROSS_GROUPS,
      items: {
        type: 'object',
        required: [
          'id',
          'name',
          'tint',
          'divisionIds',
          'interleagueGames',
          'exhibition'
        ],
        properties: {
          id: { type: 'string' },
          name: { type: 'string', minLength: 1, maxLength: 60 },
          tint: { type: 'string', enum: [...TEAM_TINTS] },
          divisionIds: {
            type: 'array',
            minItems: 2,
            uniqueItems: true,
            items: { type: 'string' },
            description: 'A division is in one group at most.'
          },
          interleagueGames: {
            description:
              'How many of each team’s games are against the group’s other divisions, for each division. They are part of the division’s regularGames (# Games), the number of games its teams play in all, and can be no more than it.',
            oneOf: [
              {
                type: 'object',
                description:
                  'A number for every division of divisionIds, by the division’s id. Every answer holds this form.',
                additionalProperties: {
                  type: 'integer',
                  minimum: INTERLEAGUE_GAMES.min,
                  maximum: INTERLEAGUE_GAMES.max
                }
              },
              {
                type: 'integer',
                minimum: INTERLEAGUE_GAMES.min,
                maximum: INTERLEAGUE_GAMES.max,
                description:
                  'Accepted when sending: one number for every division of the group.'
              }
            ]
          },
          exhibition: { type: 'boolean' }
        }
      }
    },
    countInBoth: { type: 'boolean', default: true }
  }
}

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
      timedBlackouts: timedBlackoutsSchema,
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
      },
      fieldRanks: fieldRanks('games')
    }
  }
  const fieldIdString = { type: 'string' }
  const savedField = {
    type: 'object',
    required: [
      'id',
      'name',
      'venueId',
      'venueName',
      'sizes',
      'startsOn',
      'endsOn',
      'deleted',
      'ours',
      'ownerNames',
      'byVenue'
    ],
    properties: {
      id: fieldIdString,
      name: fieldIdString,
      venueId: fieldIdString,
      venueName: fieldIdString,
      sizes: {
        type: 'array',
        items: { type: 'string', enum: [...FIELD_SIZES] }
      },
      startsOn: { type: ['string', 'null'], format: 'date' },
      endsOn: { type: ['string', 'null'], format: 'date' },
      deleted: { type: 'boolean' },
      ours: { type: 'boolean' },
      ownerNames: { type: 'array', items: fieldIdString },
      byVenue: { type: 'boolean' }
    }
  }
  const practiceResponse = (schema: unknown): Record<number, unknown> => ({
    200: {
      description: 'The division’s saved practice settings.',
      content: { 'application/json': { schema } }
    },
    ...errors
  })
  const answered = {
    ...savedPractices,
    required: [...savedPractices.required, ...Object.keys(windowPractice)],
    properties: {
      ...practiceSettings.properties,
      ...divisionWide(
        'For apps from before each window had its own: the first window’s.'
      )
    }
  }
  const practiceReadResponse = practiceResponse({
    ...answered,
    required: [...answered.required, 'selectedFields'],
    properties: {
      ...answered.properties,
      selectedFields: {
        type: 'array',
        items: savedField,
        description:
          'Registry details for saved fields, including those outside the league’s game setup.'
      }
    }
  })
  const leagueHourProperties = {
    windows: {
      ...settings.properties.windows,
      type: ['array', 'null'],
      description:
        'Weekly hours in the field’s time zone, limited to each period’s dates. Null keeps the shared field hours. An empty list closes the field for this league.'
    },
    blackouts: settings.properties.blackouts,
    timedBlackouts: timedBlackoutsSchema
  }
  const leagueHoursResponse = {
    200: {
      description: 'The league’s saved hours and closures on this field.',
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['fieldId', 'windows', 'blackouts', 'timedBlackouts'],
            properties: { fieldId: { type: 'string' }, ...leagueHourProperties }
          }
        }
      }
    },
    ...errors
  }
  const setup = {
    200: {
      description:
        '{ leagueId, divisionIds, fieldIds, addedFieldIds, avoidHeadCoachConflicts (default true), divisions, fields, and from a GET crossSchedule }: the chosen divisions and fields, the fields added from other venues, none deleted, every division of the league, or of the season asked for, with its seasonId, its settings, team counts, practices (the fields it practises on, fieldIds, its fieldRanks on them, and scheduled, whether it has practices to schedule: a practice field, and a date window, not yet ended by the division’s own date, with hours and a number of practices for them), and nullable changedAt and sentAt timestamps, and the fields of the league’s venues, every added field and any other chosen field; each field has ours, true when the league owns its venue, ownerNames, the leagues whose claims on the venue count, by name, and byVenue, true while the field is its venue’s only live field and still named Main field, so the venue’s name alone names it'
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
  const venueUse = {
    type: 'object',
    required: ['leagueId', 'leagueName', 'fieldIds'],
    properties: {
      leagueId: { type: 'string' },
      leagueName: { type: 'string' },
      fieldIds: {
        type: 'array',
        items: { type: 'string' },
        description:
          'The venue’s live fields the league uses, in the venue’s order'
      }
    }
  }
  return {
    '/leagues/{leagueId}/venues/{venueId}/use': {
      put: {
        summary: 'Turn a venue’s fields on or off for the league’s scheduling',
        security: [{ bearer: [] }],
        description:
          'For a league admin, on a venue whose claims do not count for the league (409 otherwise: its fields are the league’s already). The change, not the venue’s whole list, so a list read before another admin’s change cannot undo it: addedFieldIds join the league’s added fields, removedFieldIds leave them and the league’s run choice, and every other field of the venue stays as the league has it. A removed field, listed or not, also leaves every division’s game and practice fields. Each field must be a live field of this venue, and none in both lists; with neither, it answers the use as it stands.',
        parameters: [pathId('leagueId'), pathId('venueId')],
        requestBody: jsonBody({
          type: 'object',
          properties: {
            addedFieldIds: {
              type: 'array',
              maxItems: MAX_VENUE_USE_FIELDS,
              items: { type: 'string' },
              description: 'The venue’s fields the league turns on'
            },
            removedFieldIds: {
              type: 'array',
              maxItems: MAX_VENUE_USE_FIELDS,
              items: { type: 'string' },
              description: 'The venue’s fields the league turns off'
            }
          }
        }),
        responses: {
          200: {
            description: 'The league’s use of the venue.',
            content: { 'application/json': { schema: venueUse } }
          },
          ...errors
        }
      }
    },
    '/leagues/{leagueId}/places/{placeId}/use': {
      put: {
        summary: 'Use a Google place for the league’s scheduling',
        security: [{ bearer: [] }],
        description:
          'For a league admin, who need not claim the place. A place not yet in the venue registry joins it with its Main field and no claim, and that field joins the league’s added fields, both or neither. A place already registered is not added again: its Main field, or its first field by name, joins them. Repeating it changes nothing and answers the same ids. 404 for a place Google does not know, 409 for a venue that is already the league’s, 429 over the limit on Google lookups, and 503 when place lookup is not configured. Turn it off with PUT /leagues/{leagueId}/venues/{venueId}/use, which leaves the venue registered.',
        parameters: [pathId('leagueId'), pathId('placeId')],
        responses: {
          200: {
            description: 'The venue, and the field the league now uses.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['venueId', 'fieldId'],
                  properties: {
                    venueId: { type: 'string' },
                    fieldId: { type: 'string' }
                  }
                }
              }
            }
          },
          ...errors,
          429: errorResponse,
          503: errorResponse
        }
      }
    },
    '/divisions/{divisionId}/practice-settings': {
      get: {
        summary: 'Read a division’s practice settings',
        security: [{ bearer: [] }],
        parameters: [pathId('divisionId')],
        responses: practiceReadResponse
      },
      put: {
        summary: 'Replace a division’s practice settings',
        security: [{ bearer: [] }],
        description:
          'For an admin of the division’s league. A chosen field of a venue the league does not own joins the league’s added fields. With addedFieldIds, such a field that the league lists nowhere, the division does not practise on, and addedFieldIds does not name is left out as stale, from a screen that read before another admin turned it off; the answer is the settings as saved, without it. A window that leaves out its practice length, same day or sharing keeps those of the stored window with the same first day, else takes the division-wide value sent, else the default; teamPreferences and fieldRanks left out stay as stored. A division-wide value that differs from the one answered and would change no window is refused with 410, “Update the app or open TeamStation on the web…”.',
        parameters: [pathId('divisionId')],
        requestBody: jsonBody({
          ...sentPractices,
          properties: {
            ...sentPractices.properties,
            addedFieldIds: {
              type: 'array',
              items: { type: 'string' },
              description:
                'The fields the caller added since its last answer, which join the league’s list. Not stored. Left out, every chosen field joins it.'
            }
          }
        }),
        responses: { ...practiceResponse(answered), 410: errorResponse }
      }
    },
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
    '/leagues/{leagueId}/fields/{fieldId}/league-hours': {
      get: {
        summary: 'Read a league’s hours and closures on a field',
        security: [{ bearer: [] }],
        parameters: [pathId('leagueId'), pathId('fieldId')],
        responses: leagueHoursResponse
      },
      put: {
        summary: 'Set a league’s hours and closures on a field',
        description:
          'For an admin of the league. A league that keeps the field’s own times (it owns the venue, or holds its first pending claim while no claim counts) narrows them for its games and practices; any other league’s windows are its own times on the field, in place of the owners’, and null windows read as the owners’. With usesFieldTimes, a save is refused with 409 when the league’s role on the field has changed since it was opened: open the times again with a POST to this path.',
        security: [{ bearer: [] }],
        parameters: [pathId('leagueId'), pathId('fieldId')],
        requestBody: jsonBody({
          type: 'object',
          properties: {
            ...leagueHourProperties,
            usesFieldTimes: {
              type: 'boolean',
              description:
                'Whether the league kept the field’s times when its times were opened, as the POST to this path answered. Left out, no check is made.'
            }
          }
        }),
        responses: leagueHoursResponse
      },
      post: {
        summary: 'Open a league’s times for a field',
        description:
          'For an admin of the league. A league that does not keep the field’s own times (it neither owns the venue nor holds its first pending claim while no claim counts) and has no windows of its own for the field gets a frozen copy of the owners’ times stored first: its windows, with the field’s dates folded in, and with no row also the field’s blackouts; a row’s own blackouts are kept. A league that keeps the field’s times stores nothing, and with no row is answered null windows and no blackouts. Answers the league’s times with stored, true when this call stored them, and usesFieldTimes, true when the league keeps the field’s times.',
        security: [{ bearer: [] }],
        parameters: [pathId('leagueId'), pathId('fieldId')],
        responses: {
          200: {
            description: 'The league’s hours and closures on this field.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: [
                    'fieldId',
                    'windows',
                    'blackouts',
                    'timedBlackouts',
                    'stored',
                    'usesFieldTimes'
                  ],
                  properties: {
                    fieldId: { type: 'string' },
                    ...leagueHourProperties,
                    stored: { type: 'boolean' },
                    usesFieldTimes: { type: 'boolean' }
                  }
                }
              }
            }
          },
          ...errors
        }
      }
    },
    '/leagues/{leagueId}/schedule-setup': {
      get: {
        summary: 'Read the league’s Auto-Scheduler setup',
        security: [{ bearer: [] }],
        description:
          'For a league admin. Its crossSchedule is what the league’s run takes in beside its own season, less any league the caller does not administer, any division that is gone or no longer in its league’s season of the run, and any group those leave with fewer than two divisions; leftLeagueIds, only when there are any, names the leagues of the run left out because the caller does not administer them.',
        parameters: [
          pathId('leagueId'),
          {
            name: 'seasonId',
            in: 'query',
            schema: { type: 'string' },
            description:
              'Only the divisions of this season of the league, by its id, or `none` for those in no season; omitted, every division.'
          }
        ],
        responses: setup
      },
      put: {
        summary:
          'Choose the divisions and fields of the league’s next schedule',
        security: [{ bearer: [] }],
        description:
          'For a league admin. With crossSchedule, alone in the body but for seasonId, saves what the run takes in beside the league’s own season and answers { crossSchedule } as sent. What a GET for that seasonId does not show the caller is kept: the leagues they do not administer, and the groups’ divisions outside the season. A league or group it does show and the body leaves out is removed. Otherwise: divisions must belong to the league; chosen fields must exist and not be deleted, at any venue, claimed or not. With removedFieldIds, addedFieldIds adds to the fields added from other venues and removedFieldIds takes fields off that list and off every division of the league, its game and practice fields alike (a field of the league’s own venues stays chosen), so a list read before another admin’s change cannot undo it: a field in fieldIds of a venue the league does not own that is neither in the run already nor on the list the save leaves is left out of the run, as one turned off since. With addedFieldIds alone, as older clients send it, the list is replaced, keeping the practice-only fields (no sizes) already in it, which the setup leaves out of the addedFieldIds it answers. A practice-only field may be added, for practices, but not chosen in fieldIds. Deleted or unknown added fields are dropped; listed fields stay in the setup whether chosen or not. Left out, they are kept.',
        parameters: [pathId('leagueId')],
        requestBody: jsonBody({
          type: 'object',
          oneOf: [
            {
              required: ['crossSchedule'],
              maxProperties: 2,
              not: {
                anyOf: [
                  { required: ['divisionIds'] },
                  { required: ['fieldIds'] },
                  { required: ['addedFieldIds'] },
                  { required: ['removedFieldIds'] },
                  { required: ['avoidHeadCoachConflicts'] }
                ]
              }
            },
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
            crossSchedule,
            seasonId: {
              type: ['string', 'null'],
              description:
                'The season whose divisions divisionIds chooses and the answered setup lists; null for the divisions in no season. The divisions chosen in the league’s other seasons stay chosen. With crossSchedule, the season it was read for. Omitted, every division.'
            },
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
                'Added fields to take off the list and off the game and practice fields of the league’s divisions. Given, addedFieldIds only adds.'
            }
          }
        }),
        responses: setup
      }
    }
  }
}
