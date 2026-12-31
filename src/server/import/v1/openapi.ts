/**
 * Import API v1's own OpenAPI document, served at
 * `/api/import/v1/openapi.json`. It is v1's promise: it stays as it is for as
 * long as v1 is offered, and a change that would break it is v2, with v1
 * kept beside it. Everything in it is written out here, frozen at v1, rather
 * than read from the engine of the day: `openapi.test.ts` holds a snapshot,
 * and changing that snapshot is a v2 decision.
 *
 * It speaks TeamStation's own model and names no source app.
 */
import { IMPORT_MAX, IMPORT_RATE } from './limits'

const ref = (name: string): { $ref: string } => ({
  $ref: `#/components/schemas/${name}`
})
const player = ref('PlayerRefV1')
const fielder = ref('FielderRefV1')
const players = { type: 'array', items: player }
const fielders = { type: 'array', items: fielder }
const point = ref('PointV1')
const enumOf = (...values: string[]): { type: 'string'; enum: string[] } => ({
  type: 'string',
  enum: values
})

const POSITIONS = ['P', 'C', '1B', '2B', 'SS', '3B', 'LF', 'CF', 'RF']
const DESTINATIONS = ['batter', '1B', '2B', '3B', 'home']
const BASES = ['1B', '2B', '3B']

/** The fields every pitch-data carrying action may give. */
const pitchData = {
  speed: { type: 'number', description: 'Pitch speed in mph.' },
  zone: { type: 'integer' },
  pitchLocation: {
    type: 'object',
    additionalProperties: false,
    required: ['height', 'side', 'inZone'],
    properties: {
      height: enumOf('high', 'middle', 'low'),
      side: enumOf('inside', 'middle', 'away'),
      inZone: { type: 'boolean' }
    }
  },
  pitchType: enumOf(
    'fastball',
    'four_seam',
    'sinker',
    'cutter',
    'slider',
    'sweeper',
    'slurve',
    'curveball',
    'knuckle_curve',
    'slow_curve',
    'changeup',
    'splitter',
    'forkball',
    'screwball',
    'knuckleball',
    'eephus'
  )
}

/** A runner whose advance on one fielding error was called before a pitch. */
const chainPart = (reasons: string[], errorRequired: boolean): object => ({
  type: 'object',
  additionalProperties: false,
  required: errorRequired
    ? ['runners', 'error', 'reason']
    : ['runners', 'reason'],
  properties: {
    chainStart: { type: 'integer' },
    runners: players,
    error: fielder,
    reason: enumOf(...reasons),
    event: { type: 'integer' }
  }
})

const action = (
  type: string,
  required: string[],
  properties: Record<string, unknown>,
  description: string
): object => ({
  type: 'object',
  description,
  additionalProperties: false,
  required: ['type', ...required],
  properties: { type: enumOf(type), ...properties }
})

const actionSchemas = {
  PitchActionV1: action(
    'pitch',
    ['call'],
    {
      call: enumOf('B', 'C', 'S', 'F', 'T', 'L'),
      beforeErrors: {
        type: 'array',
        items: chainPart(['Throwing Error', 'Fielding Error'], true)
      },
      beforeAdvances: {
        type: 'array',
        items: chainPart(
          [
            'Throwing Error',
            'Fielding Error',
            'Steal',
            'Defensive Indifference',
            'Other'
          ],
          false
        )
      },
      retainPitchFor: players,
      direction: enumOf('left', 'right'),
      depth: enumOf(
        'shy_of_base',
        'past_base',
        'shallow',
        'deep',
        'warning_track'
      ),
      ...pitchData
    },
    'A pitch: ball (B), called strike (C), swinging strike (S), foul (F), foul tip (T) or bunted foul (L).'
  ),
  BallInPlayActionV1: action(
    'ballInPlay',
    ['contact'],
    {
      contact: enumOf('swing', 'bunt'),
      trajectory: enumOf(
        'ground_ball',
        'line_drive',
        'fly_ball',
        'popup',
        'chopper'
      ),
      launchAngle: { type: 'number' },
      launchAngleDragged: { type: 'boolean' },
      location: point,
      fielder,
      direction: enumOf(
        'left',
        'left_center',
        'center',
        'right_center',
        'right'
      ),
      landingHeight: { type: 'number' },
      homeRunKind: enumOf('out-of-park', 'in-park'),
      depth: enumOf(
        'shy_of_base',
        'dribbler',
        'infield',
        'past_base',
        'bloop',
        'shallow',
        'medium',
        'deep',
        'warning_track',
        'wall'
      ),
      distanceFeet: { type: 'number' },
      ...pitchData
    },
    'The ball put in play.'
  ),
  ResultActionV1: action(
    'result',
    ['eventType'],
    {
      eventType: enumOf(
        'single',
        'double',
        'triple',
        'home_run',
        'field_error',
        'fielders_choice',
        'field_out',
        'strikeout',
        'hit_by_pitch',
        'intent_walk',
        'catcher_interference',
        'manual_placement',
        'other_out'
      ),
      outBy: enumOf('throw', 'catch', 'interference', 'first'),
      advance: enumOf('ground'),
      base: enumOf(...BASES),
      foulCaught: { type: 'boolean' }
    },
    "The plate appearance's result."
  ),
  FieldingPlayActionV1: action(
    'fieldingPlay',
    ['fielders'],
    {
      choiceCall: {
        type: 'object',
        additionalProperties: false,
        required: ['runner', 'to', 'location'],
        properties: {
          runner: player,
          to: { type: 'integer' },
          putout: { type: 'integer' },
          location: point
        }
      },
      fielders,
      error: fielder,
      errorKind: enumOf('fielding', 'throwing'),
      locations: { type: 'array', items: point }
    },
    'Who fielded the ball, in order, and an error.'
  ),
  RunnerMovementActionV1: action(
    'runnerMovement',
    ['runner', 'to'],
    {
      legacyDroppedThirdStrike: { type: 'boolean' },
      betweenPitches: { type: 'boolean' },
      runner: player,
      to: enumOf(...DESTINATIONS),
      out: { type: 'boolean' },
      reason: enumOf(
        'Advance',
        'Back',
        'Steal',
        'Wild Pitch',
        'Passed Ball',
        'Throwing Error',
        'Fielding Error',
        'Defensive Indifference',
        'Caught Stealing',
        'Force Out',
        'Picked Off',
        'Offensive Interference',
        'Out on Appeal',
        'Safe from Pickoff',
        'Safe at home',
        'Out at home',
        'Ground Out',
        'Out at First',
        'Tag Out',
        'Throw Out',
        'Ball Caught',
        'Batter Interference',
        'Batter Out — Other',
        'Other'
      ),
      error: fielder,
      errorEvent: { type: 'integer' },
      advanceEvent: { type: 'integer' },
      earlierError: { type: 'boolean' },
      pitchReference: {
        type: 'object',
        additionalProperties: false,
        required: ['atBatIndex', 'index'],
        properties: {
          atBatIndex: { type: 'integer' },
          index: { type: 'integer' }
        }
      },
      fielders,
      locations: { type: 'array', items: point },
      runnerLocation: point,
      fieldingRoute: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'point'],
          properties: { id: fielder, point }
        }
      }
    },
    'A runner moved, or was put out.'
  ),
  BaseRunningActionV1: action(
    'baseRunning',
    ['kind', 'runner'],
    {
      kind: enumOf(
        'steal',
        'caught_stealing',
        'pickoff',
        'pickoff_safe',
        'defensive_indifference'
      ),
      runner: player,
      to: enumOf(...DESTINATIONS),
      fielders: players
    },
    'A steal, a pickoff or defensive indifference.'
  ),
  BatteryEventActionV1: action(
    'batteryEvent',
    ['kind'],
    {
      kind: enumOf('wild_pitch', 'passed_ball', 'balk'),
      advances: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['runner', 'to'],
          properties: { runner: player, to: enumOf(...DESTINATIONS) }
        }
      }
    },
    'A wild pitch, passed ball or balk, and the runners it moved.'
  ),
  LineupActionV1: action(
    'lineup',
    ['kind'],
    {
      kind: enumOf(
        'roster',
        'battingOrder',
        'position',
        'addPlayer',
        'substitute',
        'pinchRunner',
        'batterSide',
        'runner'
      ),
      side: enumOf('away', 'home'),
      setup: ref('SetupV1'),
      unseen: { type: 'array', items: enumOf('away', 'home') },
      confirmed: { type: 'array', items: enumOf('away', 'home') },
      shown: { type: 'boolean', enum: [true] },
      keepSlot: { type: 'boolean', enum: [true] },
      effectiveAtBat: { type: 'integer' },
      effectiveSides: { type: 'array', items: enumOf('away', 'home') },
      nextBatter: player,
      order: players,
      position: enumOf(...POSITIONS),
      player,
      replaces: player,
      base: enumOf(...BASES),
      name: { type: 'string' },
      jersey: { type: 'string' },
      batSide: enumOf('L', 'R')
    },
    "A lineup change. A `roster` action's `setup` is the lineups from then on; the first action of a `PUT` is one, the lineups the game starts from."
  ),
  GameFlowActionV1: action(
    'gameFlow',
    ['kind'],
    {
      kind: enumOf(
        'closePlay',
        'endHalf',
        'placeRunner',
        'endGame',
        'override'
      ),
      runner: player,
      base: enumOf(...BASES),
      inning: { type: 'integer' },
      top: { type: 'boolean' },
      awayScore: { type: 'integer' },
      homeScore: { type: 'integer' },
      balls: { type: 'integer' },
      strikes: { type: 'integer' },
      outs: { type: 'integer' },
      keepAtBat: { type: 'boolean' },
      clearPitcher: { type: 'boolean' },
      batter: player,
      batterIndex: { type: 'integer' },
      pitcher: player,
      keepBases: {
        type: 'boolean',
        description:
          'An override that leaves out `bases` keeps the runners where they stand. Without it, such an override empties the bases, as overrides did before it. Given `bases` are taken as they are, and an override that moves the game to another half still empties them.'
      },
      bases: {
        type: 'array',
        description:
          'Who is on first, second and third; null for an empty base.',
        items: { oneOf: [player, { type: 'null' }] }
      }
    },
    "The game's flow: closing a play, ending a half or the game, placing a runner, and the scorer's overrides (`override`), which set the outs, the score, the bases, the count, the batter or the pitcher by hand, as a scorekeeper does in the app. Overrides come from the importing tool; the server never adds one."
  )
}

const setupSchemas = {
  SetupV1: {
    type: 'object',
    description:
      'The lineups of a game: every player in it, the order players are tagged in, and each side.',
    additionalProperties: false,
    required: ['players', 'tagOrder', 'sides'],
    properties: {
      players: {
        type: 'array',
        items: ref('SetupPlayerV1'),
        maxItems: IMPORT_MAX.people
      },
      tagOrder: players,
      sides: {
        type: 'object',
        additionalProperties: false,
        required: ['away', 'home'],
        properties: { away: ref('SetupSideV1'), home: ref('SetupSideV1') }
      }
    }
  },
  SetupPlayerV1: {
    type: 'object',
    additionalProperties: false,
    required: [
      'player',
      'teamId',
      'jersey',
      'bats',
      'throws',
      'positions',
      'local'
    ],
    properties: {
      player,
      teamId: { type: 'string' },
      jersey: { type: 'string' },
      bats: enumOf('left', 'right', 'switch'),
      throws: { oneOf: [enumOf('left', 'right'), { type: 'null' }] },
      positions: { type: 'array', items: { type: 'string' } },
      local: { type: 'boolean' }
    }
  },
  SetupSideV1: {
    type: 'object',
    additionalProperties: false,
    required: [
      'players',
      'battingOrder',
      'battingIndex',
      'defense',
      'pitchCounts'
    ],
    properties: {
      players,
      battingOrder: players,
      battingIndex: { type: 'integer' },
      defense: {
        type: 'object',
        additionalProperties: false,
        properties: Object.fromEntries(
          POSITIONS.map(position => [
            position,
            { oneOf: [player, { type: 'null' }] }
          ])
        )
      },
      pitchCounts: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['player', 'pitches'],
          properties: { player, pitches: { type: 'integer' } }
        }
      }
    }
  }
}

const refusal = {
  description:
    'An action the replay refused: nothing of the request is written. `play` and `action` are indexes in the body.',
  content: {
    'application/json': { schema: ref('RefusalV1') }
  }
}
const error = {
  description: 'An error',
  content: { 'application/json': { schema: ref('ErrorV1') } }
}

const tooMany = {
  description:
    'Too many requests of this account, or another replay of its still running: send it again after `Retry-After` seconds.',
  headers: {
    'Retry-After': {
      description: 'Seconds to wait.',
      schema: { type: 'integer' }
    }
  },
  content: { 'application/json': { schema: ref('ErrorV1') } }
}

const gameIdParam = {
  name: 'gameId',
  in: 'path',
  required: true,
  schema: { type: 'string' }
}
const dryRunParam = {
  name: 'dryRun',
  in: 'query',
  required: false,
  schema: { type: 'string', enum: ['1', '0', 'true', 'false'] },
  description:
    '`1`: replay and check the plays, answer each one’s state, and write nothing.'
}

const playsOperation = (summary: string, description: string): object => ({
  summary,
  description,
  security: [{ bearer: [] }],
  parameters: [gameIdParam, dryRunParam],
  requestBody: {
    required: true,
    content: { 'application/json': { schema: ref('ImportBodyV1') } }
  },
  responses: {
    '200': {
      description: 'Each play’s state after the replay, written or not.',
      content: { 'application/json': { schema: ref('ImportAnswerV1') } }
    },
    '400': error,
    '401': error,
    '403': error,
    '404': error,
    '409': error,
    '413': error,
    '422': refusal,
    '429': tooMany
  }
})

/** The v1 document. */
export function importOpenApiDocument(): Record<string, unknown> {
  return {
    openapi: '3.1.0',
    info: {
      title: 'TeamStation Import API',
      version: '1',
      description:
        'How a tool brings a game from another app into TeamStation. v1 is promised for as long as it is offered: a change that would break it is v2, offered beside it. It takes plays as TeamStation scoring actions, which the server replays through its own scoring, so an imported game is stored exactly as a game scored in TeamStation, plus `importedFrom`, which nothing behaves differently on. The server never adds or changes an action to make a play come out right: every answer gives each play’s state, and the tool checks it against its source and fixes its own actions.\n\n' +
        '**Who may call.** A signed-in session’s bearer token, for an account allowed to score the game (a scorekeeper of either team, which every administrator of it is). A user API key calls it as its owner when it holds `import:read` (the `GET`s) or `import:write` (everything); any other key is refused with 403. A key may not read `GET /teams/{teamId}/people`.\n\n**Nothing is guessed.** No route compares names, jerseys, positions or dates to find a team, a game or a player. A game names its teams, and its division when it is made, by TeamStation id; a play names each player by user id. An id nobody holds is refused, and the answer names it. Another app’s id is matched whole: `system`, `kind` and `id`. A person or a game is made only by the call that makes one, and only when nothing holds the external id it gives; the answer says whether it was made or found. A team is made through `/api/v1`.\n\n' +
        `**Limits for import requests.** A body of plays takes at most ${IMPORT_MAX.plays} plays, ${IMPORT_MAX.playActions} actions in a play, ${IMPORT_MAX.actions} actions in all, ${IMPORT_MAX.people} players in a lineup and ${IMPORT_MAX.bytes / 2 ** 20} MB, several times the largest game stored; one action takes at most ${IMPORT_MAX.actionBytes / 1000} KB. A longer game goes on by \`POST\`, up to ${IMPORT_MAX.gamePlays} plays and ${IMPORT_MAX.gameActions} actions. An account sends plays at most ${60_000 / IMPORT_RATE[0]} times a minute, ${IMPORT_RATE[1]} at once after a pause, a dry run or a refused request counted as any other, and has one replay running at a time. A request over a rate answers 429 with \`Retry-After\`.\n\n` +
        'Team, division, roster, player, adult and logo setup are made through `/api/v1`.'
    },
    servers: [{ url: '/api/import/v1' }],
    components: {
      securitySchemes: {
        bearer: {
          type: 'http',
          scheme: 'bearer',
          description:
            'A signed-in session’s token, or a user API key holding `import:read` or `import:write`.'
        }
      },
      schemas: {
        PlayerRefV1: {
          type: 'object',
          description: 'A player, named by his TeamStation user id.',
          additionalProperties: false,
          required: ['userId'],
          properties: { userId: { type: 'string' } }
        },
        FielderRefV1: {
          description:
            'A fielder: a player, or the position of an empty position’s stand-in.',
          oneOf: [player, enumOf(...POSITIONS)]
        },
        PointV1: {
          type: 'object',
          additionalProperties: false,
          required: ['x', 'z'],
          properties: { x: { type: 'number' }, z: { type: 'number' } }
        },
        ...setupSchemas,
        ...actionSchemas,
        ScoringActionV1: {
          description:
            'A TeamStation scoring action, as it stood at v1, every player named by user id.',
          oneOf: Object.keys(actionSchemas).map(ref)
        },
        PlayV1: {
          type: 'object',
          additionalProperties: false,
          required: ['index', 'actions', 'actionTimes'],
          properties: {
            index: {
              type: 'integer',
              description: 'The play’s place: from 0 in a `PUT`, with no gap.'
            },
            actions: {
              type: 'array',
              items: ref('ScoringActionV1'),
              maxItems: IMPORT_MAX.playActions
            },
            actionTimes: {
              type: 'array',
              description:
                'When each action was taken, as ISO 8601 date-times: one per action. Every stored play keeps these moments.',
              items: { type: 'string', format: 'date-time' },
              maxItems: IMPORT_MAX.playActions
            }
          }
        },
        ImportBodyV1: {
          type: 'object',
          additionalProperties: false,
          required: ['importedFrom', 'plays'],
          properties: {
            importedFrom: ref('ImportedFromV1'),
            plays: {
              type: 'array',
              description: `At most ${IMPORT_MAX.actions} actions in all.`,
              items: ref('PlayV1'),
              maxItems: IMPORT_MAX.plays
            }
          }
        },
        ImportedFromV1: {
          type: 'object',
          description:
            'The app the game came from and its id there, stored on the game.',
          additionalProperties: false,
          required: ['system', 'eventId'],
          properties: {
            system: { type: 'string', pattern: '^[a-z][a-zA-Z0-9]{0,31}$' },
            eventId: { type: 'string' }
          }
        },
        PlayStateV1: {
          type: 'object',
          description: 'The game after a play, as the replay leaves it.',
          additionalProperties: false,
          required: [
            'index',
            'inning',
            'half',
            'outs',
            'balls',
            'strikes',
            'awayScore',
            'homeScore',
            'bases',
            'final'
          ],
          properties: {
            index: { type: 'integer' },
            inning: { type: 'integer' },
            half: enumOf('top', 'bottom'),
            outs: { type: 'integer' },
            balls: { type: 'integer' },
            strikes: { type: 'integer' },
            awayScore: { type: 'integer' },
            homeScore: { type: 'integer' },
            bases: {
              type: 'object',
              additionalProperties: false,
              required: ['first', 'second', 'third'],
              properties: Object.fromEntries(
                ['first', 'second', 'third'].map(base => [
                  base,
                  { oneOf: [ref('PlayerStateRefV1'), { type: 'null' }] }
                ])
              )
            },
            final: { type: 'boolean' }
          }
        },
        PlayerStateRefV1: {
          type: 'object',
          description: 'A runner on base, by user id.',
          additionalProperties: false,
          required: ['userId'],
          properties: { userId: { type: 'string' } }
        },
        ImportAnswerV1: {
          type: 'object',
          additionalProperties: false,
          required: ['gameId', 'dryRun', 'plays'],
          properties: {
            gameId: { type: 'string' },
            dryRun: { type: 'boolean' },
            plays: { type: 'array', items: ref('PlayStateV1') },
            removed: {
              type: 'array',
              items: { type: 'integer' },
              description:
                'A `PUT`’s write: every play index the game held that it holds no more.'
            }
          }
        },
        RefusalV1: {
          type: 'object',
          additionalProperties: false,
          required: ['play', 'action', 'code', 'message'],
          properties: {
            play: { type: 'integer' },
            action: { type: 'integer' },
            code: enumOf(
              'unknownAction',
              'malformed',
              'notNow',
              'illegal',
              'unknownPlayer',
              'gameOver'
            ),
            message: { type: 'string' }
          }
        },
        GameV1: {
          type: 'object',
          additionalProperties: false,
          required: [
            'id',
            'homeTeamId',
            'awayTeamId',
            'startAt',
            'venue',
            'status',
            'importedFrom',
            'changedSinceImport'
          ],
          properties: {
            id: { type: 'string' },
            homeTeamId: { type: 'string' },
            awayTeamId: { type: 'string' },
            startAt: { type: 'string', format: 'date-time' },
            venue: { type: ['string', 'null'] },
            status: enumOf('scheduled', 'inProgress', 'final', 'cancelled'),
            importedFrom: {
              description:
                'What the last import wrote: `{ system, eventId, plays, writtenAt, mutation, lineups }`, or null for a game no import wrote.',
              oneOf: [
                {
                  type: 'object',
                  properties: {
                    system: { type: 'string' },
                    eventId: { type: ['string', 'null'] },
                    plays: { type: 'integer' },
                    writtenAt: { type: ['string', 'null'] },
                    mutation: {
                      description:
                        'The game’s last scoring change as the import left it.'
                    },
                    lineups: {
                      type: ['string', 'null'],
                      description: 'Its lineups as the import left them.'
                    }
                  }
                },
                { type: 'null' }
              ]
            },
            changedSinceImport: {
              type: 'boolean',
              description:
                'True once the game’s plays differ in count from, or were written after, what its last import wrote, or its at-bat in progress or lineups have changed since: a scorer’s correction, an undo, a pitch added, or any later post. The radar filling in a pitch’s speed is not a change. A tool leaves such a game alone.'
            }
          }
        },
        ExternalIdV1: {
          type: 'object',
          additionalProperties: false,
          required: ['system', 'kind', 'id'],
          properties: {
            system: { type: 'string', pattern: '^[a-z][a-zA-Z0-9]{0,31}$' },
            kind: { type: 'string' },
            id: { type: 'string' }
          }
        },
        PersonV1: {
          type: 'object',
          additionalProperties: false,
          required: [
            'userId',
            'firstName',
            'lastName',
            'jersey',
            'isPlayer',
            'externalIds'
          ],
          properties: {
            userId: { type: 'string' },
            firstName: { type: ['string', 'null'] },
            lastName: { type: ['string', 'null'] },
            jersey: { type: ['string', 'null'] },
            isPlayer: { type: 'boolean' },
            externalIds: { type: 'array', items: ref('ExternalIdV1') }
          }
        },
        GuestV1: {
          type: 'object',
          additionalProperties: false,
          required: ['side', 'externalId'],
          properties: {
            side: enumOf('away', 'home'),
            externalId: ref('ExternalIdV1'),
            firstName: { type: 'string' },
            lastName: { type: 'string' },
            jersey: { type: 'string' }
          }
        },
        FoundPersonV1: {
          type: 'object',
          description: 'Whose one id in another app is, and nothing more.',
          additionalProperties: false,
          required: ['externalId', 'userId', 'gumboId'],
          properties: {
            externalId: { type: 'string' },
            userId: {
              type: ['string', 'null'],
              description: 'Null when it is nobody the caller may see.'
            },
            gumboId: {
              type: ['integer', 'null'],
              description: 'The same person’s number in stored plays.'
            }
          }
        },
        SeatedV1: {
          type: 'object',
          required: ['externalId', 'created'],
          properties: {
            externalId: ref('ExternalIdV1'),
            userId: { type: 'string' },
            gumboId: { type: 'integer' },
            created: { type: 'boolean' },
            refused: { type: 'string' }
          }
        },
        ErrorV1: {
          type: 'object',
          required: ['code', 'message'],
          properties: {
            code: { type: 'string' },
            message: { type: 'string' },
            details: {}
          }
        }
      }
    },
    paths: {
      '/openapi.json': {
        get: {
          summary: 'This document',
          responses: {
            '200': {
              description: 'The v1 document',
              content: { 'application/json': { schema: { type: 'object' } } }
            }
          }
        }
      },
      '/games': {
        get: {
          summary: 'Find a game by its id in another app',
          description:
            'The games whose external id is this one (`system`, `kind`, `id`), among those the caller may score. Each says what its last import wrote (`importedFrom`) and whether its plays changed since (`changedSinceImport`).',
          security: [{ bearer: [] }],
          parameters: ['externalSystem', 'externalKind', 'externalId'].map(
            name => ({
              name,
              in: 'query',
              required: true,
              schema: { type: 'string' }
            })
          ),
          responses: {
            '200': {
              description: 'The games found',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['games'],
                    properties: {
                      games: { type: 'array', items: ref('GameV1') }
                    }
                  }
                }
              }
            },
            '400': error,
            '401': error,
            '403': error
          }
        },
        post: {
          summary: 'Find or create a game by its id in another app',
          description:
            'Schedules the game for one of its teams the caller administers (not an opponent from outside a division), or finds and updates the one scheduled under this external id: its teams, start time, venue and status (`scheduled` or `cancelled`; a game’s plays make it under way or final). Answers 201 for a game made, 200 for one found. A new game needs `divisionId`. Refused, with the reason: a team or division nobody holds; a game under this id that is not between these teams; and a game already scheduled between them at this time under another id, which the answer names.',
          security: [{ bearer: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  additionalProperties: false,
                  required: [
                    'homeTeamId',
                    'awayTeamId',
                    'startAt',
                    'externalId'
                  ],
                  properties: {
                    homeTeamId: { type: 'string' },
                    awayTeamId: { type: 'string' },
                    startAt: { type: 'string', format: 'date-time' },
                    venue: { type: ['string', 'null'] },
                    status: enumOf('scheduled', 'cancelled'),
                    divisionId: { type: 'string' },
                    timezone: { type: 'string' },
                    externalId: ref('ExternalIdV1')
                  }
                }
              }
            }
          },
          responses: {
            '200': {
              description: 'The game found',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['result', 'game'],
                    properties: {
                      result: enumOf('created', 'updated', 'unchanged'),
                      game: ref('GameV1')
                    }
                  }
                }
              }
            },
            '201': {
              description: 'The game made',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['result', 'game'],
                    properties: {
                      result: enumOf('created'),
                      game: ref('GameV1')
                    }
                  }
                }
              }
            },
            '400': error,
            '401': error,
            '403': error,
            '404': error,
            '409': error
          }
        }
      },
      '/people': {
        get: {
          summary: 'Find people by their ids in another app',
          description:
            'For each id asked for, up to 100 at once, the TeamStation id of the person holding exactly it, or null. No name is asked for or answered. For someone who can score some team’s games.',
          security: [{ bearer: [] }],
          parameters: [
            {
              name: 'externalSystem',
              in: 'query',
              required: true,
              schema: { type: 'string' }
            },
            {
              name: 'externalKind',
              in: 'query',
              required: true,
              schema: { type: 'string' }
            },
            {
              name: 'externalId',
              in: 'query',
              required: true,
              description: 'Repeated, once for each id.',
              schema: {
                type: 'array',
                items: { type: 'string' },
                maxItems: 100
              }
            }
          ],
          responses: {
            '200': {
              description: 'Each id asked for, in order',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['people'],
                    properties: {
                      people: { type: 'array', items: ref('FoundPersonV1') }
                    }
                  }
                }
              }
            },
            '400': error,
            '401': error,
            '403': error
          }
        }
      },
      '/teams/{teamId}/people': {
        get: {
          summary: 'A team’s people, by user id',
          description:
            'Every member of the team, with the ids other apps have for them. For someone who can score the team’s games, signed in: no API key may call it.',
          security: [{ bearer: [] }],
          parameters: [
            {
              name: 'teamId',
              in: 'path',
              required: true,
              schema: { type: 'string' }
            }
          ],
          responses: {
            '200': {
              description: 'The team’s people',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['people'],
                    properties: {
                      people: { type: 'array', items: ref('PersonV1') }
                    }
                  }
                }
              }
            },
            '401': error,
            '403': error,
            '404': error
          }
        }
      },
      '/games/{gameId}/people': {
        post: {
          summary: 'Seat another app’s players as the game’s guests',
          description:
            'Each player the team does not have is seated as a guest of the side he plays on: one account, made once under his external id and reused for every game he plays. For a roster manager or scorekeeper of that side.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['people'],
                  properties: {
                    people: {
                      type: 'array',
                      items: ref('GuestV1'),
                      maxItems: IMPORT_MAX.people
                    }
                  }
                }
              }
            }
          },
          responses: {
            '200': {
              description: 'Each person seated, made or refused',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['people'],
                    properties: {
                      people: { type: 'array', items: ref('SeatedV1') }
                    }
                  }
                }
              }
            },
            '400': error,
            '401': error,
            '403': error,
            '404': error
          }
        }
      },
      '/games/{gameId}/plays': {
        put: playsOperation(
          'Replace every play of a game',
          'The import’s whole-game replace, final or not: a final game stays final. Its first play opens with a `lineup` `roster` action whose `setup` is the lineups the game starts from (`422 malformed` otherwise); that action is not stored. The replay starts there, never from the stored plays, and plays each action on the source’s clock (`actionTimes`). Every stored play the body does not hold is removed, and answered in `removed`; a device that had the game open is told to read it again. `?dryRun=1` replays and writes nothing.'
        ),
        post: playsOperation(
          'Append plays to a game in progress',
          'For a live import: the plays are replayed after the stored ones and added. Their first index is the game’s next play. A game with no scored plays yet takes its first ones by `PUT`, with the lineups it starts from (`422 malformed` here). A final game answers 409 `This game is final`. `?dryRun=1` replays and writes nothing.'
        )
      }
    }
  }
}
