import {
  UMPIRE_AROUND_GAME,
  UMPIRE_LEADERBOARD_MAX_PAGE
} from '../../common/umpireSchedule'
import { UMPIRE_SORT_KEYS } from '../../common/umpireSort'

const sortKeys =
  '`date` (the calendar day in the zone the schedule is shown in), ' +
  '`division` (the division name), `divisionPriority` (the league division order: ' +
  'divisions with a position first, by position, then by start date, newest ' +
  'first, then by name) or `certification` (the division’s ' +
  'required umpire level), each with an optional leading `-` for the other ' +
  'direction; `division` and `divisionPriority` are one field. Date, start time ' +
  'and game id break every tie, newest first under `-date`'

/** A saved umpire availability filter, or null when none is saved. */
export const umpireAvailabilitySchema = {
  type: ['object', 'null'],
  required: ['levels', 'days', 'from', 'to', 'timezone'],
  description:
    'A saved umpire availability filter for one league, read in its own ' +
    '`timezone`: the umpire levels, the weekdays (0 is Monday … 6 is ' +
    'Sunday) and the `from`–`to` time of day (`HH:mm`, both ends ' +
    'inclusive). No levels or days means every one; no range means any ' +
    'time. Null when none is saved.',
  properties: {
    levels: { type: 'array', items: { type: 'string' } },
    days: {
      type: 'array',
      items: { type: 'integer', minimum: 0, maximum: 6 }
    },
    from: { type: ['string', 'null'], pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' },
    to: { type: ['string', 'null'], pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' },
    timezone: { type: 'string', description: 'An IANA time zone.' }
  }
}

export function umpirePaths(errorResponse: unknown): Record<string, unknown> {
  const settings = {
    type: 'object',
    properties: {
      management: { type: 'boolean' },
      credits: { type: 'boolean' },
      sort: {
        type: ['array', 'null'],
        maxItems: 2,
        items: { type: 'string', enum: [...UMPIRE_SORT_KEYS] },
        description:
          'The umpire schedule’s league default sort: up to two keys of ' +
          'different fields, ' +
          sortKeys +
          '. `[]` is the empty sort (date, start time and id alone); null ' +
          'is none saved, which sorts by `date` then `division`. Saving it ' +
          'never changes the other settings.'
      }
    }
  }
  const parameters = [
    { name: 'leagueId', in: 'path', required: true, schema: { type: 'string' } }
  ]
  const responses = {
    200: {
      description: 'League umpire settings',
      content: { 'application/json': { schema: settings } }
    },
    400: errorResponse,
    401: errorResponse,
    403: errorResponse,
    404: errorResponse
  }
  const paths: Record<string, unknown> = {
    '/leagues/{leagueId}/umpire-settings': {
      get: {
        summary:
          'Read league umpire settings as an administrator, with the schedule’s default sort',
        security: [{ bearer: [] }],
        parameters,
        responses
      },
      put: {
        summary:
          'Update umpire settings or the schedule’s default sort, preserving roles and assignments',
        security: [{ bearer: [] }],
        parameters,
        requestBody: {
          required: true,
          content: { 'application/json': { schema: settings } }
        },
        responses
      }
    }
  }
  const notificationSettings = {
    type: 'object',
    properties: {
      missingSlots: {
        type: 'boolean',
        description:
          'A daily digest, at 10:00 in the league city’s time zone (10:00 Pacific when the league has none), of the league’s games within `daysBefore` days that have not started, are not final or cancelled, and still have an empty required umpire position. Nothing is sent on a day none qualifies. It waits in Pending until dismissed or replaced by the next day’s'
      },
      daysBefore: {
        type: 'integer',
        minimum: 1,
        maximum: 30,
        description:
          'The digest’s window in calendar days, counted in each game’s own zone (`games.timezone`), as the umpire schedule dates it'
      },
      signUps: {
        type: 'boolean',
        description:
          'A notice when an umpire (or their guardian) signs up for a slot, unless you signed up'
      },
      withdrawals: {
        type: 'boolean',
        description:
          'A notice when an umpire (or whoever signed them up) withdraws from a slot, unless you did. An admin removing someone else’s assignment sends none'
      }
    }
  }
  const notificationAnswer = {
    description:
      'Your own settings for the league; never changed, they are off with a 7-day window',
    content: {
      'application/json': {
        schema: {
          ...notificationSettings,
          required: ['missingSlots', 'daysBefore', 'signUps', 'withdrawals']
        }
      }
    }
  }
  paths['/leagues/{leagueId}/umpire-notifications'] = {
    get: {
      summary:
        'Read your own Umpire Management Notifications for a league you administer',
      description:
        'Each notice is listed in your notifications and pushed to your devices with League management on (`leagueManagement` on the push registration), and opens the league’s umpire schedule on its game. Settings are read and saved whatever the league’s umpire management, by whoever administers the league (or is a site administrator); notices are recorded only while the league manages umpires. A former admin is refused, and their settings are kept for when they are an admin again.',
      security: [{ bearer: [] }],
      parameters,
      responses: { ...responses, 200: notificationAnswer }
    },
    put: {
      summary:
        'Change your own Umpire Management Notifications for a league you administer',
      description:
        'Any of the four settings; one left out keeps its value. `daysBefore` that is not a whole number from 1 to 30 is a 400.',
      security: [{ bearer: [] }],
      parameters,
      requestBody: {
        required: true,
        content: { 'application/json': { schema: notificationSettings } }
      },
      responses: { ...responses, 200: notificationAnswer }
    }
  }
  paths['/games/{gameId}/umpire-notes/{typeId}'] = {
    put: {
      summary:
        'Save one custom umpire note as a league administrator; blank clears it and stale edits conflict',
      security: [{ bearer: [] }],
      parameters: ['gameId', 'typeId'].map(name => ({
        name,
        in: 'path',
        required: true,
        schema: { type: 'string' }
      })),
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['before', 'value'],
              properties: {
                before: { type: 'string', maxLength: 2000 },
                value: { type: 'string', maxLength: 2000 }
              }
            }
          }
        }
      },
      responses: {
        ...responses,
        200: {
          description: 'Persisted value',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { value: { type: 'string' } }
              }
            }
          }
        },
        409: errorResponse
      }
    }
  }
  for (const [path, methods, summary] of [
    [
      '/leagues/{leagueId}/umpire-note-types',
      ['get', 'post'],
      'List or add custom umpire game note types'
    ],
    [
      '/leagues/{leagueId}/umpire-note-types/{typeId}',
      ['delete'],
      'Remove a note type and its game values'
    ],
    [
      '/leagues/{leagueId}/umpire-types',
      ['get', 'post'],
      'List or add league umpire types'
    ],
    [
      '/leagues/{leagueId}/umpire-types/{typeId}',
      ['delete'],
      'Remove type requirements, certifications, assignments and their credits'
    ],
    [
      '/leagues/{leagueId}/umpire-levels',
      ['get', 'post'],
      'List or add league umpire levels'
    ],
    [
      '/leagues/{leagueId}/umpire-levels/{levelId}',
      ['delete'],
      'Remove a level and its requirements, certifications and assignments'
    ],
    [
      '/leagues/{leagueId}/umpire-requirements',
      ['get', 'put'],
      'Read or replace current and upcoming division umpire requirements'
    ],
    [
      '/leagues/{leagueId}/umpire-candidates',
      ['get'],
      'Find affiliated people who do not hold the umpire role'
    ],
    [
      '/leagues/{leagueId}/umpires',
      ['get', 'post', 'put'],
      'List or grant independent league umpire roles'
    ],
    [
      '/leagues/{leagueId}/umpires/{userId}',
      ['delete'],
      'Revoke a role and non-final assignments, preserving certifications'
    ],
    [
      '/leagues/{leagueId}/umpires/{userId}/certifications',
      ['put'],
      'Set a level and type certification'
    ]
  ] as const) {
    const parameters: unknown[] = [...path.matchAll(/\{(\w+)\}/g)].map(m => ({
      name: m[1],
      in: 'path',
      required: true,
      schema: { type: 'string' }
    }))
    if (path.endsWith('umpire-candidates'))
      parameters.push({
        name: 'q',
        in: 'query',
        description:
          'Case-insensitive name substring, or the whole slug of one of these people; empty returns no people.',
        schema: { type: 'string', default: '' }
      })
    paths[path] = Object.fromEntries(
      methods.map(method => [
        method,
        {
          summary,
          security: [{ bearer: [] }],
          parameters,
          responses: {
            ...responses,
            200: { description: 'Requested umpire resource' }
          },
          ...(method === 'post' || method === 'put'
            ? {
                requestBody: {
                  required: true,
                  content: {
                    'application/json': { schema: { type: 'object' } }
                  }
                }
              }
            : {})
        }
      ])
    )
  }

  const umpireState = {
    type: 'object',
    nullable: true,
    required: ['certifications'],
    properties: {
      certifications: {
        type: 'array',
        maxItems: 10000,
        items: {
          type: 'object',
          required: ['levelId', 'typeId', 'enabled'],
          properties: {
            levelId: { type: 'string' },
            typeId: { type: 'string' },
            enabled: { type: 'boolean' }
          }
        }
      }
    }
  }
  // Each person is `{ id, name, avatarUrl, affiliations, certifications }`.
  for (const path of [
    '/leagues/{leagueId}/umpire-candidates',
    '/leagues/{leagueId}/umpires'
  ])
    (paths[path] as Record<string, Record<string, unknown>>).get.description =
      'Each of `people` is `{ id, name, avatarUrl, affiliations, ' +
      'certifications }`. `affiliations` is the line under the name: the ' +
      'guarded players, guardians and league teams the caller may see, ' +
      'named as the caller may read them, empty when none is visible.' +
      (path.endsWith('/umpires')
        ? ' On the umpire list each person also carries ' +
          '`umpireAvailability`, their saved filter for this league (null ' +
          'when none is saved). The availability parameters keep only the ' +
          'people whose saved filter leaves the time in: a filter matches ' +
          'on the start, read in its own time zone, as the umpire ' +
          'schedule\u2019s filter matches a game. Somebody with no saved ' +
          'filter counts as available unless `strict` is true. For a ' +
          'game, pass `availableAt`: one instant, read in each saved ' +
          'filter\u2019s zone. `day` and `time` are for a general weekly ' +
          'question: they are read as the wall-clock weekday and time of ' +
          'day in each umpire\u2019s own saved zone, so one `day` and ' +
          '`time` is a different instant for umpires in different zones. ' +
          'With ' +
          '`availableAt` the answer also carries `matchedAt`: for each time ' +
          'zone of the league\u2019s games starting then and of the saved ' +
          'filters (empty when there is neither), ' +
          '`{ timezone, weekday, date, time }`, ' +
          'the weekday (`Monday` … `Sunday`), date (`YYYY-MM-DD`) and time ' +
          'of day (`HH:mm`) the start was matched on there.'
        : '')
  const umpireList = paths['/leagues/{leagueId}/umpires'] as Record<
    string,
    Record<string, unknown>
  >
  umpireList.get.parameters = [
    ...parameters,
    {
      name: 'availableAt',
      in: 'query',
      schema: { type: 'string', format: 'date-time' },
      description:
        'A game start: keeps people whose saved filter has its weekday and ' +
        'time of day, read in the filter\u2019s time zone, within `from`–`to` ' +
        '(both ends inclusive). An ISO 8601 date-time with `Z` or an ' +
        'explicit offset; any other value is 400. Send the `+` of an ' +
        'offset as `%2B`; a space where it belongs (an unencoded `+`, ' +
        'decoded) is read as `+`.'
    },
    {
      name: 'durationMinutes',
      in: 'query',
      schema: { type: 'integer', minimum: 1, maximum: 1440 },
      description:
        'With `availableAt`: the game\u2019s end must also fall by `to` on ' +
        'the same local day.'
    },
    {
      name: 'day',
      in: 'query',
      schema: { type: 'integer', minimum: 0, maximum: 6 },
      description:
        'A weekday, 0 is Monday … 6 is Sunday; goes with `time`. Keeps ' +
        'people whose saved days include it (or who saved no days), read ' +
        'as the weekday in each umpire\u2019s own saved zone, not as one ' +
        'instant; for a game, use `availableAt`.'
    },
    {
      name: 'time',
      in: 'query',
      schema: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' },
      description:
        'A time of day, `HH:mm`; goes with `day`. Keeps people whose saved ' +
        'range holds it (or who saved none), read as wall-clock time in ' +
        'each umpire\u2019s own saved zone; for a game, use `availableAt`.'
    },
    {
      name: 'level',
      in: 'query',
      schema: { type: 'string' },
      description:
        'An umpire level id: keeps people whose saved levels include it, ' +
        'or who saved none.'
    },
    {
      name: 'strict',
      in: 'query',
      schema: { type: 'boolean', default: false },
      description: 'Leaves out people with no saved filter.'
    }
  ]
  const collection = paths['/leagues/{leagueId}/umpires'] as Record<
    string,
    Record<string, unknown>
  >
  collection.put = {
    summary: 'Atomically save changed umpire memberships and certifications',
    description:
      'Only changed canonical people are submitted. Null states mean no umpire role. Before must match current effective permissions; a current state equal to after is an idempotent retry. Unrelated people remain unchanged. A stale changed person returns 409 with no writes. Revokes remove non-final assignments.',
    security: [{ bearer: [] }],
    parameters,
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['changes'],
            properties: {
              changes: {
                type: 'array',
                maxItems: 500,
                items: {
                  type: 'object',
                  required: ['userId', 'before', 'after'],
                  properties: {
                    userId: { type: 'string' },
                    before: umpireState,
                    after: umpireState
                  }
                }
              }
            }
          }
        }
      }
    },
    responses: {
      ...responses,
      200: {
        description:
          'The umpire list as GET answers it with no availability ' +
          'parameters: `people`, each `{ id, name, avatarUrl, ' +
          'affiliations, certifications, umpireAvailability }`.'
      },
      409: errorResponse
    }
  }

  const requirementsPath = paths[
    '/leagues/{leagueId}/umpire-requirements'
  ] as Record<string, Record<string, unknown>>
  requirementsPath.get.description =
    'Each of `divisions` is `{ id, name, logoUrl, leagueId, leaguePictureUrl, ' +
    'requirement, priority }`. `leaguePictureUrl` is the league\u2019s signed picture, ' +
    'or null, which a division with no `logoUrl` is drawn with. `priority` is ' +
    'the division\u2019s position in the league division order, lower first, or ' +
    'null for none; divisions run in that order, those with none after, by ' +
    'name, then id. Each season\u2019s divisions run in the same order.'
  paths['/leagues/{leagueId}/umpire-division-priority'] = {
    put: {
      summary:
        'Save the league division order the umpire schedule’s divisionPriority sort follows',
      description:
        'As an administrator: `divisionIds` are current and upcoming ' +
        'divisions of the league, as ' +
        '`GET /leagues/{leagueId}/umpire-requirements` lists them, first to ' +
        'last. They take the positions they already held, plus new ones after ' +
        'the league\u2019s last for those with none, in the order sent. Every ' +
        'other division of the league keeps its position, an ended ' +
        'season\u2019s included, and a division created later has none, so it ' +
        'sorts last. Answers `divisions` as the requirements read does.',
      security: [{ bearer: [] }],
      parameters,
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['divisionIds'],
              properties: {
                divisionIds: {
                  type: 'array',
                  minItems: 1,
                  maxItems: 500,
                  uniqueItems: true,
                  items: { type: 'string' }
                }
              }
            }
          }
        }
      },
      responses: {
        ...responses,
        200: {
          description:
            'The league\u2019s current and upcoming divisions in their new order'
        }
      }
    }
  }
  requirementsPath.put.requestBody = {
    required: true,
    content: {
      'application/json': {
        schema: {
          type: 'object',
          required: ['divisionIds', 'levelId', 'types'],
          properties: {
            divisionIds: {
              type: 'array',
              minItems: 1,
              items: { type: 'string' }
            },
            levelId: { type: 'string' },
            types: {
              type: 'array',
              items: {
                type: 'object',
                required: ['typeId', 'required', 'optional'],
                properties: {
                  typeId: { type: 'string' },
                  required: { type: 'integer', minimum: 0, maximum: 6 },
                  optional: { type: 'integer', minimum: 0, maximum: 6 }
                }
              }
            }
          }
        }
      }
    }
  }

  paths['/me/umpire-leagues'] = {
    get: {
      summary: 'Managed leagues where the caller holds an explicit umpire role',
      security: [{ bearer: [] }],
      responses: {
        ...responses,
        200: { description: 'Accessible umpire leagues' }
      }
    }
  }
  paths['/leagues/{leagueId}/umpire-schedule'] = {
    get: {
      summary: 'Umpire schedule with availability and conflicts',
      security: [{ bearer: [] }],
      parameters: [
        ...parameters,
        {
          name: 'view',
          in: 'query',
          schema: {
            type: 'string',
            enum: ['umpire', 'league', 'schedule'],
            default: 'umpire'
          },
          description:
            'Legacy umpire involvement or administrator league view; schedule admits league admins and umpires and defaults to divisions whose end date has not passed in the division timezone'
        },
        {
          name: 'paged',
          in: 'query',
          schema: { type: 'string', enum: ['1', 'true'] },
          description:
            'Answer the schedule with `{items, nextCursor, prevCursor, anchorId, counts, positions}` in place of `games`, in its sort. `counts` is null. Not with view=league'
        },
        {
          name: 'sort',
          in: 'query',
          schema: { type: 'string' },
          description:
            'Up to two comma-separated keys of different fields, ' +
            sortKeys +
            '; `none` sorts by date, start time and id alone. Omitted takes ' +
            'the league default (`settings.sort`), else `date,division`. The ' +
            'answer names the sort it applied as `sort`. Anything else is a 400'
        },
        {
          name: 'cursor',
          in: 'query',
          schema: { type: 'string' },
          description:
            'A `nextCursor` or `prevCursor`, with the filters of the query that gave it. It carries the sort its list was read in, which the page keeps whatever the league default became; a different explicit `sort` is a 400. Needs `paged`. A malformed one is a 400'
        },
        {
          name: 'around',
          in: 'query',
          schema: {
            type: 'string',
            pattern: `^(next|${UMPIRE_AROUND_GAME.slice(1, -1)})$`
          },
          description:
            '`next` opens a first page on the game the table opens on, the first under way or still to start, with rows before it. A game id opens it on that game where it is listed (an umpire notice opens the schedule on its game), and as `next` does when the game is not listed (filtered out, or gone). Anything else is a 400. Needs `paged`, and does not take `cursor`'
        },
        {
          name: 'limit',
          in: 'query',
          schema: { type: 'integer', minimum: 1, maximum: 500, default: 50 },
          description:
            'Page size. Only with `paged`. Every page computes the whole schedule, so a page may hold up to 500 rows'
        },
        {
          name: 'priorDivisions',
          in: 'query',
          schema: { type: 'boolean', default: false },
          description:
            'Requires view=schedule. Only league administrators may enable this to include ended divisions; false retains current and upcoming divisions'
        },
        {
          name: 'timezone',
          in: 'query',
          schema: { type: 'string' },
          description:
            'Viewer IANA timezone: row dates and conflict lines are written in it, and days/from/to are matched in it unless filterTimezone is given; omitted uses each game timezone'
        },
        {
          name: 'filterTimezone',
          in: 'query',
          schema: { type: 'string' },
          description:
            'IANA timezone days/from/to are matched in, such as a saved filter\u2019s own; dates stay in timezone. Omitted matches in timezone'
        },
        ...['levels', 'days', 'from', 'to'].map(name => ({
          name,
          in: 'query',
          ...(name === 'days' || name === 'levels'
            ? {
                style: 'form',
                explode: true,
                schema: { type: 'array', items: { type: 'string' } }
              }
            : { schema: { type: 'string', default: '' } }),
          description:
            name === 'days'
              ? 'Repeated weekdays, Monday 0 to Sunday 6; empty means all'
              : name === 'levels'
                ? 'Repeated level IDs with unfilled required umpire positions; optional vacancies do not qualify; empty means all'
                : 'HH:mm in filterTimezone, else timezone (game-local when both are omitted); filtering requires both endpoints, with to after from'
        }))
      ],
      responses: {
        ...responses,
        200: {
          description:
            'Visible games, slot choices and credit teams, in `sort`, the sort applied; `settings.sort` is the league default (null when none is saved). With `paged`, one page of those games, and `positions`: the position columns of the whole filtered list, each with its `optionalHeader`, `Optional`, `Optional in some games` or null'
        }
      }
    }
  }

  const slotSchema = {
    type: 'object',
    properties: {
      slot: { type: 'string', pattern: '^[^:]+:([1-9]|1[0-2])$' },
      userId: { type: 'string' },
      creditTeamId: { type: ['string', 'null'] }
    }
  }
  paths['/games/{gameId}/umpire-slots'] = Object.fromEntries(
    ['post', 'delete'].map(method => [
      method,
      {
        summary:
          method === 'post'
            ? 'Fill an eligible umpire slot and optionally credit a team'
            : 'Remove an assignment, enforcing the self-removal cutoff',
        security: [{ bearer: [] }],
        parameters: [
          {
            name: 'gameId',
            in: 'path',
            required: true,
            schema: { type: 'string' }
          }
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                ...slotSchema,
                required: method === 'post' ? ['slot', 'userId'] : ['slot']
              }
            }
          }
        },
        responses: {
          ...responses,
          200: { description: 'Assignment saved or removed' },
          409: errorResponse
        }
      }
    ])
  )
  paths['/leagues/{leagueId}/umpire-leaderboard'] = {
    get: {
      summary: `Umpires ranked by completed and scheduled games, with team credits: the top ten, or for a league administrator a page of up to ${UMPIRE_LEADERBOARD_MAX_PAGE} of everyone, most first or fewest first`,
      security: [{ bearer: [] }],
      parameters: [
        ...parameters,
        {
          name: 'order',
          in: 'query',
          schema: { type: 'string', enum: ['asc', 'desc'] },
          description:
            'desc is most games first and asc is fewest first; equal counts sort by name either way. Asks for a page, which needs a league administrator; desc once limit or offset asks for one'
        },
        {
          name: 'limit',
          in: 'query',
          schema: {
            type: 'integer',
            minimum: 1,
            maximum: UMPIRE_LEADERBOARD_MAX_PAGE
          },
          description: `How many people each ranking returns. Asks for a page, which needs a league administrator; ${UMPIRE_LEADERBOARD_MAX_PAGE} once order or offset asks for one`
        },
        {
          name: 'offset',
          in: 'query',
          schema: { type: 'integer', minimum: 0 },
          description:
            'How many people each ranking skips. Asks for a page, which needs a league administrator; 0 once order or limit asks for one'
        }
      ],
      responses: {
        ...responses,
        200: {
          description:
            'Completed and scheduled people rankings and team credits. Without order, limit or offset, the top ten with at least one game. With any of them, every current league umpire, including those with no games, and anyone else with a game still counted, such as a removed umpire, and page: {order, limit, offset, total}; only the real top ten have a symbol. Each of them needs a league administrator. Pages rank live data, so a signup between two reads can move someone across a page boundary.'
        }
      }
    }
  }
  paths['/leagues/{leagueId}/me/umpire-availability'] = {
    get: {
      summary: 'Read your saved umpire availability filter for a league',
      description:
        'For whoever may open the league\u2019s umpire schedule: a league ' +
        'administrator or a holder of its umpire role. Anybody else, and a ' +
        'league that does not manage umpires, gets 404.',
      security: [{ bearer: [] }],
      parameters,
      responses: {
        ...responses,
        200: {
          description: 'The saved filter, null when none is saved',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['availability'],
                properties: { availability: umpireAvailabilitySchema }
              }
            }
          }
        }
      }
    },
    put: {
      summary: 'Save your umpire availability filter for a league',
      description:
        'Replaces the saved filter. Null, or a filter with no levels, days ' +
        'or range, clears it. `timezone` is required; `from` and `to` come ' +
        'together, with `to` after `from`. Otherwise 400. A level that is ' +
        'not the league\u2019s (deleted, or another league\u2019s) is ' +
        'dropped, as a read drops it. Who may save is who may read.',
      security: [{ bearer: [] }],
      parameters,
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['availability'],
              properties: { availability: umpireAvailabilitySchema }
            }
          }
        }
      },
      responses: {
        ...responses,
        200: {
          description: 'The filter as saved, null when cleared',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['availability'],
                properties: { availability: umpireAvailabilitySchema }
              }
            }
          }
        }
      }
    }
  }
  paths['/leagues/{leagueId}/umpires/{userId}/commitments'] = {
    get: {
      summary:
        'An umpire\u2019s games in a time window, as a league administrator',
      description:
        'The games the umpire is assigned to and the games they play in, ' +
        'rostered or as a guest but not where they are unrostered ' +
        '(through any merged account), that overlap the window: they start ' +
        'by `to` and end at or after `from` (a game with no end lasting the ' +
        'default event length), so a game already under way at `from` ' +
        'counts. Limited to leagues the caller administers, sorted by ' +
        'start. The window is at most 31 days. A person who does not hold ' +
        'this league\u2019s umpire role is 404.',
      security: [{ bearer: [] }],
      parameters: [
        ...parameters,
        {
          name: 'userId',
          in: 'path',
          required: true,
          schema: { type: 'string' }
        },
        {
          name: 'from',
          in: 'query',
          required: true,
          schema: { type: 'string', format: 'date-time' },
          description:
            'An ISO 8601 date-time with `Z` or an explicit offset; any ' +
            'other value is 400. Send the `+` of an offset as `%2B`; a ' +
            'space where it belongs (an unencoded `+`, decoded) is read as `+`.'
        },
        {
          name: 'to',
          in: 'query',
          required: true,
          schema: { type: 'string', format: 'date-time' },
          description:
            'An ISO 8601 date-time with `Z` or an explicit offset; any ' +
            'other value is 400. Send the `+` of an offset as `%2B`; a ' +
            'space where it belongs (an unencoded `+`, decoded) is read as `+`.'
        }
      ],
      responses: {
        ...responses,
        200: {
          description: 'The commitments',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['commitments'],
                properties: {
                  commitments: {
                    type: 'array',
                    items: {
                      type: 'object',
                      required: [
                        'gameId',
                        'leagueId',
                        'startAt',
                        'endAt',
                        'home',
                        'away',
                        'role'
                      ],
                      properties: {
                        gameId: { type: 'string' },
                        leagueId: { type: 'string' },
                        startAt: { type: 'string', format: 'date-time' },
                        endAt: {
                          type: 'string',
                          format: 'date-time',
                          description:
                            'The stored end, or three hours after the start.'
                        },
                        home: { type: 'string' },
                        away: { type: 'string' },
                        role: { type: 'string', enum: ['umpire', 'player'] },
                        slot: {
                          type: 'string',
                          description: 'The umpire position, for `umpire`.'
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
  return paths
}
