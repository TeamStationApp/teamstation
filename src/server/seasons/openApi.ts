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
      canOpenAssessments: {
        type: 'boolean',
        description:
          'Whether the reader may open an assessment of the season: an administrator of the league, or an assessor assigned to one'
      },
      canOpenDrafts: {
        type: 'boolean',
        description:
          'Whether the reader may open a draft of the season: an administrator of the league, or the head coach of a team in one'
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
  const player = {
    type: 'object',
    required: ['userId', 'name', 'avatarUrl', 'teams', 'added'],
    properties: {
      userId: { type: 'string' },
      name: { type: 'string', description: 'As the reader may read it' },
      avatarUrl: { type: ['string', 'null'] },
      teams: {
        type: 'array',
        description: 'The season’s teams they play on, by name; empty for none',
        items: {
          type: 'object',
          required: ['id', 'name', 'division'],
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            division: { type: 'string', description: 'Its division’s name' }
          }
        }
      },
      added: {
        type: 'boolean',
        description: 'Whether they were added straight to the season'
      }
    }
  }
  const nothing = { type: 'null' }
  const dates =
    'A season holds the dates its divisions take: changing them changes every division of the season that does not override its own, and supersedes the pending requests of those whose dates changed.'
  return {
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
          'For its league’s administrators. `fromSeasonId` is another season of the same league: 409 for another league’s, 404 for one there is not. One division is made in this season for each of that season’s, in its order, with its name, age group, picture, term, Playing Time Rules, Game Rules, fence distance, ERA innings, spectator access, player name privacy and schedule settings; never its teams, games, people, roles, umpire needs or dates, which are this season’s. The copies of divisions that a sort has placed join the end of the league’s sorted divisions; the others have no place of their own and go by start date, newest first. The other season’s division pairs whose two divisions were both copied join this season’s, naming the copies. `idempotencyKey`, optional, is the copy’s retry key: sent again for the same two seasons it answers the season as it now is and copies nothing again; for other seasons it is 409. Send one, so that a copy whose answer was lost is not made twice.',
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
    },
    '/seasons/{seasonId}/players': {
      get: {
        summary: 'Who plays in a season, by name, a page at a time',
        description:
          'For its league’s administrators; anybody else is 403, and no public read says who or how many they are. A player is in a season by playing on a team active in one of its divisions, by being added straight to it, or both, and is listed once, whatever accounts of theirs were merged. `q` keeps the players every typed word finds by a word of the name you are shown; a surname you are not shown finds nobody by a part of it. A page of a search may be empty and still have a `nextCursor`: go on from there.',
        security: [{ bearer: [] }],
        parameters: [
          seasonId,
          {
            name: 'q',
            in: 'query',
            schema: { type: 'string', maxLength: 100, default: '' }
          },
          {
            name: 'cursor',
            in: 'query',
            schema: { type: 'string' },
            description:
              'The `nextCursor` of the page before, with the same `q`. Omitted: the first page'
          },
          {
            name: 'limit',
            in: 'query',
            schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 }
          },
          {
            name: 'forAssessment',
            in: 'query',
            schema: { type: 'string' },
            description:
              'Only whom this assessment of the season may add: everybody not in it. Not with `forDraft`; 404 for an assessment of another season'
          },
          {
            name: 'forDraft',
            in: 'query',
            schema: { type: 'string' },
            description:
              'Only whom this draft of the season may add: those on none of the season’s teams, not in the draft, and picked in no draft of the season. Not with `forAssessment`; 404 for a draft of another season'
          }
        ],
        responses: {
          200: {
            description: 'One page of players',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: [
                    'items',
                    'nextCursor',
                    'prevCursor',
                    'anchorId',
                    'counts'
                  ],
                  properties: {
                    items: { type: 'array', items: player },
                    nextCursor: { type: ['string', 'null'] },
                    prevCursor: nothing,
                    anchorId: nothing,
                    counts: nothing,
                    total: {
                      type: 'integer',
                      description:
                        'Everybody in the season: on the first page with no `q` only'
                    }
                  }
                }
              }
            }
          },
          400: errorResponse,
          401: errorResponse,
          403: errorResponse,
          404: errorResponse
        }
      },
      post: {
        summary: 'Put a player in a season without a team',
        description:
          'For its league’s administrators. With `userId`, the player must be one `GET /users?forSeason=` lists, or be in the season already (404 otherwise). Somebody there only by playing on one of its teams is added too, and stays when they leave the team. 200 when they had been added before, which changes nothing. An id merged into another is that person. With `name` and `operationId`, a player the league may not have yet: when it has somebody of that name, 409 with `details.matches`, to be sent again with `matchUserId` or `createDistinct`. The birth date is kept in the league’s private registration, and a match’s `registrationVersion` is sent with it. The same `operationId` and body again answer the same player with 200, and another body under it is 409.',
        security: [{ bearer: [] }],
        parameters: [seasonId],
        requestBody: body({
          oneOf: [
            {
              type: 'object',
              required: ['userId'],
              properties: { userId: { type: 'string' } }
            },
            {
              type: 'object',
              required: ['name', 'operationId'],
              properties: {
                name: {
                  type: 'object',
                  required: ['firstName', 'lastName'],
                  description: 'One of the two names may be empty',
                  properties: {
                    firstName: { type: 'string', maxLength: 100 },
                    lastName: { type: 'string', maxLength: 100 },
                    birthDate: {
                      type: ['string', 'null'],
                      format: 'date',
                      description: 'null clears the one a match has'
                    }
                  }
                },
                operationId: {
                  type: 'string',
                  pattern: '^[a-zA-Z0-9_-]{1,100}$'
                },
                matchUserId: {
                  type: 'string',
                  description: 'One of the `matches`; not with `createDistinct`'
                },
                registrationVersion: {
                  type: 'integer',
                  minimum: 0,
                  description:
                    'That match’s version, required with a birth date'
                },
                createDistinct: {
                  type: 'boolean',
                  const: true,
                  description: 'Somebody else of the same name'
                }
              }
            }
          ]
        }),
        responses: {
          200: {
            description: 'The player, added before',
            content: { 'application/json': { schema: player } }
          },
          201: {
            description: 'The player, added',
            content: { 'application/json': { schema: player } }
          },
          400: errorResponse,
          401: errorResponse,
          403: errorResponse,
          404: errorResponse,
          409: errorResponse
        }
      },
      patch: {
        summary: 'Add and remove a season’s players at once',
        description:
          'For its league’s administrators. Takes `remove` out of the season and then puts `add` in, all of them or none, with the checks of `DELETE` and `POST`; a refusal begins with the name of the player it is about. At most 5,000 ids together, and an id in both lists is 400. Somebody in the season already, or out of it, is left as they are. Send an `Idempotency-Key` to be able to repeat a request whose answer was lost: without one, a removal that was made is refused the second time when the player is also on a team of the season.',
        security: [{ bearer: [] }],
        parameters: [
          seasonId,
          {
            name: 'Idempotency-Key',
            in: 'header',
            required: false,
            description:
              'A key the sender makes for this one request, 1 to 200 visible ASCII characters. The same request again with it is answered as the first was and writes nothing; with any other request, 409.',
            schema: { type: 'string', minLength: 1, maxLength: 200 }
          }
        ],
        requestBody: body({
          type: 'object',
          required: ['add', 'remove'],
          properties: {
            add: { type: 'array', items: { type: 'string' } },
            remove: { type: 'array', items: { type: 'string' } }
          }
        }),
        responses: {
          200: {
            description: 'The ids written',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['added', 'removed'],
                  properties: {
                    added: { type: 'array', items: { type: 'string' } },
                    removed: { type: 'array', items: { type: 'string' } }
                  }
                }
              }
            }
          },
          400: errorResponse,
          401: errorResponse,
          403: errorResponse,
          404: errorResponse,
          409: errorResponse
        }
      }
    },
    '/seasons/{seasonId}/players/{userId}': {
      delete: {
        summary: 'Take back a player added to a season',
        description:
          'For its league’s administrators. Somebody who also plays on one of its teams stays in the season by that. 409 for somebody in it only by playing on a team: remove them from the team instead. 409 too while a draft of the season has them picked, for good once it is published. 204 too for somebody not in it, so a repeated request does nothing.',
        security: [{ bearer: [] }],
        parameters: [
          seasonId,
          {
            name: 'userId',
            in: 'path',
            required: true,
            schema: { type: 'string' }
          }
        ],
        responses: {
          204: { description: 'Removed, or not there' },
          401: errorResponse,
          403: errorResponse,
          404: errorResponse,
          409: errorResponse
        }
      }
    }
  }
}
