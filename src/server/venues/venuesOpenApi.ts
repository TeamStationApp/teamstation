import { FIELD_SIZES } from '../../common/venues'

export const timedBlackoutsSchema = {
  type: 'array',
  maxItems: 366,
  items: {
    type: 'object',
    required: ['date', 'start', 'end'],
    properties: {
      date: { type: 'string', format: 'date' },
      start: { type: 'string', pattern: '^(?:[01][0-9]|2[0-3]):(?:00|30)$' },
      end: {
        type: 'string',
        pattern: '^(?:(?:[01][0-9]|2[0-3]):(?:00|30)|24:00)$'
      }
    }
  }
}

/** The venue registry's paths, merged into `openApiDocument`. */
export function venuePaths(errorResponse: unknown): Record<string, unknown> {
  const errors = {
    400: errorResponse,
    401: errorResponse,
    403: errorResponse,
    404: errorResponse,
    409: errorResponse,
    415: errorResponse,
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
  const weeklyHours = {
    type: 'array',
    description:
      'At most one range per weekday (0 is Sunday); times are HH:MM on 5-minute steps, in the venue’s time zone, and an end may be 24:00.',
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
  const windows = {
    type: 'array',
    maxItems: 20,
    description:
      'Dated weekly hours, ordered by start. An omitted end lasts until the next start; gaps are closed, and a window with every day off closes its dates. An empty list is open 00:00–24:00 every day.',
    items: {
      type: 'object',
      required: ['from', 'hours'],
      properties: {
        from: { type: 'string', format: 'date' },
        until: { type: 'string', format: 'date' },
        hours: weeklyHours
      }
    }
  }
  const dates = {
    type: 'array',
    items: { type: 'string', format: 'date' },
    maxItems: 366
  }
  const photo = {
    type: 'object',
    required: ['contentType', 'base64'],
    description:
      'A JPEG, PNG or WebP of at most 10 MiB; stored 16:9 at 640 and 1280 wide.',
    properties: {
      contentType: {
        type: 'string',
        enum: ['image/jpeg', 'image/png', 'image/webp']
      },
      base64: { type: 'string' }
    }
  }
  const sizes = {
    type: 'array',
    items: { type: 'string', enum: [...FIELD_SIZES] }
  }
  const field = {
    type: 'object',
    properties: {
      name: { type: 'string', maxLength: 100 },
      sizes,
      pin: {
        type: ['object', 'null'],
        properties: {
          latitude: { type: 'number' },
          longitude: { type: 'number' }
        }
      },
      startsOn: { type: ['string', 'null'], format: 'date' },
      endsOn: { type: ['string', 'null'], format: 'date' },
      windows: {
        ...windows,
        type: ['array', 'null'],
        description:
          'Null inherits the venue’s windows; an empty list is open 00:00–24:00 every day.'
      },
      hours: {
        ...weeklyHours,
        type: ['array', 'null'],
        description:
          'Null uses the venue’s default hours; an empty week is open 00:00–24:00 every day.'
      },
      blackouts: dates,
      timedBlackouts: timedBlackoutsSchema,
      photo
    }
  }
  // What a full venue answers, read or written.
  const venueParts =
    'The venue: fields, owners, claims, rights and map, and uses: for each league the caller administers whose claims do not count on it (their own leagues, never every league for a site administrator), by name, { leagueId, leagueName, fieldIds }, the venue’s live fields that league lists for scheduling, in its added fields or its run’s chosen fields'
  const detail = {
    200: { description: venueParts },
    ...errors
  }
  const created = {
    201: { description: venueParts },
    ...errors
  }
  return {
    '/venues': {
      get: {
        summary: 'List or search venues',
        security: [{ bearer: [] }],
        description:
          'With league, the venues those leagues own, are claiming or, for a league the caller administers, use for scheduling come first, each with league true, and without query they are all that is listed. Without query: the caller’s leagues’ venues, then other claimed venues, nearest to near first. With query: matches the caller’s leagues own, then claimed, then unclaimed, then Google places not yet in the registry (id null). With place, the one venue for that Google place: the registry’s, or the place itself with id null; each item is then a full venue.',
        parameters: [
          {
            name: 'query',
            in: 'query',
            schema: { type: 'string' },
            description: 'A name or address to search for; omitted lists.'
          },
          {
            name: 'near',
            in: 'query',
            schema: { type: 'string' },
            description:
              'latitude,longitude to sort by distance; omitted sorts by name.'
          },
          {
            name: 'league',
            in: 'query',
            schema: { type: 'array', items: { type: 'string' } },
            description:
              'Repeatable; the leagues whose venues come first. Omitted, no venue is marked as a league’s.'
          },
          {
            name: 'place',
            in: 'query',
            schema: { type: 'string' },
            description:
              'A Google place id, asked for alone; omitted lists venues.'
          }
        ],
        responses: {
          200: {
            description:
              '{ items }: venue summaries, each with `league`, true for one of the asked leagues’ venues, or full venues'
          },
          ...errors
        }
      },
      post: {
        summary: 'Add a Google place to the registry and claim it',
        security: [{ bearer: [] }],
        description:
          'The caller must administer the league. The claim waits seven days for a site administrator, or becomes a request to co-own when the venue is already claimed.',
        requestBody: jsonBody({
          type: 'object',
          required: ['placeId', 'leagueId'],
          properties: {
            placeId: { type: 'string' },
            leagueId: { type: 'string' }
          }
        }),
        responses: created
      }
    },
    '/venues/{venueId}': {
      get: {
        summary: 'Read a venue',
        security: [{ bearer: [] }],
        parameters: [pathId('venueId')],
        responses: detail
      },
      put: {
        summary: 'Change a venue',
        security: [{ bearer: [] }],
        description:
          'For an owning league’s admin, a site administrator, or the league holding the first pending claim. Missing keys keep their values.',
        parameters: [pathId('venueId')],
        requestBody: jsonBody({
          type: 'object',
          properties: {
            name: { type: 'string', maxLength: 200 },
            sizeSwitchMinutes: { type: 'integer', minimum: 0, maximum: 240 },
            defaultHours: {
              ...weeklyHours,
              description: `${weeklyHours.description} An empty week is open 00:00–24:00 every day.`
            },
            defaultWindows: windows,
            defaultBlackouts: dates,
            defaultTimedBlackouts: timedBlackoutsSchema,
            photo
          }
        }),
        responses: detail
      }
    },
    '/venues/{venueId}/claims': {
      post: {
        summary: 'Claim a venue, or ask to co-own it',
        security: [{ bearer: [] }],
        parameters: [pathId('venueId')],
        requestBody: jsonBody({
          type: 'object',
          required: ['leagueId'],
          properties: { leagueId: { type: 'string' } }
        }),
        responses: created
      }
    },
    '/venues/{venueId}/claims/{claimId}/decisions': {
      post: {
        summary: 'Approve or reject a claim or request to co-own',
        security: [{ bearer: [] }],
        description:
          'A first claim is decided by a site administrator; a request to co-own by one, or by an owning league’s admin.',
        parameters: [pathId('venueId'), pathId('claimId')],
        requestBody: jsonBody({
          type: 'object',
          required: ['decision'],
          properties: {
            decision: { type: 'string', enum: ['approve', 'reject'] }
          }
        }),
        responses: detail
      }
    },
    '/venues/{venueId}/claims/{claimId}': {
      delete: {
        summary: 'Leave, withdraw or remove a claim',
        security: [{ bearer: [] }],
        description:
          'The league’s admin leaves; a site administrator removes. The venue is unclaimed once no claim counts, and keeps its fields.',
        parameters: [pathId('venueId'), pathId('claimId')],
        responses: detail
      }
    },
    '/venues/{venueId}/fields': {
      post: {
        summary: 'Add a field',
        security: [{ bearer: [] }],
        parameters: [pathId('venueId')],
        requestBody: jsonBody({ ...field, required: ['name', 'sizes'] }),
        responses: created
      }
    },
    '/venues/{venueId}/fields/{fieldId}': {
      put: {
        summary: 'Change a field',
        security: [{ bearer: [] }],
        description: 'Missing keys keep their values.',
        parameters: [pathId('venueId'), pathId('fieldId')],
        requestBody: jsonBody(field),
        responses: detail
      },
      delete: {
        summary: 'Delete a field',
        security: [{ bearer: [] }],
        description:
          'Games on the field stay; upcoming ones are warned that the field was deleted.',
        parameters: [pathId('venueId'), pathId('fieldId')],
        responses: detail
      }
    },
    '/venues/{venueId}/fields/{fieldId}/league-times': {
      get: {
        summary: 'Read every league’s times for a field',
        security: [{ bearer: [] }],
        description:
          'For anyone signed in. Each league with times of its own for the field (date windows, which null leaves on the field’s own, blackout dates or timed blackouts), the venue’s owners first, oldest claim first, then the rest by name; canEdit when the caller administers the league. viewerLeagues are the leagues the caller administers (their own, never every league for a site administrator) that have set no times for it. A deleted field, or one not on this venue, is not found. Changes go through the league’s league-hours route.',
        parameters: [
          pathId('venueId'),
          pathId('fieldId'),
          {
            name: 'leagueId',
            in: 'query',
            schema: { type: 'string' },
            description:
              'A league to answer as asked, listed or not; omitted, asked is absent.'
          }
        ],
        responses: {
          200: {
            description:
              '{ fieldName, venueName, byVenue, fieldWindows, leagues: [{ leagueId, name, imageUrl, owner, canEdit, windows, blackouts, timedBlackouts }], viewerLeagues: [{ leagueId, name, owner }], asked }: byVenue when the venue’s name alone names the field; fieldWindows the field’s effective date windows; asked { leagueId, name, imageUrl, owner }, or null for no such league'
          },
          ...errors
        }
      }
    }
  }
}
