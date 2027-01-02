import {
  MAX_RUN_LEAGUES,
  MAX_SETUP_DIVISIONS
} from '../../common/divisionScheduling'
import { FIELD_SIZES } from '../../common/venues'
import { crossSchedule } from '../scheduler/schedulingSetupOpenApi'

/** The leagues a build schedules together: `PreviewRun`. */
const run = {
  type: 'object',
  required: ['leagues'],
  description:
    'What to schedule, the path’s league first. Left out, the divisions that league has chosen, in any season; and a recalculation keeps its preview’s.',
  properties: {
    leagues: {
      type: 'array',
      minItems: 1,
      maxItems: MAX_RUN_LEAGUES,
      items: {
        type: 'object',
        required: ['leagueId', 'seasonId', 'divisionIds'],
        properties: {
          leagueId: { type: 'string' },
          seasonId: { type: 'string' },
          divisionIds: {
            type: 'array',
            maxItems: MAX_SETUP_DIVISIONS,
            items: { type: 'string' }
          }
        }
      }
    },
    groups: crossSchedule.properties.groups,
    countInBoth: crossSchedule.properties.countInBoth
  }
}

/** The Auto-Scheduler preview paths, merged into `openApiDocument`. */
export function schedulePreviewPaths(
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
  const preview = {
    description:
      'The preview: id, leagueId, mode, existing, status (building, open, published, discarded), options (games, fairness, reasons, unmet), blocking, edits, replacing, publishedOption, publishedAt, published (each published game’s state), teams, divisions (each with startsOn, its first day, and participants, every active team; and its leagueId when several leagues are scheduled together), leagues (each league scheduled, with its name, the one the preview was built for first) and groups (the divisions whose teams play each other, each with its name) when it has any, and fields, each field with its timezone, the zone its games are placed and read in. A preview built with practices also has, on each option, practices (key, divisionId, teamId, fieldId, startAt, endAt), shortfalls (the practices that found no place, by team and week, with why), joinedTeamIds (by practice key, the teams of the published practices it joins) and bookedOver (by practice key, the other league’s booking it was placed over), or practicesFailed: true when they could not be built; replacingPractices, how many published practices publishing replaces; practiceFields, the names and timezone of each field the practices are on; joinedTeams, the joined teams that are not in teams; sharedCoaches, for each league that keeps a head coach’s teams apart, its divisionIds and the lists of teams with one head coach; and edits.displacedPracticeKeys, the practices the added games took the place of. Those are left out of a preview of games alone. Each division has bufferMinutes, the minutes its games keep free before them, and playsGames, false for one built for practices alone. For apps built before exhibition games left the Auto-Scheduler, each division also carries exhibitionTeams: [] and each fairness line exhibitionTeam: false and exhibitionGames: 0.'
  }
  const addedGame = {
    type: 'object',
    required: [
      'divisionId',
      'homeTeamId',
      'awayTeamId',
      'fieldId',
      'size',
      'startAt',
      'endAt'
    ],
    properties: {
      divisionId: { type: 'string' },
      homeTeamId: { type: 'string' },
      awayTeamId: { type: 'string' },
      exhibition: { type: 'boolean' },
      fieldId: { type: 'string' },
      size: { type: 'string', enum: [...FIELD_SIZES] },
      startAt: { type: 'string', format: 'date-time' },
      endAt: { type: 'string', format: 'date-time' }
    }
  }
  const practice = {
    type: 'object',
    required: ['key', 'divisionId', 'teamId', 'fieldId', 'startAt', 'endAt'],
    properties: {
      key: { type: 'string' },
      divisionId: { type: 'string' },
      teamId: { type: 'string' },
      fieldId: { type: 'string' },
      startAt: { type: 'string', format: 'date-time' },
      endAt: { type: 'string', format: 'date-time' }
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
      divisionId: { type: 'string' },
      teamId: { type: 'string' },
      weekOf: { type: 'string', format: 'date' },
      part: { type: 'string', enum: ['weekdays', 'weekend'] },
      wanted: { type: 'integer', minimum: 1, maximum: 7 },
      placed: { type: 'integer', minimum: 0 },
      cause: { type: 'string', enum: ['blackout', 'noFieldTime', 'teamBusy'] },
      timeLimit: {
        type: 'boolean',
        description: 'The build stopped at its time limit before these.'
      }
    }
  }
  return {
    '/leagues/{leagueId}/schedule-clearings': {
      post: {
        summary: 'Count or clear games and practices for selected divisions',
        description:
          'Review with dryRun=1. Confirm with its reviewToken and the same selection. If the records changed, the server returns 409 and the administrator must review again.',
        security: [{ bearer: [] }],
        parameters: [
          pathId('leagueId'),
          {
            name: 'dryRun',
            in: 'query',
            required: false,
            schema: { type: 'string', enum: ['1'] }
          }
        ],
        requestBody: jsonBody({
          type: 'object',
          required: ['divisionIds', 'from', 'until', 'games', 'practices'],
          properties: {
            divisionIds: { type: 'array', items: { type: 'string' } },
            from: { type: 'string', format: 'date' },
            until: { type: 'string', format: 'date' },
            games: { type: 'boolean' },
            practices: { type: 'boolean' },
            reviewToken: {
              type: 'string',
              description: 'Required on confirmation'
            }
          }
        }),
        responses: {
          200: {
            description:
              'Counts of cleared and kept games, and deleted practices. pendingRequests counts the waiting game requests it withdraws: those the caller’s side sent or already accepted, one with a league they do not administer included. interleagueLeft holds the games against a league the caller does not administer that stay, those waiting for approval that the caller may not withdraw included, with those leagues’ names.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: [
                    'games',
                    'practices',
                    'pendingRequests',
                    'interleagueLeft',
                    'reviewToken'
                  ],
                  properties: {
                    pendingRequests: { type: 'integer', minimum: 0 },
                    interleagueLeft: {
                      type: 'object',
                      required: ['games', 'leagueNames'],
                      properties: {
                        games: { type: 'integer', minimum: 0 },
                        leagueNames: {
                          type: 'array',
                          items: { type: 'string' }
                        }
                      }
                    },
                    reviewToken: { type: 'string' },
                    games: {
                      type: 'object',
                      required: ['cleared', 'kept'],
                      properties: {
                        cleared: { type: 'integer', minimum: 0 },
                        kept: { type: 'integer', minimum: 0 }
                      }
                    },
                    practices: {
                      type: 'object',
                      required: ['deleted'],
                      properties: { deleted: { type: 'integer', minimum: 0 } }
                    }
                  }
                }
              }
            }
          },
          ...errors
        }
      }
    },
    '/leagues/{leagueId}/schedule-sends': {
      post: {
        summary:
          'Send division schedule summaries and release waiting game requests',
        security: [{ bearer: [] }],
        description:
          'A league administrator can send again to repeat the summaries. Each waiting approval is released once. For divisions scheduled together with other leagues’, runLeagueIds names those leagues, whose divisions the body may then hold; the caller administers every league whose divisions are sent. A team’s game against another division counts in the team’s own.',
        parameters: [pathId('leagueId')],
        requestBody: jsonBody({
          type: 'object',
          required: ['divisionIds'],
          properties: {
            divisionIds: {
              type: 'array',
              minItems: 1,
              maxItems: MAX_SETUP_DIVISIONS * MAX_RUN_LEAGUES,
              items: { type: 'string', minLength: 1 },
              description: `At most ${MAX_SETUP_DIVISIONS} for the path’s league and ${MAX_SETUP_DIVISIONS} more for each of runLeagueIds.`
            },
            runLeagueIds: {
              type: 'array',
              maxItems: MAX_RUN_LEAGUES - 1,
              uniqueItems: true,
              items: { type: 'string', minLength: 1 },
              description:
                'The other leagues scheduled with the path’s; not the path’s own.'
            }
          }
        }),
        responses: {
          200: {
            description:
              'The number of teams notified and approval requests released by this send.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['teams', 'released'],
                  properties: {
                    teams: { type: 'integer', minimum: 0 },
                    released: { type: 'integer', minimum: 0 }
                  }
                }
              }
            }
          },
          ...errors
        }
      }
    },
    '/leagues/{leagueId}/schedule-previews': {
      post: {
        summary: 'Retired: build a schedule preview on the server',
        security: [{ bearer: [] }],
        description:
          'Schedules are now built on the device from a preparation (POST /leagues/{leagueId}/schedule-previews/preparations). This path answers 410 so a client from before that change says to update instead of failing to read the reply.',
        parameters: [pathId('leagueId')],
        responses: {
          410: { description: 'Update the app to build schedules.' }
        }
      }
    },
    '/leagues/{leagueId}/schedule-previews/preparations': {
      post: {
        summary: 'Prepare an authorized schedule input for the device',
        security: [{ bearer: [] }],
        description: `For a league admin, from the league’s chosen divisions and fields, or, with run, from the divisions of every league in it, each in its season and on its own fields, with the division groups whose teams play each other. A run needs an admin of every league in it (403 names the first the caller does not administer) and a season of each league (400 otherwise, and without run too when the league has none); divisions outside their league’s season are left out, as is a group those leave with fewer than two; a run too large for the device’s engine answers 409 before it is built. A full build of divisions that already have upcoming games answers 409 with details.existingGames until existing says whether to replace or work around them. With practices: true a full build makes practices too, for each division with a practice field and a date window that asks for practices and has not ended by the division’s own date: a division with 0 games then needs those (400 names one with neither), the 409 also counts the upcoming practices the Auto-Scheduler made, in details.existingPractices, and replacing takes off the upcoming games and those practices of every division of the run, also of one that is now set up for only one kind. A practice entered by hand, or of a team of another league playing in the division, is never replaced. A partial build places only teamIds’ games again, replacing theirs. fromPreviewId and option recalculate an open preview: its option’s games but the rejected ones, and the added games, stay, its run stays as it was (a different run answers 400), and the old preview is discarded only when the device submits a valid result. Returns id and input (EngineInput), with the server-held preview in building state. The device runs the shared scheduler and PUTs its result; the server never runs the scheduling search. The body must carry supportsRunInput: true, as the current app and web send it and as an API script that builds must: an older app’s engine requires exhibition input the preparation no longer has, so without it the request answers 410, “Update the app or open TeamStation on the web to build schedules.”`,
        parameters: [pathId('leagueId')],
        requestBody: jsonBody({
          type: 'object',
          required: ['mode', 'supportsRunInput'],
          properties: {
            mode: { type: 'string', enum: ['full', 'partial'] },
            supportsRunInput: {
              type: 'boolean',
              enum: [true],
              description:
                'The client builds from the current input, which has no exhibition games. Without it the request answers 410.'
            },
            existing: { type: 'string', enum: ['replace', 'workAround'] },
            teamIds: { type: 'array', items: { type: 'string' } },
            fromPreviewId: { type: 'string' },
            option: { type: 'integer', minimum: 0, maximum: 2 },
            run,
            practices: {
              type: 'boolean',
              description:
                'Build practices too. In a recalculation it says only that the client can place practices: the preview it recalculates says whether any are made, and one that holds practices answers 410 without it. A partial build of teamIds makes none.'
            }
          }
        }),
        responses: {
          201: {
            description:
              'Prepared preview id, authorized EngineInput, and solverLimitMs: how long the device’s solver may run before it asks the admin whether to go on (30 s and half a second for each game to place, from 60 000 to 600 000, or a test server’s limit for the league); no schedule options are computed. A build with practices also has practices, for each league of the run with any, in the run’s order: { leagueId, name, input }, the input (PracticeInput) its practices are placed from; and practiceLimitMs, the one limit that all of them share in every option (30 s and a quarter of a second for each practice to place, from 60 000 to 600 000). A recalculation of one also has keep: { games, practices }, the option’s games and practices that may stay where they are.'
          },
          410: {
            description:
              'Update the app or open TeamStation on the web to build schedules: the body lacks supportsRunInput, or, to recalculate a preview that holds practices, practices.'
          },
          ...errors
        }
      }
    },
    '/leagues/{leagueId}/games-to-reschedule': {
      get: {
        summary: 'List the league’s published games that need rescheduling',
        security: [{ bearer: [] }],
        description:
          'For a league admin: games of the league’s divisions that the Auto-Scheduler published, in this league’s run or another’s, that were declined, withdrawn, not answered in time, canceled or rejected, and not yet placed again. A game between two leagues is listed by its home team’s.',
        parameters: [
          pathId('leagueId'),
          {
            name: 'seasonId',
            in: 'query',
            schema: { type: 'string' },
            description:
              'Only the games of this season of the league, by its id, or `none` for those of divisions in no season; omitted, every division’s.'
          }
        ],
        responses: {
          200: {
            description:
              '{ items }: previewId, gameKey, gameId, divisionId, the teams, startAt, timezone and reason'
          },
          ...errors
        }
      }
    },
    '/schedule-previews/{previewId}/result': {
      put: {
        summary: 'Validate and store a device-generated schedule',
        security: [{ bearer: [] }],
        parameters: [pathId('previewId')],
        description:
          'Only an admin of every league the preview schedules can complete a building preview. The device built the options by the rules it was given, and they are stored as sent, with their summaries; games are checked against live bookings of every league when the preview is published. A build prepared with practices sends one entry of practices for each option, in their order: every practice of the option, checked here against the calendars it was prepared from, the option’s games and the other leagues’ practices (400 when one does not fit), or failed: true. Up to three options of at most 20,000 games each, with a 64 MiB authenticated request limit. Identical retries return the stored preview. Conflicting results or a changed recalculation source return 409.',
        requestBody: jsonBody({
          type: 'object',
          required: ['options', 'blocking'],
          properties: {
            options: {
              type: 'array',
              maxItems: 3,
              items: {
                type: 'object',
                required: ['games'],
                properties: {
                  games: {
                    type: 'array',
                    maxItems: 20000,
                    items: {
                      ...addedGame,
                      required: [...addedGame.required, 'key'],
                      properties: {
                        ...addedGame.properties,
                        key: { type: 'string', maxLength: 300 },
                        groupId: {
                          type: 'string',
                          description: 'The division group of a crossover.'
                        }
                      }
                    }
                  }
                }
              }
            },
            practices: {
              type: 'array',
              maxItems: 3,
              description:
                'One entry for each option, of a build prepared with practices.',
              items: {
                oneOf: [
                  {
                    type: 'object',
                    required: ['practices', 'shortfalls'],
                    properties: {
                      practices: {
                        type: 'array',
                        maxItems: 20000,
                        items: practice
                      },
                      shortfalls: {
                        type: 'array',
                        maxItems: 20000,
                        items: shortfall
                      }
                    }
                  },
                  {
                    type: 'object',
                    required: ['failed'],
                    properties: { failed: { type: 'boolean', enum: [true] } }
                  }
                ]
              }
            },
            blocking: { type: ['string', 'null'], maxLength: 1000 },
            provenOptimal: {
              type: 'boolean',
              description:
                'false when the solver stopped at its time limit and the admin used the best schedule found'
            }
          }
        }),
        responses: { 200: preview, ...errors }
      }
    },
    '/schedule-previews/{previewId}/preparation': {
      delete: {
        summary: 'Discard a build still waiting for its device',
        security: [{ bearer: [] }],
        description:
          'For the person who prepared it, or an admin of every league the preview schedules, when the build is canceled: a preview still in building state is deleted, so nothing of it is left. One already built answers 409.',
        parameters: [pathId('previewId')],
        responses: {
          200: { description: '{ discarded: true }' },
          ...errors
        }
      }
    },
    '/leagues/{leagueId}/schedule-previews/latest': {
      get: {
        summary: 'The league’s most recent schedule preview',
        security: [{ bearer: [] }],
        description:
          'For an admin of the league. The most recent open or published preview the caller can open, so a build made earlier can be opened again, or null when there is none. One that schedules several leagues is offered only to an admin of them all.',
        parameters: [pathId('leagueId')],
        responses: {
          200: {
            description:
              '{ id, status (open or published), createdAt, divisionIds, publishedAt } or null'
          },
          ...errors
        }
      }
    },
    '/schedule-previews/{previewId}': {
      get: {
        summary: 'Read a schedule preview',
        security: [{ bearer: [] }],
        description: 'For an admin of every league the preview schedules.',
        parameters: [pathId('previewId')],
        responses: { 200: preview, ...errors }
      },
      put: {
        summary: 'Reject and add games of one option',
        security: [{ bearer: [] }],
        description:
          'For an admin of every league the preview schedules. An added game’s home team is one of its division’s, and its away team another of them or a team of another division in the same group. On an open preview, records the edits against the option: rejected games are left out, and added games, checked against the hard rules, join it. On a published preview both act at once: rejected games come off the schedules or have their proposals withdrawn, and added games are proposed. Adding or rejecting games on a published preview requires supportsScheduleSend. On an open preview an added game takes the place of the option’s own practices it meets, listed in edits.displacedPracticeKeys until the game is taken off again. The answer leaves out every option’s practices, shortfalls, joinedTeamIds and bookedOver, which an edit never changes.',
        parameters: [pathId('previewId')],
        requestBody: jsonBody({
          type: 'object',
          required: ['option'],
          properties: {
            option: { type: 'integer', minimum: 0, maximum: 2 },
            supportsScheduleSend: { type: 'boolean' },
            rejectedGameKeys: { type: 'array', items: { type: 'string' } },
            addedGames: { type: 'array', maxItems: 50, items: addedGame }
          }
        }),
        responses: { 200: preview, 410: errorResponse, ...errors }
      }
    },
    '/schedule-previews/{previewId}/publications': {
      post: {
        summary: 'Publish one option of a preview',
        security: [{ bearer: [] }],
        description:
          'For an admin of every league the preview schedules. A game between two divisions is filed in its home team’s. Once per preview; a retry answers with what was published. Rechecks every game first and answers 409 with details.stale when something changed. With Replace, the replaced games are canceled as rescheduled. Each game is proposed as its division through the usual approval rules, which decide whether it is scheduled at once or waits for a team’s approval. Publication is silent. The option’s practices, less those its added games took the place of, are put on the calendar in the same transaction, and the practices the build replaces are deleted: both kinds, or neither. A preview that holds practices needs supportsPractices, and otherwise answers 410. Clients must support the separate schedule-sends action which notifies teams and releases approvals.',
        parameters: [pathId('previewId')],
        requestBody: jsonBody({
          type: 'object',
          required: ['option', 'supportsScheduleSend'],
          properties: {
            option: { type: 'integer', minimum: 0, maximum: 2 },
            supportsScheduleSend: { type: 'boolean', enum: [true] },
            supportsPractices: {
              type: 'boolean',
              description:
                'The client shows a preview’s practices. Required to publish one that holds any.'
            }
          }
        }),
        responses: {
          200: {
            description:
              '{ preview, scheduled, awaiting, removed, practices }: the published preview and its counts of games, and practices: { scheduled, removed }, of practices, when it was built with any. The preview’s options leave out their practices, shortfalls, joinedTeamIds and bookedOver.'
          },
          410: errorResponse,
          ...errors
        }
      }
    }
  }
}
