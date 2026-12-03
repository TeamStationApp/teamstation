/**
 * The season routes (`routes/seasons.ts`) as the API document describes
 * them. Tess builds her API index, bodies included, from this.
 */
export function seasonPaths(errorResponse: unknown): Record<string, unknown> {
  const date = { type: 'string', format: 'date' }
  const division = {
    type: 'object',
    required: ['id', 'name', 'logoUrl', 'leaguePictureUrl', 'teams'],
    properties: {
      id: { type: 'string' },
      name: { type: 'string' },
      logoUrl: { type: ['string', 'null'] },
      leaguePictureUrl: {
        type: ['string', 'null'],
        description:
          'Its league’s signed picture, which a division with no `logoUrl` is drawn with'
      },
      teams: {
        type: 'integer',
        description: 'The teams active in it'
      }
    }
  }
  const summary = {
    type: 'object',
    required: [
      'id',
      'name',
      'startsOn',
      'endsOn',
      'timezone',
      'leagueId',
      'divisions'
    ],
    properties: {
      id: { type: 'string', pattern: '^szn_' },
      name: { type: 'string' },
      startsOn: date,
      endsOn: date,
      timezone: { type: 'string' },
      leagueId: { type: 'string' },
      divisions: {
        type: 'array',
        items: division,
        description:
          'Its divisions in the league division order: those with a position first, by position, then by start date, newest first, then by name, then id'
      }
    }
  }
  const detail = {
    type: 'object',
    required: [...summary.required, 'league', 'canManage'],
    properties: {
      ...summary.properties,
      league: {
        type: 'object',
        required: ['id', 'name', 'logoUrl'],
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          logoUrl: { type: ['string', 'null'] }
        }
      },
      canManage: {
        type: 'boolean',
        description: 'Whether the reader administers its league'
      },
      resolvedGameRules: {
        $ref: '#/components/schemas/ServedGameRules',
        description:
          'The Game Rules the season resolves to: its league’s, then its own'
      },
      gameRules: {
        oneOf: [
          { $ref: '#/components/schemas/StoredGameRules' },
          { type: 'null' }
        ],
        description:
          'For its league’s administrators only: the season’s own Game Rules, or null'
      },
      divisionPairs: {
        type: ['array', 'null'],
        items: { $ref: '#/components/schemas/DivisionPair' },
        description:
          'For its league’s administrators only: the rules for games between two of its divisions, or null for none. A pair is kept and served only while both its divisions are in the season.'
      }
    }
  }
  const answer = (description: string): unknown => ({
    description,
    content: { 'application/json': { schema: detail } }
  })
  const body = (schema: unknown): unknown => ({
    required: true,
    content: { 'application/json': { schema } }
  })
  const seasonId = {
    name: 'seasonId',
    in: 'path',
    required: true,
    schema: { type: 'string' }
  }
  const refusals = {
    400: errorResponse,
    401: errorResponse,
    403: errorResponse,
    404: errorResponse,
    409: errorResponse
  }
  const dates =
    'A season holds the dates its divisions take: changing them changes every division of the season that does not override its own, and supersedes the pending requests of those whose dates changed.'
  const leagueDivision = {
    type: 'object',
    required: [
      'id',
      'kind',
      'name',
      'parentNames',
      'imageUrl',
      'locality',
      'startsOn',
      'endsOn',
      'timezone',
      'leagueId',
      'leaguePictureUrl',
      'season',
      'datesOverridden'
    ],
    properties: {
      id: { type: 'string' },
      kind: { type: 'string', enum: ['division'] },
      name: { type: 'string' },
      parentNames: {
        type: 'array',
        items: { type: 'string' },
        description: 'The league’s name'
      },
      imageUrl: { type: ['string', 'null'] },
      locality: {
        type: ['object', 'null'],
        description: 'The league’s locality'
      },
      startsOn: date,
      endsOn: date,
      timezone: { type: 'string' },
      external: { type: 'boolean' },
      leagueId: { type: 'string' },
      leaguePictureUrl: {
        type: ['string', 'null'],
        description:
          'Its league’s signed picture, which a division with no `imageUrl` is drawn with'
      },
      season: {
        type: ['object', 'null'],
        required: ['id', 'name'],
        properties: {
          id: { type: 'string', pattern: '^szn_' },
          name: { type: 'string' }
        },
        description: 'Its season; null for a division in no season'
      },
      datesOverridden: {
        type: 'boolean',
        description: 'True when its dates are its own rather than its season’s'
      }
    }
  }
  return {
    '/league-divisions': {
      get: {
        summary: 'Every division of a league, in a season or in none',
        description:
          'Anybody may read them, as anybody may read a league. Each division is the public group a league division is everywhere else, with its season; newest start date first, then name and id, the newest 500 of a league with more. Only the divisions and their seasons: no teams, games or people. 400 without a league, 404 for a league there is not.',
        parameters: [
          {
            name: 'league',
            in: 'query',
            required: true,
            schema: { type: 'string' }
          }
        ],
        responses: {
          200: {
            description: 'The league and its divisions',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['league', 'divisions'],
                  properties: {
                    league: {
                      type: 'object',
                      required: ['id', 'name'],
                      properties: {
                        id: { type: 'string' },
                        name: { type: 'string' }
                      }
                    },
                    divisions: { type: 'array', items: leagueDivision }
                  }
                }
              }
            }
          },
          400: errorResponse,
          404: errorResponse
        }
      }
    },
    '/seasons': {
      get: {
        summary: 'A league’s seasons, newest-ending first, a page at a time',
        description:
          'Anybody may read them, as anybody may read a league. Seasons run by `endsOn`, latest first, then `startsOn`, latest first, then name and id. `more` is true while seasons remain after this page. 404 for a league there is not.',
        parameters: [
          {
            name: 'league',
            in: 'query',
            required: true,
            schema: { type: 'string' }
          },
          {
            name: 'limit',
            in: 'query',
            schema: { type: 'integer', minimum: 1, maximum: 50, default: 20 }
          },
          {
            name: 'offset',
            in: 'query',
            schema: { type: 'integer', minimum: 0, default: 0 }
          }
        ],
        responses: {
          200: {
            description: 'One page of seasons, each with its divisions',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['seasons', 'more'],
                  properties: {
                    seasons: { type: 'array', items: summary },
                    more: { type: 'boolean' }
                  }
                }
              }
            }
          },
          400: errorResponse,
          404: errorResponse
        }
      },
      post: {
        summary: 'Make a season in a league you administer',
        description:
          'It holds no division yet. A division joins it when it is created in it (`POST /divisions` with `seasonId`), moved into it (`PUT /groups/division/{id}` with `seasonId`), linked into it, or copied into it. `idempotencyKey` is the create’s retry key, as every create’s is: sent again with the same details it answers the season it made first and makes nothing; with other details it is 409. ' +
          dates,
        security: [{ bearer: [] }],
        requestBody: body({
          type: 'object',
          required: [
            'leagueId',
            'name',
            'startsOn',
            'endsOn',
            'timezone',
            'idempotencyKey'
          ],
          properties: {
            leagueId: { type: 'string' },
            name: { type: 'string', minLength: 1, maxLength: 120 },
            startsOn: date,
            endsOn: date,
            timezone: { type: 'string' },
            idempotencyKey: { type: 'string', minLength: 8, maxLength: 120 }
          }
        }),
        responses: {
          ...refusals,
          201: answer('The season, as `GET /seasons/{seasonId}` answers it')
        }
      }
    },
    '/seasons/{seasonId}': {
      get: {
        summary: 'One season, its league and its divisions',
        description:
          'Anybody may read it. `canManage` is true for its league’s administrators.',
        parameters: [seasonId],
        responses: { 200: answer('The season'), 404: errorResponse }
      },
      put: {
        summary: 'Rename a season, change its dates or set its Game Rules',
        description:
          'For its league’s administrators; an administrator of one of its divisions alone may not. Send only what changes. A date sent alone keeps the stored other one, and the end may not precede the start. `gameRules` is the season’s own preset and overrides (null clears them). `divisionPairs` replaces every pair the season keeps (null clears them); a pair naming a division outside the season is dropped, not refused, so a pair is kept and served only while both its divisions are in the season. Both are taken exactly: a bad preset, switch or value, a pair with a missing or bad field, or two pairs joining the same divisions, is refused with 400 naming it, and nothing is stored. A change to either is told to the season’s games, not locked yet, that somebody could have open now. ' +
          dates,
        security: [{ bearer: [] }],
        parameters: [seasonId],
        requestBody: body({
          type: 'object',
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 120 },
            startsOn: date,
            endsOn: date,
            timezone: { type: 'string' },
            gameRules: {
              oneOf: [
                { $ref: '#/components/schemas/StoredGameRules' },
                { type: 'null' }
              ]
            },
            divisionPairs: {
              type: ['array', 'null'],
              items: { $ref: '#/components/schemas/DivisionPair' }
            }
          }
        }),
        responses: { ...refusals, 200: answer('The season as it now is') }
      },
      delete: {
        summary: 'Delete a season that holds no division',
        description:
          'For its league’s administrators. 409 while it holds any division: move or remove them first. A division moved out of a season leaves it in place, empty.',
        security: [{ bearer: [] }],
        parameters: [seasonId],
        responses: { ...refusals, 204: { description: 'Deleted' } }
      }
    },
    '/seasons/{seasonId}/copy-divisions': {
      post: {
        summary: 'Copy another season’s divisions into this one',
        description:
          'For its league’s administrators. `fromSeasonId` is another season of the same league: 409 for another league’s, 404 for one there is not. One division is made in this season for each of that season’s, in its order, with its name, age group, picture, term, Playing Time Rules, Game Rules, fence distance, ERA innings, spectator access, player name privacy and schedule settings; never its teams, games, people, roles, umpire needs or dates, which are this season’s. The copies join the end of the league division order. The other season’s division pairs whose two divisions were both copied join this season’s, naming the copies. `idempotencyKey`, optional, is the copy’s retry key: sent again for the same two seasons it answers the season as it now is and copies nothing again; for other seasons it is 409. Send one, so that a copy whose answer was lost is not made twice.',
        security: [{ bearer: [] }],
        parameters: [seasonId],
        requestBody: body({
          type: 'object',
          required: ['fromSeasonId'],
          properties: {
            fromSeasonId: { type: 'string', pattern: '^szn_' },
            idempotencyKey: { type: 'string', minLength: 8, maxLength: 120 }
          }
        }),
        responses: {
          ...refusals,
          200: answer('The season with its new divisions')
        }
      }
    },
    '/seasons/{seasonId}/division-order': {
      put: {
        summary: 'Sort a season’s divisions',
        description:
          'For its league’s administrators. `divisionIds` lists every division of the season once, first to last (400 otherwise). They take the positions they already held in the league division order, which the umpire priority screen shows too, plus new ones after the league’s last for those with none, in the order sent; every other division of the league keeps its position.',
        security: [{ bearer: [] }],
        parameters: [seasonId],
        requestBody: body({
          type: 'object',
          required: ['divisionIds'],
          properties: {
            divisionIds: {
              type: 'array',
              uniqueItems: true,
              items: { type: 'string' }
            }
          }
        }),
        responses: { ...refusals, 200: answer('The season, sorted') }
      }
    }
  }
}
