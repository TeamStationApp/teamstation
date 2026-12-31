import {
  ADVANCED_BATTING_RATES,
  ADVANCED_PITCHING_RATES,
  emptyAdvancedStats,
  PITCHING_RISP_EXACT,
  RISP_BATTING_RATES,
  RISP_PITCHING_RATES
} from '../common/advancedStats'
import {
  API_KEY_AREAS,
  API_KEY_CREATE_WINDOW_MIN,
  API_KEY_CREATES_PER_WINDOW,
  MAX_API_KEY_NAME,
  MAX_API_KEYS
} from '../common/apiKeys'
import { BETWEEN_DIVISIONS, HOME_RUN_ANSWERS } from '../common/gameRules/stored'
import { RULE_SETS, SETTING_KEYS } from '../common/gameRules/types'
import {
  MINIMUM_APP_PROTOCOL,
  MINIMUM_GAME_RULES_PROTOCOL
} from '../common/gameSocket'
import {
  HIT_TRAJECTORIES,
  MOVEMENT_REASONS,
  PITCH_CODES,
  POSITION_CODES,
  STORED_EVENT_TYPES
} from '../common/gumbo/reference'
import {
  CONTEXT_TOKENS_MAX,
  CONTEXT_TOKENS_MIN,
  MODEL_SETTINGS,
  MODEL_SLUG_MAX,
  MODEL_SLUG_PATTERN,
  type ModelSetting
} from '../common/modelSettings'
import { MAX_LEGACY_CLIENT_HASHES } from '../common/passwordProtocol'
import {
  JERSEY_MAX_LENGTH,
  PLAYER_NAME_MAX_LENGTH,
  STORED_PLAYER_POSITIONS
} from '../common/playerSettings'
import { PITCH_HEIGHTS, PITCH_SIDES } from '../common/scoring/pitchLocation'
import { PITCH_TYPE_CODES } from '../common/scoring/pitchType'
import {
  CLIP_MAX_MS,
  CLIP_MIN_MS,
  WALK_UP_PROVIDERS
} from '../common/walkUpSong'
import { assessmentPaths } from './assessments/openApi'
import { practicePreviewPaths } from './autoScheduler/practicePreviewsOpenApi'
import { schedulePreviewPaths } from './autoScheduler/schedulePreviewsOpenApi'
import { draftPaths } from './drafts/openApi'
import { createEventOperation, eventInfoPaths } from './events/eventInfoOpenApi'
import { gamePlanPaths } from './games/gamePlansOpenApi'
import { MAX_READS } from './graphql/restReader'
import { MAX_DEPTH } from './graphql/schema'
import { creationPaths } from './groups/openApi'
import { MAX_CAMERAS, MAX_GAME_CAMERAS } from './live/streamKeys'
import { MAX_QUERY_LENGTH } from './routes/graphql'
import { gameApprovalPaths } from './schedule/gameApprovalOpenApi'
import { schedulingSetupPaths } from './scheduler/schedulingSetupOpenApi'
import { seasonPaths } from './seasons/openApi'
import { tessPaths } from './tess/openApi'
import { umpireAvailabilitySchema, umpirePaths } from './umpires/openApi'
import { nullableGumboIdSchema, userIdSchema } from './userIdSchema'
import { venuePaths } from './venues/venuesOpenApi'

const PUBLIC_NAME =
  "The name as the caller may read it: the full name for a caller who may read it (a guardian, the player, staff of a team they play on), and otherwise the public name, first name and last initial unless the player's league, division or team chose another format."

const videoCollectionParameters = [
  {
    name: 'hasVideo',
    in: 'query',
    schema: { type: 'string', enum: ['1', 'true'] },
    description:
      "Omitted: existing collection behavior. When set, only games with visible ready/live single-camera video, and their teams or recorded participants. Other legacy filters cannot be combined. Results contain no access-request candidates. With `paged`, it is instead one of the paged list's filters: games with a video that is not hidden, read with the list's other parameters."
  },
  {
    name: 'team',
    in: 'query',
    schema: { type: 'string' },
    description:
      'With hasVideo: games involving this team; omitted: all accessible games.'
  },
  {
    name: 'participant',
    in: 'query',
    schema: { type: 'string' },
    description:
      'With hasVideo: recorded game participant user ID, never current roster membership. Omitted: any participant.'
  },
  {
    name: 'offset',
    in: 'query',
    schema: { type: 'integer', minimum: 0, maximum: 1000000, default: 0 },
    description: 'With hasVideo: number of matching rows to skip.'
  },
  {
    name: 'sort',
    in: 'query',
    schema: { type: 'string', enum: ['date', 'upload'], default: 'date' },
    description:
      'With hasVideo: event ordering by game date or latest video creation time; identities always sort by public name. Stable ID ties. Events include latestVideoId and latestVideoAt.'
  }
]

const recordSchema = {
  type: 'object',
  required: ['w', 'l', 't'],
  properties: {
    w: { type: 'integer' },
    l: { type: 'integer' },
    t: { type: 'integer' }
  }
}
const battingCounts = [
  'g',
  'pa',
  'ab',
  'h',
  'singles',
  'doubles',
  'triples',
  'hr',
  'bb',
  'k',
  'r',
  'hbp',
  'rbi',
  'sb',
  'cs',
  'sf',
  'sh'
]
const pitchingCounts = [
  'g',
  'outs',
  'bf',
  'h',
  'hr',
  'hbp',
  'r',
  'er',
  'bb',
  'k'
]
const statIdentity = {
  userId: {
    ...userIdSchema,
    type: ['string', 'null'],
    description: 'Null on a withdrawn line, which has nobody to open.'
  },
  openable: {
    type: 'boolean',
    description:
      'Whether the line opens its player\u2019s page for this viewer. Absent from team tables, which is true.'
  },
  shortName: { type: 'string', description: PUBLIC_NAME },
  teamId: { type: ['string', 'null'] },
  countedDivisionId: {
    type: ['string', 'null'],
    description:
      "On a box score, the division the line counts in: its team's division in the game's season, else the game's own; null for a game in no division. A batting line's `divisionAvg` is its average there."
  }
}
/** A field per name, each of one type. */
function fieldsOf(
  names: readonly string[],
  type: string | string[]
): Record<string, object> {
  return Object.fromEntries(names.map(name => [name, { type }]))
}
/** One side's `advanced`: its counts, its rates, and both again in `risp`. */
function advancedSchema(
  counts: Record<string, object>,
  rates: readonly string[],
  risp: Record<string, object>,
  rispRates: readonly string[],
  description: string
): object {
  const ratesSchema = (names: readonly string[]): object => ({
    type: 'object',
    description:
      'Each absent when it divides by nothing. A share is from 0 to 1.',
    properties: fieldsOf(names, 'number')
  })
  return {
    type: ['object', 'null'],
    description,
    properties: {
      ...counts,
      rates: ratesSchema(rates),
      risp: {
        type: 'object',
        description:
          'The same over the plate appearances with a runner on second or third just before their result. A pitcher’s pitches there are those thrown with one there.',
        properties: { ...risp, rates: ratesSchema(rispRates) }
      }
    }
  }
}
const { batting: advancedBatting, pitching: advancedPitching } =
  emptyAdvancedStats()
const integersOf = ({
  risp,
  ...counts
}: {
  risp: object
}): Record<string, object> => fieldsOf(Object.keys(counts), 'integer')
const ADVANCED_WHEN =
  'Only with `advanced=true`: null when none of the games has been counted yet.'
const battingSchema = {
  type: 'object',
  required: ['userId', 'teamId', ...battingCounts, 'rates'],
  properties: {
    ...statIdentity,
    standsFor: {
      type: ['number', 'null'],
      description:
        'On a withdrawn line of a box score, the gumbo id of the batter it stands in for.'
    },
    ...Object.fromEntries(
      battingCounts.map(name => [name, { type: 'number' }])
    ),
    rates: {
      type: 'object',
      properties: Object.fromEntries(
        ['avg', 'obp', 'slg', 'ops', 'sbPct'].map(name => [
          name,
          { type: 'number' }
        ])
      )
    },
    advanced: advancedSchema(
      {
        ...integersOf(advancedBatting),
        ...fieldsOf(['ci', 'xbh', 'tb'], 'integer')
      },
      ADVANCED_BATTING_RATES,
      fieldsOf([...Object.keys(advancedBatting.risp), 'tb'], 'integer'),
      RISP_BATTING_RATES,
      ADVANCED_WHEN
    )
  }
}
const lbfpSchema = {
  type: ['integer', 'null'],
  description:
    "The pitcher's pitch count at the first pitch to the last batter he threw to. Only on one game's line, and null where that game's pitches are not all recorded."
}
const pitchingSchema = {
  type: 'object',
  required: ['userId', 'teamId', ...pitchingCounts, 'ip', 'rates'],
  properties: {
    ...statIdentity,
    ...Object.fromEntries(
      pitchingCounts.map(name => [name, { type: 'number' }])
    ),
    ip: { type: 'string' },
    rates: {
      type: 'object',
      properties: Object.fromEntries(
        ['era', 'whip', 'baa', 'sbPct'].map(name => [name, { type: 'number' }])
      )
    },
    lbfp: lbfpSchema,
    advanced: advancedSchema(
      integersOf(advancedPitching),
      ADVANCED_PITCHING_RATES,
      {
        ...fieldsOf(Object.keys(advancedPitching.risp), 'integer'),
        ...fieldsOf(PITCHING_RISP_EXACT, ['integer', 'null'])
      },
      RISP_PITCHING_RATES,
      ADVANCED_WHEN
    )
  }
}
const advancedParam = {
  name: 'advanced',
  in: 'query',
  schema: { type: 'string', enum: ['true'] },
  description:
    'Answer each line with `advanced`: the counts and rates of its plate appearances, pitches and batted balls'
}
const standingsSchema = {
  type: 'object',
  required: [
    'teamId',
    'teamName',
    'teamKind',
    'logoUrl',
    'w',
    'l',
    't',
    'played',
    'winningPct',
    'gamesBehind',
    'runsFor',
    'runsAgainst',
    'runDifferential',
    'streak',
    'home',
    'away'
  ],
  properties: {
    teamId: { type: 'string' },
    teamName: { type: 'string' },
    teamKind: { type: 'string', enum: ['full', 'external'] },
    logoUrl: { type: ['string', 'null'] },
    ...Object.fromEntries(
      [
        'w',
        'l',
        't',
        'played',
        'runsFor',
        'runsAgainst',
        'runDifferential'
      ].map(name => [name, { type: 'integer' }])
    ),
    winningPct: { type: ['number', 'null'] },
    gamesBehind: { type: ['number', 'null'] },
    streak: { type: ['string', 'null'] },
    home: recordSchema,
    away: recordSchema
  }
}

const argonParameters = {
  type: 'object',
  required: [
    'algorithm',
    'version',
    'memoryKiB',
    'iterations',
    'parallelism',
    'hashLength',
    'salt'
  ],
  properties: {
    algorithm: { type: 'string', enum: ['argon2id'] },
    version: { type: 'integer', enum: [19] },
    memoryKiB: {
      type: 'integer',
      minimum: 19456,
      maximum: 65536,
      description: 'Multiple of four times parallelism'
    },
    iterations: { type: 'integer', minimum: 2, maximum: 1024 },
    parallelism: { type: 'integer', minimum: 1, maximum: 4 },
    hashLength: { type: 'integer', enum: [32] },
    salt: { type: 'string', pattern: '^[0-9a-f]{32}$' },
    normalized: {
      type: 'boolean',
      enum: [true],
      description:
        'The hash is of the password\u2019s NFC form. Absent on a record ' +
        'saved before passwords were normalized'
    }
  }
}
/** What make of device a sign-in is on, from the native app (`asDeviceModel`). */
const deviceModelSchema = {
  type: 'string',
  minLength: 1,
  maxLength: 80,
  description:
    'The device the native app is signing in on ("iPhone", "Samsung ' +
    'SM-S911B", "Apple TV"). Stored as the session’s device name, which ' +
    'node administrators see in User Management; the session still lasts ' +
    'a browser’s 30 days. A `deviceName` beside it wins'
}
const clientHashSchema = {
  type: 'string',
  pattern: '^[0-9a-f]{64}$',
  writeOnly: true
}
/** `asLegacyClientHashes`: at most MAX_LEGACY_CLIENT_HASHES, all distinct. */
const legacyClientHashesSchema = {
  type: 'array',
  items: clientHashSchema,
  maxItems: MAX_LEGACY_CLIENT_HASHES,
  uniqueItems: true,
  default: []
}

const accountResponse = {
  description:
    'The account identity, password status and accepted email addresses. An answer to Tess or to an API key leaves out `passwordParameters` and `newPasswordSalt`',
  content: {
    'application/json': {
      schema: {
        type: 'object',
        required: [
          'user',
          'hasPassword',
          'emails',
          'passwordNeedsUpgrade',
          'passwordParameters',
          'newPasswordSalt'
        ],
        properties: {
          user: { $ref: '#/components/schemas/User' },
          hasPassword: { type: 'boolean' },
          passwordNeedsUpgrade: { type: 'boolean' },
          newPasswordSalt: { type: 'string', pattern: '^[0-9a-f]{32}$' },
          passwordParameters: {
            anyOf: [
              { type: 'null' },
              {
                type: 'object',
                properties: {
                  client: argonParameters,
                  server: {
                    ...argonParameters,
                    properties: {
                      ...argonParameters.properties,
                      iterations: { type: 'integer', minimum: 8, maximum: 4096 }
                    }
                  }
                }
              }
            ]
          },
          emails: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'email', 'isPrimary'],
              properties: {
                id: { type: 'string' },
                email: { type: 'string', format: 'email' },
                isPrimary: { type: 'boolean' },
                isVerified: {
                  type: 'boolean',
                  description: 'Whether this account has verified the address.'
                }
              }
            }
          }
        }
      }
    }
  }
}
const apiKeyPermissionSchema = {
  type: 'string',
  enum: API_KEY_AREAS.flatMap(area => [`${area}:read`, `${area}:write`])
}
const apiKeySchema = {
  type: 'object',
  required: ['id', 'name', 'secret', 'createdAt', 'permissions'],
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    secret: {
      type: ['string', 'null'],
      description:
        'The bearer token. Null only when the server secret changed since the key was made.'
    },
    createdAt: { type: 'string', format: 'date-time' },
    permissions: { type: 'array', items: apiKeyPermissionSchema }
  }
}
const apiKeyPaths = {
  '/me/api-keys': {
    get: {
      security: [{ bearer: [] }],
      summary: 'List your API keys (signed-in sessions only)',
      description:
        'Active keys, oldest first, each with its secret. A machine token, Tess and an API key are refused. A key’s `permissions` leave out an area added after the first seven (`account`, `gameEvents`, `schedule`, `league`, `division`, `team`, `umpire`) unless `areas` names it, because an older app cannot read one it does not know.',
      parameters: [
        {
          name: 'areas',
          in: 'query',
          required: false,
          description:
            'The areas the client knows, separated by commas, such as `venue,live`.',
          schema: { type: 'string' }
        }
      ],
      responses: {
        200: {
          description: 'Your keys',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { keys: { type: 'array', items: apiKeySchema } }
              }
            }
          }
        },
        403: { description: 'Not a signed-in session' }
      }
    },
    post: {
      security: [{ bearer: [] }],
      summary: 'Create an API key (signed-in sessions only)',
      description: `A key calls this API as you, within its permissions: \`<area>:read\` allows GET and HEAD on that area’s routes, \`<area>:write\` allows POST, PUT, PATCH and DELETE, and write is stored with read. The areas are ${API_KEY_AREAS.map(area => `\`${area}\``).join(', ')}. Any route outside the areas answers 403 to a key: signing in, passwords, deleting the account, API keys, age and SafeSport settings, linking guardians, chat, and administering the node are the person’s own. Hold a key with \`merge:write\` like a password: it can give another person sign-in to your account, since the address of an account merged into yours opens it (\`POST /me/merges\`). A key does not expire. An account holds at most ${MAX_API_KEYS} keys and may create ${API_KEY_CREATES_PER_WINDOW} per ${API_KEY_CREATE_WINDOW_MIN} minutes.`,
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['name', 'permissions'],
              properties: {
                name: {
                  type: 'string',
                  minLength: 1,
                  maxLength: MAX_API_KEY_NAME
                },
                permissions: {
                  type: 'array',
                  minItems: 1,
                  items: apiKeyPermissionSchema
                }
              }
            }
          }
        }
      },
      responses: {
        201: {
          description: 'The new key, with its secret',
          content: { 'application/json': { schema: apiKeySchema } }
        },
        400: { description: 'A blank name or no permission' },
        403: { description: 'Not a signed-in session' },
        409: { description: `The account already holds ${MAX_API_KEYS} keys` },
        429: { description: 'Too many keys created recently' }
      }
    }
  },
  '/me/api-keys/{id}': {
    delete: {
      security: [{ bearer: [] }],
      summary: 'Revoke one of your API keys (signed-in sessions only)',
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'string' } }
      ],
      responses: {
        204: { description: 'Revoked; the key is refused from now on' },
        403: { description: 'Not a signed-in session' },
        404: { description: 'No such active key on your account' }
      }
    }
  }
}
const mergePaths = {
  '/me/merges/codes': {
    post: {
      security: [{ bearer: [] }],
      summary: 'Mail a code for merging another account into yours',
      description:
        'Sends six digits, good for 15 minutes and once, to `email` when an account signs in with it. The answer is 204 either way. Limited per caller and per address. A machine token is refused; an API key needs `merge:write`.',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['email'],
              properties: { email: { type: 'string', format: 'email' } }
            }
          }
        }
      },
      responses: {
        204: { description: 'Sent, if an account has the address' },
        400: { description: 'Not an email address' },
        401: { description: 'Not signed in' },
        403: { description: 'A machine token, or a key without `merge`' },
        429: { description: 'Too many codes asked for recently' }
      }
    }
  },
  '/me/merges': {
    post: {
      security: [{ bearer: [] }],
      summary: 'Merge another account of yours into this one',
      description:
        'The caller’s account stays, and the other closes: its teams, roles, history and follows become the caller’s, its sessions and keys end, and signing in with its address opens the caller’s. It cannot be undone. When the node sends account mail (`/node/mail`), the address of each of the two accounts is told. Show that the other account is yours with exactly one of a live API key of it that holds every permission, or the code `POST /me/merges/codes` sent to its address. A machine token is refused; an API key needs `merge:write`. Hold such a key like a password: whoever has it can merge an account of their own into yours, and that account’s address then signs in to yours.',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              oneOf: [
                {
                  type: 'object',
                  required: ['apiKey'],
                  properties: { apiKey: { type: 'string' } }
                },
                {
                  type: 'object',
                  required: ['email', 'code'],
                  properties: {
                    email: { type: 'string', format: 'email' },
                    code: { type: 'string' }
                  }
                }
              ]
            }
          }
        }
      },
      responses: {
        200: {
          description: 'Merged',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['userId', 'mergedUserId'],
                properties: {
                  userId: {
                    type: 'string',
                    description: 'The caller’s account, which stays'
                  },
                  mergedUserId: {
                    type: 'string',
                    description: 'The account that closed'
                  }
                }
              }
            }
          }
        },
        400: { description: 'No proof, or both kinds' },
        401: { description: 'Not signed in' },
        403: {
          description:
            'The proof opens no account; or the account is a site administrator’s or of somebody known to be under 13; or the caller is known to be under 13, or known to be 13 to 17 and the account is a guardian or adult family member of a player; or the caller is a machine token, or a key without `merge`'
        },
        409: {
          description:
            'The caller’s own account; one already merged or closed; two accounts of which either is the other’s guardian or adult family member, since a guardian and their player are two people; or two people who cannot be one, such as players of opposing teams of a game'
        },
        429: { description: 'Too many proofs that opened nothing' }
      }
    }
  }
}
const memberMergePaths = {
  '/member-merges': {
    post: {
      security: [{ bearer: [] }],
      summary: 'Merge two records of one player',
      description:
        'Closes `closeUserId` into `keepUserId` at once. Neither may sign in. The caller speaks for both: a guardian of both; a coach, assistant or administrator of a team of each while neither has a guardian who can sign in; or a site administrator. It cannot be undone. A machine token is refused; an API key needs `merge:write`.',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['keepUserId', 'closeUserId'],
              properties: {
                keepUserId: { type: 'string' },
                closeUserId: { type: 'string' }
              }
            }
          }
        }
      },
      responses: {
        200: {
          description: 'Merged',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['userId', 'mergedUserId'],
                properties: {
                  userId: {
                    type: 'string',
                    description: 'The record that stays'
                  },
                  mergedUserId: {
                    type: 'string',
                    description: 'The record that closed'
                  }
                }
              }
            }
          }
        },
        400: { description: 'An id is missing' },
        401: { description: 'Not signed in' },
        403: { description: 'The caller does not speak for both' },
        404: { description: 'A record the caller cannot see' },
        409: {
          description:
            'The same record twice, one already merged, one that signs in, or two who cannot be one person, such as a guardian and their player, or players of opposing teams of a game'
        }
      }
    }
  }
}
const pushSessionOnly = {
  401: { description: 'Not signed in' },
  403: { description: 'An API key, a machine token or Tess: a session only' }
}
/** A device's own three switches, as its Account shows them. */
const pushSwitchProperties = {
  messages: {
    type: 'boolean',
    default: false,
    description: 'Notify this device for direct messages and mentions'
  },
  rsvpEvents: {
    type: 'boolean',
    default: false,
    description: 'Remind this device before the events you said yes to'
  },
  leagueManagement: {
    type: 'boolean',
    default: true,
    description:
      'Push League management notices (umpire notices for league admins) to this device'
  }
}
const pushPaths = {
  '/push/web-key': {
    get: {
      security: [{ bearer: [] }],
      summary: 'The VAPID public key a browser subscribes to Web Push with',
      responses: {
        200: {
          description: 'The key, base64url',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['publicKey'],
                properties: { publicKey: { type: 'string' } }
              }
            }
          }
        },
        404: { description: 'Web Push is off on this server' },
        ...pushSessionOnly
      }
    }
  },
  '/me/push-registrations': {
    post: {
      security: [{ bearer: [] }],
      summary: "Register this device's push address (signed-in sessions only)",
      description:
        "An APNs device token, an FCM registration token, or a browser's PushSubscription (its JSON text or the object) from a known push service. The registration belongs to this session and is live while the session is: signing out stops it. The same token, or a subscription with the same endpoint, posted again moves to the posting session and replaces the stored address and switches, and is sent to again if a push service had refused it for good. The three switches are this device's own, as its Account shows them: chat wakes go only to registrations with `messages` on, RSVP reminders only to those with `rsvpEvents` on, and League management notices (Umpire Management Notifications) only to those with `leagueManagement` on. `messages` and `rsvpEvents` left out are off; `leagueManagement` left out is on. Each person keeps the 20 registrations they posted most recently; a new one past that removes their least recently posted. The newer chat kinds the request names in `x-teamstation-chat-kinds` (`leagueUmpires`, `divisionStaff`, `divisionAllStaff`, `divisionAnnouncements`) are kept with the registration: a chat of such a kind wakes only registrations that named it, as only their app lists it.",
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['platform', 'address'],
              properties: {
                platform: { type: 'string', enum: ['ios', 'android', 'web'] },
                address: {
                  description:
                    'The token, or for the web the subscription: { endpoint, keys: { p256dh, auth } }',
                  oneOf: [{ type: 'string' }, { type: 'object' }]
                },
                environment: {
                  type: 'string',
                  enum: ['production', 'development'],
                  default: 'production',
                  description: "The APNs environment of the app's build"
                },
                ...pushSwitchProperties
              }
            }
          }
        }
      },
      responses: {
        200: {
          description: 'The registration',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['id'],
                properties: { id: { type: 'string' } }
              }
            }
          }
        },
        400: { description: 'An unknown platform or a malformed address' },
        ...pushSessionOnly
      }
    }
  },
  '/me/push-registrations/{id}': {
    patch: {
      security: [{ bearer: [] }],
      summary: "Change this device's notification switches",
      description:
        'Only the registration this session made: another of yours, or anybody else’s, is not found. A switch left out keeps its value.',
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'string' } }
      ],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: { type: 'object', properties: pushSwitchProperties }
          }
        }
      },
      responses: {
        200: {
          description: "The registration's switches now",
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['id', 'messages', 'rsvpEvents', 'leagueManagement'],
                properties: {
                  id: { type: 'string' },
                  ...pushSwitchProperties
                }
              }
            }
          }
        },
        400: { description: 'A switch that is not true or false' },
        404: { description: "This session's registrations have no such id" },
        ...pushSessionOnly
      }
    },
    delete: {
      security: [{ bearer: [] }],
      summary: "Stop pushes to this device's registration",
      description:
        'Only the registration this session made: another of yours, or anybody else’s, is not found.',
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'string' } }
      ],
      responses: {
        204: { description: 'Deleted' },
        404: { description: "This session's registrations have no such id" },
        ...pushSessionOnly
      }
    }
  }
}
const graphqlPaths = {
  '/graphql': {
    post: {
      security: [{ bearer: [] }],
      summary:
        'Read teams, games, players, divisions and stat lines with one GraphQL query',
      description: `Read-only: the schema has a query type and no mutation or subscription. Each field is read from the REST route that serves it, as you, so a field holds exactly what that route gives you — a short name where you may not see the full one, a game’s non-member view, a stat line only for a game you may open — and a field that route refuses is an error, with its status in \`extensions.status\`, and null. Introspection is open. An API key needs any read permission to send a query, and each field’s own family to read it. At most ${MAX_QUERY_LENGTH} characters, ${MAX_DEPTH} levels deep and ${MAX_READS} route reads a query.`,
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['query'],
              properties: {
                query: { type: 'string', maxLength: MAX_QUERY_LENGTH },
                variables: { type: 'object', additionalProperties: true },
                operationName: { type: 'string' }
              }
            }
          }
        }
      },
      responses: {
        200: {
          description:
            'The data, with an error for each field that could not be read',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  data: {
                    type: ['object', 'null'],
                    additionalProperties: true
                  },
                  errors: {
                    type: 'array',
                    items: { type: 'object', additionalProperties: true }
                  }
                }
              }
            }
          }
        },
        400: {
          description:
            'The query does not parse or validate, is a mutation, or is too long or too deep'
        },
        401: { description: 'Not signed in' }
      }
    }
  }
}
const ageResponse = {
  description: 'The account’s age band, and how and when it was given',
  content: {
    'application/json': {
      schema: {
        type: 'object',
        required: [
          'band',
          'birthYear',
          'birthMonth',
          'isAdult',
          'ageSource',
          'ageSetAt'
        ],
        properties: {
          band: {
            type: 'string',
            enum: ['unknown', 'under13', 'minor', 'adult']
          },
          birthYear: { type: ['integer', 'null'] },
          birthMonth: { type: ['integer', 'null'], minimum: 1, maximum: 12 },
          isAdult: { type: 'boolean' },
          ageSource: {
            type: ['string', 'null'],
            enum: ['self', 'apple', 'guardian', 'admin', null]
          },
          ageSetAt: { type: ['string', 'null'], format: 'date-time' }
        }
      }
    }
  }
}
const appleRangeSchema = {
  type: 'object',
  required: ['lowerBound'],
  additionalProperties: false,
  properties: {
    lowerBound: { type: 'integer', minimum: 0 },
    upperBound: { type: 'integer', minimum: 0 }
  }
}
const accountPaths = {
  '/me/account': {
    get: {
      security: [{ bearer: [] }],
      summary: 'Read your account settings (signed-in sessions only)',
      responses: { 200: accountResponse }
    },
    delete: {
      security: [{ bearer: [] }],
      summary: 'Delete your account (signed-in sessions only)',
      description:
        'Irrecoverable. For the account and every account merged into it: renames it "Deleted user", which every play, highlight, lineup, scoreboard and notification naming it reads, none keeping a copy; removes its email addresses, password, uploaded pictures, bats and throws, walk-up songs, family links, roles, follows, tags, notifications and push addresses; spends pending sign-in codes; marks it deleted, which keeps it disabled for good; and revokes its sessions, tokens, grants and stream keys. Plays, stats, roster places, RSVPs and import ids stay, under that name. Refused for the last node administrator and for the last effective administrator of a team, division or league, naming every such group.',
      responses: {
        204: { description: 'Deleted' },
        409: {
          description:
            'The last node administrator, or the last effective administrator of a group, cannot be deleted'
        }
      }
    }
  },
  '/me/account/name': {
    put: {
      security: [{ bearer: [] }],
      summary: 'Save your name',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['displayName'],
              properties: {
                displayName: { type: 'string', minLength: 1, maxLength: 120 }
              }
            }
          }
        }
      },
      responses: { 200: accountResponse }
    }
  },
  '/me/account/age': {
    get: {
      security: [{ bearer: [] }],
      summary: 'Read your age band (signed-in sessions only)',
      description:
        'Every chat permission reads the band: `unknown` (no birth month and not 18 or older) can be messaged but reads no chat until answering; `under13` is in no chat; `minor` (13–17) is limited by the pair rule and, in SafeSport leagues, the second-adult rule; `adult`. A birth month always wins over `isAdult`. API keys and machine actors are refused.',
      responses: {
        200: ageResponse,
        401: { description: 'Not signed in' },
        403: { description: 'An API key or a machine actor' }
      }
    },
    put: {
      security: [{ bearer: [] }],
      summary: 'Give your age, once (signed-in sessions only)',
      description:
        'The first answer only: `{year, month}` (never a day, not in the future), `{adult: true}`, either with the device’s Apple range as `apple`, or `{apple}` alone when its lower bound is 18 or more. An answer outside the Apple range sent with it is 400 `outsideAppleRange` (a lower bound under 18 with no upper bound means up to 17). Once the account has any age (a birth month set by anyone, `isAdult`, or an earlier answer) it is 409 `ageSet`; a guardian or a site administrator changes it through `PUT /people/{userId}/age`. An answer under 13 is kept. Audited.',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              additionalProperties: false,
              properties: {
                year: { type: 'integer', minimum: 1900 },
                month: { type: 'integer', minimum: 1, maximum: 12 },
                adult: { type: 'boolean', enum: [true] },
                apple: appleRangeSchema
              }
            }
          }
        }
      },
      responses: {
        200: ageResponse,
        400: { description: 'A malformed body, or `outsideAppleRange`' },
        401: { description: 'Not signed in' },
        403: { description: 'An API key or a machine actor' },
        409: { description: '`ageSet`: the account already has an age' }
      }
    }
  },
  '/me/account/photo': {
    delete: {
      security: [{ bearer: [] }],
      summary: 'Use initials for your account picture',
      description:
        'Clear your own picture reference without deleting shared sports catalog objects.',
      responses: { 200: accountResponse }
    },
    put: {
      security: [{ bearer: [] }],
      summary:
        'Store your profile picture in the configured DigitalOcean Space',
      description:
        'JPEG, PNG or WebP; at most 10 MiB decoded. Both normalized PNG renditions are uploaded before the account changes. Source is always upload.',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['image'],
              properties: {
                image: {
                  type: 'object',
                  required: ['contentType', 'base64'],
                  properties: {
                    contentType: {
                      type: 'string',
                      enum: ['image/jpeg', 'image/png', 'image/webp']
                    },
                    base64: { type: 'string', contentEncoding: 'base64' }
                  }
                }
              }
            }
          }
        }
      },
      responses: { 200: accountResponse }
    }
  },
  '/me/account/password': {
    put: {
      security: [{ bearer: [] }],
      summary: 'Set or change your password',
      description:
        'Submit a 32-byte client Argon2id hash and client-selected parameters. A currentClientHash using saved parameters is required for a password change, or a fresh reset email code. Legacy credentials always require the reset code. Raw password/currentPassword fields are rejected. Clients require at least 8 Unicode characters with uppercase, lowercase and a number; at 17 or more characters composition is waived. Maximum 1024 UTF-8 bytes. Clients calibrate asynchronously from at least 32 MiB, 6 iterations and 4 lanes toward 3000 ms. Server uses independent salt and four times client iterations; both parameter sets and only the final server hash are stored.',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['clientHash', 'clientParameters'],
              properties: {
                clientHash: clientHashSchema,
                clientParameters: {
                  ...argonParameters,
                  properties: {
                    ...argonParameters.properties,
                    memoryKiB: {
                      ...argonParameters.properties.memoryKiB,
                      minimum: 32768
                    },
                    iterations: { type: 'integer', minimum: 6, maximum: 1024 },
                    parallelism: { type: 'integer', enum: [4] }
                  }
                },
                currentClientHash: clientHashSchema,
                currentLegacyClientHashes: {
                  ...legacyClientHashesSchema,
                  description:
                    'The hashes of the current password\u2019s forms a record ' +
                    'saved before passwords were normalized can hold'
                },
                reset: {
                  type: 'object',
                  required: ['requestId', 'code'],
                  properties: {
                    requestId: { type: 'string' },
                    code: { type: 'string', writeOnly: true }
                  }
                }
              }
            }
          }
        }
      },
      responses: { 200: accountResponse }
    }
  },
  '/me/account/password/reset': {
    post: {
      security: [{ bearer: [] }],
      summary: 'Send an email code to reset your password',
      description:
        'Uses an accepted account email. Expires after 10 minutes or five wrong guesses; a new request supersedes the old one. Bound to this account and current credential. Submit the code with PUT /me/account/password.',
      responses: {
        202: {
          description: 'Code sent',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['requestId', 'email'],
                properties: {
                  requestId: { type: 'string' },
                  email: { type: 'string', format: 'email' }
                }
              }
            }
          }
        }
      }
    }
  },
  '/me/account/emails/request': {
    post: {
      security: [{ bearer: [] }],
      summary: 'Send a confirmation code for an added or replacement address',
      description:
        'The address is not accepted until confirmed. A replacement keeps the existing address active. Codes expire after 10 minutes and 5 wrong guesses; resending invalidates earlier codes. Existing addresses on another account are refused.',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['email'],
              properties: {
                email: { type: 'string', format: 'email' },
                replaceEmailId: { type: 'string' }
              }
            }
          }
        }
      },
      responses: {
        202: {
          description: 'Code sent',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['requestId'],
                properties: { requestId: { type: 'string' } }
              }
            }
          }
        }
      }
    }
  },
  '/me/account/emails/confirm': {
    post: {
      security: [{ bearer: [] }],
      summary: 'Accept the address after confirming its code',
      description:
        'Requests belong to the signed-in account and may only be consumed once. Replacements retain primary status.',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['requestId', 'code'],
              properties: {
                requestId: { type: 'string' },
                code: { type: 'string', writeOnly: true }
              }
            }
          }
        }
      },
      responses: { 200: accountResponse }
    }
  },
  '/me/account/emails/primary': {
    put: {
      security: [{ bearer: [] }],
      summary: 'Choose your primary email from your accepted addresses',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['emailId'],
              properties: { emailId: { type: 'string' } }
            }
          }
        }
      },
      responses: { 200: accountResponse }
    }
  }
}

/**
 * The API's own description, served at `/api/v1/openapi.json`.
 *
 * It is written by hand rather than generated, because the cleaners describe
 * what the code accepts and this describes what the API promises; keeping them
 * apart means a careless change to a cleaner cannot silently rewrite the
 * contract. The route tests check the two agree.
 */
export interface OpenApiDocument {
  openapi: string
  info: { title: string; version: string; description: string }
  servers: Array<{ url: string }>
  components: Record<string, unknown>
  paths: Record<string, unknown>
}

const teamIdParam = {
  name: 'teamId',
  in: 'path',
  required: true,
  schema: { type: 'string' }
}

/** What a schedule list takes to answer a page at a time. */
const schedulePageParams = [
  {
    name: 'paged',
    in: 'query',
    description:
      'Answer `{items, nextCursor, prevCursor, anchorId, counts}`. Without it the list is the bare array.',
    schema: { type: 'string', enum: ['1', 'true'] }
  },
  {
    name: 'cursor',
    in: 'query',
    description:
      "A `nextCursor` or `prevCursor`, with the filters of the query that gave it. It carries its list's order, so `order` may be left out, and an `order` that disagrees is a 400. Needs `paged`. A malformed one is a 400.",
    schema: { type: 'string' }
  },
  {
    name: 'around',
    in: 'query',
    description:
      "`next` opens a first page on the list's next game, in `asc` order, with rows before it. Needs `paged`, and does not take `cursor` or `order=desc`.",
    schema: { type: 'string', enum: ['next'] }
  },
  {
    name: 'hasVideo',
    in: 'query',
    description: 'Keep only games with a video that is not hidden.',
    schema: { type: 'string', enum: ['1', 'true'] }
  }
]

/** What a schedule's rows take beside its page, on a team or a division. */
const scheduleListParams = [
  {
    name: 'when',
    in: 'query',
    description: 'Which of the games, as on `GET /events`. Defaults to `all`.',
    schema: {
      type: 'string',
      enum: ['all', 'upcoming', 'past', 'future', 'finished', 'recent'],
      default: 'all'
    }
  },
  {
    name: 'order',
    in: 'query',
    description:
      'Defaults to newest first, and to soonest first for `when=upcoming` or `when=future`.',
    schema: { type: 'string', enum: ['asc', 'desc'] }
  },
  {
    name: 'limit',
    in: 'query',
    description: 'Page size. Only with `paged`.',
    schema: {
      type: 'integer',
      minimum: 1,
      maximum: 100,
      default: 50
    }
  }
]

const publicGamesParam = {
  name: 'public',
  in: 'query',
  description:
    'Answer what the public page shows, `Page<PublicGame>`, to anybody, signed in or not. Needs `paged`, and does not take `around`.',
  schema: { type: 'string', enum: ['1', 'true'] }
}

const gameIdParam = {
  name: 'gameId',
  in: 'path',
  required: true,
  schema: { type: 'string' }
}

/**
 * A queued write's key: the same request sent again with it is answered as
 * the first was and writes nothing; the same key on another request is 409.
 */
const idempotencyKeyParam = {
  name: 'Idempotency-Key',
  in: 'header',
  required: false,
  description:
    'Optional. A key the sender makes for this one request, 1 to 200 ' +
    'visible ASCII characters. Sent again with the same method, path and ' +
    'body, the stored answer is returned and nothing is written again; ' +
    'with any other request, 409. Without it the write behaves as always.',
  schema: { type: 'string', minLength: 1, maxLength: 200 }
}

const scoringFeaturesParam = {
  name: 'x-teamstation-scoring',
  in: 'header',
  required: false,
  schema: { type: 'string' },
  description: 'Comma-separated scoring capabilities the client can replay.'
}

const runnerChainCompatibility =
  'A game requires runner-chain-v1 when a movement reserves an event before a later pitch, selects a particular pitch, reuses an error after a newer charge, or records a between-pitches decision after the batter’s result (betweenPitches).'

const keptBasesCompatibility =
  'A game requires kept-bases-v1 when an override leaves out its bases and keeps the runners where they stand (keepBases).'

const scoringCompatibility =
  'The x-teamstation-scoring header lists comma-separated capabilities. ' +
  'Reads and writes require deferred-lineups-v1 for deferred lineup changes and live-scoring-v1 for interrupted endings, fielder’s choice calls recorded one runner at a time, and newly recorded dropped-third-strike advances. ' +
  runnerChainCompatibility +
  ' ' +
  keptBasesCompatibility +
  ' ' +
  'A client missing a required capability receives 409 with an update message. ' +
  'The record version describes its format. Versions 4 and 5 retain their by-team envelopes on the wire.'

const scoringMutationSchema = {
  type: 'object',
  required: ['at', 'id', 'revision', 'frontier'],
  properties: {
    at: {
      type: 'integer',
      minimum: 0,
      description:
        'Original user action time, Unix milliseconds, at most 8640000000000000 (the supported date range), retained as retry identity even when the offline device clock is ahead. Acceptance depends on the observed scoring base, not this timestamp.'
    },
    id: { type: 'string', pattern: '^[a-zA-Z0-9_-]{1,128}$' },
    revision: {
      type: 'integer',
      minimum: 0,
      description:
        'Automatic completion and rebase revisions retain the original at and id.'
    },
    frontier: {
      type: 'integer',
      minimum: 0,
      description:
        'Current at-bat index, or the index following the last completed at-bat. A winning mutation removes the superseded tail from this index.'
    }
  }
}

/** Who authored each stored action and who removed which; no text. */
const scoringAuthorshipSchema = {
  type: 'object',
  description:
    'Server-stamped authorship of the stored scoring actions. Clients word the scoring log themselves from the plays; this carries only who did what.',
  required: ['plays', 'removals', 'names'],
  properties: {
    plays: {
      type: 'object',
      description:
        "At-bat index to one author user id per action of that play's record, null where no scorer is credited.",
      additionalProperties: {
        type: 'array',
        items: { type: ['string', 'null'] }
      }
    },
    removals: {
      type: 'array',
      maxItems: 100,
      description:
        'The most recent removals of stored actions by a scorer, oldest first.',
      items: {
        type: 'object',
        required: ['id', 'sequence', 'userId', 'atBatIndex', 'actions'],
        properties: {
          id: { type: 'string' },
          sequence: { type: 'integer' },
          userId: { type: 'string' },
          atBatIndex: { type: 'integer' },
          actions: { type: 'array', items: { type: 'object' } }
        }
      }
    },
    names: {
      type: 'object',
      description:
        'Author user id to short display name; empty when the reader may not read it.',
      additionalProperties: { type: 'string' }
    }
  }
}

/** What every answer of a post says of the game it leaves. */
/** A game's plays and the records they hold, once a write of them is done. */
const importedCountsSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['plays', 'pitches', 'records', 'corrections'],
  properties: {
    plays: { type: 'integer' },
    pitches: { type: 'integer' },
    records: { type: 'integer' },
    corrections: { type: 'integer' },
    unconvertible: {
      type: 'string',
      enum: ['unnamedPlayers', 'noPlayByPlay', 'unreadable']
    }
  }
} as const

const postedDigests = {
  scoringMutation: scoringMutationSchema,
  scoringAuthorship: scoringAuthorshipSchema,
  imported: {
    ...importedCountsSchema,
    description:
      "An outside or typed-in post's plays and the TeamStation records they now hold. A TeamStation post answers none."
  },
  superseded: {
    type: 'boolean',
    description:
      'True when a scoring mutation based on a displaced version was ignored. The response contains the canonical game; the client must adopt it instead of replaying the rejected scoring.'
  },
  currentPlay: {
    oneOf: [{ $ref: '#/components/schemas/GumboCurrentPlay' }, { type: 'null' }]
  },
  playsDigest: {
    type: 'string',
    description:
      'A digest of the stored plays and the at-bat in progress once this ' +
      'post is written, as `GET` gives it.'
  },
  priorPlaysDigest: {
    type: ['string', 'null'],
    description:
      'On a live post, the same digest of the game as the post found it, ' +
      'before writing: when it is the one the sender last had, everything ' +
      'stored is its own, and a change carrying `playsDigest` is its own ' +
      'echo. Null on a replace post.'
  },
  lineupsDigest: {
    type: ['string', 'null'],
    description:
      "The digest the game keeps of both sides' lineups once this post is " +
      'written, as `GET /games/{gameId}/lineups` gives it: the `lineupsBase` ' +
      'of the next live post. Null only after a replace post to a game ' +
      'never scored live.'
  },
  generation: {
    type: 'integer',
    description: "The game's play generation, which a post never changes."
  }
}

const streamIdParam = {
  name: 'streamId',
  in: 'path',
  required: true,
  schema: { type: 'string' }
}

const uploadIdParam = {
  name: 'uploadId',
  in: 'path',
  required: true,
  schema: { type: 'string' }
}

const videoIdParam = {
  name: 'videoId',
  in: 'path',
  required: true,
  schema: { type: 'string' }
}

const userIdParam = {
  name: 'userId',
  in: 'path',
  required: true,
  schema: userIdSchema
}

/**
 * Where a line counts, in the words every division filter of lines, plays
 * and highlights uses.
 */
const COUNTED_IN =
  "a line counts in its team's division in the season of the division its " +
  'game is filed in, or in the division its game is filed in when the team ' +
  'has no division in that season (an external or unplaced team) or that ' +
  'division has no season. A game the Auto-Scheduler placed between two ' +
  "divisions counts in each team's own when that schedule counts such games " +
  'in both, and for both teams in the division it is filed in otherwise'

/**
 * A player's stats and highlights narrow by one division filter, so both
 * routes list this one object.
 */
const playerDivisionParam = {
  name: 'divisionId',
  in: 'query',
  schema: { type: 'string' },
  description:
    `Only what counts in this division: ${COUNTED_IN}. A highlight counts ` +
    'where a line of a team its credits name counts, and in the division its ' +
    'game is filed in when they name no team. With `teamId`, also that ' +
    "team's lines and highlights from games filed in this division"
}

const conversationIdParam = {
  name: 'conversationId',
  in: 'path',
  required: true,
  schema: { type: 'string' }
}

const pathParam = (name: string): Record<string, unknown> => ({
  name,
  in: 'path',
  required: true,
  schema: { type: 'string' }
})

/** A JSON body whose fields are all base64url strings unless typed. */
const keyBody = (
  properties: Record<string, unknown>,
  required: string[] = Object.keys(properties)
): Record<string, unknown> => ({
  required: true,
  content: {
    'application/json': {
      schema: {
        type: 'object',
        required,
        properties
      }
    }
  }
})

const b64 = { type: 'string', description: 'base64url' }

const identityBody = keyBody({
  identityId: {
    type: 'string',
    description: '`cid_` and 16 base64url characters, made by the device'
  },
  identityPublicKey: b64,
  pukPublicKey: b64,
  pukSignature: b64,
  box: b64
})

const userIdsBody = {
  required: true,
  content: {
    'application/json': {
      schema: {
        type: 'object',
        required: ['userIds'],
        properties: {
          userIds: { type: 'array', items: userIdSchema }
        }
      }
    }
  }
}

/** One login or device session, as User Management lists them. */
const activityRowSchema = {
  type: 'object',
  additionalProperties: false,
  required: [
    'id',
    'at',
    'userId',
    'displayName',
    'email',
    'avatarUrl',
    'lastActiveAt',
    'device',
    'appType'
  ],
  properties: {
    id: { type: 'string' },
    at: {
      type: 'string',
      format: 'date-time',
      description: 'When they signed in, or when the session started'
    },
    userId: { type: 'string' },
    displayName: { type: 'string' },
    email: {
      type: ['string', 'null'],
      description: 'The verified primary address, else the oldest'
    },
    avatarUrl: { type: ['string', 'null'] },
    lastActiveAt: {
      type: ['string', 'null'],
      format: 'date-time',
      description:
        'The account’s latest use of any sign-in, token or key, to the minute: the same on every row of one person'
    },
    device: {
      type: 'string',
      description:
        'The name the device signed in with, the name it gave chat, or what its user agent says; `Unknown device` otherwise'
    },
    appType: {
      type: 'string',
      enum: ['Web', 'iOS', 'Android', 'tvOS', 'Unknown']
    }
  }
}
const activityParameters = [
  {
    name: 'limit',
    in: 'query',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 }
  },
  {
    name: 'cursor',
    in: 'query',
    required: false,
    description: 'A `nextCursor` this list answered',
    schema: { type: 'string' }
  }
]
const activityPage = (recordedSince: boolean): object => ({
  type: 'object',
  additionalProperties: false,
  required: ['items', 'nextCursor', 'prevCursor', 'anchorId', 'counts'],
  properties: {
    items: { type: 'array', items: activityRowSchema },
    nextCursor: { type: ['string', 'null'] },
    prevCursor: { type: 'null' },
    anchorId: { type: 'null' },
    counts: { type: 'null' },
    ...(recordedSince
      ? {
          recordedSince: {
            type: ['string', 'null'],
            format: 'date-time',
            description:
              'On a first page: when device sessions began to be recorded. There are none before it'
          }
        }
      : {})
  }
})
/** The account a node administrator is changing, in a path. */
const targetUser = {
  name: 'userId',
  in: 'path',
  required: true,
  schema: { type: 'string' }
}
const errorResponse = {
  description: 'The one error shape used by every failure',
  content: {
    'application/json': {
      schema: { $ref: '#/components/schemas/ApiError' }
    }
  }
}

/** The three path pieces the manage page's endpoints share. */
const scopeTypeParam = {
  name: 'scopeType',
  in: 'path',
  required: true,
  schema: { type: 'string', enum: ['league', 'division', 'team'] }
}
const scopeIdParam = {
  name: 'scopeId',
  in: 'path',
  required: true,
  schema: { type: 'string' }
}
/** A role one person is given or loses at a level, or its membership. */
const roleParam = {
  name: 'role',
  in: 'path',
  required: true,
  schema: {
    type: 'string',
    enum: [
      'admin',
      'headCoach',
      'coach',
      'assistant',
      'scorekeeper',
      'songkeeper',
      'videographer',
      'member'
    ]
  }
}
const roleOnlyParam = {
  name: 'role',
  in: 'path',
  required: true,
  schema: { $ref: '#/components/schemas/Role' }
}
const kindParam = {
  name: 'kind',
  in: 'path',
  required: true,
  schema: { type: 'string', enum: ['league', 'division', 'team'] }
}
const idParam = {
  name: 'id',
  in: 'path',
  required: true,
  schema: { type: 'string' }
}
const heldAtResponse = {
  description: 'What they hold at the level itself now',
  content: {
    'application/json': {
      schema: { $ref: '#/components/schemas/HeldAt' }
    }
  }
}
/** Feet to the fence a level sets, or null to leave it to the one above. */
const fenceDistanceFt = {
  type: ['integer', 'null'],
  minimum: 1,
  maximum: 600
}
const fenceDistanceBody = {
  type: 'object',
  required: ['fenceDistanceFt'],
  properties: { fenceDistanceFt }
}

/** Softball's six settings, as every shape of Game Rules holds them. */
const softballSettings = {
  homeRunLimit: {
    type: ['integer', 'null'],
    minimum: 0,
    description: 'Over-the-fence home runs a team may hit; null is no limit.'
  },
  overLimit: {
    type: 'string',
    enum: ['out', 'endsInning'],
    description: 'What a home run over the limit is.'
  },
  twoStrikeFoul: {
    type: 'string',
    enum: ['out', 'oneFree'],
    description:
      'A foul with two strikes: an out, or an out after one free foul.'
  },
  startCount: {
    type: 'string',
    enum: ['1-1', '0-0'],
    description: 'Balls and strikes as each batter starts.'
  },
  fielders: {
    type: 'integer',
    enum: [9, 10],
    description: 'Fielders a side, and batters in a full lineup.'
  },
  missingBatter: {
    type: 'string',
    enum: ['out', 'skipped'],
    description:
      '`out` lets a batting order hold empty spots, each an out when it comes up (`ts_automatic_out`); under `skipped` an order with one is refused.'
  }
}

/** The rules something is played under. */
const gameRulesSchema = {
  description:
    'A rule set: `baseball`, which has no settings, or a softball one with all six.',
  oneOf: [
    {
      type: 'object',
      required: ['set'],
      properties: { set: { type: 'string', enum: ['baseball'] } }
    },
    {
      type: 'object',
      required: ['set', ...SETTING_KEYS],
      properties: {
        set: {
          type: 'string',
          enum: RULE_SETS.filter(set => set !== 'baseball')
        },
        ...softballSettings
      }
    }
  ]
}

/** What one level stores of its Game Rules. */
const storedGameRulesSchema = {
  type: 'object',
  description:
    'A level\u2019s own Game Rules, holding only what it sets: a `set`, any of the six softball settings (`homeRunLimit: null` lifts an inherited limit) and, on a league, `betweenDivisions`: whose home-run limit applies in a softball game between two of its divisions, which counts only while the league\u2019s own set is a softball one. A write takes it exactly: a bad value or any other field is refused with 400 naming it, and nothing is stored.',
  properties: {
    set: { type: 'string', enum: [...RULE_SETS] },
    ...softballSettings,
    betweenDivisions: { type: 'string', enum: [...BETWEEN_DIVISIONS] }
  }
}

/** The level a rule comes from. */
const ruleSourceSchema = {
  type: ['string', 'null'],
  enum: ['league', 'division', 'team', null]
}

/** Anything with an id and a name, which is how the tree is drawn. */
const namedThing = {
  type: 'object',
  required: ['id', 'name'],
  properties: { id: { type: 'string' }, name: { type: 'string' } }
}

/** An id another system has for a person, by the rules `POST /teams` uses. */
const memberExternalId = {
  type: 'object',
  required: ['system', 'kind', 'id'],
  properties: {
    system: { type: 'string', pattern: '^[a-z][a-zA-Z0-9]{0,31}$' },
    kind: { type: 'string', minLength: 1 },
    id: { type: 'string', minLength: 1 }
  }
}

/** A person's two names, trimmed; either may be empty. */
const personNames = {
  firstName: { type: 'string', maxLength: 100 },
  lastName: { type: 'string', maxLength: 100 }
}

/** Why one row of a roster call was refused while the others applied. */
const memberRowError = {
  type: 'object',
  required: ['code', 'message'],
  properties: {
    code: { type: 'string', enum: ['conflict'] },
    message: { type: 'string' }
  }
}

/** The body both picture routes take. */
const pictureBody = {
  required: true,
  content: {
    'application/json': {
      schema: {
        type: 'object',
        required: ['image', 'source'],
        properties: {
          image: {
            type: 'object',
            required: ['contentType', 'base64'],
            properties: {
              contentType: {
                type: 'string',
                enum: ['image/jpeg', 'image/png', 'image/webp']
              },
              base64: {
                type: 'string',
                pattern: '^[A-Za-z0-9+/]+={0,2}$',
                description:
                  'The bytes, as strict base64 whose length divides by 4; ' +
                  'at most 10 MiB decoded'
              }
            }
          },
          source: { type: 'string', enum: ['import', 'upload'] }
        }
      }
    }
  }
}

/** What both picture routes answer. */
const pictureAnswer = {
  description:
    'Stored, with the signed URL of the 192 px rendition; or not stored, ' +
    'because it was the picture already held, or because an import met an ' +
    'uploaded picture (`kept: upload`)',
  content: {
    'application/json': {
      schema: {
        type: 'object',
        required: ['stored'],
        properties: {
          stored: { type: 'boolean' },
          url: { type: 'string' },
          kept: { type: 'string', enum: ['upload'] }
        }
      }
    }
  }
}

/** How both picture routes are described, after their first line. */
const pictureRules =
  '**Who may call:** an administrator of the team (set on the team, its ' +
  'division or its league, or its owner or manager) or a site ' +
  'administrator. Anyone else gets 403; a team the caller cannot see gets ' +
  '404.\n\n' +
  '**The body:** `image` `{contentType, base64}` and `source` (`import` or ' +
  '`upload`). A content type other than `image/jpeg`, `image/png` or ' +
  '`image/webp` is 415. `base64` that is empty, outside the alphabet or of ' +
  'a length that does not divide by 4 is 400. More than 10 MiB decoded is ' +
  '413. Bytes that do not begin with the declared type\u2019s signature ' +
  '(JPEG `FF D8 FF`, PNG `89 50 4E 47 0D 0A 1A 0A`, WebP `RIFF`, a length, ' +
  '`WEBP`) are 415, as are bytes that are not a picture TeamStation can ' +
  'read.\n\n' +
  '**What is stored:** the picture is normalised to square PNGs of 96 and ' +
  '192 px, named by the hash of their bytes. The same picture again uploads ' +
  'nothing and answers `stored: false`. An `import` never replaces a picture ' +
  'whose source is `upload`, and answers `stored: false, kept: upload`. ' +
  'No picture store configured, or one that does not answer, is 503.'

const sorted = (codes: ReadonlySet<string>): string[] => [...codes].sort()

/** A player a play names: his TeamStation user id, or only a name. */
const gumboPerson = {
  type: 'object',
  properties: {
    id: { type: ['integer', 'null'] },
    fullName: { type: 'string' }
  }
}
const gumboBase = { type: ['string', 'null'], enum: [null, '1B', '2B', '3B'] }
const gumboEventType = {
  type: 'string',
  enum: sorted(STORED_EVENT_TYPES),
  description:
    "MLB's event types (`statsapi.mlb.com/api/v1/eventTypes`) and " +
    "TeamStation's extensions: `final_score` and `score_correction` (an " +
    'import), `ts_manual_placement` (a batter the scorer put ' +
    'on base by hand), `ts_batter_out` (a batter out on a play MLB has no ' +
    'code for), `ts_batting_order` (a change of batting order), ' +
    '`ts_courtesy_runner` (a pinch runner who takes a runner’s base and ' +
    'leaves the batting order as it is), `ts_at_bat_ended` (an at-bat ' +
    'the half was ended in with only pitches in it, no plate appearance), ' +
    "and softball's: `ts_hr_over_limit` (a home run past the game's " +
    "limit, the batter's out), `illegal_pitch` (softball's balk), " +
    'and `ts_automatic_out` (an empty spot in the batting order coming up). ' +
    'A post ' +
    'may still send `catcher_interference`, `placed_runner` or ' +
    '`manual_placement`; they are stored as `catcher_interf`, ' +
    '`runner_placed` and `ts_manual_placement`. It may also send the ' +
    "names older imports used, each stored as MLB's or " +
    "TeamStation's code: `runner_out` as `other_out`, `batter_out` as " +
    '`field_out`, `catcher_s_interference` as `catcher_interf`, ' +
    '`fc_double_play` as `double_play`, `offensive_interference` as ' +
    '`batter_interference`, `batter_put_on_base` as `ts_manual_placement` ' +
    'and `inning_changed_by_scorekeeper` as `final_score`.'
}
const gumboPosition = {
  type: 'object',
  required: ['code', 'name', 'type', 'abbreviation'],
  properties: {
    code: {
      type: 'string',
      enum: sorted(POSITION_CODES),
      description:
        "MLB's position codes, and TeamStation's for softball's tenth " +
        'fielder: `14`, the short fielder (`SF`).'
    },
    name: { type: 'string' },
    type: { type: 'string' },
    abbreviation: { type: 'string' }
  }
}
const gumboCount = {
  type: 'object',
  properties: {
    balls: { type: 'integer' },
    strikes: { type: 'integer' },
    outs: { type: 'integer' }
  }
}

/**
 * The stored play: a standard MLB Gumbo play, in the shape of the live feed
 * (`statsapi.mlb.com/api/v1.1/game/{gamePk}/feed/live`, `liveData.plays`).
 */
/** What `PUT` and `DELETE /node/jev-key` answer: whether a key is set now. */
const jevKeyStateSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['configured'],
  properties: { configured: { type: 'boolean' } }
}

/** Each model setting's schema, made from `MODEL_SETTINGS`. */
function modelSettingSchemas(nullable: boolean): Record<string, unknown> {
  const schemaOf = (setting: ModelSetting): Record<string, unknown> => ({
    ...(setting.kind === 'slug'
      ? {
          type: nullable ? ['string', 'null'] : 'string',
          maxLength: MODEL_SLUG_MAX,
          pattern: MODEL_SLUG_PATTERN
        }
      : {
          type: nullable ? ['integer', 'null'] : 'integer',
          minimum: CONTEXT_TOKENS_MIN,
          maximum: CONTEXT_TOKENS_MAX
        }),
    description: `${setting.label}. ${
      setting.kind === 'slug' ? 'An Anthropic model slug' : 'A number of tokens'
    }, ${setting.default} by default${nullable ? ', which null stands for' : ''}.`
  })
  return Object.fromEntries(
    MODEL_SETTINGS.map(setting => [setting.key, schemaOf(setting)])
  )
}
const modelSettingKeys = MODEL_SETTINGS.map(({ key }) => key)
const modelSettingsAnswerSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['settings', 'defaults', 'unchecked'],
  properties: {
    settings: {
      type: 'object',
      description: 'As stored: null where the default is in effect.',
      additionalProperties: false,
      required: modelSettingKeys,
      properties: modelSettingSchemas(true)
    },
    defaults: {
      type: 'object',
      additionalProperties: false,
      required: modelSettingKeys,
      properties: modelSettingSchemas(false)
    },
    unchecked: {
      type: 'array',
      description:
        'The Anthropic model slugs this save stored though Anthropic could not be asked about them.',
      items: {
        type: 'string',
        enum: MODEL_SETTINGS.flatMap(({ key, kind }) =>
          kind === 'slug' ? [key] : []
        )
      }
    }
  }
}

/**
 * The node settings as `GET /node/settings` answers them and `PUT` takes and
 * answers them: one copy, so the three cannot drift apart (`asNodeSettings`).
 */
const sponsorLogoPlacementSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['side', 'top', 'maxWidth', 'maxHeight'],
  properties: {
    side: { type: 'number', minimum: 0, exclusiveMaximum: 1 },
    top: { type: 'number', minimum: 0, exclusiveMaximum: 1 },
    maxWidth: { type: 'number', exclusiveMinimum: 0, maximum: 1 },
    maxHeight: { type: 'number', exclusiveMinimum: 0, maximum: 1 }
  }
}

const sponsorReelPlacementSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['maxWidth', 'maxHeight'],
  properties: {
    maxWidth: { type: 'number', exclusiveMinimum: 0, maximum: 1 },
    maxHeight: { type: 'number', exclusiveMinimum: 0, maximum: 1 }
  }
}

const REEL_LAYOUT_NAMES = [
  'portrait12',
  'portrait3',
  'portrait4',
  'landscape1',
  'landscape2',
  'landscape3',
  'landscape4'
]

const sponsorSettingsSchema = {
  type: 'object',
  additionalProperties: false,
  description:
    'Where sponsor logos and reels sit, and the node’s sample video. A logo’s side and top margins and its largest box are fractions of the video it is on; a reel’s largest box is a fraction of the screen. A save from an older client omits it and keeps what is stored; a read always has it, `sampleKey` included.',
  required: ['logo', 'reel'],
  properties: {
    logo: {
      type: 'object',
      additionalProperties: false,
      required: ['single', 'grid', 'tv', 'portrait'],
      properties: {
        single: sponsorLogoPlacementSchema,
        grid: sponsorLogoPlacementSchema,
        tv: sponsorLogoPlacementSchema,
        portrait: sponsorLogoPlacementSchema
      }
    },
    reel: {
      type: 'object',
      additionalProperties: false,
      required: REEL_LAYOUT_NAMES,
      properties: Object.fromEntries(
        REEL_LAYOUT_NAMES.map(name => [name, sponsorReelPlacementSchema])
      )
    },
    sampleKey: {
      type: ['string', 'null'],
      pattern: '^sponsors/sample/[A-Za-z0-9_-]+\\.mp4$',
      description:
        'The uploaded sample video’s object, or null for the default clip at `sponsors/sample/default.mp4`. The sample is its upload’s (`PUT /node/sponsor-sample`): on a save, null puts the default clip back, and a key, or none, leaves the stored sample as it is, so a form read before somebody else’s upload keeps it.'
    }
  }
}

const nodeSettingsSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['scoreboard', 'highlights'],
  properties: {
    sponsors: sponsorSettingsSchema,
    live: {
      type: 'object',
      additionalProperties: false,
      description:
        'Where encoders publish. A read always has it; a save may omit it and keeps the stored host.',
      required: ['ingestHost'],
      properties: {
        ingestHost: {
          type: 'string',
          maxLength: 253,
          description:
            'The host every RTMP stream URL names, a plain host name with no scheme, port or path, stored lowercased. Empty means the deployment’s own host. A change reaches every server worker within 30 seconds, with no restart.'
        }
      }
    },
    jev: {
      type: 'object',
      additionalProperties: false,
      description:
        'Whether a Jev API key is set, for search ranking. A read always has it; a save may echo it and it changes nothing. The key itself is set and cleared at `/node/jev-key` and never returned.',
      required: ['configured'],
      properties: { configured: { type: 'boolean' } }
    },
    replay: {
      type: 'object',
      additionalProperties: false,
      description:
        "The 3D replay's pace. A save from an older client omits it and keeps the stored pace; a read always has it.",
      required: ['pitchSec'],
      properties: {
        pitchSec: {
          type: 'integer',
          minimum: 1,
          maximum: 600,
          default: 5,
          description: 'How long a replay holds each pitch, in seconds'
        }
      }
    },
    distribution: {
      type: 'object',
      additionalProperties: false,
      description:
        'The beta links on About and the published App Store link for Safari. Reads always include all three links, iosAppStoreUrl too. Omitting the group or the published link on a save preserves its stored value.',
      required: ['betaBuildsUrl', 'appStoreUrl'],
      properties: {
        betaBuildsUrl: {
          type: 'string',
          description:
            'HTTPS URL of the beta builds page, or empty. Falls back to the server file only for older clients reading /me/builds.'
        },
        appStoreUrl: {
          type: 'string',
          description: 'HTTPS URL of the iOS TestFlight download, or empty.'
        },
        iosAppStoreUrl: {
          type: 'string',
          description:
            'An https://apps.apple.com product URL, stored as given: the path is /app/id<digits>, optionally with a two-letter storefront before app and an app name before the ID, then any trailing slashes, and the URL may carry port 443, a query and a fragment. The banner uses the ID from the path. An empty string turns off the Safari banner. Always present on reads; a save may omit it.'
        }
      }
    },
    radar: {
      type: 'object',
      additionalProperties: false,
      description:
        'Radar matching windows; omitted by older clients to use defaults.',
      required: ['pitchWindowSec', 'inPlayWindowSec'],
      properties: {
        pitchWindowSec: {
          type: 'number',
          exclusiveMinimum: 0,
          maximum: 600,
          default: 3
        },
        inPlayWindowSec: {
          type: 'number',
          exclusiveMinimum: 0,
          maximum: 600,
          default: 15
        }
      }
    },
    scoreboard: {
      type: 'object',
      additionalProperties: false,
      required: [
        'overlayStartDate',
        'single',
        'landscape',
        'portraitHeight',
        'speedHoldSec'
      ],
      properties: {
        overlayStartDate: {
          type: 'string',
          format: 'date',
          description:
            'The first date, in UTC, whose games show the board: a game starting at or after its 00:00 UTC'
        },
        single: {
          type: 'object',
          additionalProperties: false,
          required: ['x', 'y', 'height'],
          properties: {
            x: {
              type: 'number',
              minimum: 0,
              exclusiveMaximum: 1
            },
            y: {
              type: 'number',
              minimum: 0,
              exclusiveMaximum: 1
            },
            height: {
              type: 'number',
              exclusiveMinimum: 0,
              maximum: 1
            }
          }
        },
        landscape: {
          type: 'object',
          additionalProperties: false,
          required: ['x', 'y', 'height'],
          properties: {
            x: {
              type: 'number',
              minimum: 0,
              exclusiveMaximum: 1
            },
            y: {
              type: 'number',
              minimum: 0,
              exclusiveMaximum: 1
            },
            height: {
              type: 'number',
              exclusiveMinimum: 0,
              maximum: 1
            }
          }
        },
        tvLandscape: {
          type: 'object',
          description:
            'Four-angle TV placement. Omitted updates preserve the stored value.',
          additionalProperties: false,
          required: ['x', 'y', 'height'],
          properties: {
            x: { type: 'number', minimum: 0, exclusiveMaximum: 1 },
            y: { type: 'number', minimum: 0, exclusiveMaximum: 1 },
            height: { type: 'number', exclusiveMinimum: 0, maximum: 1 }
          }
        },
        portraitHeight: {
          type: 'number',
          exclusiveMinimum: 0,
          maximum: 1
        },
        speedHoldSec: {
          type: 'number',
          exclusiveMinimum: 0,
          maximum: 600
        }
      }
    },
    highlights: {
      type: 'object',
      additionalProperties: false,
      required: ['lagSec', 'leadSec', 'leadSecByEventType', 'mergeWithinSec'],
      properties: {
        lagSec: { type: 'number', minimum: 0, maximum: 600 },
        leadSec: { type: 'number', minimum: 0, maximum: 600 },
        leadSecByEventType: {
          type: 'object',
          // A play type as `asLeadMap` takes one: lower case, digits and
          // underscores, starting with a letter.
          propertyNames: { pattern: '^[a-z][a-z0-9_]*$' },
          additionalProperties: {
            type: 'number',
            minimum: 0,
            maximum: 600
          }
        },
        mergeWithinSec: {
          type: 'number',
          minimum: 0,
          maximum: 600
        },
        // Not required: a body from an app before the setting keeps the
        // node's own.
        tailSec: { type: 'number', minimum: 0, maximum: 600 }
      }
    }
  }
}

const gumboSchemas = {
  GumboPlay: {
    type: 'object',
    description:
      'One play as MLB’s live feed writes it (`liveData.plays.allPlays[]`), ' +
      'with its codes on the MLB lists checked in under ' +
      '`src/common/gumbo/reference/`. `npm run validate-gumbo` checks every ' +
      'stored play against them. TeamStation adds only the `teamStation` ' +
      'record, the `ts_` event types and `about.halfOuts`. A play another ' +
      'service posted carries what that service knew; the stats builder ' +
      'needs the fields the events route lists.',
    required: ['about', 'result'],
    properties: {
      about: {
        type: 'object',
        required: ['atBatIndex'],
        properties: {
          atBatIndex: { type: 'integer' },
          inning: { type: ['integer', 'null'] },
          halfInning: {
            type: ['string', 'null'],
            enum: ['top', 'bottom', null]
          },
          isTopInning: { type: 'boolean' },
          isComplete: { type: 'boolean' },
          isScoringPlay: { type: 'boolean' },
          hasOut: { type: 'boolean' },
          hasReview: { type: 'boolean' },
          startTime: { type: ['string', 'null'], format: 'date-time' },
          endTime: { type: ['string', 'null'], format: 'date-time' },
          halfOuts: {
            type: 'integer',
            description:
              'TeamStation extension, written by the server on the last ' +
              'play of each half: the outs the half ended with. An imported ' +
              "half's can come from an Inning Ended marker and differ from " +
              "the play's `count.outs`."
          }
        }
      },
      result: {
        type: 'object',
        required: ['eventType'],
        properties: {
          type: { type: 'string', enum: ['atBat'] },
          event: {
            type: 'string',
            description:
              "MLB's name for the event type (`Forceout`, `Sac Bunt`); a " +
              '`field_out` is `Groundout`, `Flyout`, `Lineout`, `Pop Out` or a ' +
              'bunt out.'
          },
          eventType: gumboEventType,
          description: { type: 'string' },
          rbi: { type: ['integer', 'null'] },
          awayScore: { type: ['integer', 'null'] },
          homeScore: { type: ['integer', 'null'] },
          isOut: { type: 'boolean' }
        }
      },
      count: gumboCount,
      matchup: {
        type: 'object',
        properties: {
          batter: gumboPerson,
          batSide: {
            type: 'object',
            properties: {
              code: { type: 'string', enum: ['L', 'R', 'S'] },
              description: { type: 'string' }
            }
          },
          pitcher: gumboPerson,
          pitchHand: {
            type: 'object',
            description:
              'Written when the roster knows how the pitcher throws.',
            properties: {
              code: { type: 'string', enum: ['L', 'R'] },
              description: { type: 'string' }
            }
          }
        }
      },
      runners: {
        type: 'array',
        items: { $ref: '#/components/schemas/GumboRunner' }
      },
      playEvents: {
        type: 'array',
        items: {
          oneOf: [
            { $ref: '#/components/schemas/GumboPitchEvent' },
            { $ref: '#/components/schemas/GumboActionEvent' }
          ]
        }
      },
      pitchIndex: { type: 'array', items: { type: 'integer' } },
      actionIndex: { type: 'array', items: { type: 'integer' } },
      runnerIndex: { type: 'array', items: { type: 'integer' } },
      credits: {
        type: 'array',
        description:
          'Who a highlight of this play credits, by `creditUserId`: the ' +
          'batter, the pitcher or the fielders, and every runner who scored ' +
          '(`run`) or stole (`stolen_base`). Not a Gumbo field; the credits ' +
          'are what highlights and a player’s plays are read from.',
        items: { type: 'object' }
      },
      teamStation: { $ref: '#/components/schemas/TeamStationRecord' }
    }
  },
  GumboRunner: {
    type: 'object',
    description:
      'One movement of one runner, in the order they happened. A play ' +
      'TeamStation scored carries every key; one another service posted, ' +
      'those it knew.',
    properties: {
      movement: {
        type: 'object',
        properties: {
          originBase: {
            ...gumboBase,
            description:
              'Where he stood when the plate appearance began; null for the ' +
              'batter.'
          },
          start: { ...gumboBase, description: 'Null for the batter.' },
          end: {
            type: ['string', 'null'],
            enum: [null, '1B', '2B', '3B', 'score'],
            description:
              'Null when he is out. A run a third-out force took back holds ' +
              'his base.'
          },
          outBase: {
            type: ['string', 'null'],
            enum: [null, '1B', '2B', '3B', '4B']
          },
          isOut: { type: 'boolean' },
          outNumber: { type: ['integer', 'null'] }
        }
      },
      details: {
        type: 'object',
        properties: {
          event: { type: 'string' },
          eventType: {
            ...gumboEventType,
            description:
              "The play's event type, or the action's that moved him " +
              '(`wild_pitch`, `stolen_base_2b`, `runner_placed`, …).'
          },
          movementReason: {
            type: ['string', 'null'],
            enum: [null, ...sorted(MOVEMENT_REASONS)],
            description:
              "MLB's runner detail types (`api/v1/runnerDetailTypes`) and " +
              "the feed's `r_adv_play`; null for the batter."
          },
          runner: gumboPerson,
          responsiblePitcher: {
            type: ['object', 'null'],
            description:
              'The pitcher charged with him, `{id}`, on every scoring runner ' +
              "and on a walked batter's own entry; null on a run marked " +
              '`chargedToTeam`.',
            properties: { id: { type: ['integer', 'null'] } }
          },
          chargedToTeam: {
            type: 'boolean',
            description:
              'Optional. True on a scoring runner whose run is charged to ' +
              'the fielding team rather than a pitcher: his ' +
              "`responsiblePitcher` is null, and the run is on no pitcher's " +
              'line.'
          },
          isScoringEvent: { type: 'boolean' },
          rbi: { type: 'boolean' },
          earned: { type: 'boolean' },
          teamUnearned: { type: 'boolean' },
          playIndex: {
            type: 'integer',
            description: 'The index of the play event that moved him.'
          }
        }
      },
      credits: {
        type: 'array',
        items: {
          type: 'object',
          required: ['credit'],
          properties: {
            player: {
              ...gumboPerson,
              description:
                'Left out for a stand-in at a position nobody was playing: the position alone is credited.'
            },
            position: {
              ...gumboPosition,
              description: 'Left out for a fielder not on defence.'
            },
            credit: {
              type: 'string',
              description:
                '`f_putout`, `f_assist`, `f_fielded_ball`, ' +
                '`f_fielding_error`, `f_throwing_error`, …'
            }
          }
        }
      }
    }
  },
  GumboPitchEvent: {
    type: 'object',
    required: ['index', 'isPitch', 'type', 'details'],
    properties: {
      index: { type: 'integer' },
      pitchNumber: { type: 'integer' },
      isPitch: { type: 'boolean', enum: [true] },
      type: { type: 'string', enum: ['pitch'] },
      details: {
        type: 'object',
        properties: {
          call: {
            type: 'object',
            properties: {
              code: { type: 'string', enum: sorted(PITCH_CODES) },
              description: { type: 'string' }
            }
          },
          code: {
            type: 'string',
            enum: sorted(PITCH_CODES),
            description:
              "MLB's pitch codes (`api/v1/pitchCodes`). TeamStation writes " +
              '`B`, `C`, `S`, `F`, `T`, `L`, `H` and its own `U` (the batter ' +
              'hit by his own ball, a strike) from the call, and for the ' +
              'ball in play `E` when it scored a run, else `X` when it made an ' +
              'out, else `D`. A dropped third strike is an `S`.'
          },
          description: { type: 'string' },
          isInPlay: { type: 'boolean' },
          isStrike: { type: 'boolean' },
          isBall: { type: 'boolean' },
          type: {
            type: 'object',
            description:
              'The kind of pitch the scorer named, as MLB codes it ' +
              '(`api/v1/pitchTypes`). Absent when none was named.',
            properties: {
              code: { type: 'string', enum: PITCH_TYPE_CODES },
              description: { type: 'string' }
            }
          },
          isOut: { type: 'boolean' },
          hasReview: { type: 'boolean' }
        }
      },
      count: { ...gumboCount, description: 'The count after the pitch.' },
      pitchData: {
        type: 'object',
        description:
          'Pitch speed in mph from a matching radar packet, and the scorer’s zone and location. No tracking coordinates.',
        properties: {
          startSpeed: {
            type: 'number',
            exclusiveMinimum: 0,
            description: 'Miles an hour, to a tenth.'
          },
          zone: {
            type: 'integer',
            description:
              "MLB's zone as the catcher sees it: 1-9 the strike zone from " +
              'top left, 11-14 the corners outside it.'
          },
          location: {
            type: 'object',
            description:
              'Where the scorer said the pitch crossed the plate, from the ' +
              "batter's side. A TeamStation field; Gumbo has none.",
            required: ['height', 'side', 'inZone'],
            properties: {
              height: { type: 'string', enum: [...PITCH_HEIGHTS] },
              side: { type: 'string', enum: [...PITCH_SIDES] },
              inZone: { type: 'boolean' }
            }
          }
        }
      },
      hitData: {
        type: 'object',
        description:
          'On the pitch put in play only, and only what the scorer gave. ' +
          '`launchAngle` is the angle the scorer dragged on the field. ' +
          '`totalDistance` and `coordinates` are where the scorer put the ' +
          "ball, sized by the game's fence distance (`fenceDistanceFt` on " +
          '`GET /games/{gameId}`, 200 feet unless the game, its division or ' +
          'its league says otherwise). Radar launchSpeed is mph, only for fair balls in play; a ' +
          'dictated angle, the untouched default, or one estimated from a ' +
          'trajectory alone stays in the `teamStation` record.',
        properties: {
          launchSpeed: {
            type: 'number',
            exclusiveMinimum: 0,
            description: 'Radar exit velocity in mph; never on a foul.'
          },
          launchAngle: {
            type: 'number',
            description: 'Degrees, -90 to 90, as the scorer dragged it.'
          },
          totalDistance: {
            type: 'number',
            exclusiveMinimum: 0,
            description:
              'Whole feet from home plate to where the scorer put the ball: ' +
              "a ball on the fence went the game's fence distance. Only when " +
              'the scorer placed the ball.'
          },
          trajectory: { type: 'string', enum: sorted(HIT_TRAJECTORIES) },
          location: {
            type: 'string',
            description: "The fielder's position code, e.g. `8`."
          },
          coordinates: {
            type: 'object',
            description:
              "MLB's 250 by 250 spray chart, home plate at (125, 204), 2.4 " +
              "feet to a unit: the game's fence is its distance over 2.4 " +
              'units from home, the foul poles at 45°.',
            properties: {
              coordX: { type: 'number' },
              coordY: { type: 'number' }
            }
          }
        }
      },
      player: gumboPerson,
      startTime: { type: ['string', 'null'] },
      endTime: { type: ['string', 'null'] }
    }
  },
  GumboActionEvent: {
    type: 'object',
    required: ['index', 'isPitch', 'type', 'details'],
    properties: {
      index: { type: 'integer' },
      isPitch: { type: 'boolean', enum: [false] },
      isBaseRunningPlay: {
        type: 'boolean',
        description: 'Present, and true, only on a base-running action.'
      },
      isSubstitution: {
        type: 'boolean',
        description:
          'Present, and true, on a lineup change: `offensive_substitution`, ' +
          '`defensive_substitution`, `defensive_switch`, ' +
          "`pitching_substitution` or `ts_batting_order`. As in MLB's feed, " +
          "a side's changes to its fielders from when it leaves the field " +
          'to its first pitch back in it are written as their net change at ' +
          'the start of the first play it fields. A pinch hitter is written ' +
          'at the start of the first play he bats in, and a pinch runner ' +
          'where he takes the base. A `ts_batting_order` names only players ' +
          'who have appeared in play.'
      },
      type: { type: 'string', enum: ['action'] },
      details: {
        type: 'object',
        properties: {
          description: { type: 'string' },
          event: { type: 'string' },
          eventType: gumboEventType,
          awayScore: { type: 'integer', description: 'After the action.' },
          homeScore: { type: 'integer', description: 'After the action.' },
          isScoringPlay: { type: 'boolean' },
          isOut: { type: 'boolean' },
          hasReview: { type: 'boolean' }
        }
      },
      count: gumboCount,
      player: gumboPerson,
      position: gumboPosition,
      battingOrder: {
        type: 'string',
        description:
          'On an offensive substitution and a defensive switch: the slot ' +
          'times 100 plus how many have come in at it, e.g. `601`.'
      },
      replacedPlayer: gumboPerson,
      startTime: { type: ['string', 'null'] },
      endTime: { type: ['string', 'null'] }
    }
  },
  GumboCurrentPlay: {
    type: 'object',
    description:
      'The at-bat in progress, kept on the game rather than as a play: a ' +
      '`GumboPlay` with `about.isComplete` false and no `result`, since it ' +
      'has no outcome yet. When the batter due is already on base (the ' +
      'inning ended on a runner) it carries only its place in the game and ' +
      'the `teamStation` record.',
    required: ['about'],
    properties: {
      about: {
        type: 'object',
        required: ['atBatIndex', 'isComplete'],
        properties: {
          atBatIndex: { type: 'integer' },
          inning: { type: ['integer', 'null'] },
          halfInning: {
            type: ['string', 'null'],
            enum: ['top', 'bottom', null]
          },
          isComplete: { type: 'boolean', enum: [false] }
        }
      },
      count: gumboCount,
      matchup: { type: 'object' },
      runners: {
        type: 'array',
        items: { $ref: '#/components/schemas/GumboRunner' }
      },
      playEvents: {
        type: 'array',
        items: {
          oneOf: [
            { $ref: '#/components/schemas/GumboPitchEvent' },
            { $ref: '#/components/schemas/GumboActionEvent' }
          ]
        }
      },
      teamStation: { $ref: '#/components/schemas/TeamStationRecord' }
    }
  },
  TeamStationRecord: {
    type: 'object',
    description:
      'TeamStation extension, on every play it scored and on the at-bat in ' +
      "progress: the scorer's action log the play is rebuilt from. " +
      '`setupBefore` is the lineups before it, `actions` the actions in the ' +
      "engine's own vocabulary, and `detail` the scorer's own picks and " +
      'estimates (trajectory, launch angle). Replay and undo read it; ' +
      '`npm run refold-scored-games` rebuilds the rest of the play from it.' +
      ' Versions 3–5 use persistent numeric player ids and ' +
      'an append-only `tagOrder`, and name every lineup by its team id, ' +
      "never by home or away: `setupBefore.teams` holds each team's " +
      'lineup, and a lineup change names `teamId`, its `setup.teams`, and ' +
      'the team ids it `confirmed` or left `unseen`. Version 2 records name ' +
      'sides and are still read; historical version 1 records are read ' +
      'through their saved identity maps. Invalid or unsupported records are ' +
      'refused with 400. Scoring sessions preserve historical playback times ' +
      'and the server adds radar measurement provenance when necessary.',
    required: ['version', 'setupBefore', 'actions'],
    properties: {
      version: { type: 'integer', enum: [1, 2, 3, 4, 5] },
      requiredFeatures: {
        type: 'array',
        items: { type: 'string' },
        description:
          'Additional replay capabilities. ' +
          runnerChainCompatibility +
          ' ' +
          keptBasesCompatibility
      },
      setupBefore: { type: 'object' },
      actions: { type: 'array', items: { type: 'object' } },
      actionTimes: {
        type: 'array',
        items: { type: 'string', format: 'date-time' },
        description:
          "When each action was taken, on the server's clock (`GET /time`): " +
          'one ISO time per action, in the order of `actions`. Left out of a ' +
          'play scored before actions carried times, or holding an action ' +
          'with no time; such a play has only its `about.startTime` and ' +
          '`about.endTime`. A list that does not match `actions` in length ' +
          'is ignored when the play is read back.'
      },
      playbackTimes: {
        type: 'array',
        items: { type: 'string', format: 'date-time' },
        description:
          'Session-maintained historical action times for scoreboard playback. ' +
          'Radar category corrections can change actionTimes without moving playback.'
      },
      radarMeasurements: {
        type: 'object',
        readOnly: true,
        description:
          'Server-maintained measurement timestamps, indexed by play-event index ' +
          'and pitchSpeed or exitVelocity. Retained speeds are revalidated against ' +
          'the configured matching window even after the source log expires.'
      },
      detail: { type: 'object' }
    }
  }
}

export function openApiDocument(version: string): OpenApiDocument {
  return {
    openapi: '3.1.0',
    info: {
      title: 'TeamStation',
      version,
      description:
        'Teams, games, videos and the plays underneath them. Every failure ' +
        'answers with the same shape, and every request and response is ' +
        'checked by a cleaner on both sides. Requests share account and IP rate limits. ' +
        'A 429 rateLimited response from the API traffic limiter gives the wait in ' +
        'seconds in Retry-After and details.retryAfterSec. ' +
        `A request whose x-teamstation-protocol header names a protocol below ${MINIMUM_APP_PROTOCOL}, ` +
        'from an app older than divisions, answers 503 unavailable with ' +
        'details.reason updateRequired, except the live-scoring routes such an ' +
        'app needs to finish a game: POST and GET /games/{gameId}/events, ' +
        'POST /games/{gameId}/lineups, PUT /games/{gameId}/unroster, ' +
        'POST /games/{gameId}/swap-sides, PUT and DELETE ' +
        '/games/{gameId}/tags/{targetId}, and GET /time. A request without ' +
        'the header, as an API key or a script sends, is not held to it.'
    },
    servers: [{ url: '/api/v1' }],
    components: {
      securitySchemes: {
        bearer: { type: 'http', scheme: 'bearer' }
      },
      schemas: {
        ...gumboSchemas,
        HistoricalBox: {
          type: 'object',
          required: ['away', 'home', 'from'],
          properties: {
            ...Object.fromEntries(
              ['away', 'home'].map(side => [
                side,
                {
                  type: 'object',
                  required: [
                    'name',
                    'innings',
                    'runs',
                    'hits',
                    'errors',
                    'batting',
                    'pitching'
                  ],
                  properties: {
                    name: { type: 'string' },
                    innings: {
                      type: 'array',
                      items: { type: ['integer', 'null'] }
                    },
                    runs: { type: 'integer' },
                    hits: { type: ['integer', 'null'] },
                    errors: { type: ['integer', 'null'] },
                    batting: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: [
                          'id',
                          'name',
                          'ab',
                          'r',
                          'h',
                          'rbi',
                          'bb',
                          'k',
                          'sub',
                          'current'
                        ],
                        properties: {
                          id: { type: 'integer' },
                          name: { type: 'string' },
                          sub: { type: 'boolean' },
                          current: { type: 'boolean' },
                          ...Object.fromEntries(
                            ['ab', 'r', 'h', 'rbi', 'bb', 'k'].map(key => [
                              key,
                              { type: 'integer' }
                            ])
                          )
                        }
                      }
                    },
                    pitching: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: [
                          'id',
                          'name',
                          'outs',
                          'ip',
                          'h',
                          'r',
                          'er',
                          'bb',
                          'k',
                          'pc',
                          'hbp',
                          'strikes',
                          'current'
                        ],
                        properties: {
                          id: { type: 'integer' },
                          name: { type: 'string' },
                          ip: { type: 'string' },
                          current: { type: 'boolean' },
                          pc: { type: ['integer', 'null'] },
                          lbfp: lbfpSchema,
                          hbp: { type: ['integer', 'null'] },
                          strikes: { type: ['integer', 'null'] },
                          ...Object.fromEntries(
                            ['outs', 'h', 'r', 'er', 'bb', 'k'].map(key => [
                              key,
                              { type: 'integer' }
                            ])
                          )
                        }
                      }
                    }
                  }
                }
              ])
            ),
            from: {
              oneOf: [
                { type: 'null' },
                {
                  type: 'object',
                  required: ['inning', 'half'],
                  properties: {
                    inning: { type: 'integer' },
                    half: { type: 'string', enum: ['top', 'bottom'] }
                  }
                }
              ]
            }
          }
        },
        GameRecap: {
          type: 'object',
          required: ['status', 'document', 'clips'],
          properties: {
            status: {
              type: 'string',
              enum: ['absent', 'pending', 'failed', 'ready']
            },
            document: {
              oneOf: [
                { type: 'null' },
                {
                  type: 'object',
                  required: ['headline', 'dateLine', 'paragraphs'],
                  properties: {
                    headline: { type: 'string' },
                    dateLine: { type: 'string' },
                    paragraphs: {
                      type: 'array',
                      items: {
                        type: 'array',
                        items: {
                          type: 'object',
                          required: ['text', 'kind', 'plays'],
                          properties: {
                            text: { type: 'string' },
                            kind: {
                              type: 'string',
                              enum: ['play', 'summary', 'totals']
                            },
                            plays: { type: 'array', items: { type: 'integer' } }
                          }
                        }
                      }
                    }
                  }
                }
              ]
            },
            clips: {
              type: 'object',
              additionalProperties: {
                type: 'object',
                required: ['videoId', 'start', 'end'],
                properties: {
                  videoId: { type: 'string' },
                  start: { type: 'number' },
                  end: { type: 'number' }
                }
              }
            }
          }
        },
        GameStatistics: {
          type: 'object',
          required: ['version', 'board', 'line', 'initial', 'boxes', 'source'],
          properties: {
            version: { type: 'string' },
            initial: {
              oneOf: [
                { type: 'null' },
                { $ref: '#/components/schemas/HistoricalBox' }
              ]
            },
            board: {
              type: 'object',
              required: ['version', 'steps'],
              properties: {
                version: { type: 'string' },
                steps: {
                  type: 'array',
                  items: {
                    type: 'object',
                    required: ['at', 'state'],
                    properties: {
                      at: { type: 'number' },
                      state: {
                        type: 'object',
                        description:
                          'The scoreboard state, including publisher overrides, at this wall-clock millisecond.'
                      }
                    }
                  }
                }
              }
            },
            line: {
              type: 'object',
              required: ['version', 'teams', 'steps'],
              properties: {
                version: { type: 'string' },
                teams: {
                  type: 'object',
                  required: ['away', 'home'],
                  properties: {
                    away: { type: 'string' },
                    home: { type: 'string' }
                  }
                },
                steps: {
                  type: 'array',
                  items: {
                    type: 'object',
                    required: ['at', 'line'],
                    properties: {
                      at: { type: 'number' },
                      line: {
                        type: 'object',
                        required: ['away', 'home'],
                        properties: Object.fromEntries(
                          ['away', 'home'].map(side => [
                            side,
                            {
                              type: 'object',
                              required: ['innings', 'r', 'h', 'e'],
                              properties: {
                                innings: {
                                  type: 'array',
                                  items: { type: ['integer', 'null'] }
                                },
                                r: { type: 'integer' },
                                h: { type: ['integer', 'null'] },
                                e: { type: ['integer', 'null'] }
                              }
                            }
                          ])
                        )
                      }
                    }
                  }
                }
              }
            },
            boxes: {
              type: 'array',
              items: {
                type: 'object',
                required: ['at', 'position', 'box', 'message'],
                properties: {
                  at: { type: 'number' },
                  message: { type: ['string', 'null'] },
                  box: {
                    oneOf: [
                      { type: 'null' },
                      { $ref: '#/components/schemas/HistoricalBox' }
                    ]
                  },
                  position: {
                    oneOf: [
                      { type: 'null' },
                      {
                        type: 'object',
                        required: ['atBatIndex', 'actionIndex'],
                        properties: {
                          atBatIndex: { type: 'integer' },
                          actionIndex: { type: 'integer' }
                        }
                      }
                    ]
                  }
                }
              }
            },
            source: {
              type: 'object',
              required: ['plays', 'currentPlay', 'generation'],
              properties: {
                plays: {
                  type: 'array',
                  items: { $ref: '#/components/schemas/GumboPlay' }
                },
                currentPlay: {
                  oneOf: [
                    { type: 'null' },
                    { $ref: '#/components/schemas/GumboCurrentPlay' }
                  ]
                },
                generation: { type: 'integer' }
              }
            }
          }
        },
        WirePlayRow: {
          type: 'object',
          description:
            'A stored play as `GET /games/{gameId}/events` gives it: its id, ' +
            'its game and its document.',
          required: ['id', 'gameId', 'gumbo'],
          properties: {
            id: { type: 'string' },
            gameId: { type: 'string' },
            gumbo: { $ref: '#/components/schemas/GumboPlay' }
          }
        },
        BattingRow: battingSchema,
        PitchingRow: pitchingSchema,
        StandingsRow: standingsSchema,
        DivisionStats: {
          type: 'object',
          required: ['divisionId', 'batting', 'pitching'],
          properties: {
            divisionId: { type: 'string' },
            batting: {
              type: 'array',
              items: { $ref: '#/components/schemas/BattingRow' }
            },
            pitching: {
              type: 'array',
              items: { $ref: '#/components/schemas/PitchingRow' }
            }
          }
        },
        GameRules: gameRulesSchema,
        StoredGameRules: storedGameRulesSchema,
        ServedGameRules: {
          type: 'object',
          required: ['summary', 'rules', 'source'],
          description:
            'The rules a league, division or team resolves to: its league\u2019s, with what a division sets itself over them. A team in a division or a league follows theirs. Baseball when no level names a set.',
          properties: {
            summary: { type: 'string', description: 'The rules in one line' },
            rules: { $ref: '#/components/schemas/GameRules' },
            source: {
              type: 'object',
              required: ['set'],
              description:
                'The level the set and, for softball, each setting came from; null where no level sets it.',
              properties: Object.fromEntries(
                ['set', ...SETTING_KEYS].map(key => [key, ruleSourceSchema])
              )
            }
          }
        },
        GameRulesForGame: {
          type: 'object',
          required: ['rules', 'homeRunLimit', 'pending', 'answer'],
          description:
            "The rules one game is played under: the home team's division's, with each team's own home-run limit. Where a softball game's teams play for two divisions of one league, the league's `betweenDivisions` says whose limit applies.",
          properties: {
            rules: { $ref: '#/components/schemas/GameRules' },
            homeRunLimit: {
              type: 'object',
              required: ['home', 'away'],
              description: 'Each team\u2019s limit; null is none.',
              properties: {
                home: { type: ['integer', 'null'] },
                away: { type: ['integer', 'null'] }
              }
            },
            pending: {
              type: 'array',
              description:
                'Holds `homeRuns` while the league leaves the limit to game start and nobody has answered.',
              items: { type: 'string', enum: ['homeRuns'] }
            },
            answer: {
              type: ['string', 'null'],
              enum: [...HOME_RUN_ANSWERS, null],
              description:
                'The answer given at game start; null in a game that asks nothing.'
            }
          }
        },
        OfficialResult: {
          type: 'object',
          description:
            "A final game's official result. `homeScore` and `awayScore` are the official scores; `forfeitingTeamId` is null for a double forfeit, which is a loss for both.",
          required: ['kind', 'forfeitingTeamId', 'homeScore', 'awayScore'],
          properties: {
            kind: { type: 'string', enum: ['forfeit', 'doubleForfeit'] },
            forfeitingTeamId: { type: ['string', 'null'] },
            homeScore: { type: 'integer', minimum: 0 },
            awayScore: { type: 'integer', minimum: 0 }
          }
        },
        ForfeitAnswer: {
          type: 'object',
          required: ['status', 'officialResult'],
          properties: {
            status: { type: 'string' },
            officialResult: {
              oneOf: [
                { $ref: '#/components/schemas/OfficialResult' },
                { type: 'null' }
              ]
            }
          }
        },
        GameForfeit: {
          type: 'object',
          required: ['teamIds', 'both', 'undo', 'result', 'score'],
          properties: {
            teamIds: { type: 'array', items: { type: 'string' } },
            both: { type: 'boolean' },
            undo: { type: 'boolean' },
            result: {
              oneOf: [
                { $ref: '#/components/schemas/OfficialResult' },
                { type: 'null' }
              ]
            },
            score: {
              type: ['object', 'null'],
              required: ['winner', 'loser'],
              properties: {
                winner: { type: 'integer', minimum: 0 },
                loser: { type: 'integer', minimum: 0 }
              }
            }
          }
        },
        GameRulesAnswer: {
          type: 'object',
          required: ['locked', 'rules', 'summary'],
          properties: {
            locked: {
              type: 'boolean',
              description:
                'True once the game has stored anything scored: its rules no longer follow its divisions or league.'
            },
            rules: { $ref: '#/components/schemas/GameRulesForGame' },
            summary: { type: 'string', description: 'The rules in one line' }
          }
        },
        TeamRulesAnswer: {
          type: 'object',
          required: ['rules'],
          description:
            "The rules a team plays under by itself: its division's, or its league's for a team in no division, or its own for a team in neither.",
          properties: { rules: { $ref: '#/components/schemas/GameRules' } }
        },
        ApiError: {
          type: 'object',
          required: ['code', 'message'],
          properties: {
            code: {
              type: 'string',
              enum: [
                'badRequest',
                'unauthorized',
                'forbidden',
                'notFound',
                'conflict',
                'gone',
                'tooLarge',
                'unsupportedMedia',
                'rateLimited',
                'membersOnly',
                'internal',
                'unavailable'
              ]
            },
            message: { type: 'string' },
            details: {}
          }
        },
        Health: {
          type: 'object',
          required: ['status', 'version', 'database', 'migrations'],
          properties: {
            status: { type: 'string', enum: ['ok', 'degraded'] },
            version: { type: 'string' },
            database: { type: 'string', enum: ['ok', 'unreachable'] },
            migrations: { type: 'integer' },
            uptimeSec: { type: 'integer' },
            pid: { type: 'integer' },
            dictation: {
              type: 'boolean',
              description: 'Whether dictation is configured on this server'
            },
            dictationModels: {
              type: 'array',
              items: { type: 'string' },
              description: 'The LLMs dictation has a key for on this server'
            },
            narration: {
              type: 'boolean',
              description:
                "Whether the replay's announcer can speak on this server"
            },
            tess: {
              type: 'boolean',
              description:
                'Whether Tess, the assistant, is available on this server'
            },
            apiRateLimits: {
              type: 'object',
              description:
                'Worker-local status of the shared budget preflight. During a store fault the worker continues serving with local limits.',
              properties: {
                mode: { type: 'string', enum: ['off', 'observe', 'enforce'] },
                readiness: {
                  type: 'string',
                  enum: ['off', 'checking', 'ready', 'degraded', 'failed']
                },
                fault: {
                  type: 'string',
                  enum: [
                    'unavailable',
                    'timeout',
                    'permissions',
                    'readOnly',
                    'cluster',
                    'storeError'
                  ]
                },
                degradedMs: { type: 'integer', minimum: 0 }
              }
            },
            replayPitchSec: {
              type: 'integer',
              minimum: 1,
              maximum: 600,
              description:
                'How long a replay holds each pitch, in seconds: the node setting, 5 unless a node administrator set another'
            }
          }
        },
        User: {
          type: 'object',
          required: ['id', 'gumboId', 'displayName', 'isAdmin'],
          properties: {
            id: userIdSchema,
            gumboId: nullableGumboIdSchema,
            displayName: { type: 'string' },
            email: { type: ['string', 'null'] },
            isAdmin: { type: 'boolean' },
            onboarding: {
              type: 'object',
              required: ['step', 'completedAt'],
              properties: {
                step: { type: 'string', enum: ['name', 'photo', 'complete'] },
                completedAt: { type: ['string', 'null'], format: 'date-time' }
              }
            }
          }
        },
        StreamAccess: {
          type: 'object',
          required: ['canFilm', 'canRequest', 'requested', 'teamId'],
          properties: {
            canFilm: { type: 'boolean' },
            canRequest: { type: 'boolean' },
            requested: { type: 'boolean' },
            teamId: { type: 'string' }
          }
        },
        LiveStream: {
          type: 'object',
          required: ['gameId', 'exists'],
          description:
            'A game\u2019s live stream. `url` is present only in the reply to ' +
            'a request that asked for it by name \u2014 creating, revealing ' +
            'or rotating \u2014 because it carries the key, and anybody ' +
            'holding that can publish video into this game.',
          properties: {
            gameId: { type: 'string' },
            exists: { type: 'boolean' },
            id: { type: 'string' },
            teamId: { type: 'string' },
            keyPrefix: {
              type: 'string',
              description:
                'Enough to tell two keys apart, far too little to use'
            },
            state: {
              type: 'string',
              enum: ['idle', 'publishing', 'ended', 'revoked']
            },
            opensAt: { type: 'string', format: 'date-time' },
            closesAt: {
              type: ['string', 'null'],
              format: 'date-time',
              description:
                'When somebody ended it. Null while it is still good — a key ' +
                'has no clock at either end, so it can be tried before the ' +
                'game and after it.'
            },
            createdAt: { type: 'string', format: 'date-time' },
            source: {
              type: ['string', 'null'],
              enum: ['rtmp', 'gopro', 'mevo', 'mevoStudio', null],
              description: 'What an external camera is'
            },
            publishedAt: { type: ['string', 'null'], format: 'date-time' },
            endedAt: { type: ['string', 'null'], format: 'date-time' },
            durationSec: {
              type: ['number', 'null'],
              description: 'How long `playableVideoId` runs'
            },
            playableVideoId: {
              type: ['string', 'null'],
              description:
                'Its newest finished upload when visible, otherwise its ' +
                'live video when visible'
            },
            ownerPicture: { type: ['string', 'null'] },
            videoId: { type: ['string', 'null'] },
            lastError: { type: ['string', 'null'] },
            status: {
              type: ['object', 'null'],
              description:
                'What the ingest last reported: the stream arriving, and each ' +
                'leg it is being sent to. Never carries a key.'
            },
            deviceModel: {
              type: ['string', 'null'],
              description:
                'What the device holding it is, in words. On every item of ' +
                'a game\u2019s list, and on a single device stream; null for ' +
                'a browser\u2019s or streaming software\u2019s stream'
            },
            deviceId: {
              type: ['string', 'null'],
              description:
                'The install holding it, on the owner\u2019s own streams only'
            },
            localRecording: {
              type: 'string',
              enum: ['none', 'recorded', 'uploaded'],
              description:
                'How far the phone\u2019s own recording of it has got. ' +
                '`uploaded`: the upload stands in for its live copy'
            },
            url: {
              type: 'string',
              description: 'The whole thing, key and all, for pasting'
            }
          }
        },
        Invite: {
          type: 'object',
          required: ['id', 'code', 'url', 'scopeType', 'scopeId', 'uses'],
          description:
            'A standing offer to let somebody watch a league, a division or a ' +
            'team. `url` is the address to hand out, which is the same ' +
            '`/i/<code>` path PeerTube used so that links already in ' +
            'mailboxes keep working.',
          properties: {
            id: { type: 'string' },
            code: { type: 'string' },
            url: { type: 'string' },
            scopeType: { type: 'string', enum: ['league', 'division', 'team'] },
            scopeId: { type: 'string' },
            label: { type: ['string', 'null'] },
            maxUses: { type: ['integer', 'null'] },
            uses: { type: 'integer' },
            expiresAt: { type: ['string', 'null'], format: 'date-time' },
            revokedAt: { type: ['string', 'null'], format: 'date-time' },
            createdAt: { type: 'string', format: 'date-time' },
            problem: {
              type: ['string', 'null'],
              enum: ['revoked', 'expired', 'exhausted', null],
              description: 'Why it no longer works, or null while it does'
            }
          }
        },
        InviteInfo: {
          type: 'object',
          required: ['code', 'valid', 'scope', 'signedIn', 'alreadyIn'],
          description: 'What is behind a code, for the screen its link opens.',
          properties: {
            code: { type: 'string' },
            valid: { type: 'boolean' },
            problem: {
              type: ['string', 'null'],
              enum: ['revoked', 'expired', 'exhausted', null]
            },
            scope: {
              type: 'object',
              required: ['kind', 'id', 'name'],
              properties: {
                kind: { type: 'string', enum: ['league', 'division', 'team'] },
                id: { type: 'string' },
                name: { type: 'string' }
              }
            },
            signedIn: { type: 'boolean' },
            alreadyIn: { type: 'boolean' }
          }
        },
        ScopePerson: {
          type: 'object',
          required: ['userId', 'displayName', 'emails', 'createdAt'],
          description:
            'One person with access, and every level it comes through. Never ' +
            'the strongest grant alone: somebody often holds two, and an ' +
            'administrator who removes one and sees nothing change has been ' +
            'told a half-truth.',
          properties: {
            userId: userIdSchema,
            displayName: { type: 'string' },
            emails: { type: 'array', items: { type: 'string' } },
            teams: {
              type: 'array',
              items: { $ref: '#/components/schemas/ScopeGrant' }
            },
            divisions: {
              type: 'array',
              items: { $ref: '#/components/schemas/ScopeGrant' }
            },
            leagues: {
              type: 'array',
              items: { $ref: '#/components/schemas/ScopeGrant' }
            },
            grants: {
              type: 'array',
              description:
                'Every role they hold in this tree, one entry per level. A ' +
                'role set above the level being managed appears under that ' +
                'level, with its name.',
              items: { $ref: '#/components/schemas/RoleGrant' }
            },
            adminOf: {
              type: 'array',
              description:
                '`grants` narrowed to `admin`, for apps from before the ' +
                'role flags.',
              items: {
                type: 'object',
                properties: {
                  kind: {
                    type: 'string',
                    enum: ['league', 'division', 'team']
                  },
                  id: { type: 'string' },
                  name: { type: 'string' }
                }
              }
            },
            createdAt: { type: 'string', format: 'date-time' },
            lastSignInAt: {
              type: ['string', 'null'],
              format: 'date-time',
              description: 'Null for an account nobody has ever used'
            },
            lastSeenAt: {
              type: ['string', 'null'],
              format: 'date-time',
              description:
                'The last request on any of their sessions, which is later ' +
                'than the sign-in for anybody who stays signed in'
            }
          }
        },
        LineupPerson: {
          type: 'object',
          required: ['gumboId', 'name', 'jersey'],
          description:
            'A player in a lineup: his scoring id, or null for a placeholder ' +
            'named at the field, the short name the scoring screen shows ' +
            '(never a full name), and his jersey. The name of a player with ' +
            'an id is read from his account when the lineup is read, so it ' +
            'follows a rename; a placeholder keeps the name typed for him.',
          properties: {
            gumboId: { type: ['integer', 'null'] },
            name: { type: 'string' },
            jersey: { type: 'string' },
            empty: {
              type: 'boolean',
              description:
                'True for an empty spot in a batting order, which takes an ' +
                'automatic out; it names nobody'
            }
          }
        },
        Lineup: {
          type: 'object',
          required: ['batters', 'defense'],
          properties: {
            batters: {
              type: 'array',
              description: 'The batting order; the first leads off.',
              items: { $ref: '#/components/schemas/LineupPerson' }
            },
            defense: {
              type: 'object',
              description:
                'Each position, P, C, 1B, 2B, SS, 3B, LF, CF and RF, and who ' +
                'plays it, or null. A game whose rules field ten also has SF, ' +
                'the short fielder.',
              additionalProperties: {
                oneOf: [
                  { $ref: '#/components/schemas/LineupPerson' },
                  { type: 'null' }
                ]
              }
            }
          }
        },
        LineupChange: {
          type: 'object',
          required: [
            'atBatIndex',
            'inning',
            'half',
            'side',
            'eventType',
            'player',
            'position',
            'battingOrder',
            'replaced',
            'description'
          ],
          description:
            'One stored Gumbo substitution event, announced in the play at ' +
            '`atBatIndex` where MLB announces it: a pinch hitter in the play ' +
            'he bats in, a pinch runner where he takes the base, and a ' +
            "side's fielding changes at the start of the first play it fields.",
          properties: {
            atBatIndex: { type: 'integer' },
            inning: { type: 'integer' },
            half: { type: 'string', enum: ['top', 'bottom'] },
            side: {
              type: 'string',
              enum: ['away', 'home'],
              description: 'The side the player belongs to'
            },
            eventType: {
              type: 'string',
              enum: [
                'offensive_substitution',
                'defensive_substitution',
                'defensive_switch',
                'pitching_substitution',
                'ts_batting_order'
              ]
            },
            player: { $ref: '#/components/schemas/LineupPerson' },
            position: {
              type: ['string', 'null'],
              description: 'The Gumbo abbreviation: PH, PR, SS, P, …'
            },
            battingOrder: {
              type: ['string', 'null'],
              description: 'The place in the order as MLB writes it, `601`'
            },
            replaced: {
              oneOf: [
                { $ref: '#/components/schemas/LineupPerson' },
                { type: 'null' }
              ]
            },
            description: { type: 'string' }
          }
        },
        SideLineups: {
          type: 'object',
          required: ['teamId', 'teamName', 'start', 'changes', 'current'],
          properties: {
            teamId: { type: 'string' },
            teamName: { type: 'string' },
            start: {
              description:
                'The lineup the side began with; null until the game has ' +
                'begun, and for a game TeamStation did not score.',
              oneOf: [{ $ref: '#/components/schemas/Lineup' }, { type: 'null' }]
            },
            changes: {
              type: 'array',
              items: { $ref: '#/components/schemas/LineupChange' }
            },
            current: {
              description:
                'The lineup as it stands, including a change not announced ' +
                'yet, such as a pinch hitter waiting to bat. Null for a game ' +
                'TeamStation did not score, or whose record no longer replays.',
              oneOf: [{ $ref: '#/components/schemas/Lineup' }, { type: 'null' }]
            }
          }
        },
        GameLineups: {
          type: 'object',
          required: ['away', 'home', 'digest'],
          properties: {
            away: { $ref: '#/components/schemas/SideLineups' },
            home: { $ref: '#/components/schemas/SideLineups' },
            digest: {
              type: 'string',
              description:
                "The digest the game keeps of both sides' lineups, which " +
                'changes exactly when what they show does. The game socket ' +
                'sends the same with each `lineups` change, so a screen ' +
                'tells its own save from somebody else’s.'
            },
            generation: {
              type: 'integer',
              description:
                'The game’s play generation, one more after each reset: a ' +
                'save naming another is refused with 409.'
            }
          }
        },
        DjSide: {
          type: 'object',
          required: [
            'teamId',
            'teamName',
            'source',
            'canEditWalkUp',
            'batters'
          ],
          properties: {
            teamId: { type: 'string' },
            teamName: { type: 'string' },
            source: {
              description:
                "Where the order came from: the game's own lineup as it " +
                "stands, the team's default before the game has one, or its " +
                'players by jersey number when it has neither.',
              enum: ['lineup', 'default', 'roster']
            },
            canEditWalkUp: {
              type: 'boolean',
              description: "Whether the caller keeps this team's walk-up songs."
            },
            batters: {
              type: 'array',
              items: {
                type: 'object',
                required: ['userId', 'name', 'walkUpSong'],
                properties: {
                  userId: {
                    description: 'Null for a placeholder named at the field.',
                    oneOf: [userIdSchema, { type: 'null' }]
                  },
                  name: { type: 'string' },
                  walkUpSong: {
                    oneOf: [
                      { $ref: '#/components/schemas/WalkUpSong' },
                      { type: 'null' }
                    ]
                  }
                }
              }
            }
          }
        },
        DefaultLineup: {
          type: 'object',
          required: ['lineup', 'fromGameId', 'setAt'],
          description:
            "A team's default lineup, or all three null for a team with none.",
          properties: {
            lineup: {
              oneOf: [{ $ref: '#/components/schemas/Lineup' }, { type: 'null' }]
            },
            fromGameId: { type: ['string', 'null'] },
            setAt: { type: ['string', 'null'], format: 'date-time' }
          }
        },
        Role: {
          type: 'string',
          enum: [
            'admin',
            'coach',
            'assistant',
            'scorekeeper',
            'songkeeper',
            'videographer'
          ],
          description:
            'What somebody may do on a league, division or team and everything ' +
            'inside it. `admin` holds every flag without having one set. ' +
            '`assistant` may do everything `coach` may, and `scorekeeper` ' +
            'everything `songkeeper` may.'
        },
        WalkUpSong: {
          type: 'object',
          required: [
            'provider',
            'providerId',
            'title',
            'artist',
            'durationMs',
            'startMs',
            'endMs'
          ],
          description:
            "A player's walk-up song on one team, and the clip of it that " +
            `plays: \`startMs\` to \`endMs\`, within \`durationMs\`, ` +
            `${CLIP_MIN_MS / 1000} to ${CLIP_MAX_MS / 1000} seconds long. ` +
            'Text is trimmed; an empty optional field is null.',
          properties: {
            provider: { type: 'string', enum: [...WALK_UP_PROVIDERS] },
            providerId: {
              type: 'string',
              description:
                'The Apple Music catalog id, or for a file on a phone `lf:` ' +
                'and the first 16 hex characters of a sha256 of its ' +
                'normalised title, artist and whole-second duration.'
            },
            isrc: {
              type: ['string', 'null'],
              description: 'Read without hyphens, in capitals.'
            },
            title: { type: 'string', maxLength: 300 },
            artist: { type: 'string', maxLength: 300 },
            album: { type: ['string', 'null'], maxLength: 300 },
            artworkUrl: {
              type: ['string', 'null'],
              description: 'An http or https address.'
            },
            durationMs: { type: 'integer', minimum: 1 },
            startMs: { type: 'integer', minimum: 0 },
            endMs: { type: 'integer' }
          }
        },
        PlayerTeam: {
          type: 'object',
          required: [
            'teamId',
            'teamName',
            'divisionId',
            'divisionName',
            'divisionYear',
            'jersey',
            'positions',
            'current',
            'logoUrl'
          ],
          description:
            'A team a player has played for, once for each division it is in, ' +
            'belongs to or played in. `jersey` and `positions` are their ' +
            'membership’s, null and empty on a team they only have stats ' +
            'for. `current` is whether they are a player on it now, under any ' +
            'of their rows: false on a team they have left.',
          properties: {
            teamId: { type: 'string' },
            teamName: { type: 'string' },
            divisionId: { type: ['string', 'null'] },
            divisionName: { type: ['string', 'null'] },
            divisionYear: { type: ['integer', 'null'] },
            jersey: { type: ['string', 'null'] },
            positions: { type: 'array', items: { type: 'string' } },
            current: { type: 'boolean' },
            logoUrl: {
              type: ['string', 'null'],
              description: "The team's logo, a signed URL; null without one."
            }
          }
        },
        RosterEntry: {
          type: 'object',
          required: [
            'userId',
            'gumboId',
            'shortName',
            'avatarUrl',
            'jersey',
            'positions',
            'isPlayer',
            'self',
            'role',
            'bats',
            'throws',
            'section',
            'staffRoles',
            'inheritedFrom',
            'walkUpSong',
            'affiliations'
          ],
          description:
            'One person on a team\u2019s roster. Somebody listed without a ' +
            'membership of the team (staff given their role on its division ' +
            'or league, a member of its division or league, a guardian of one ' +
            'of its players, or a follower) has `role` `member`, `isPlayer` ' +
            'false, no jersey, no positions and no walk-up song.',
          properties: {
            userId: userIdSchema,
            gumboId: {
              type: ['integer', 'null'],
              minimum: 1,
              maximum: 9007199254740991
            },
            shortName: {
              type: 'string',
              description: PUBLIC_NAME
            },
            compactName: {
              type: 'string',
              description:
                'The public name, present only when `shortName` is full ' +
                'because of the caller: what a compact surface draws.'
            },
            compactFormat: {
              type: 'string',
              enum: ['initialLast', 'initials', 'full'],
              description:
                'The format of `compactName`, when it is not the built-in ' +
                'first name and last initial.'
            },
            pool: {
              type: 'boolean',
              description:
                'A guest who already existed, added for this game only.'
            },
            ownIdentity: {
              type: 'boolean',
              description:
                'Held from this reader by an add their side may still reject: ' +
                'their name, hands and family are not the team\u2019s yet.'
            },
            nameDetails: {
              type: 'object',
              required: ['firstName', 'lastName', 'displayName'],
              description:
                'A player\u2019s whole name, only on a read with ' +
                '`includeFullNames=true` by a roster manager.',
              properties: {
                firstName: { type: ['string', 'null'] },
                lastName: { type: ['string', 'null'] },
                displayName: { type: 'string' }
              }
            },
            avatarUrl: { type: ['string', 'null'] },
            jersey: { type: ['string', 'null'] },
            positions: { type: 'array', items: { type: 'string' } },
            isPlayer: { type: 'boolean' },
            self: {
              type: 'boolean',
              description:
                'The signed-in person, including another id merged into ' +
                'theirs. False for everybody else.'
            },
            role: {
              type: 'string',
              description: 'Their membership: `owner`, `manager` or `member`.'
            },
            bats: {
              type: ['string', 'null'],
              enum: ['left', 'right', 'switch', null]
            },
            throws: { type: ['string', 'null'], enum: ['left', 'right', null] },
            section: {
              type: 'string',
              enum: [
                'admin',
                'staff',
                'player',
                'family',
                'spectator',
                'follower'
              ],
              description:
                'The first that fits: `admin` (owner, manager, or the ' +
                'admin role on the team, its division or its league), ' +
                '`staff` (any role flag there), `player`, `family` (a ' +
                'guardian of one of its players), `spectator` (a member of ' +
                'the team, its division or its league), `follower` (follows ' +
                'the team, or a team merged into it).'
            },
            isHeadCoach: {
              type: 'boolean',
              description:
                'This person is the designated Manager/Head Coach on this team.'
            },
            staffRoles: {
              type: 'array',
              items: { $ref: '#/components/schemas/RoleFlag' },
              description:
                'The flags given on the team, its division or its league, in ' +
                'flag order. Implied roles are not listed.'
            },
            inheritedFrom: {
              description:
                'For the role that placed them (`admin`, the first of ' +
                '`staffRoles`, or for a spectator `member`), the highest ' +
                'level giving it when that is above the team: a team coach ' +
                'who also coaches the league is `{ level: league, role: ' +
                'coach }`, and a member of the team\u2019s division `{ level: ' +
                'division, role: member }`. Null when the team gives it, and ' +
                'for players, family and followers.',
              oneOf: [
                {
                  type: 'object',
                  required: ['level', 'role'],
                  properties: {
                    level: { type: 'string', enum: ['division', 'league'] },
                    role: {
                      oneOf: [
                        { $ref: '#/components/schemas/Role' },
                        { type: 'string', enum: ['member'] }
                      ]
                    }
                  }
                },
                { type: 'null' }
              ]
            },
            walkUpSong: {
              oneOf: [
                { $ref: '#/components/schemas/WalkUpSong' },
                { type: 'null' }
              ]
            },
            teamNames: {
              type: 'array',
              items: { type: 'string' },
              description:
                'On a division\u2019s or league\u2019s people list, the teams ' +
                'a player plays on there. Absent from a team\u2019s roster.'
            },
            guardianOf: {
              type: 'array',
              items: { type: 'string' },
              description:
                'For a family member, the names this list gives the players on ' +
                'it they are a parent or guardian of. Absent for everybody ' +
                'else.'
            },
            affiliations: {
              type: 'string',
              description:
                'The line under the name: `Guardian of <players>`, ' +
                '`Guardians: <names>` and their teams, joined by ` \u00b7 `, ' +
                'naming only the teams and people the caller may see, in full ' +
                'for whoever the caller may read in full (`mayViewFullNames`). ' +
                'On a team\u2019s roster it names no team, and only guardians ' +
                'of, or guarded players on, that team. Empty when nothing is ' +
                'visible.'
            }
          }
        },
        PersonProfile: {
          type: 'object',
          required: ['context', 'person', 'guardianOf', 'sections', 'viewer'],
          description:
            'One person as a team, division or league sees them, for the ' +
            'profile opened from its people list.',
          properties: {
            context: {
              type: 'object',
              required: ['kind', 'id', 'name'],
              properties: {
                kind: { type: 'string', enum: ['league', 'division', 'team'] },
                id: { type: 'string' },
                name: { type: 'string' }
              }
            },
            person: {
              type: 'object',
              required: [
                'userId',
                'shortName',
                'fullName',
                'avatarUrl',
                'canHoldRoles'
              ],
              properties: {
                userId: userIdSchema,
                shortName: { type: 'string', description: PUBLIC_NAME },
                fullName: {
                  type: ['string', 'null'],
                  description:
                    'For a viewer who manages the level\u2019s people, or ' +
                    'may read the whole name anyway; null for anybody else.'
                },
                avatarUrl: { type: ['string', 'null'] },
                canHoldRoles: {
                  type: 'boolean',
                  description:
                    'An account that signs in, not suspended or closed: ' +
                    'only such a person is given a role.'
                }
              }
            },
            guardianOf: {
              type: 'array',
              description:
                'The players they guard who play now on a team the level ' +
                'reaches (the team; any team of the division; any team of ' +
                'the league), each with the first such team by name.',
              items: {
                type: 'object',
                required: ['userId', 'shortName', 'avatarUrl', 'teamId'],
                properties: {
                  userId: userIdSchema,
                  shortName: { type: 'string', description: PUBLIC_NAME },
                  avatarUrl: { type: ['string', 'null'] },
                  teamId: { type: 'string' }
                }
              }
            },
            sections: {
              type: 'array',
              description:
                'A team\u2019s profile: the team, all its divisions as one, ' +
                'its league. A division\u2019s: the division and its league. A ' +
                'league\u2019s: the league. A level with no group is left ' +
                'out. `roles` and `member` are what was given at that level ' +
                'itself; `editable` is true only for the level the profile ' +
                'is opened from, for a viewer who manages its people.',
              items: {
                type: 'object',
                required: [
                  'level',
                  'groups',
                  'roles',
                  'member',
                  'follower',
                  'editable',
                  'player'
                ],
                properties: {
                  level: {
                    type: 'string',
                    enum: ['league', 'division', 'team']
                  },
                  groups: {
                    type: 'array',
                    items: {
                      type: 'object',
                      required: ['id', 'name'],
                      properties: {
                        id: { type: 'string' },
                        name: { type: 'string' }
                      }
                    }
                  },
                  roles: {
                    type: 'array',
                    items: { $ref: '#/components/schemas/Role' }
                  },
                  headCoach: {
                    type: 'object',
                    description:
                      'The team’s current Manager/Head Coach, included when the viewer manages its people or the profile belongs to that coach.',
                    required: ['userId', 'name'],
                    properties: {
                      userId: userIdSchema,
                      name: { type: 'string' }
                    }
                  },
                  member: { type: 'boolean' },
                  follower: { type: 'boolean' },
                  editable: { type: 'boolean' },
                  player: {
                    type: 'boolean',
                    description:
                      'A team section whose membership is a player. False ' +
                      'on a division or league section, and on a team ' +
                      'membership that is not a player.'
                  }
                }
              }
            },
            viewer: {
              type: 'object',
              required: ['manages', 'admin', 'self'],
              properties: {
                manages: {
                  type: 'boolean',
                  description:
                    'An administrator, coach or assistant of the level.'
                },
                admin: {
                  type: 'boolean',
                  description: 'An administrator of it, who changes Admin.'
                },
                self: {
                  type: 'boolean',
                  description:
                    'The signed-in person, including another id merged ' +
                    'into theirs.'
                }
              }
            },
            umpireAvailability: {
              ...umpireAvailabilitySchema,
              description:
                'On a league profile only: the person\u2019s saved umpire ' +
                'availability filter for the league, null when none is ' +
                'saved. Present for the person themselves and for the ' +
                'league\u2019s administrators while the person holds its ' +
                'umpire role; absent for everyone else.'
            }
          }
        },
        HeldAt: {
          type: 'object',
          required: ['userId', 'roles', 'member'],
          description: 'What somebody holds at one level itself, now.',
          properties: {
            userId: userIdSchema,
            roles: {
              type: 'array',
              items: { $ref: '#/components/schemas/Role' }
            },
            member: { type: 'boolean' }
          }
        },
        RoleFlag: {
          type: 'string',
          enum: [
            'coach',
            'assistant',
            'scorekeeper',
            'songkeeper',
            'videographer'
          ]
        },
        RoleGrant: {
          type: 'object',
          required: ['kind', 'id', 'name', 'roles'],
          properties: {
            kind: { type: 'string', enum: ['league', 'division', 'team'] },
            id: { type: 'string' },
            name: { type: 'string' },
            roles: {
              type: 'array',
              items: { $ref: '#/components/schemas/Role' }
            }
          }
        },
        ScopeGrant: {
          type: 'object',
          required: ['id', 'name', 'role'],
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            role: { type: 'string' },
            isPlayer: {
              type: 'boolean',
              description:
                'For team memberships, whether this person is on the player roster. Independent of email or login status.'
            }
          }
        },
        PendingPerson: {
          type: 'object',
          required: ['inviteId', 'email', 'code', 'invitedAt'],
          description:
            'Somebody invited by address who has not opened the link yet.',
          properties: {
            inviteId: { type: 'string' },
            email: { type: 'string' },
            code: { type: 'string' },
            invitedAt: { type: 'string', format: 'date-time' },
            requestId: {
              type: 'string',
              description:
                'The shared request referenced by the email link and inbox'
            }
          }
        },
        ManagePage: {
          type: 'object',
          required: ['scope', 'tree', 'people', 'pending', 'invites'],
          properties: {
            scope: {
              type: 'object',
              properties: {
                kind: { type: 'string', enum: ['league', 'division', 'team'] },
                id: { type: 'string' },
                name: { type: 'string' },
                safesportLao: {
                  type: 'boolean',
                  description:
                    'A league only: whether it is a SafeSport Local ' +
                    'Affiliated Organization, bound by the MAAPP'
                }
              }
            },
            tree: {
              type: 'object',
              description:
                'The levels around this one, named, so a tick can say which',
              properties: {
                leagues: { type: 'array', items: namedThing },
                divisions: { type: 'array', items: namedThing },
                teams: { type: 'array', items: namedThing }
              }
            },
            people: {
              type: 'array',
              items: { $ref: '#/components/schemas/ScopePerson' }
            },
            pending: {
              type: 'array',
              items: { $ref: '#/components/schemas/PendingPerson' }
            },
            invites: {
              type: 'array',
              items: { $ref: '#/components/schemas/Invite' }
            }
          }
        },
        Session: {
          type: 'object',
          required: ['token', 'expiresAt', 'user'],
          properties: {
            next: {
              type: 'string',
              description:
                'Optional local return path from the original sign-in request, including its query string. Returned when claiming an email link or its approved request.'
            },
            token: {
              type: 'string',
              description: 'Shown once. Only its hash is stored.'
            },
            expiresAt: { type: 'string', format: 'date-time' },
            user: { $ref: '#/components/schemas/User' }
          }
        }
      }
    },
    paths: {
      ...creationPaths(errorResponse),
      ...assessmentPaths(errorResponse),
      ...draftPaths(errorResponse),
      ...seasonPaths(errorResponse),
      ...gameApprovalPaths(errorResponse),
      ...umpirePaths(errorResponse),
      ...tessPaths(errorResponse),
      ...venuePaths(errorResponse),
      ...schedulingSetupPaths(errorResponse),
      ...schedulePreviewPaths(errorResponse),
      ...practicePreviewPaths(errorResponse),
      ...eventInfoPaths(errorResponse),
      ...gamePlanPaths(errorResponse),
      ...accountPaths,
      ...apiKeyPaths,
      ...mergePaths,
      ...memberMergePaths,
      ...pushPaths,
      ...graphqlPaths,
      '/me/builds': {
        get: {
          summary: 'Read the optional build distribution link',
          description:
            'Human sessions only. The distribution service independently decides access. An absent URL means no link should be shown.',
          security: [{ bearer: [] }],
          responses: {
            200: { description: 'Optional HTTPS URL' },
            401: { description: 'Active human session required' }
          }
        }
      },
      '/device-event-control/key': {
        get: {
          summary: "Read the caller's device event-control key",
          description:
            "Human sessions only; a machine API token gets 401. The key lets devices signed in to the same account on this server authenticate the local event-control protocol, in which a Director sets the publishing event of nearby devices. It is derived from the caller's own user ID and this server's origin, is never accepted as a bearer token, and changes when the server rotates its secret (the key ID changes with it). Not cached (`Cache-Control: no-store`).",
          security: [{ bearer: [] }],
          responses: {
            200: {
              description: 'The account scope and its key',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: [
                      'version',
                      'issuer',
                      'userId',
                      'accountTag',
                      'keyId',
                      'key'
                    ],
                    properties: {
                      version: { type: 'integer', enum: [2] },
                      issuer: {
                        type: 'string',
                        description: "The server's canonical public origin"
                      },
                      userId: userIdSchema,
                      accountTag: {
                        type: 'string',
                        description:
                          'Opaque, equal for every device of the account: 32 hex characters'
                      },
                      keyId: {
                        type: 'string',
                        description:
                          'Names the server secret the key came from: 16 hex characters'
                      },
                      key: {
                        type: 'string',
                        description: 'HMAC-SHA256 key: 64 hex characters'
                      }
                    }
                  }
                }
              }
            },
            401: { description: 'Active human session required' },
            503: {
              description:
                'Not set up on this server: `{ code: "unavailable", error: "deviceEventControlUnavailable" }`'
            }
          }
        }
      },
      '/oauth/approvals/{handle}': {
        get: {
          summary: 'Read an OAuth request to approve in the mobile app',
          description:
            'Requires an active human session. Available when OAuth is configured. The opaque handle expires after five minutes.',
          security: [{ bearer: [] }],
          parameters: [
            {
              name: 'handle',
              in: 'path',
              required: true,
              schema: { type: 'string' }
            }
          ],
          responses: {
            200: {
              description:
                'Registered client name, requested scopes, decision and browser resume URL'
            },
            400: { description: 'Expired or unavailable approval' },
            401: { description: 'An active human session is required' }
          }
        },
        post: {
          summary: 'Approve or deny an OAuth request from the mobile app',
          description:
            'Requires a human Bearer session and no browser Origin header. The decision is single-use; only the initiating browser can complete authorization.',
          security: [{ bearer: [] }],
          parameters: [
            {
              name: 'handle',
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
                  type: 'object',
                  required: ['approve'],
                  additionalProperties: false,
                  properties: { approve: { type: 'boolean' } }
                }
              }
            }
          },
          responses: {
            200: { description: 'Decision saved; resume the original browser' },
            400: {
              description: 'Invalid, expired or already decided approval'
            },
            401: { description: 'An active human session is required' },
            403: { description: 'Native Bearer authorization is required' }
          }
        }
      },
      '/me/onboarding': {
        get: {
          summary: 'Resume your account name and photo onboarding',
          security: [{ bearer: [] }],
          responses: {
            200: { description: 'Display name and saved onboarding state' },
            401: errorResponse
          }
        }
      },
      '/me/onboarding/name': {
        put: {
          summary: 'Save your required name before the photo step',
          security: [{ bearer: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['displayName'],
                  properties: {
                    displayName: {
                      type: 'string',
                      minLength: 1,
                      maxLength: 120
                    }
                  }
                }
              }
            }
          },
          responses: {
            200: { description: 'Name saved; photo is the next step' },
            400: errorResponse,
            401: errorResponse,
            409: errorResponse
          }
        }
      },
      '/me/onboarding/photo': {
        put: {
          summary: 'Save your picture or initials and complete onboarding',
          security: [{ bearer: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    catalogId: { type: 'string' },
                    image: {
                      type: 'object',
                      required: ['contentType', 'base64'],
                      properties: {
                        contentType: {
                          type: 'string',
                          enum: ['image/jpeg', 'image/png', 'image/webp']
                        },
                        base64: { type: 'string', contentEncoding: 'base64' }
                      }
                    },
                    initials: { type: 'boolean', const: true }
                  },
                  oneOf: [
                    { required: ['catalogId'] },
                    { required: ['image'] },
                    { required: ['initials'] }
                  ]
                }
              }
            }
          },
          responses: {
            200: { description: 'Onboarding complete' },
            400: errorResponse,
            401: errorResponse,
            409: errorResponse
          }
        }
      },
      '/pictures': {
        get: {
          summary: 'Reusable sports pictures and creation icon renditions',
          responses: {
            200: {
              description:
                'Versioned entries with stable ids and short-lived rendition URLs'
            },
            503: errorResponse
          }
        }
      },
      '/users/{userId}/account': {
        get: {
          summary:
            'A node administrator reads another account as its owner would, without its password',
          description:
            'For User Management’s Account page. A node administrator only. An administrator’s API key needs `people:read`; a machine token and Tess get 403. `hasPassword` is false and no password parameters or salt are sent. A merged, deleted or switched-off account is 404.',
          security: [{ bearer: [] }],
          parameters: [targetUser],
          responses: {
            200: accountResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/users/{userId}/account/name': {
        put: {
          summary: 'A node administrator saves another account’s name',
          description:
            'As `PUT /me/account/name` does for the person, with the same body; audited under the administrator. An administrator’s API key needs `people:write`; a machine token and Tess get 403.',
          security: [{ bearer: [] }],
          parameters: [targetUser],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['displayName'],
                  properties: {
                    displayName: {
                      type: 'string',
                      minLength: 1,
                      maxLength: 120
                    }
                  }
                }
              }
            }
          },
          responses: {
            200: accountResponse,
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/users/{userId}/account/photo': {
        put: {
          summary: 'A node administrator stores another account’s picture',
          description:
            'As `PUT /me/account/photo` does for the person, with the same body. An administrator’s API key needs `people:write`; a machine token and Tess get 403.',
          security: [{ bearer: [] }],
          parameters: [targetUser],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['image'],
                  properties: { image: { type: 'object' } }
                }
              }
            }
          },
          responses: {
            200: accountResponse,
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        },
        delete: {
          summary: 'A node administrator sets another account back to initials',
          description:
            'An administrator’s API key needs `people:write`; a machine token and Tess get 403.',
          security: [{ bearer: [] }],
          parameters: [targetUser],
          responses: {
            200: accountResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/users/{userId}/account/catalog-picture': {
        put: {
          summary:
            'A node administrator chooses a shared picture for another account',
          description:
            'An administrator’s API key needs `people:write`; a machine token and Tess get 403.',
          security: [{ bearer: [] }],
          parameters: [targetUser],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['catalogId'],
                  properties: { catalogId: { type: 'string' } }
                }
              }
            }
          },
          responses: {
            200: { description: 'Picture reference saved' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/me/account/catalog-picture': {
        put: {
          summary: 'Select a shared picture for your own account',
          security: [{ bearer: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['catalogId'],
                  properties: { catalogId: { type: 'string' } }
                }
              }
            }
          },
          responses: {
            200: { description: 'Picture reference saved' },
            400: errorResponse,
            401: errorResponse
          }
        }
      },
      '/locations': {
        get: {
          summary: 'Search public city and region reference data',
          description:
            'Omitting kind keeps the city-reference response. Authenticated venue/address searches return up to five {id,name,address} suggestions, provider and attribution. With Google Places configured it alone answers; while Google is unavailable the answer has no places and an empty attribution, and no other provider is asked. OpenStreetMap/Photon answers only a server without Google. Valid empty Google results stay empty. Venue mode suggests named points of interest rather than streets or house numbers. Free text remains valid if lookup fails.',
          parameters: [
            {
              name: 'session',
              in: 'query',
              schema: { type: 'string', maxLength: 64 },
              description:
                'Optional city search session. Omit for the legacy GeoNames response; signed-in sessions use Google when configured.'
            },
            {
              name: 'query',
              in: 'query',
              required: true,
              schema: { type: 'string', maxLength: 120 },
              description:
                'City, region and/or country, or place/address when kind is supplied; blank returns no suggestions'
            },
            {
              name: 'kind',
              in: 'query',
              schema: { type: 'string', enum: ['venue', 'address'] },
              description:
                'Optional; omitted defaults to local city-reference search.'
            }
          ],
          responses: {
            200: {
              description:
                'Legacy places plus suggestions {id,primary,secondary}, provider and attribution. Google sessions return city-only suggestions.'
            },
            400: errorResponse,
            401: errorResponse,
            429: errorResponse,
            503: errorResponse
          }
        }
      },
      '/locations/{id}': {
        get: {
          summary: 'Resolve a city reference',
          description:
            'Google IDs require a signed-in caller. GeoNames references are public. The locality retains its time zone without coordinates.',
          parameters: [
            {
              name: 'id',
              in: 'path',
              required: true,
              schema: { type: 'string' },
              description: 'google:<placeId> or geonames:<catalogueId>'
            },
            {
              name: 'session',
              in: 'query',
              schema: { type: 'string', maxLength: 64 },
              description: 'Optional autocomplete session token'
            }
          ],
          responses: {
            200: {
              description: 'A place: {city,region,country,placeId,timezone}'
            },
            400: errorResponse,
            401: errorResponse,
            404: errorResponse,
            422: errorResponse,
            429: errorResponse,
            503: errorResponse
          }
        }
      },
      '/location-suggestions': {
        post: {
          summary: 'Suggest a city from a transient location estimate',
          description:
            'Only the public locality is returned. Device coordinates are not retained or attached to audit records.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['latitude', 'longitude'],
                  properties: {
                    latitude: { type: 'number', minimum: -90, maximum: 90 },
                    longitude: { type: 'number', minimum: -180, maximum: 180 }
                  }
                }
              }
            }
          },
          responses: {
            200: {
              description: 'Suggested locality, or null, with attribution'
            },
            400: errorResponse
          }
        }
      },
      '/health': {
        get: {
          summary:
            'Whether this worker can serve, and whether it can see the database',
          responses: {
            200: {
              description: 'Healthy',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Health' }
                }
              }
            },
            503: {
              description: 'The database is unreachable',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Health' }
                }
              }
            }
          }
        }
      },
      '/time': {
        get: {
          summary: "The server's clock",
          description:
            'Needs no sign-in, and answers with `Cache-Control: no-store`. ' +
            "A device measures how far its clock is from the server's with " +
            'it — from the reading that comes back quickest, taking `now` as ' +
            'read halfway through — and stamps each scoring action with its ' +
            "own clock plus that offset, so every device's moments are on one " +
            'clock.',
          responses: {
            200: {
              description: "The server's clock",
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['now'],
                    properties: {
                      now: {
                        type: 'integer',
                        description: 'Milliseconds since the epoch.'
                      }
                    }
                  }
                }
              }
            }
          }
        }
      },
      '/auth/password/parameters': {
        post: {
          summary: 'Get client Argon2id parameters for password sign-in',
          description:
            'Apply these saved parameters to UTF-8 password bytes on the client. Unknown or unavailable credentials return a decoy; no final hash or server salt is exposed.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['email'],
                  properties: { email: { type: 'string', maxLength: 254 } }
                }
              }
            }
          },
          responses: {
            200: {
              description: 'Client parameters',
              content: { 'application/json': { schema: argonParameters } }
            },
            429: errorResponse
          }
        }
      },
      '/auth/password': {
        post: {
          summary: 'Sign in with an e-mail address and a password',
          description:
            'An address of an account that has been merged into another ' +
            'signs in to the account it was merged into (following every ' +
            'merge after it), with that account\u2019s password; the merged ' +
            'account\u2019s own password no longer signs anybody in.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['email', 'clientHash'],
                  properties: {
                    email: { type: 'string' },
                    clientHash: clientHashSchema,
                    legacyClientHashes: {
                      ...legacyClientHashesSchema,
                      description:
                        'The hashes of the password\u2019s forms a record ' +
                        'saved before passwords were normalized can hold'
                    },
                    normalized: {
                      type: 'boolean',
                      default: false,
                      description:
                        'clientHash is of the password\u2019s NFC form. The ' +
                        'server cannot check it: a client that hashes as typed ' +
                        'must not send it, or an older record can be marked ' +
                        'canonical against the hash its owner\u2019s other ' +
                        'devices send'
                    },
                    deviceModel: deviceModelSchema
                  }
                }
              }
            }
          },
          responses: {
            200: {
              description: 'Signed in',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Session' }
                }
              }
            },
            401: errorResponse
          }
        }
      },
      '/auth/email-code': {
        post: {
          summary: 'Ask for a sign-in code by e-mail',
          description:
            'Always answers 202, whether or not the address has an account, ' +
            'so this cannot be used to find out who is registered. The code ' +
            'goes to the address given, also when its account has been ' +
            'merged into another.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['email'],
                  properties: {
                    email: { type: 'string' },
                    origin: {
                      type: 'string',
                      enum: ['web', 'ios', 'android'],
                      default: 'web'
                    },
                    next: {
                      type: 'string',
                      description: 'Where to go once signed in'
                    },
                    appOrigin: {
                      type: 'string',
                      description:
                        'The link host of the app asking (an origin such as ' +
                        '`https://app1.example.test`), so the link in the ' +
                        'e-mail opens that app and names this server in ' +
                        '`server`. Must be one of the apps this server is ' +
                        'configured to sign in; any other value is refused ' +
                        'with 400. Absent on the web, where the link stays ' +
                        'on this server.'
                    }
                  }
                }
              }
            }
          },
          responses: {
            202: {
              description: 'A code was sent if there was somebody to send it to'
            },
            400: errorResponse
          }
        }
      },
      '/auth/email-code/verify': {
        post: {
          summary: 'Exchange an e-mailed code for a session',
          description:
            'An address of an account that has been merged into another ' +
            'signs in to the account it was merged into (following every ' +
            'merge after it), and the session is that account\u2019s.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['email', 'code'],
                  properties: {
                    email: { type: 'string' },
                    code: { type: 'string' },
                    deviceModel: deviceModelSchema
                  }
                }
              }
            }
          },
          responses: {
            200: {
              description: 'Signed in',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Session' }
                }
              }
            },
            401: errorResponse
          }
        }
      },
      '/auth/logout': {
        post: {
          summary: 'Revoke the session this request used',
          security: [{ bearer: [] }],
          responses: { 204: { description: 'Revoked' }, 401: errorResponse }
        }
      },
      '/me/roles': {
        get: {
          summary: 'What the caller may do, team by team',
          description:
            'Every team on which the caller holds any role, with the roles ' +
            'they hold there: set on the team, carried down from its division ' +
            'or league, every role on a team they administer, and ' +
            '`songkeeper` wherever they are `scorekeeper`. A site ' +
            'admin holds every role on every team. `guardianOf` lists the ' +
            'players the caller is a guardian of (a `guardian` or `family` ' +
            'link), by the user id each now signs in as.',
          security: [{ bearer: [] }],
          responses: {
            200: {
              description: 'The roles on each team',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['teams', 'guardianOf'],
                    properties: {
                      teams: {
                        type: 'object',
                        additionalProperties: {
                          type: 'array',
                          items: { $ref: '#/components/schemas/Role' }
                        }
                      },
                      guardianOf: {
                        type: 'array',
                        items: { type: 'integer' },
                        description: 'Player user ids, in id order'
                      }
                    }
                  }
                }
              }
            },
            401: errorResponse
          }
        }
      },
      '/me/home': {
        get: {
          summary: 'The lists Home shows',
          description:
            'Teams, divisions, and leagues the caller has a tie to, apart ' +
            'from the site-admin flag. A direct tie on the row itself ' +
            '(a staff flag, a membership, a follow, or a team a guarded ' +
            'player plays on now) comes before a row reached only by ' +
            'inheritance or by being an admin. Inside each of those groups ' +
            'the latest game start comes first, a row with no game last, ' +
            'then name, then id. Each entry has `direct` and `source` ' +
            '(`member` or `follow`). A follow whose group is gone is left ' +
            'out. The five-row window is the client\u2019s. A member ' +
            'division carries `leagueId` and `leaguePictureUrl`, its ' +
            'league\u2019s signed picture (null without one), as a followed ' +
            'division\u2019s public group does, and `leagueName`, its ' +
            'league\u2019s name (null without a league). `seasons` are the ' +
            'seasons that hold the member divisions, each once: the latest ' +
            'first day first, then by name. Each has `id`, `name`, ' +
            '`leagueId`, `leagueName`, `leaguePictureUrl` and `divisions`, ' +
            'how many of the member divisions it holds.',
          security: [{ bearer: [] }],
          responses: {
            200: {
              description:
                'The lists: direct rows first, and the newest season first',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['teams', 'seasons', 'divisions', 'leagues'],
                    properties: {
                      teams: { type: 'array', items: { type: 'object' } },
                      seasons: { type: 'array', items: { type: 'object' } },
                      divisions: { type: 'array', items: { type: 'object' } },
                      leagues: { type: 'array', items: { type: 'object' } }
                    }
                  }
                }
              }
            },
            401: errorResponse
          }
        }
      },
      '/me/offline-scoring': {
        get: {
          summary: 'The games this phone keeps to score with no signal',
          description:
            'At most three games, across every team, on either side of which ' +
            'the caller was given the scorekeeper role as such (on the team, ' +
            'its division or its league; administering a team gives none), ' +
            'that the caller may see and score in full and that start within ' +
            'the next 96 hours, soonest first, ties by id. A game named in ' +
            '`held` that has started stays while under six hours past its ' +
            'start and not final or cancelled; a started game is never newly ' +
            'chosen. Each game carries its schedule row. `nextBoundary` is ' +
            'when the choice next changes with no write; `digest` is its ' +
            'validator. A caller whose x-teamstation-protocol is below 7, or ' +
            'missing, may not replay a game and is answered no games; API ' +
            'keys are exempt.',
          security: [{ bearer: [] }],
          parameters: [
            {
              name: 'held',
              in: 'query',
              required: false,
              description: 'The game ids the phone holds now, comma separated',
              schema: { type: 'string' }
            }
          ],
          responses: {
            200: {
              description: 'The chosen games',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['games', 'nextBoundary', 'digest'],
                    properties: {
                      games: {
                        type: 'array',
                        maxItems: 3,
                        items: {
                          type: 'object',
                          required: [
                            'id',
                            'startAt',
                            'homeTeamId',
                            'awayTeamId',
                            'started',
                            'schedule'
                          ],
                          properties: {
                            id: { type: 'string' },
                            startAt: { type: 'string', format: 'date-time' },
                            homeTeamId: { type: 'string' },
                            awayTeamId: { type: 'string' },
                            started: { type: 'boolean' },
                            schedule: {
                              type: 'object',
                              nullable: true,
                              description: 'The game as `GET /events` lists it'
                            }
                          }
                        }
                      },
                      nextBoundary: {
                        type: 'string',
                        format: 'date-time',
                        nullable: true
                      },
                      digest: { type: 'string' }
                    }
                  }
                }
              }
            },
            401: errorResponse
          }
        }
      },
      '/me/affiliations': {
        get: {
          summary:
            'The leagues, divisions, teams and players the caller belongs to',
          description:
            'Each league, division and team the caller holds a tie to on the ' +
            'group itself, and nothing a league or division carries down: ' +
            '`roles` (`admin` and the staff flags set there, with ' +
            '`headCoach`), `player` (plays on the team), `member` (a ' +
            'membership with no role) and `following` (the signed-in ' +
            'account follows it). Owners and managers of a team are ' +
            '`admin`. Merged and external teams are left out. Groups come ' +
            'leagues, divisions, then teams, each by name. `players` are the ' +
            'players the caller is a guardian of, by the short name the ' +
            'roster gives them, with the names of the teams they play on now.',
          security: [{ bearer: [] }],
          responses: {
            200: {
              description: 'The groups, then the guarded players',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['groups', 'players'],
                    properties: {
                      groups: {
                        type: 'array',
                        items: {
                          type: 'object',
                          required: [
                            'kind',
                            'id',
                            'group',
                            'roles',
                            'headCoach',
                            'player',
                            'member',
                            'following'
                          ],
                          properties: {
                            kind: {
                              type: 'string',
                              enum: ['league', 'division', 'team']
                            },
                            id: { type: 'string' },
                            group: { type: 'object' },
                            roles: {
                              type: 'array',
                              items: { $ref: '#/components/schemas/Role' }
                            },
                            headCoach: { type: 'boolean' },
                            player: { type: 'boolean' },
                            member: { type: 'boolean' },
                            following: { type: 'boolean' }
                          }
                        }
                      },
                      players: {
                        type: 'array',
                        items: {
                          type: 'object',
                          required: [
                            'userId',
                            'name',
                            'avatarUrl',
                            'teamNames'
                          ],
                          properties: {
                            userId: { type: 'string' },
                            name: { type: 'string' },
                            avatarUrl: { type: 'string', nullable: true },
                            teamNames: {
                              type: 'array',
                              items: { type: 'string' }
                            }
                          }
                        }
                      }
                    }
                  }
                }
              }
            },
            401: errorResponse
          }
        }
      },
      '/auth/me': {
        get: {
          summary: 'Who this token belongs to',
          description:
            'A token is refused with 401, as an expired one is, once its ' +
            'account has been merged into another: a merge signs the merged ' +
            'account out of every session, machine token and OAuth grant. ' +
            'Signing in again with either account\u2019s address reaches the ' +
            'account that was kept.',
          security: [{ bearer: [] }],
          responses: {
            200: {
              description: 'The signed-in user',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/User' }
                }
              }
            },
            401: errorResponse
          }
        }
      },
      '/teams': {
        get: {
          summary:
            'The teams this person belongs to, or a division\u2019s teams',
          description:
            'Without `division`: regular teams only, never an opponent from ' +
            'outside a division. A site administrator gets every team; anybody ' +
            'else the teams they may see.\n\n' +
            '`division` may be repeated, and lists the teams of those divisions ' +
            'instead, whoever the caller belongs to: its regular teams, and ' +
            'with `kind=external` or `kind=any` the placeholder teams on either ' +
            'side of its games (`kind=external` lists only those). A division ' +
            'the caller can neither see nor schedule games in answers 404. A ' +
            'merged team is listed as the team it was merged into, and each ' +
            'team once. `kind` defaults to `full`; any other value needs ' +
            '`division` (400 `kind needs division`).\n\n' +
            'Each team carries `externalIds`, the ids other systems know it ' +
            'by (any system or kind), sorted, and `kind`, `full` or ' +
            '`external`. `externalId` may be repeated, and narrows the list ' +
            'to teams holding any of those ids, with what the caller may see ' +
            'unchanged; an empty one is refused.',
          security: [{}, { bearer: [] }],
          parameters: [
            {
              name: 'poolLeague',
              in: 'query',
              schema: { type: 'string' },
              description:
                'For a league administrator, return historical player filter choices as {id,name} rows for teams managed by this league or its divisions. Takes no other filters.'
            },
            {
              name: 'draftLeague',
              in: 'query',
              schema: { type: 'string' },
              description:
                'League whose administrator is selecting draft teams. Requires `season`, one season of the same league, and lists the teams of all its divisions. Returns {items:[{id,name,sources,imageUrl,cityLine,associations}],nextCursor}: each team\u2019s picture, city line and associations as the Search screen shows them.'
            },
            {
              name: 'after',
              in: 'query',
              schema: { type: 'string' },
              description: 'Exclusive last team ID for draftLeague paging.'
            },
            {
              name: 'season',
              in: 'query',
              schema: { type: 'string' },
              description:
                'With draftLeague: the season of that league whose teams are listed.'
            },

            {
              name: 'q',
              in: 'query',
              schema: { type: 'string', default: '' },
              description:
                'With hasVideo: case-insensitive public name substring; omitted: all. Results add optional videoDivision {name, leagueName}, null without a division, from the latest accessible recorded game; latestVideoAt is the newest visible upload time and videoRelationship is member (including guardian), following, admin, or other, in that priority order.'
            },
            {
              name: 'limit',
              in: 'query',
              schema: {
                type: 'integer',
                minimum: 1,
                maximum: 100,
                default: 50
              },
              description: 'With hasVideo: rows per page.'
            },
            ...videoCollectionParameters,
            {
              name: 'view',
              in: 'query',
              schema: { type: 'string', enum: ['public'] },
              description:
                'Public minimal summaries without private scope. Omitted keeps the authenticated private collection.'
            },
            {
              name: 'query',
              in: 'query',
              schema: { type: 'string', maxLength: 120, default: '' },
              description:
                'Public discovery by group name, city or region; used with ' +
                'view=public. Each public team row also carries ' +
                '`divisionNames`, the divisions it is in, newest first, and ' +
                '`staffNames`, its staff as public short names (`First L.`), ' +
                'coaches first; nobody who has not named themselves yet.'
            },
            {
              name: 'relatedTeam',
              in: 'query',
              schema: { type: 'string', maxLength: 120 },
              description:
                'Suggests the teams a game against this team is likely to ' +
                'be with, at most 50: the same division, the same league, ' +
                'opponents within six months, then the same region, each ' +
                'team once and never this one or a merged team. Needs ' +
                '`view=public` (400) and an empty `query` (400 `relatedTeam ' +
                'and relatedDivision do not combine with query`); an unknown ' +
                'team answers 404. Leaving it out keeps the search.'
            },
            {
              name: 'relatedDivision',
              in: 'query',
              schema: { type: 'string', maxLength: 120 },
              description:
                'Suggests around this division as well, or alone: its teams ' +
                'first, then its league\u2019s. The same rules as ' +
                '`relatedTeam`; an unknown division answers 404.'
            },
            {
              name: 'externalId',
              in: 'query',
              schema: { type: 'array', items: { type: 'string' } },
              style: 'form',
              explode: true,
              description: "Another service's ids for the team"
            },
            {
              name: 'division',
              in: 'query',
              schema: { type: 'array', items: { type: 'string' } },
              style: 'form',
              explode: true,
              description:
                'Divisions whose teams to list. Leaving it out lists the ' +
                'teams this person belongs to.'
            },
            {
              name: 'kind',
              in: 'query',
              schema: {
                type: 'string',
                enum: ['full', 'external', 'any'],
                default: 'full'
              },
              description:
                'Which teams of the divisions: their own, the placeholder teams ' +
                'their games were played against, or both. Needs `division` ' +
                'unless `full`.'
            }
          ],
          responses: {
            200: { description: 'The teams, which may be an empty list' },
            400: errorResponse,
            401: errorResponse,
            404: errorResponse
          }
        },
        post: {
          summary:
            'Make a team, standalone or in a division, known by external ids',
          description:
            '**Who may call:** anybody signed in. The caller becomes the ' +
            'administrator of the team, and of a division the call makes, and, ' +
            'unless they are a site administrator, the team\u2019s owner, so ' +
            'it lists among their teams. ' +
            'Putting the team in an existing division takes an administrator ' +
            'of that division or its league, or a site administrator.\n\n' +
            '**The body:** `name` is trimmed and 1-100 characters. `division` ' +
            'is optional; without it the team is standalone, in no division. ' +
            'It is `{id}`, an existing division (404 when there is none, 403 ' +
            'when the caller does not administer it or its league), or ' +
            '`{name, year}`: the first division with that name in that year, ' +
            'ignoring case and outer spaces, that the caller administers, ' +
            'else a new one in no league. `name` is ' +
            '1-100 characters after trimming and `year` a whole year from ' +
            '1900 to 2200. `externalIds` is optional, at most 20 of ' +
            '`{system, id, kind}`, with `system` matching ' +
            '`^[a-z][a-zA-Z0-9]{0,31}$` and `id` and `kind` non-empty.\n\n' +
            '**What it does:** when any of the external ids (the same ' +
            'system, kind and id) already names a team the caller can see, ' +
            'nothing is made and the answer is 200 with that team (the one ' +
            'it was merged into, if it was) and `division: null`. The ' +
            'body\u2019s other ids nothing holds are recorded on it only when ' +
            'the caller administers it. An id on a ' +
            'team the caller cannot see, or on something other than a team, ' +
            'is 409, and nothing is made. Otherwise, in one transaction, a ' +
            'regular team is made, put in the division, and given the ids, and ' +
            'the answer is 201 with the division and whether this call made ' +
            'it, or `division: null` for a standalone team.\n\n' +
            '**With an `idempotencyKey`** the body is the app\u2019s own, and ' +
            'takes a `parent` league or division instead of `division`. A ' +
            'team made with a division as its `parent` is managed by it and ' +
            'plays in it.',
          security: [{ bearer: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['name'],
                  properties: {
                    name: { type: 'string', minLength: 1, maxLength: 100 },
                    division: {
                      nullable: true,
                      oneOf: [
                        {
                          type: 'object',
                          required: ['id'],
                          properties: { id: { type: 'string' } }
                        },
                        {
                          type: 'object',
                          required: ['name', 'year'],
                          properties: {
                            name: {
                              type: 'string',
                              minLength: 1,
                              maxLength: 100
                            },
                            year: {
                              type: 'integer',
                              minimum: 1900,
                              maximum: 2200
                            }
                          }
                        }
                      ]
                    },
                    externalIds: {
                      type: 'array',
                      maxItems: 20,
                      items: {
                        type: 'object',
                        required: ['system', 'id', 'kind'],
                        properties: {
                          system: {
                            type: 'string',
                            pattern: '^[a-z][a-zA-Z0-9]{0,31}$'
                          },
                          id: { type: 'string', minLength: 1 },
                          kind: { type: 'string', minLength: 1 }
                        }
                      }
                    }
                  }
                }
              }
            }
          },
          responses: {
            200: {
              description:
                'An external id already named this team; nothing was made',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['id', 'name', 'created', 'division'],
                    properties: {
                      id: { type: 'string' },
                      name: { type: 'string' },
                      created: { type: 'boolean', enum: [false] },
                      division: { type: 'null' }
                    }
                  }
                }
              }
            },
            201: {
              description:
                'The team was made, in this division or, with `division: null`, ' +
                'standalone',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['id', 'name', 'created', 'division'],
                    properties: {
                      id: { type: 'string' },
                      name: { type: 'string' },
                      created: { type: 'boolean', enum: [true] },
                      division: {
                        type: 'object',
                        nullable: true,
                        required: ['id', 'name', 'year', 'created'],
                        properties: {
                          id: { type: 'string' },
                          name: { type: 'string' },
                          year: { type: 'integer' },
                          created: { type: 'boolean' }
                        }
                      }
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
      '/teams/{teamId}/games': {
        get: {
          summary: "A team's games, newest first",
          description:
            'Answers 404 rather than 403 for a team the caller may not see, ' +
            'so that probing cannot reveal which teams exist. ' +
            'A final game holding an official result (a forfeit or a double forfeit, `POST /games/{gameId}/forfeit`) serves its official scores as `homeScore` and `awayScore`, and `officialResult` says how it counts; `officialResult` is null for every other game. ' +
            'Anybody signed ' +
            'in who is not a member of the team (the non-member view) reads ' +
            'its games too, with their video counts, posters and logos. ' +
            'Only `public` admits anybody who is not signed in, and it reads ' +
            'the team as `GET /teams/{id}` does, so any team answers.',
          security: [{}, { bearer: [] }],
          parameters: [
            teamIdParam,
            ...scheduleListParams,
            ...schedulePageParams,
            publicGamesParam
          ],
          responses: {
            200: {
              description:
                '`Page` of the same rows with `paged`. Games, newest first, with a video count. Authorized team views also include playerRsvps {yes,unknown,no}, counting active current team players only; unknown combines Maybe and No reply. Pending proposals and non-member views omit playerRsvps.'
            },
            400: errorResponse,
            401: errorResponse,
            404: errorResponse
          }
        },
        post: {
          summary: "Schedule a team's games",
          description:
            'Schedules up to 200 games for the team in one call, and answers ' +
            'each row on its own, in order. Rows are applied one at a time, ' +
            'each in its own transaction, so one refused row stops nothing.\n\n' +
            '**Who may call:** a signed-in human administrator of the team, ' +
            'directly or through a true management parent, or a node admin. A plain ' +
            'member or parent gets 403; a team the caller can ' +
            'neither see nor administer gets 404. A division or league admin ' +
            'must administer both proposed participating teams ' +
            'to publish a mutating row immediately; the hosting division is no additional consent side. Otherwise the row is ' +
            '`forbidden`: Additional approval is required; use game proposals. ' +
            'All identity, game, external-ID and audit changes for that row roll back. ' +
            'Until ownership setup is complete, mutating rows are refused; ' +
            'safe unchanged retries still succeed without publishing changes. ' +
            'This response contains only published game IDs, never hidden pending proposals. ' +
            'Machine tokens and supplied cached rights cannot bypass consent.\n\n' +
            '**A row:** `opponent` (`{teamId, externalId?}`, or ' +
            '`{name, externalId?}` with ' +
            'a name of 1-120 characters) and `side` (`home` or `away`, the ' +
            'side this team plays on) are needed to create a game. On a ' +
            'matched one, `opponent` may change the opponent and `side` may ' +
            'swap the sides (below). ' +
            '`startAt` is required, an ISO 8601 date-time with `Z` or an ' +
            'offset. On new rows an explicit `divisionId` may name an authorized ' +
            'host even for nonmembers and dates outside its reference range. ' +
            'Omission selects only an unambiguous eligible active division by ' +
            'the request calendar day, then year; overlaps require an explicit ID. ' +
            'A new away row without one is then filed in the home team’s ' +
            'active division in the same season, when it has one there and ' +
            'the caller administers that division. ' +
            'A held legacy row retains its stored division. Use game proposals ' +
            'for outside games (explicit null) or host changes. ' +
            '`venue` (at most 200 characters) and `status` (`scheduled` ' +
            'or `cancelled`) are optional; omitted, a held game keeps its own. ' +
            '`fenceDistanceFt` (whole feet, 1 to 600) is optional too: ' +
            "omitted, a new game is played to its division's or league's " +
            'fence and a held game keeps its own, as does one with plays. ' +
            '`externalId` is optional `{system, id, kind?}`, with `system` and ' +
            '`kind` matching `^[a-z][a-zA-Z0-9]{0,31}$` and `kind` defaulting ' +
            'to `event`.\n\n' +
            '**What a row does:** with an `externalId`, a game already holding ' +
            'that system and id (of any kind) is matched. Its opponent may ' +
            'change, whatever its status (below); otherwise an `inProgress` ' +
            'or `final` game is left as it is, and a `scheduled` or ' +
            "`cancelled` one takes the row's time, venue, status and fence " +
            'distance, and ' +
            'is `updated` when any of them changed. When the row gives a ' +
            '`side` other than the one this team plays on, the other team is ' +
            'a placeholder and the game has no plays (none stored and no ' +
            'at-bat under way), its home and away teams swap, their scores ' +
            'with them, and the row is `updated`. A game with plays, or ' +
            'between two regular teams, keeps its sides, and the row is ' +
            'answered by its other fields. The division never changes, and a ' +
            'game matched by time rather than by id keeps its sides. ' +
            'Without a match, a game between the same two teams at the same ' +
            "time, in the row's division or else in the opponent's, is the " +
            "row's game, never made twice. It takes the id when it is in the " +
            "row's division or the caller administers its division. A row " +
            'naming its division that would change a game counting in another ' +
            'is a `conflict`. For a caller who does not administer that ' +
            'division, a row that changes nothing in it is `unchanged` and ' +
            'records no id, and one naming no division that would change it ' +
            'needs that division’s consent (`forbidden`). ' +
            'Otherwise the row creates a game. A row without `externalId` ' +
            'always creates one. An opponent named by `name` is a team of the ' +
            'division with that name, else the oldest placeholder team of that ' +
            'name, else a new placeholder team with explicit host-division custody. ' +
            'An existing placeholder team retains its custodian and requires that ' +
            'custodian approval. A withdrawn game cannot be restored or revised. ' +
            'Unchanged retries do not require fresh counterpart consent; new ' +
            'aliases and identity corrections are audited mutations.\n\n' +
            '**Names:** a `name` finds a team only by the name itself: two ' +
            'names are the same when they are, once trimmed, with runs of ' +
            'spaces made one and case ignored. Any other difference (a ' +
            'trailing number, punctuation, a note in brackets) is another ' +
            'team. A client that knows two spellings are one team names it ' +
            'by `teamId`.\n\n' +
            "**An opponent's id:** `opponent.externalId` is `{system, kind, " +
            'id}`, `system` matching `^[a-z][a-zA-Z0-9]{0,31}$` and `kind` and ' +
            '`id` non-empty, the id another system has for the opponent. ' +
            'With `teamId`, that team is the opponent (an unknown one is ' +
            '`notFound`, this team itself and a merged team are `conflict`), ' +
            'and it takes the id when it is a placeholder team and nothing ' +
            "holds the id. On a matched game, the game's opponent takes it " +
            'the same way when `teamId` names that opponent, before anything ' +
            'else, so a game scored in TeamStation records it too. With ' +
            '`name`, a ' +
            'team already holding it (a placeholder or a regular team, followed ' +
            'through merges) is the opponent, whatever the name says, except ' +
            "a placeholder team whose name is not the row's and which is " +
            "named as a placeholder (below), is shared by other teams' " +
            'games, or would by that name be a second team of one name (the ' +
            '`name` already finds a team). For those the opponent is found ' +
            'by `name` ' +
            'alone. Otherwise the opponent is found by name, and a placeholder ' +
            'team found or made that way takes the id when nothing holds it ' +
            'and the `name` is not a placeholder. On a matched game, the ' +
            "game's opponent takes the id when it is a placeholder team, the " +
            "row's `name` finds it by that same rule, and nothing holds the " +
            'id. A regular team never takes an id here, and an id something ' +
            'already holds never moves, except one left on a team that no ' +
            'longer exists, which the team found takes over. Recording an ' +
            'opponent id alone leaves the row `unchanged`: the answer ' +
            'describes the game.\n\n' +
            "**A matched game's opponent:** only a placeholder opponent " +
            'changes; a game against a regular team keeps it. An undecided opponent ' +
            '`name`, saying the opponent is not known yet (one starting ' +
            '`TBD`, `TBA`, `To be decided`, `To be announced` or `To be ' +
            'determined`, in any case), leaves the opponent as it is, and ' +
            "takes no id. So does a `name` that is this team's own. A " +
            "`name` that is the opponent's changes nothing, whatever team " +
            "holds the row's id. Otherwise the row's opponent is found by " +
            'its id, as above, then by its `name`: a team of the division or ' +
            'a placeholder team of that name, else a new placeholder team. A ' +
            '`{teamId}` naming the opponent changes nothing; naming another ' +
            "team moves the game to it. When the row's id is held by the game's " +
            "opponent and stands for the row's `name` by the rule above, " +
            "that team is renamed to the row's `name`, in every game it " +
            'plays, and the row is `updated`; otherwise it keeps its name, ' +
            "and this game's opponent is found by the `name` alone. Any other " +
            "team found or made becomes the game's opponent, even after plays " +
            'and a final score, and the row is `updated`: the score, the ' +
            "sides and the plays stay; the plays' batting team, player rows " +
            'and credits, and a camera key filming that side, move to the ' +
            "new team; the game's stats are rebuilt. A team found by the " +
            "row's id takes the row's `name` too. The old team stays, with no " +
            'game if it has none left. A game scored in TeamStation (scored ' +
            'by its scorer, a play carrying its `teamStation` record, or an ' +
            'at-bat under way) keeps its opponent, and the row is answered by ' +
            'its other fields; `GET /events` marks such a game, and one ' +
            'between two regular teams, `opponentFixed`. A move onto a regular ' +
            'team already playing this team in the same division at the ' +
            "game's time or the row's is a `conflict`: `<team> already has " +
            'this game`.\n\n' +
            '**Answers:** `result` is `created`, `updated`, `unchanged` or ' +
            "`error`, with `gameId` and the game's `status` after the row. " +
            'Error codes: `invalid`, `notFound`, `conflict`, `noDivision`, ' +
            '`forbidden`.',
          security: [{ bearer: [] }],
          parameters: [teamIdParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['games'],
                  properties: {
                    games: {
                      type: 'array',
                      minItems: 1,
                      maxItems: 200,
                      items: {
                        type: 'object',
                        required: ['startAt'],
                        properties: {
                          exhibition: {
                            type: 'boolean',
                            default: false,
                            description:
                              'Game classification independent of placeholder identity. Omitted updates retain the stored value.'
                          },
                          timezone: {
                            type: 'string',
                            description:
                              'Valid IANA timezone, retained on update when omitted; defaults to the hosting division timezone or UTC on creation.'
                          },
                          opponent: {
                            oneOf: [
                              {
                                type: 'object',
                                required: ['teamId'],
                                properties: {
                                  teamId: { type: 'string' },
                                  externalId: {
                                    type: 'object',
                                    required: ['system', 'kind', 'id'],
                                    properties: {
                                      system: {
                                        type: 'string',
                                        pattern: '^[a-z][a-zA-Z0-9]{0,31}$'
                                      },
                                      kind: { type: 'string', minLength: 1 },
                                      id: { type: 'string', minLength: 1 }
                                    }
                                  }
                                }
                              },
                              {
                                type: 'object',
                                required: ['name'],
                                properties: {
                                  name: {
                                    type: 'string',
                                    minLength: 1,
                                    maxLength: 120
                                  },
                                  externalId: {
                                    type: 'object',
                                    required: ['system', 'kind', 'id'],
                                    properties: {
                                      system: {
                                        type: 'string',
                                        pattern: '^[a-z][a-zA-Z0-9]{0,31}$'
                                      },
                                      kind: { type: 'string', minLength: 1 },
                                      id: { type: 'string', minLength: 1 }
                                    }
                                  }
                                }
                              }
                            ]
                          },
                          side: { type: 'string', enum: ['home', 'away'] },
                          startAt: { type: 'string', format: 'date-time' },
                          divisionId: { type: 'string' },
                          venue: {
                            type: 'string',
                            nullable: true,
                            maxLength: 200
                          },
                          status: {
                            type: 'string',
                            enum: ['scheduled', 'cancelled']
                          },
                          fenceDistanceFt: {
                            type: 'integer',
                            minimum: 1,
                            maximum: 600
                          },
                          externalId: {
                            type: 'object',
                            required: ['system', 'id'],
                            properties: {
                              system: {
                                type: 'string',
                                pattern: '^[a-z][a-zA-Z0-9]{0,31}$'
                              },
                              id: {
                                type: 'string',
                                minLength: 1,
                                maxLength: 200
                              },
                              kind: {
                                type: 'string',
                                pattern: '^[a-z][a-zA-Z0-9]{0,31}$',
                                default: 'event'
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
          },
          responses: {
            200: {
              description:
                'One answer per row, in order, and the counts, even when ' +
                'every row failed',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['results', 'counts'],
                    properties: {
                      results: {
                        type: 'array',
                        items: {
                          type: 'object',
                          required: ['index', 'result'],
                          properties: {
                            index: { type: 'integer' },
                            result: {
                              type: 'string',
                              enum: ['created', 'updated', 'unchanged', 'error']
                            },
                            gameId: { type: 'string' },
                            status: {
                              type: 'string',
                              enum: [
                                'scheduled',
                                'inProgress',
                                'final',
                                'cancelled'
                              ]
                            },
                            error: {
                              type: 'object',
                              required: ['code', 'message'],
                              properties: {
                                code: {
                                  type: 'string',
                                  enum: [
                                    'invalid',
                                    'notFound',
                                    'conflict',
                                    'noDivision',
                                    'forbidden'
                                  ]
                                },
                                message: { type: 'string' }
                              }
                            }
                          }
                        }
                      },
                      counts: {
                        type: 'object',
                        properties: {
                          created: { type: 'integer' },
                          updated: { type: 'integer' },
                          unchanged: { type: 'integer' },
                          error: { type: 'integer' }
                        }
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
        }
      },
      '/teams/{teamId}/players': {
        post: {
          summary: "Add a team's players by external id",
          description:
            'Adds 1 to 200 players in one call, in one transaction, and ' +
            'answers each row in order. Each row is a person another system ' +
            'knows by `externalId`.\n\n' +
            '**Who may call:** an administrator of the team (set on the ' +
            'team, its division or its league, or its owner or manager) or a ' +
            'site administrator. Anyone else gets 403; a team the caller ' +
            'cannot see gets 404. A person an external id already names, ' +
            'and who is not on the team, joins as any existing player does: ' +
            'at once with a notice their side may reject, or their row ' +
            'answers a `conflict` when their side must accept first, or ' +
            'when they play for another team and nobody can answer for ' +
            'them. Somebody with no team and nobody to ask simply joins.\n\n' +
            '**A row:** `firstName` and `lastName` (trimmed, at most 100 ' +
            'characters, either may be empty), `jersey` (at most 3 ' +
            'characters), `bats` (`left`, `right` or `switch`), `throws` ' +
            '(`left` or `right`) and `externalId` `{system, kind, id}`, with ' +
            '`system` matching `^[a-z][a-zA-Z0-9]{0,31}$`. One malformed row ' +
            'refuses the call with a 400 naming it.\n\n' +
            '**What a row does:** the user holding the external id (merged ' +
            'accounts followed to the one they became) is the player; ' +
            'otherwise a new user is made, who cannot sign in, named `first ' +
            'last` or `Unknown player`, with the id recorded on them. That ' +
            "user's membership of the team is made a player's: a new one is " +
            'a `member` with the jersey, and an existing one keeps its jersey ' +
            'unless it had none. Each of `bats` and `throws` sent replaces ' +
            'an imported one and is never written over a coach\u2019s; a ' +
            'hand not sent is left as it is, and no hand is written for ' +
            'somebody the team holds by an add their side may reject. An id ' +
            "held by something that is not a user is that row's `conflict`; " +
            'the other rows still apply.\n\n' +
            '**Answers:** `result` is `created` (a new user), `joined` (an ' +
            'existing user newly a player here), `unchanged` (already a ' +
            'player here) or `error`, with the `userId`.',
          security: [{ bearer: [] }],
          parameters: [teamIdParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['players'],
                  properties: {
                    players: {
                      type: 'array',
                      minItems: 1,
                      maxItems: 200,
                      items: {
                        type: 'object',
                        required: ['externalId'],
                        properties: {
                          ...personNames,
                          jersey: { type: 'string', maxLength: 3 },
                          bats: {
                            type: 'string',
                            enum: ['left', 'right', 'switch']
                          },
                          throws: { type: 'string', enum: ['left', 'right'] },
                          externalId: memberExternalId
                        }
                      }
                    }
                  }
                }
              }
            }
          },
          responses: {
            200: {
              description: 'One answer per row, in order, and the counts',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['results', 'counts'],
                    properties: {
                      results: {
                        type: 'array',
                        items: {
                          type: 'object',
                          required: ['index', 'result'],
                          properties: {
                            index: { type: 'integer' },
                            result: {
                              type: 'string',
                              enum: ['created', 'joined', 'unchanged', 'error']
                            },
                            userId: userIdSchema,
                            error: memberRowError
                          }
                        }
                      },
                      counts: {
                        type: 'object',
                        properties: {
                          created: { type: 'integer' },
                          joined: { type: 'integer' },
                          unchanged: { type: 'integer' },
                          error: { type: 'integer' }
                        }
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
        }
      },
      '/teams/{teamId}/adults': {
        post: {
          summary: "Add a team's parents, followers and staff by external id",
          description:
            'Adds 1 to 200 adults in one call, in one transaction, and ' +
            'answers each row in order. Nobody is mailed, and nothing is ' +
            'ever taken away. Add the players first, so guardian links find ' +
            'them.\n\n' +
            '**Who may call:** an administrator of the team (set on the ' +
            'team, its division or its league, or its owner or manager) or a ' +
            'site administrator. Anyone else gets 403; a team the caller ' +
            'cannot see gets 404.\n\n' +
            '**A row:** `firstName` and `lastName` (trimmed, at most 100 ' +
            'characters, either may be empty), `email` (optional; trimmed, ' +
            'lower-cased, with an `@`), `externalId` `{system, kind, id}`, ' +
            "`guardianOf` (the players' external ids, possibly none) and " +
            '`staff` (true or false). One malformed row refuses the call with ' +
            'a 400 naming it.\n\n' +
            '**Who a row is:** the user holding the external id (merged ' +
            'accounts followed); otherwise the user holding the address, ' +
            'who then gets the external id only when the caller is a site ' +
            'administrator (otherwise the row says `externalIdNotAttached`); ' +
            'otherwise a new user, named ' +
            '`first last` or `Unknown adult`, who may sign in by e-mail code ' +
            "when there is an address. An existing user's sign-in setting is " +
            'never changed.\n\n' +
            '**The address:** already theirs, nothing changes. Held by ' +
            'nobody, it is attached, as their primary address, to an account ' +
            'this call made; to an account already here only when the ' +
            'caller is a site administrator and the account has no address ' +
            'at all. Otherwise it is left off and the row says ' +
            '`emailNotAttached`. Held by somebody else, it stays there and ' +
            'the row says `emailHeldElsewhere`.\n\n' +
            '**What a row gains:** a membership of the team as a `member` ' +
            'when they have none (an existing membership is left as it is, ' +
            'and its role is never raised); a guardian link, which ' +
            'may manage, to each `guardianOf` player of this team (an id ' +
            'naming no player here is counted in `guardiansMissing`); and, ' +
            'for staff, the `coach` and `scorekeeper` roles on the team. ' +
            'Roles are only ever added, and `admin` never is.\n\n' +
            '**Guardian links are refused** (counted in `guardiansRefused`) ' +
            'to a player who had a guardian who can sign in before this ' +
            "call began, since that player's guardians decide who else " +
            'becomes one (a parent imported with no email cannot sign in, ' +
            'so takes no say), and for ' +
            "the caller's own account; every parent one call names for a " +
            'player with no guardian is linked. A site administrator is held ' +
            'to neither. An adult who already guards the player is neither ' +
            'linked again nor refused.\n\n' +
            '**Answers:** `result` is `created` (a new user), `matched` (an ' +
            'existing user who gained something here), `unchanged` or ' +
            '`error`. `counts.guardianLinks` is the links this call made, ' +
            '`counts.guardiansRefused` the links it refused, and ' +
            '`counts.staff` the adults who gained a role in it; posting the ' +
            'same body again answers both as 0.',
          security: [{ bearer: [] }],
          parameters: [teamIdParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['adults'],
                  properties: {
                    adults: {
                      type: 'array',
                      minItems: 1,
                      maxItems: 200,
                      items: {
                        type: 'object',
                        required: ['externalId'],
                        properties: {
                          ...personNames,
                          email: { type: 'string', maxLength: 254 },
                          externalId: memberExternalId,
                          guardianOf: {
                            type: 'array',
                            maxItems: 50,
                            items: memberExternalId
                          },
                          staff: { type: 'boolean', default: false }
                        }
                      }
                    }
                  }
                }
              }
            }
          },
          responses: {
            200: {
              description: 'One answer per row, in order, and the counts',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['results', 'counts'],
                    properties: {
                      results: {
                        type: 'array',
                        items: {
                          type: 'object',
                          required: [
                            'index',
                            'result',
                            'joined',
                            'guardianLinks',
                            'guardiansMissing',
                            'guardiansRefused',
                            'rolesAdded'
                          ],
                          properties: {
                            index: { type: 'integer' },
                            result: {
                              type: 'string',
                              enum: ['created', 'matched', 'unchanged', 'error']
                            },
                            userId: userIdSchema,
                            joined: { type: 'boolean' },
                            guardianLinks: { type: 'integer' },
                            guardiansMissing: { type: 'integer' },
                            guardiansRefused: { type: 'integer' },
                            rolesRefused: {
                              type: 'boolean',
                              description:
                                'Staff was asked for, and the team holds this ' +
                                'person only by an add their side may reject.'
                            },
                            rolesAdded: {
                              type: 'array',
                              items: {
                                type: 'string',
                                enum: ['coach', 'scorekeeper']
                              }
                            },
                            emailHeldElsewhere: {
                              type: 'boolean',
                              enum: [true]
                            },
                            emailNotAttached: {
                              type: 'boolean',
                              enum: [true]
                            },
                            externalIdNotAttached: {
                              type: 'boolean',
                              enum: [true]
                            },
                            error: memberRowError
                          }
                        }
                      },
                      counts: {
                        type: 'object',
                        properties: {
                          created: { type: 'integer' },
                          matched: { type: 'integer' },
                          unchanged: { type: 'integer' },
                          error: { type: 'integer' },
                          guardianLinks: { type: 'integer' },
                          guardiansRefused: { type: 'integer' },
                          rolesRefused: { type: 'integer' },
                          staff: { type: 'integer' }
                        }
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
        }
      },
      '/teams/{teamId}/logo': {
        put: {
          summary: "Store a team's logo",
          description:
            'Stores the team\u2019s logo, padded to a square so a wide ' +
            'badge keeps its shape and a transparent one stays transparent.' +
            '\n\n' +
            pictureRules,
          security: [{ bearer: [] }],
          parameters: [teamIdParam],
          requestBody: pictureBody,
          responses: {
            200: pictureAnswer,
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse,
            413: errorResponse,
            415: errorResponse,
            503: errorResponse
          }
        }
      },
      '/teams/{teamId}/players/{userId}/avatar': {
        put: {
          summary: "Store a player's headshot",
          description:
            'Stores the headshot of a player of this team, cropped to a ' +
            'square. It is the person\u2019s own picture, so it shows on ' +
            'every team they are on. A user who is not a player of this ' +
            'team is 404. A headshot whose source is `upload` is replaced ' +
            'only by a site administrator\u2019s upload; anybody else\u2019s ' +
            'answers `stored: false, kept: upload`.\n\n' +
            pictureRules,
          security: [{ bearer: [] }],
          parameters: [teamIdParam, userIdParam],
          requestBody: pictureBody,
          responses: {
            200: pictureAnswer,
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse,
            413: errorResponse,
            415: errorResponse,
            503: errorResponse
          }
        }
      },
      '/games/{gameId}': {
        get: {
          summary: 'One game and its videos',
          description:
            '`homeScore` and `awayScore` are the played runs. A final game ' +
            'holding an official result (a forfeit or a double forfeit) ' +
            'carries it beside them as `officialResult` `{kind, ' +
            'forfeitingTeamId, homeScore, awayScore}`, whose ' +
            'scores are the official ones the lists, standings and records ' +
            'count; null for every other game. ' +
            '`fenceDistanceFt` is the fence the game is played to, in feet: ' +
            "the game's own, else its division's, else that division's " +
            "league's, else 200. A game with plays keeps the fence it had " +
            'when they began. `canScore` is whether the caller may post its ' +
            'plays: a scorekeeper of either team, which every admin of it ' +
            'is. `canDj` is whether the caller may DJ it: a songkeeper or ' +
            'scorekeeper of either team, which every admin of it is. ' +
            '`canForfeit` is whether the caller may forfeit it for a team, ' +
            'or undo its forfeit (`GET /games/{gameId}/forfeit` says which). ' +
            '`coachSides` is the sides whose team the caller coaches or ' +
            'assists (the coach or assistant flag, which every admin of the ' +
            'team holds), and so whose lineup they may save. ' +
            '`assignedRoles` lists the caller’s roles by `away` and `home`, ' +
            'including division/league inheritance but excluding implied privileges. ' +
            'It filters hero actions only; authorization flags remain unchanged. ' +
            '`scoreboard` is `{ open, mayOverride }`: ' +
            "whether the game's scoreboard is open, and whether the caller " +
            'runs the game and so may override it; null when the ' +
            'scoreboard store cannot be asked. `nonMemberView` is true for ' +
            'anonymous callers and signed-in callers who are members of neither team: ' +
            'that caller reads the game, its records, logos and videos with ' +
            'their posters, but each `linescore` side carries `runs` and `r` ' +
            'alone (`h`, `e`, `bb`, `k`, `hr` and `hbp` are null), the line ' +
            'score\u2019s `innings` carry each inning\u2019s `num` and each side\u2019s `runs` ' +
            'alone, and ' +
            '`canScore` and `canDj` are false and `coachSides` empty. ' +
            'Private notes, arrival timing, ingest details, scoring ownership and ' +
            'scoreboard access are null in this public projection. Playback ' +
            'and detailed statistics still require team membership. ' +
            'False for members. ' +
            '`replayable` is whether anything TeamStation scored is stored ' +
            'for the game — a play carrying its `teamStation` record, or a ' +
            'recorded at-bat in progress — so it can be replayed. ' +
            '`rules` is the `GameRulesForGame` the game folds with: its ' +
            'locked rules once it has stored anything scored, else what it ' +
            'resolves to now (`GET /games/{gameId}/rules`). ' +
            '`swappedRules` is the same with home and away the other way ' +
            'round, for an app that swaps them with no connection: served ' +
            'only to a caller who may score the game, and left out where ' +
            'neither order is a softball game. ' +
            '`umpires` is null when league umpire management is off or no positions are required; otherwise it contains positions with stable slot, typeId, typeName, ordinal, required and person (a { userId, name, avatarUrl } or null; a tile\u2019s colour is a hash of `userId` alone), and `leagueId`, the game\u2019s league, only for a caller accepted into it (who may open its umpires\u2019 league cards), with `openable: true` on each person who still holds the league\u2019s umpire role (whose card that caller can open). Names are abbreviated.',
          security: [{}, { bearer: [] }],
          parameters: [gameIdParam],
          responses: {
            200: { description: 'The game, its score and its videos' },
            404: errorResponse
          }
        }
      },
      '/games/{gameId}/narrations/{stepKey}': {
        get: {
          summary: "The replay's announcer reading one step of a game",
          description:
            "A step of the game's replay is one delivery, a pitch or a ball " +
            'put in play, with what the scorer took after it up to the next; ' +
            'its key is `<atBatIndex>-<actionStart>`, the play and the index ' +
            "of the step's first action in that play's `teamStation` " +
            "record. The server writes the step's sentence from the game's " +
            'stored plays, naming players by first name and the start of ' +
            'the last, and answers it spoken as MP3. A step grows as the ' +
            'scorer goes on; `count` asks for it as it stood with its first ' +
            '`count` actions, the sentence a viewer who saw it then was ' +
            'shown. A sentence is spoken ' +
            'once and kept; `ETag` is its digest, and a matching ' +
            '`If-None-Match` answers 304. **Who may call:** anybody who may ' +
            "read the game's events.",
          security: [{ bearer: [] }],
          parameters: [
            gameIdParam,
            {
              name: 'stepKey',
              in: 'path',
              required: true,
              schema: { type: 'string', pattern: '^[0-9]+-[0-9]+$' }
            },
            {
              name: 'count',
              in: 'query',
              required: false,
              description:
                "How many of the step's actions the sentence is for. All " +
                'of them when absent or larger than the step.',
              schema: { type: 'integer', minimum: 1 }
            }
          ],
          responses: {
            200: {
              description: 'The sentence, spoken',
              content: {
                'audio/mpeg': { schema: { type: 'string', format: 'binary' } }
              }
            },
            304: { description: 'The sentence the caller already has' },
            400: errorResponse,
            404: errorResponse,
            503: {
              description: 'Speech is off, or the speech service failed',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      error: { type: 'string', enum: ['narrationUnavailable'] }
                    }
                  }
                }
              }
            }
          }
        }
      },
      '/games/{gameId}/field': {
        put: {
          summary: "Set or clear one game's fence distance",
          description:
            'Whole feet, 1 to 600, from home plate to the fence, which ' +
            "sizes the ball's `totalDistance` and `coordinates` on the " +
            "game's plays. `null` clears the game's own, so its division's, " +
            "its league's or 200 feet applies. The fence is fixed once the " +
            'game has plays, whatever its status: the post that stores its ' +
            "first keeps the fence they were sized by (the post's " +
            '`fenceDistanceFt`, else the one the game resolves to then), ' +
            'whatever its division or league later sets, and this answers 409 ' +
            'while the game has plays. **Who may call:** ' +
            'a site admin, an admin of either team (an admin `scope_roles` ' +
            "team row, or its owner or manager), or an admin of the game's division " +
            'or its league. Anybody else who can see the game gets 403; a ' +
            'game the caller cannot see, or that does not exist, 404.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: fenceDistanceBody
              }
            }
          },
          responses: {
            200: {
              description:
                'What the game holds now, and the fence it is played to',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: [
                      'gameId',
                      'fenceDistanceFt',
                      'resolvedFenceDistanceFt'
                    ],
                    properties: {
                      gameId: { type: 'string' },
                      fenceDistanceFt,
                      resolvedFenceDistanceFt: {
                        type: 'integer',
                        minimum: 1,
                        maximum: 600
                      }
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
      '/tags': {
        get: {
          summary: 'Read your ten recent distinct tags and global popularity',
          parameters: [
            {
              name: 'includeUnused',
              in: 'query',
              required: false,
              schema: { type: 'boolean', default: false },
              description:
                'Include the retained global catalog with zero-count labels; otherwise return up to thirty actively used popular tags'
            }
          ],
          security: [{ bearer: [] }],
          responses: {
            '200': {
              description:
                'Recent labels and popular labels with active assignment counts'
            },
            '401': { description: 'Authentication required' },
            '400': { description: 'Invalid includeUnused parameter' }
          }
        }
      },
      '/games/{gameId}/rules': {
        get: {
          summary: 'The rules a game is played under',
          description:
            "`rules` is the `GameRulesForGame` the game folds with: once it has stored anything scored (its first pitch), the rules it locked then (`locked: true`), whatever its divisions or league later set; before, what it resolves to now (`locked: false`). Each side resolves through the division its team plays the game for (else the game's own division, else the team's own levels), under its league; the home side's rules are the game's, and each side keeps its own home-run limit unless the league says whose applies between its divisions, or leaves that to game start (`pending`, answered by `PUT /games/{gameId}/rules/choices`). `summary` is the rules in one line, naming each side's home-run limit where the two differ (\"HR limit 2 home, 5 away\"). **Who may call:** anybody who can see the game; 404 otherwise.",
          security: [{ bearer: [] }],
          parameters: [gameIdParam],
          responses: {
            200: {
              description:
                "The game's rules, whether they are locked, and their summary",
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/GameRulesAnswer' }
                }
              }
            },
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/games/{gameId}/rules/choices': {
        put: {
          summary:
            'Answer whose home-run limit applies, where the league leaves it to game start',
          description:
            "`homeRuns` is `own` (each team its own limit), `home` (the home team's), `lower` or `higher`. The first answer is the game's: one that comes second, after the first pitch or in a game that asks nothing changes nothing and is answered with the rules the game has, whose `answer` says which was taken. Anything else in the body is refused with 400 naming it. **Who may call:** a scorekeeper of either team, or a site admin, an admin of either team, or of the game's division or its league; anybody else who can see the game gets 403, and a game the caller cannot see 404. The game's readers are told, and its `updated_at` moves.",
          security: [{ bearer: [] }],
          parameters: [gameIdParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['homeRuns'],
                  additionalProperties: false,
                  properties: {
                    homeRuns: { type: 'string', enum: [...HOME_RUN_ANSWERS] }
                  }
                }
              }
            }
          },
          responses: {
            200: {
              description:
                "The game's rules, whether they are locked, and their summary",
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/GameRulesAnswer' }
                }
              }
            },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/games/{gameId}/forfeit': {
        get: {
          summary: "What the caller may do about a game's forfeit",
          description:
            'What `POST` and `DELETE` on this path would let the caller do now, and what a forfeit would record. `teamIds` are the teams they may forfeit and `both` whether they may enter a double forfeit: empty and false for a cancelled game, and while the game holds a forfeit they may not undo. `undo` is true only when a forfeit is held and they may undo it. `result` is the official result the game holds, or null. `score` is what a single forfeit records, 7–0 in softball and 9–0 in baseball, and null for a caller who may do nothing; a double forfeit is 0–0 and a loss for both. **Who may call:** anybody signed in, since games and their results are public; somebody who may do nothing is answered so. A game that does not exist is 404.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam],
          responses: {
            200: {
              description: 'What the caller may forfeit and undo',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/GameForfeit' }
                }
              }
            },
            401: errorResponse,
            404: errorResponse
          }
        },
        post: {
          summary: 'Make a game final as a forfeit or a double forfeit',
          description:
            "`{forfeitingTeamId}` (one of the game's teams; 400 otherwise) forfeits that team: the other team wins 7–0 in a softball game and 9–0 in a baseball one. `{both: true}` is a double forfeit, 0–0, a loss for both. The game becomes final with that official result; its plays and played scores stay. Plays posted afterwards are stored and the game stays final. A forfeit of a forfeited game replaces its result when the caller may also undo the one it holds (`DELETE`); otherwise it is 409. A cancelled game is 409. **Who may call:** a site admin, or an admin of either team's division for this game, or of that division's league, for either side or both: the division the game is filed in, and the one each team plays it in (where a team may have moved to another division since the game, only the filed one); in a game with no division, a team's schedule admin for their own team only, and a double forfeit there is 403 for everybody else; anybody else who can see the game gets 403, and a game the caller can neither see nor forfeit 404. The game's readers, its teams and its division are told, and its `updated_at` moves.",
          security: [{ bearer: [] }],
          parameters: [gameIdParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  oneOf: [
                    {
                      type: 'object',
                      required: ['forfeitingTeamId'],
                      additionalProperties: false,
                      properties: { forfeitingTeamId: { type: 'string' } }
                    },
                    {
                      type: 'object',
                      required: ['both'],
                      additionalProperties: false,
                      properties: { both: { type: 'boolean', enum: [true] } }
                    }
                  ]
                }
              }
            }
          },
          responses: {
            200: {
              description: "The game's status and its official result",
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ForfeitAnswer' }
                }
              }
            },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse,
            409: errorResponse
          }
        },
        delete: {
          summary: "Take a game's forfeit back",
          description:
            "Clears the game's official result and gives it back the status it held when the forfeit was entered, as the plays posted to it since would have moved it. A game with no forfeit (never forfeited, undone, or withdrawn since) is 409; in a game with no division either team's schedule admin reaches that 409. **Who may call:** a site admin, or an admin of either team's division for this game, or of that division's league, for either side or both: the division the game is filed in, and the one each team plays it in (where a team may have moved to another division since the game, only the filed one); in a game with no division, a team's schedule admin for their own team only, and a double forfeit there is 403 for everybody else; anybody else who can see the game gets 403, and a game the caller can neither see nor forfeit 404. The game's readers, its teams and its division are told, and its `updated_at` moves.",
          security: [{ bearer: [] }],
          parameters: [gameIdParam],
          responses: {
            200: {
              description: "The game's status, with no official result",
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ForfeitAnswer' }
                }
              }
            },
            401: errorResponse,
            403: errorResponse,
            404: errorResponse,
            409: errorResponse
          }
        }
      },
      '/games/{gameId}/tags/{targetId}': {
        put: {
          summary: 'Assign or replace one scoring event tag',
          description:
            'Locks the game; repeated identical saves are idempotent. Tags normalize casing and whitespace and contain 1–64 Unicode code points. Scorekeepers of either team may edit; user history belongs to the authenticated actor.',
          security: [{ bearer: [] }],
          parameters: [
            gameIdParam,
            {
              name: 'targetId',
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
                  type: 'object',
                  required: ['tag'],
                  properties: { tag: { type: 'string', maxLength: 128 } }
                }
              }
            }
          },
          responses: {
            '200': {
              description:
                'Target identity, normalized label and committed-write revision',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['targetId', 'tag', 'revision'],
                    properties: {
                      targetId: { type: 'string' },
                      tag: { type: 'string' },
                      revision: {
                        type: 'string',
                        pattern: '^[0-9]+$',
                        description:
                          'Monotonic decimal write revision issued under the game lock; compare numerically without loss of precision.'
                      }
                    }
                  }
                }
              }
            },
            '400': { description: 'Invalid tag' },
            '401': { description: 'Authentication required' },
            '403': { description: 'Scoring permission required' },
            '404': { description: 'Game or target not found' }
          }
        },
        delete: {
          summary: 'Remove one scoring event tag, retaining account history',
          security: [{ bearer: [] }],
          parameters: [
            gameIdParam,
            {
              name: 'targetId',
              in: 'path',
              required: true,
              schema: { type: 'string' }
            }
          ],
          responses: {
            '200': {
              description:
                'Target identity, null tag and committed-write revision',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['targetId', 'tag', 'revision'],
                    properties: {
                      targetId: { type: 'string' },
                      tag: { type: 'null' },
                      revision: {
                        type: 'string',
                        pattern: '^[0-9]+$',
                        description:
                          'Monotonic decimal write revision, including removal.'
                      }
                    }
                  }
                }
              }
            },
            '401': { description: 'Authentication required' },
            '403': { description: 'Scoring permission required' },
            '404': { description: 'Game or target not found' }
          }
        }
      },
      '/games/{gameId}/events': {
        patch: {
          summary:
            "Add every event, with its time, to a game's stored plays (a partial update: a play not named keeps its events)",
          description:
            "For a node administrator. Puts each named play's `playEvents` " +
            '(each pitch, ball in play, base-running and line-up event, each ' +
            "with its `startTime`) on the play an outside scorer's import " +
            "stored at that `atBatIndex`, a final game's included. Nothing " +
            'else is written: the plays, their times, scores, people, runners ' +
            "and credits and the game's status stay as stored, and a play not " +
            'named keeps its events. No statistics rebuild is asked for: the ' +
            'stored statistics stand until the next one, which then counts ' +
            'pitches, called third strikes, wild pitches and balks from the ' +
            'events; event tags follow the events the next time the plays are ' +
            "read. Each event's " +
            '`description` is not stored. The whole body is refused for a game ' +
            'TeamStation scores (409), and for a play the game does not have, ' +
            'a play named twice, or an event that is not a GUMBO play event or ' +
            'has no `startTime` (400).',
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
                  type: 'object',
                  required: ['plays'],
                  properties: {
                    plays: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['atBatIndex', 'playEvents'],
                        properties: {
                          atBatIndex: { type: 'integer' },
                          playEvents: {
                            type: 'array',
                            items: { type: 'object' }
                          }
                        }
                      }
                    }
                  }
                }
              }
            }
          },
          responses: {
            '200': {
              description: 'How many plays and events were written',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['plays', 'events', 'imported'],
                    properties: {
                      plays: { type: 'integer' },
                      events: { type: 'integer' },
                      imported: importedCountsSchema
                    }
                  }
                }
              }
            },
            '400': {
              description:
                'A play the game lacks, or an event that is not timed or not GUMBO'
            },
            '401': { description: 'Authentication required' },
            '403': { description: 'Node administrator required' },
            '404': { description: 'Game not found' },
            '409': { description: 'The game is scored in TeamStation' }
          }
        },
        post: {
          summary: "Replace a game's plays",
          description:
            scoringCompatibility +
            ' ' +
            'One body is the whole set. A play is replaced when its ' +
            '`about.atBatIndex` is already stored, and a stored index that is ' +
            'not in the body is deleted, including a legacy line-score-only ' +
            '`final_score` play, at index 9999 or, in a game with no other ' +
            'plays, at index 0. `source.system` names the sender: ' +
            '`teamstation`, `manual`, or an outside system spelled as an ' +
            "external id's system is, and a post with no `source` or no " +
            '`source.system` counts as an outside one. `teamstation` sets ' +
            '`scoringOwner`. An outside post is stored as `external`, is ' +
            'rejected once that owner is set, and its ' +
            "plays' `result.description` and `playEvents[].description` are " +
            "not stored. A post whose plays carry both teams' scores sets " +
            'the game `final`, and a final game refuses every later post with ' +
            '409, so a game is posted once it is over. Otherwise a ' +
            'game becomes `inProgress` only with a surviving pitch or ball ' +
            'in play; otherwise it is `scheduled`. Cancelled games stay cancelled. ' +
            "The post that stores a game's first plays, whatever its status, " +
            'fixes its fence at the `fenceDistanceFt` it gives, else the one ' +
            'the game resolves to then, so a later division or league change ' +
            'never resizes its plays. ' +
            "The post that first stores anything scored (the first pitch's " +
            '`currentPlay`, a stored play) locks the game\u2019s rules: the ' +
            '`rules` it carries, else what the game resolves to then. A post ' +
            'that leaves the game storing nothing scored (the first pitch ' +
            'taken back) releases them, as a reset does. A later post whose ' +
            '`rules` fold otherwise than the locked ones (the settings, the ' +
            'two home-run limits, a pending choice) is ' +
            "refused with 409 and `details: { stale: true, reason: 'rulesChanged', " +
            'rules }`, `rules` being the locked rules, and writes nothing; one ' +
            'that differs only in the name of its softball set, or carries ' +
            'no `rules`, is accepted. A person\u2019s ' +
            'post whose x-teamstation-protocol is 9 or above, though, ' +
            'carries the rules it was folded with, so one that carries none ' +
            'was folded as Baseball: to a game whose rules do not fold like ' +
            'Baseball (its locked rules, else what it resolves to) it is ' +
            'refused the same way, `rules` being those, and writes and locks ' +
            'nothing. API keys and machine actors post as before. ' +
            'A person\u2019s request whose x-teamstation-protocol is below 9, for a game whose rules do not fold like Baseball (its locked rules, else what it resolves to), receives 503 with reason updateRequired; API keys and machine actors are exempt.' +
            ' ' +
            'The stats builder counts batting and pitching lines from these ' +
            'plays. Every counted play needs `about.inning`, ' +
            '`about.halfInning`, `matchup.pitcher`, `count.outs` and ' +
            '`runners[]`. A plate appearance also needs `matchup.batter` and ' +
            "the batter's own runner entry (`movement.start` null, " +
            '`details.runner` naming the batter). Every runner entry with a ' +
            '`movement` needs `details.runner`, `details.eventType`, and ' +
            '`movement.end` (or null when `movement.isOut` is true). A ' +
            'scoring entry also needs `details.responsiblePitcher` (null, ' +
            'with `details.chargedToTeam` true, for a run charged to the ' +
            'fielding team), ' +
            '`details.earned` and `details.rbi`. A player object may omit ' +
            '`id` (an unmapped opponent); a present `id` must name a ' +
            'TeamStation user. When the last play carries ' +
            '`result.awayScore` and `result.homeScore`, the runs from ' +
            "the 'score' runner entries must equal that score. A play that " +
            'lacks a required field is still stored: the builder marks the ' +
            'game `incomplete` with the reason and leaves any earlier ' +
            '`game_player_stats` rows untouched. **Who may call:** a ' +
            'scorekeeper of either team, set on the team, its division or its ' +
            'league, which every admin of them is, and a site admin. Anybody ' +
            'else who can see the game gets 403. Tagged activity edits that ' +
            'cannot be disambiguated without structured event identities return ' +
            '409 without changing the stored events or assignments. A live ' +
            'post naming a `lineupsBase` that is no longer the game’s lineups ' +
            'digest, because somebody else saved the lineups since the sender ' +
            'read them, is refused with 409 and `details: { stale: true }`, ' +
            'and writes nothing: the sender reads the game again and posts ' +
            'its changes on top of it. A live post naming a `generation` ' +
            'other than the game’s, made before a reset deleted its plays, ' +
            'is refused the same way with `details: { stale: true, ' +
            'generation }`: the sender opens the game again. A post answers ' +
            'every stored play, unless it is a live post and `answer=edits` ' +
            'asks for only what it wrote (`edits`). With `scoringMutation`, ' +
            'the request must include currentPlay (null when none). Live ' +
            'TeamStation scoring requires scoringBase, the observed scoring version. ' +
            'The first accepted write advances that version. Conflicting writes ' +
            'based on a displaced version return the canonical game with ' +
            '`superseded: true`, without changing it, even with `answer=edits`. ' +
            'Retries retain the original identity; reuse with different content ' +
            'is 409. Missing scoringBase is 400. Generation and team checks ' +
            'still precede acceptance. A current-version deliberate Undo remains valid.',
          security: [{ bearer: [] }],
          parameters: [
            gameIdParam,
            scoringFeaturesParam,
            idempotencyKeyParam,
            {
              name: 'answer',
              in: 'query',
              required: false,
              schema: { type: 'string', enum: ['edits'] },
              description:
                'Optional. `edits` answers a live post with its edits: a put ' +
                'of each play it wrote or its tag repair rewrote, a remove of ' +
                'each index it took away, and the at-bat in progress. Left ' +
                'out, a post answers every stored play, as `GET` gives them, ' +
                'as a phone that keeps its own copy of the game asks. A ' +
                'replace post answers every play either way. Any other value ' +
                'is 400.'
            }
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['plays'],
                  properties: {
                    plays: {
                      type: 'array',
                      items: { $ref: '#/components/schemas/GumboPlay' }
                    },
                    source: {
                      type: 'object',
                      properties: {
                        system: {
                          type: 'string',
                          pattern: '^[a-z][a-zA-Z0-9]{0,31}$'
                        }
                      }
                    },
                    mode: {
                      type: 'string',
                      enum: ['replace', 'live'],
                      description:
                        '`replace`, the default, is a finished game arriving ' +
                        'whole. `live` is a game being scored: the plays sent ' +
                        'are written in place and only the indexes in ' +
                        '`remove` are deleted.'
                    },
                    remove: {
                      type: 'array',
                      items: { type: 'integer' },
                      description: 'On a live post: the indexes to delete'
                    },
                    currentPlay: {
                      oneOf: [
                        { $ref: '#/components/schemas/GumboCurrentPlay' },
                        { type: 'null' }
                      ],
                      description:
                        'On a live post: the at-bat in progress, or null ' +
                        'when there is none. Left out, the stored one stays.'
                    },
                    fenceDistanceFt: {
                      type: 'integer',
                      description:
                        "Feet to the fence the plays' distances were sized " +
                        "by: the game's `gameData.venue.fieldInfo.center`, " +
                        'which the plays do not carry. The post that stores ' +
                        "a game's first plays fixes its fence at this one. " +
                        'Anything but whole feet from 1 to 600 is ignored, ' +
                        "and the game's resolved fence is fixed instead."
                    },
                    rules: {
                      $ref: '#/components/schemas/GameRulesForGame',
                      description:
                        'The rules the plays were folded with, as the server ' +
                        'served them for the game. The post that first stores ' +
                        'anything scored locks them; a later post whose rules ' +
                        'fold otherwise is refused 409 with `details.reason` ' +
                        "'rulesChanged' and `details.rules`, the locked rules. " +
                        'Rules that do not read are ignored, as a post without them. ' +
                        'A person\u2019s app at protocol 9 or above sends them ' +
                        'with every post: its post without them is refused ' +
                        'the same way on a game whose rules do not fold like ' +
                        'Baseball.'
                    },
                    scoringMutation: scoringMutationSchema,
                    scoringHistory: {
                      type: 'array',
                      items: { $ref: '#/components/schemas/GumboPlay' },
                      description:
                        'Completed editable scoring ancestry for a stamped delta. Requires scoringBase. History never authorizes replacement of a displaced base. Imported read-only plays are excluded.'
                    },
                    scoringBase: {
                      anyOf: [scoringMutationSchema, { type: 'null' }],
                      description:
                        'Required for live TeamStation scoring. The last observed scoring mutation, or null before any scoring. A changed version returns the canonical game with superseded:true for stamped scoring, or stale 409 for lineup-only reconciliation. Device timestamps do not choose a conflicting winner.'
                    },
                    lineupsBase: {
                      type: 'string',
                      description:
                        'On a live post: the `lineupsDigest` the sender last ' +
                        'read or was answered with. Left out, the post is ' +
                        'not checked against the lineups.'
                    },
                    generation: {
                      type: 'integer',
                      description:
                        'On a live post: the play generation the sender ' +
                        'opened the game on. Once the game has been reset ' +
                        'since, the post is refused with 409 and `details: ' +
                        '{ stale: true, generation }`. Left out, the post is ' +
                        'not checked against it.'
                    }
                  }
                }
              }
            }
          },
          responses: {
            200: {
              description:
                'Every stored play, in atBatIndex order, or on a live post ' +
                'with `answer=edits` only its edits. A live post sent again ' +
                'under its `Idempotency-Key` answers every stored play: as ' +
                'puts in its edits, when it asked for them. A put of a play ' +
                'its sender already holds changes nothing.',
              content: {
                'application/json': {
                  schema: {
                    oneOf: [
                      {
                        type: 'object',
                        required: [
                          'plays',
                          'currentPlay',
                          'playsDigest',
                          'lineupsDigest'
                        ],
                        properties: {
                          plays: {
                            type: 'array',
                            items: { $ref: '#/components/schemas/WirePlayRow' }
                          },
                          ...postedDigests
                        }
                      },
                      {
                        type: 'object',
                        required: [
                          'edits',
                          'currentPlay',
                          'playsDigest',
                          'priorPlaysDigest',
                          'lineupsDigest',
                          'generation'
                        ],
                        properties: {
                          edits: {
                            type: 'array',
                            description:
                              'A put of each play the post wrote or its tag ' +
                              'repair rewrote, in atBatIndex order, then a ' +
                              'remove of each index it took away.',
                            items: {
                              oneOf: [
                                {
                                  type: 'object',
                                  required: ['op', 'play'],
                                  properties: {
                                    op: { type: 'string', enum: ['put'] },
                                    play: {
                                      $ref: '#/components/schemas/WirePlayRow'
                                    }
                                  }
                                },
                                {
                                  type: 'object',
                                  required: ['op', 'atBatIndex'],
                                  properties: {
                                    op: { type: 'string', enum: ['remove'] },
                                    atBatIndex: { type: 'integer' }
                                  }
                                }
                              ]
                            }
                          },
                          ...postedDigests
                        }
                      }
                    ]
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
        },
        get: {
          summary:
            "A game's plays, or with `play` only what scoring its next play needs",
          description:
            'The stored plays in `atBatIndex` order. With `play`, what the next live post of the game follows on from, and that play alone, however long the game is. ' +
            scoringCompatibility +
            ' Every replay read (this one, and a box-score read with view=playback) requires x-teamstation-protocol 7 or newer; an older or missing version receives 503 with reason replayOutdated, before the game is read. API keys and machine actors are exempt from that protocol-version check. ' +
            'A person\u2019s request whose x-teamstation-protocol is below 9, for a game whose rules do not fold like Baseball (its locked rules, else what it resolves to), receives 503 with reason updateRequired; API keys and machine actors are exempt.',
          security: [{ bearer: [] }],
          parameters: [
            gameIdParam,
            scoringFeaturesParam,
            {
              name: 'x-teamstation-protocol',
              in: 'header',
              required: false,
              schema: { type: 'integer' },
              description: `Version 7 or newer for every replay read (events, and box-score with view=playback); older or missing versions receive 503 replayOutdated before the game is read; ${MINIMUM_GAME_RULES_PROTOCOL} or newer for a game whose rules do not fold like Baseball. API keys and machine actors are exempt.`
            },
            {
              name: 'play',
              in: 'query',
              required: false,
              schema: {
                oneOf: [
                  { type: 'string', enum: ['last'] },
                  { type: 'integer', minimum: 0 }
                ]
              },
              description:
                'Optional. `last`, or a play’s `atBatIndex`: answers ' +
                '`scoringMutation`, `generation`, `lineupsDigest` and ' +
                '`currentPlay`, all that a live post names or follows on ' +
                'from, and in `plays` only the last stored play, or the one ' +
                'at that index (none when there is no such play). ' +
                '`playsDigest`, `namesDigest`, `scoringAuthorship` and ' +
                '`swap`, which are of the whole game, are left out, and ' +
                '`lineupsDigest` is null for a game whose plays no live post ' +
                'wrote. Left out, every play is answered. Any other value ' +
                'is 400.'
            }
          ],
          responses: {
            200: {
              description:
                '{ plays: [{ id, gameId, gumbo }], currentPlay, ' +
                'playsDigest, namesDigest, lineupsDigest }: `gumbo` is a ' +
                '`GumboPlay`, ' +
                '`currentPlay` a `GumboCurrentPlay` or null, `playsDigest` a ' +
                'digest of both, as a live post answers it and the game ' +
                "socket's `playEdits` changes carry it, and `lineupsDigest` the " +
                "digest the game keeps of both sides' lineups, which a live " +
                'post names as its `lineupsBase`, `generation` the ' +
                'game’s play generation, one more after each reset, and ' +
                '`swap` what swapping home and away does: `swap` before the ' +
                'first pitch, `reset` once TeamStation scored a play, and ' +
                '`scoredElsewhere` for a game it cannot swap, and `withdrawn` ' +
                'for a game a team withdrew from, which is never swapped. ' +
                '`halves`, present only when not empty, lists the teams whose ' +
                "players' first and last names this read carries (those whose " +
                'lineups the reader may save); a read without it is named as ' +
                "the game socket's `playEdits` are, and only such a read has " +
                'them applied to it. `namesDigest` is a digest of the names ' +
                'and formats the plays are named from, as every `playEdits` ' +
                'change carries it (null on a change that says only to read ' +
                'again and names none): a player can be named otherwise with ' +
                'nothing written, as when an add holding them on another team ' +
                'lapses, so a change naming another digest is not applied to ' +
                'this read, and the game is read again. The plays name every ' +
                'player as the public reads them; `readerNames`, present only ' +
                'when not empty, gives by gumbo id the full name of each of ' +
                "the game's players the reader may read in full, and a post's " +
                'answer of every play carries it too',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['plays', 'currentPlay', 'lineupsDigest'],
                    properties: {
                      plays: {
                        type: 'array',
                        items: {
                          type: 'object',
                          required: ['id', 'gameId', 'gumbo'],
                          properties: {
                            id: { type: 'string' },
                            gameId: { type: 'string' },
                            gumbo: { $ref: '#/components/schemas/GumboPlay' }
                          }
                        }
                      },
                      currentPlay: {
                        oneOf: [
                          { $ref: '#/components/schemas/GumboCurrentPlay' },
                          { type: 'null' }
                        ]
                      },
                      playsDigest: {
                        type: 'string',
                        description: 'Always there, unless `play` is given'
                      },
                      namesDigest: { type: 'string' },
                      scoringMutation: scoringMutationSchema,
                      scoringAuthorship: scoringAuthorshipSchema,
                      lineupsDigest: {
                        type: ['string', 'null'],
                        description: 'Null only with `play`'
                      },
                      generation: { type: 'integer' },
                      swap: {
                        type: 'string',
                        enum: ['swap', 'reset', 'scoredElsewhere', 'withdrawn']
                      },
                      halves: { type: 'array', items: { type: 'string' } },
                      readerNames: {
                        type: 'object',
                        additionalProperties: { type: 'string' }
                      }
                    }
                  }
                }
              }
            },
            400: errorResponse,
            401: errorResponse,
            404: errorResponse,
            409: errorResponse,
            503: errorResponse
          }
        }
      },
      '/teams/{teamId}/default-lineup': {
        get: {
          summary: "A team's default lineup",
          description:
            'The starting lineup of the last game scored in TeamStation that ' +
            'began with a different one, the game it came from and when it ' +
            'was taken. The first live post after which a game has begun ' +
            "takes each side's starting lineup as its team's default, unless " +
            'the default already has the same order and fielders; undone ' +
            'back to before its first pitch, the game takes the lineup it ' +
            'begins with next. Substitutions, replace posts and outside ' +
            'posts never change it. The scoring screen starts a new game ' +
            'from it. The default keeps ids: each player with one is named ' +
            "by his account's short name among the team's roster as it reads " +
            'now. Needs somebody who can see the team; 404 for anybody else.',
          security: [{ bearer: [] }],
          parameters: [teamIdParam],
          responses: {
            200: {
              description: 'The default, or all three null',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/DefaultLineup' }
                }
              }
            },
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/games/{gameId}/unroster': {
        put: {
          summary: 'Change one roster player’s availability for this game',
          description:
            'Only a coach or assistant of the selected side may toggle a team player. Off removes the player from lineup and defense options and current placements; on restores the option without placing the player. Guests cannot be toggled. The exclusion and lineup changes commit together, and a play awaiting its result refuses the change. Repeating the current value is idempotent.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['side', 'userId', 'rostered'],
                  properties: {
                    side: { type: 'string', enum: ['away', 'home'] },
                    userId: userIdSchema,
                    rostered: { type: 'boolean' }
                  }
                }
              }
            }
          },
          responses: {
            200: {
              description: 'The game’s unrostered lists',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['away', 'home'],
                    properties: {
                      away: {
                        type: 'array',
                        uniqueItems: true,
                        items: { type: 'integer' }
                      },
                      home: {
                        type: 'array',
                        uniqueItems: true,
                        items: { type: 'integer' }
                      }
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
      '/games/{gameId}/guests/external': {
        post: {
          summary: "Seat an outside scorer's players who have no account",
          description:
            'Each entry names a player an outside scorer names by its own id. ' +
            'The account that holds that external id is used, else one that cannot sign in is made ' +
            'under it, once, and reused for every game the player plays. Unless already on that ' +
            "side's roster, the player becomes a guest of that side. A final game takes them: no play " +
            'changes. A node administrator, a roster manager of the side or a scorekeeper of either ' +
            'team may call it; anybody else is 403. An entry for somebody who plays for the other side ' +
            'is answered with `refused` and not seated.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['guests'],
                  properties: {
                    guests: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['side', 'externalId'],
                        properties: {
                          side: { type: 'string', enum: ['away', 'home'] },
                          externalId: {
                            type: 'object',
                            required: ['system', 'kind', 'id'],
                            properties: {
                              system: { type: 'string' },
                              kind: { type: 'string' },
                              id: { type: 'string' }
                            }
                          },
                          firstName: { type: 'string' },
                          lastName: { type: 'string' },
                          jersey: { type: 'string' }
                        }
                      }
                    }
                  }
                }
              }
            }
          },
          responses: {
            '200': {
              description: 'Each entry as seated, in order',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['guests'],
                    properties: {
                      guests: {
                        type: 'array',
                        items: {
                          type: 'object',
                          required: ['externalId', 'created'],
                          properties: {
                            externalId: { type: 'object' },
                            userId: { type: 'string' },
                            gumboId: { type: 'integer' },
                            created: { type: 'boolean' },
                            refused: { type: 'string' }
                          }
                        }
                      }
                    }
                  }
                }
              }
            },
            '403': {
              description: 'The caller may not add players to that side'
            },
            '404': { description: 'No such game' }
          }
        }
      },
      '/games/{gameId}/guest-players': {
        post: {
          summary: 'Create a persistent player for one game',
          description:
            'A roster manager for the selected side or a scorekeeper of either ' +
            'game team creates a guest with no ' +
            'login, email or team membership. The returned identity is appended ' +
            'to that side of GameDetail.guests before the client adds the player ' +
            'to its lineup. GameDetail.guestPlayers returns the saved guest details on reopen. Final, cancelled or unresolved plays refuse creation. ' +
            'With `{ side, userId, jersey?, positions?, teamId? }` instead, an existing player ' +
            '(one `GET /users?forTeam=` lists) joins this side for this game only, as a pool ' +
            'player: 201 with their entry and `notice` (`requestId`, and `told`: guardians, ' +
            'player or coaches) when their side was told, or ' +
            '202 `{ pending: { requestId } }` when their side must accept first. Any other key ' +
            'beside `userId` is 400; a player already on either team, a guest of either side, or ' +
            'somebody who has played for the other team in this game is 409.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: [
                    'side',
                    'firstName',
                    'lastName',
                    'jersey',
                    'positions',
                    'bats',
                    'throws'
                  ],
                  properties: {
                    side: { type: 'string', enum: ['away', 'home'] },
                    teamId: {
                      type: 'string',
                      description:
                        'The team the caller means; 409 when the side holds another, as after a swap of home and away'
                    },
                    firstName: {
                      type: 'string',
                      maxLength: PLAYER_NAME_MAX_LENGTH
                    },
                    lastName: {
                      type: 'string',
                      maxLength: PLAYER_NAME_MAX_LENGTH
                    },
                    jersey: {
                      type: 'string',
                      nullable: true,
                      maxLength: JERSEY_MAX_LENGTH
                    },
                    positions: {
                      type: 'array',
                      items: {
                        type: 'string',
                        enum: [...STORED_PLAYER_POSITIONS]
                      }
                    },
                    bats: {
                      type: 'string',
                      nullable: true,
                      enum: ['left', 'right', 'switch']
                    },
                    throws: {
                      type: 'string',
                      nullable: true,
                      enum: ['left', 'right']
                    }
                  }
                }
              }
            }
          },
          responses: {
            201: {
              description: 'The saved guest',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/RosterEntry' }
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
      '/games/{gameId}/guest-players/{userId}': {
        put: {
          summary: "Correct a game-only player's name",
          description:
            "Renames the guest's account (first, last and display name), so " +
            'every read of every game names him anew; no stored play ' +
            'changes, and nothing else does: a lineup save never renames a ' +
            "guest. The caller may save the lineup of the guest's side (that " +
            "team's coach or an assistant, or a scorekeeper of either team); anybody " +
            'else, and a guest whose account can sign in, get 403. Somebody ' +
            'who is no guest of this game, a merged account and a deleted ' +
            'one get 404. Save Rosters sends it for each game-only player ' +
            'whose name the roster editor corrected, before saving the ' +
            'lineup; offline it waits in the outbox ahead of that save.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam, userIdParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['firstName', 'lastName'],
                  description: 'At least one part is not empty.',
                  properties: {
                    firstName: {
                      type: 'string',
                      maxLength: PLAYER_NAME_MAX_LENGTH
                    },
                    lastName: {
                      type: 'string',
                      maxLength: PLAYER_NAME_MAX_LENGTH
                    }
                  }
                }
              }
            }
          },
          responses: {
            200: {
              description: 'The guest, named anew',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/RosterEntry' }
                }
              }
            },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/games/{gameId}/lineups': {
        get: {
          summary: "Both sides' lineups in a game",
          description:
            'Read from the stored plays and the at-bat in progress: the ' +
            'lineup each side began with, every substitution the stored ' +
            'Gumbo announces, in game order, and the lineup as it stands, ' +
            'with the `digest` the game keeps of them. A game TeamStation ' +
            'did not score has only the substitutions its plays carry. ' +
            'Needs somebody who can see the game; 404 for anybody else.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam],
          responses: {
            200: {
              description: '{ away, home, digest }',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/GameLineups' }
                }
              }
            },
            401: errorResponse,
            404: errorResponse
          }
        },
        post: {
          summary: "Save one side's lineup in a game",
          description:
            "One side's players, batting order and defence, as its head " +
            'coach sets them between plays. The players are named by who ' +
            'they are: `gumboId`, including persisted game guests. ' +
            'Every other number is an ' +
            'index into `players`. The game is replayed as the scoring ' +
            'screen replays it, the lineup is applied as a scorer’s roster ' +
            'change, followed by a pinch runner who keeps the batting order ' +
            'for each of `runners`, and what that changes is saved as a ' +
            'scorer’s live post is. The other side cannot change. A save ' +
            'with nothing to change writes nothing. A save before the game ' +
            'begins leaves a scheduled game scheduled. A game with no record ' +
            'yet opens as the caller’s own scoring screen would open it: ' +
            "each team's default lineup arranges its side only when the " +
            'caller may see that team, and its roster order does otherwise. ' +
            'The answer’s `digest` is the one this save left, read as it was ' +
            'written, or the one it found when it changed nothing. `base` is the ' +
            '`digest` the caller last read; it is not compared, and the ' +
            'last save wins. **Who may call:** a coach or an assistant of the ' +
            'side’s team (either flag, or an admin of the team) or a ' +
            'scorekeeper of either team, and a site admin. ' +
            'Anybody else who can see the game gets 403; a game the caller ' +
            'cannot see, 404. A change the game cannot take now (a play to ' +
            'finish first, a game over) is 409 with its reason, and one it ' +
            'cannot take at all, or an index past `players`, 400. A game ' +
            'that keeps changing while the save replays it answers 409 ' +
            'after three tries, with `details: { retry: true }`: the same ' +
            'save sent again can go.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam, idempotencyKeyParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: [
                    'side',
                    'base',
                    'players',
                    'battingOrder',
                    'defense'
                  ],
                  properties: {
                    side: { type: 'string', enum: ['away', 'home'] },
                    base: {
                      type: 'string',
                      description: 'The lineups `digest` the caller last read'
                    },
                    players: {
                      type: 'array',
                      description: "Every player on the side's roster",
                      items: {
                        type: 'object',
                        required: ['gumboId', 'fullName', 'jersey'],
                        properties: {
                          gumboId: {
                            type: 'integer',
                            minimum: 1,
                            maximum: 9007199254740991
                          },
                          fullName: { type: 'string' },
                          jersey: { type: 'string' }
                        }
                      }
                    },
                    battingOrder: {
                      type: 'array',
                      items: { type: 'integer', minimum: -1 },
                      description:
                        'Indexes into `players`, leadoff first; -1 is an ' +
                        'empty spot, which takes an automatic out under ' +
                        'rules that have one'
                    },
                    defense: {
                      type: 'object',
                      description:
                        'Each position held, P, C, 1B, 2B, SS, 3B, LF, CF ' +
                        'or RF, or SF (the short fielder) in a game whose ' +
                        'rules field ten, ' +
                        'and the index into `players` of who plays it',
                      additionalProperties: { type: 'integer', minimum: 0 }
                    },
                    selfPitch: {
                      type: 'boolean',
                      description:
                        'Whether the team pitches to itself, with nobody at ' +
                        'P in `defense`: 400 beside a player at P, and under ' +
                        "Baseball's rules. False ends it. Left out, a team " +
                        'that pitches to itself goes on doing so unless ' +
                        '`defense` names somebody at P.'
                    },
                    nextBatter: {
                      type: 'integer',
                      minimum: 0,
                      description:
                        'Who bats next, when it is not the batter due: a ' +
                        'pinch hitter'
                    },
                    runners: {
                      type: 'array',
                      description:
                        'Pinch runners who keep the batting order, each on ' +
                        'the base of the runner he runs for',
                      items: {
                        type: 'object',
                        required: ['base', 'player'],
                        properties: {
                          base: { type: 'string', enum: ['1B', '2B', '3B'] },
                          player: { type: 'integer', minimum: 0 }
                        }
                      }
                    },
                    generation: {
                      type: 'integer',
                      minimum: 0,
                      description:
                        'The play generation the saver opened the game on. ' +
                        'A game reset since refuses the save with 409 and ' +
                        '`details: { stale: true, generation }`.'
                    },
                    changedAt: {
                      type: 'string',
                      format: 'date-time',
                      description:
                        'When the change was made. The side’s lineup ' +
                        'change is stored at that time (never later than ' +
                        'now), and a change of the same side already ' +
                        'stored with a later time refuses the save with 409 ' +
                        'and `details: { stale: true, newer: true }`: the ' +
                        'latest creation time wins.'
                    }
                  }
                }
              }
            }
          },
          responses: {
            200: {
              description: "Both sides' lineups as they now stand",
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/GameLineups' }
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
      '/games/{gameId}/dj': {
        get: {
          summary: "Both sides' batters and walk-up songs, for DJ Game",
          description:
            "Each side's batters in order, with each one's walk-up song on " +
            "that team (a placeholder has none). The order is the game's " +
            'own current lineup once TeamStation has a record of it, the ' +
            "team's default before that, and otherwise the team's players " +
            'by jersey number, then name. `canEditWalkUp` is whether the ' +
            "caller keeps that team's songs. `atBat` is the plate appearance " +
            'in progress: `side` is `away` in the top of an inning and `home` ' +
            'in the bottom, and `userId` is the batter, or null for a guest. ' +
            '`atBat` is null when no plate appearance is in progress. Needs ' +
            'somebody who can see the game; 404 for anybody else.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam],
          responses: {
            200: {
              description: '{ away, home }',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['away', 'home', 'atBat'],
                    properties: {
                      away: { $ref: '#/components/schemas/DjSide' },
                      home: { $ref: '#/components/schemas/DjSide' },
                      atBat: {
                        description:
                          'The plate appearance in progress, or null.',
                        oneOf: [
                          {
                            type: 'object',
                            required: ['side', 'userId'],
                            properties: {
                              side: { enum: ['away', 'home'] },
                              userId: {
                                oneOf: [userIdSchema, { type: 'null' }]
                              }
                            }
                          },
                          { type: 'null' }
                        ]
                      }
                    }
                  }
                }
              }
            },
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/games/{gameId}/scoreboard-overlay': {
        get: {
          summary: "Whether a game's board shows over its videos, and where",
          description:
            "Shown for a game starting at or after the node's overlay start date, 00:00 UTC; times are compared in UTC. The placements are the node's settings, as fractions of the video from its top-left.",
          security: [{ bearer: [] }],
          parameters: [
            {
              name: 'gameId',
              in: 'path',
              required: true,
              schema: { type: 'string' }
            }
          ],
          responses: {
            200: {
              description: "The game's overlay",
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['show', 'single', 'landscape', 'portraitHeight'],
                    properties: {
                      show: { type: 'boolean' },
                      single: {
                        type: 'object',
                        additionalProperties: false,
                        required: ['x', 'y', 'height'],
                        properties: {
                          x: {
                            type: 'number',
                            minimum: 0,
                            exclusiveMaximum: 1
                          },
                          y: {
                            type: 'number',
                            minimum: 0,
                            exclusiveMaximum: 1
                          },
                          height: {
                            type: 'number',
                            exclusiveMinimum: 0,
                            maximum: 1
                          }
                        }
                      },
                      landscape: {
                        type: 'object',
                        additionalProperties: false,
                        required: ['x', 'y', 'height'],
                        properties: {
                          x: {
                            type: 'number',
                            minimum: 0,
                            exclusiveMaximum: 1
                          },
                          y: {
                            type: 'number',
                            minimum: 0,
                            exclusiveMaximum: 1
                          },
                          height: {
                            type: 'number',
                            exclusiveMinimum: 0,
                            maximum: 1
                          }
                        }
                      },
                      tvLandscape: {
                        type: 'object',
                        description:
                          'TV-only four-angle placement; older responses use the default.',
                        additionalProperties: false,
                        required: ['x', 'y', 'height'],
                        properties: {
                          x: {
                            type: 'number',
                            minimum: 0,
                            exclusiveMaximum: 1
                          },
                          y: {
                            type: 'number',
                            minimum: 0,
                            exclusiveMaximum: 1
                          },
                          height: {
                            type: 'number',
                            exclusiveMinimum: 0,
                            maximum: 1
                          }
                        }
                      },
                      portraitHeight: {
                        type: 'number',
                        exclusiveMinimum: 0,
                        maximum: 1
                      }
                    }
                  }
                }
              }
            },
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/games/{gameId}/scoreboard-timeline': {
        get: {
          summary: "A game's scoreboard at every moment",
          description:
            '`{ version, steps }`. Each step is `{ at, state }`: `state` is ' +
            'the board as it was drawn, `ScoreState` with every override ' +
            'applied, from `at` (epoch ms, on the server clock) until the next ' +
            "step. It is rebuilt from the game's stored plays, each scoring " +
            'action at the time it was taken (a play scored before actions ' +
            'carried times puts its actions at its own end), the score of the ' +
            'last play that had ended, and the scoreboard log of every other ' +
            'change: the publisher, the pitch-speed hold and the override ' +
            'dashboard. `version` changes whenever any of those does. A game ' +
            'with nothing on its board has no steps. 404 when there is no such ' +
            'game; 403 `membersOnly` for somebody who cannot see it. Read ' +
            'from the database alone, so it answers long after the live ' +
            'scoreboard has closed.',
          security: [{ bearer: [] }],
          parameters: [
            gameIdParam,
            {
              name: 'from',
              in: 'query',
              schema: { type: 'integer', minimum: 0 },
              description:
                'Epoch ms. Steps before it are left out, except the one in effect at it. Omitted, from the first step.'
            },
            {
              name: 'to',
              in: 'query',
              schema: { type: 'integer', minimum: 0 },
              description:
                'Epoch ms. Steps after it are left out. Omitted, to the last step. 400 when it is before `from`.'
            }
          ],
          responses: {
            200: { description: '`{ version, steps: [{ at, state }] }`' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/games/{gameId}/line-score': {
        get: {
          summary: "A game's line score at every moment, from its events",
          description:
            '`{ version, teams, steps }`. `teams` is `{ away, home }`, the ' +
            "game's team names. Each step is `{ at, line }`: `line` is " +
            '`{ away, home }`, each `{ innings, r, h, e }`, from `at` (epoch ' +
            'ms, on the server clock) until the next step. `innings[i]` is ' +
            "the side's runs in inning `i + 1`, null for a half not started; " +
            '`h` and `e` are null when the plays cannot say. It is rebuilt ' +
            "from the game's stored plays and the play in progress alone, " +
            'each scoring action at the time it was taken (a play scored ' +
            'before actions carried times puts its actions at its own end, ' +
            'and a play imported before TeamStation scored at its end), and ' +
            'never from the scoreboard log or the overrides. A game with no ' +
            'events has no steps. `version` changes whenever the events or ' +
            'the team names do. 404 when there is no such game; 403 ' +
            '`membersOnly` for somebody who cannot see it.',
          security: [{ bearer: [] }],
          parameters: [
            gameIdParam,
            {
              name: 'at',
              in: 'query',
              schema: { type: 'integer', minimum: 0 },
              description:
                'Epoch ms. Only the step in effect at that instant, or none before the first event. Omitted, every step (or the window `from` and `to` give). 400 with `from` or `to`.'
            },
            {
              name: 'from',
              in: 'query',
              schema: { type: 'integer', minimum: 0 },
              description:
                'Epoch ms. Steps before it are left out, except the one in effect at it. Omitted, from the first step.'
            },
            {
              name: 'to',
              in: 'query',
              schema: { type: 'integer', minimum: 0 },
              description:
                'Epoch ms. Steps after it are left out. Omitted, to the last step. 400 when it is before `from`.'
            }
          ],
          responses: {
            200: {
              description:
                '`{ version, teams: { away, home }, steps: [{ at, line }] }`'
            },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/games/{gameId}/halves': {
        get: {
          summary: 'One outcome per half inning',
          description:
            '`inning`, `half`, `awayScore`, `homeScore`, `outs`, and `runs`. ' +
            'Read off the stored plays. A play with no half is omitted.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam],
          responses: {
            200: { description: '{ halves: [ ... ] }' },
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/games/{gameId}/reopen': {
        post: {
          summary: 'Reopen a finished game to score it again',
          description:
            'For a scorekeeper of either team. What the call does is the ' +
            '`reopen.effect` `GET /games/{gameId}/scheduling` answers, and ' +
            'the body must name it. `undo`: TeamStation scored the game, and ' +
            'End Game is taken off its plays. `scoreOnly`: the game holds a ' +
            'score and no play, and the score carries into scoring, one ' +
            '`score_correction`, its `result.carried` true, for each ' +
            'half-inning of its line score. ' +
            '`deletePlays`: every play came from an outside scorer. The plays ' +
            'and tags are archived and deleted, and the score carries in the ' +
            'same way. A carried score puts the game on a new play ' +
            'generation, so a post made on the old plays is refused. A game ' +
            'that no longer matches the body is refused with 409 "This ' +
            'game\'s plays changed. Open it again.", and a cancelled, ' +
            'withdrawn or forfeited game with 409. A game that is not final ' +
            'is answered as it stands, `reopened` false, and nothing is ' +
            'written. The same `Idempotency-Key` sent again is answered as it ' +
            'was first.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['effect', 'playsDigest', 'generation'],
                  properties: {
                    effect: {
                      type: 'string',
                      enum: ['undo', 'scoreOnly', 'deletePlays']
                    },
                    playsDigest: {
                      type: 'string',
                      description:
                        'The plays the caller was shown; must match for ' +
                        '`deletePlays`.'
                    },
                    generation: {
                      type: 'integer',
                      description:
                        'The play generation the caller was shown; must ' +
                        'match for `deletePlays`.'
                    }
                  }
                }
              }
            }
          },
          responses: {
            200: {
              description:
                'The game’s status and play generation now, and whether this ' +
                'call reopened it',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['status', 'generation', 'reopened'],
                    properties: {
                      status: { type: 'string' },
                      generation: { type: 'integer' },
                      reopened: { type: 'boolean' }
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
      '/games/{gameId}/swap-sides': {
        post: {
          summary: 'Swap home and away, resetting a begun game',
          description:
            'For a scorekeeper of either team, from the scoring screen. ' +
            'Before the first pitch only the teams and scores exchange: ' +
            'lineups, guests and unavailable players are kept by team and ' +
            'follow it. The lineups digest changes, so a post built on the ' +
            'old sides is refused as stale. What the call does is the `swap` ' +
            '`GET /games/{gameId}/events` answers, which also carries `modelNames` ' +
            'for a reader who may dictate about a team: each player by gumbo id, ' +
            'first name and last initial, never drawn. `swap`: an at-bat of ' +
            'lineups only, or none, and no play: the teams exchange. ' +
            '`reset`: a play or an at-bat TeamStation scored. The game is ' +
            'reset first, and the body must name the `playsDigest` and ' +
            '`generation` its caller read, or the call is refused with 409 ' +
            '"This game\'s plays changed. Open it again."; a body naming ' +
            'neither, as an app not yet updated sends, is refused with 409 ' +
            '"Home and away can be swapped only before the first pitch". ' +
            'Every play and tag is archived and deleted, the game goes back ' +
            'to its lineups at the first pitch, scheduled (a cancelled game ' +
            'stays cancelled) with no scores, and its play generation goes ' +
            'up one, so a post made on the old plays is refused. ' +
            '`scoredElsewhere` (a play or at-bat TeamStation did not score, ' +
            'or a game under way or final with nothing it scored) and ' +
            '`withdrawn` are refused with 409. The body names the ' +
            'sides the caller read: sent again once they are exchanged, the ' +
            'call answers them and changes nothing; on other sides it is ' +
            'refused with 409.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['homeTeamId', 'awayTeamId'],
                  properties: {
                    homeTeamId: { type: 'string' },
                    awayTeamId: { type: 'string' },
                    playsDigest: {
                      type: 'string',
                      description:
                        'The plays the caller confirmed losing; required to ' +
                        'reset a begun game.'
                    },
                    generation: {
                      type: 'integer',
                      description:
                        'The play generation the caller read; required to ' +
                        'reset a begun game.'
                    }
                  }
                }
              }
            }
          },
          responses: {
            200: {
              description:
                'The game’s teams after the swap, its play generation, ' +
                'the at-bats and innings a reset deleted (none for a swap ' +
                'before the first pitch, or one already made), and the ' +
                '`lineupsDigest` the new sides have as the swap commits: the ' +
                '`lineupsBase` of the first post built on the swapped lineups',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: [
                      'homeTeamId',
                      'awayTeamId',
                      'generation',
                      'reset',
                      'lineupsDigest'
                    ],
                    properties: {
                      homeTeamId: { type: 'string' },
                      awayTeamId: { type: 'string' },
                      generation: { type: 'integer' },
                      lineupsDigest: { type: 'string' },
                      reset: {
                        type: 'object',
                        required: ['atBats', 'innings'],
                        properties: {
                          atBats: { type: 'integer' },
                          innings: { type: 'integer' }
                        }
                      }
                    }
                  }
                }
              }
            },
            401: errorResponse,
            403: errorResponse,
            404: errorResponse,
            409: errorResponse
          }
        }
      },
      '/admin/test-error': {
        post: {
          summary: 'Fail on purpose, to prove crash reporting works',
          description:
            'Site administrators only. The handler throws, as an unplanned ' +
            'bug would, so the request travels the ordinary error path: the ' +
            'reply is `internal`, and the error is reported with the ' +
            "administrator's account id.",
          security: [{ bearer: [] }],
          responses: {
            401: { description: 'Not signed in' },
            403: { description: 'Not a site administrator' },
            500: { description: 'Always, by design' }
          }
        }
      },
      '/analytics/events': {
        post: {
          summary: 'Record explicit private product events',
          description:
            'Up to 50 compact JSON records (64 KiB) as a JSON array or application/x-ndjson. Unknown fields and chat content are rejected. Identity comes from authentication. Anonymous intake permits public session, navigation, signup and failed-login events only. Repeated event ID and timestamp pairs are idempotent.',
          responses: {
            202: { description: 'Durably accepted' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            413: errorResponse,
            429: errorResponse
          }
        }
      },
      '/admin/analytics/query': {
        post: {
          summary: 'Read analytics with restricted SQL',
          description:
            'Administrator-only body {sql, parameters?}. One SELECT from analytics.events; aggregates, date_trunc, grouping and approved properties->> extraction are supported. Other tables, subqueries, joins, writes, locking and unapproved functions are rejected. A separate restricted reader enforces a two-second timeout and at most 1,000 rows / 1 MiB. Returns {rows,truncated}.',
          security: [{ bearer: [] }],
          responses: {
            200: { description: 'Bounded analytics result' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            503: errorResponse
          }
        }
      },
      '/games/{gameId}/box-score': {
        get: {
          summary: "A game's totals or historical playback statistics",
          description:
            'Added up from the stored stat lines, one row per player per ' +
            "game. The stats builder writes them whenever the game's plays " +
            'change. `stats` is where that build stands: `none` when nothing ' +
            'has asked for this game yet, `pending` while a build is owed, ' +
            '`built` when the lines match the plays, `incomplete` when a ' +
            'required Gumbo field is missing (with `detail` naming the play ' +
            'and field), or `failed` after a build threw. A game with no ' +
            'lines yet has empty `batting` and `pitching`. A withdrawn ' +
            "batting line (a rejected add's part in the game, `userId` null " +
            'under a placeholder name) has `standsFor`, the gumbo id of the ' +
            'batter it stands in for in this game, so a batting order that ' +
            'still names him shows the line instead; every other line has ' +
            '`standsFor` null. `gumboIds` are the ids a line goes by in the ' +
            "game's plays. Anybody signed in " +
            'who is a member of neither team is answered 403 `membersOnly`. ' +
            '`view=playback` returns one coherent historical scoring revision: ' +
            '`board` (version and timestamped scoreboard states), `line` ' +
            '(version, team names and timestamped inning lines), `initial` ' +
            '(the native pregame box or null), `boxes` (timestamped player ' +
            'statistics or an availability message; each box carries `statFlags`, `hitBatter` false where the game\u2019s rules count a hit batter as a ball or a strike, so its HBP column is hidden), and `source` (authorized ' +
            'plays, currentPlay and generation for replay, named as the public ' +
            'reads them), with `readerNames` (gumbo id to full name) for the ' +
            'players the caller may read in full, as the events read answers ' +
            'it. Imported plays ' +
            'are supported. Missing detail does not hide available inning ' +
            'scores. Native box steps also identify their atBatIndex and ' +
            'actionIndex so replay can distinguish actions at the same time. ' +
            'Historical bounds select only steps already in effect; a window ' +
            'includes its predecessor. Source documents remain whole for replay. ' +
            'Every replay read (playback here, and the events read) requires ' +
            'x-teamstation-protocol 7 or newer; older or missing versions receive ' +
            '503 with reason replayOutdated, before the game is read. Playback also requires the scoring capabilities used by its source records. ' +
            runnerChainCompatibility +
            ' ' +
            keptBasesCompatibility +
            ' A reader missing a required scoring capability receives 503 with reason updateRequired. ' +
            'API keys and machine actors are exempt. Rendered board and line views remain compatible. ' +
            'A person\u2019s request whose x-teamstation-protocol is below 9, for a game whose rules do not fold like Baseball (its locked rules, else what it resolves to), receives 503 with reason updateRequired; API keys and machine actors are exempt.' +
            ' ' +
            'No query preserves the totals response used by installed clients. ' +
            'Without `view`, the answer also carries `statFlags`, which counts the game\u2019s locked rules keep (stealing, hitBatter, bunting, balk, wildPitch, illegalPitch, homeRunLimit, mba), and `teamLines`, a row per side `{ teamId, r, er, autoOuts }` of the runs charged to the fielding team rather than a pitcher (empty before the game is built). ' +
            'Batting lines carry `hrx` (home runs over the limit, each an at-bat and an out), and pitching lines `ilp` (illegal pitches); each is 0 on a game that has none. ' +
            'Each pitching line has `lbfp`, the pitch count at the first pitch to the last batter, null where the line is two rows\u2019 or the pitches are not all recorded.',
          security: [{ bearer: [] }],
          parameters: [
            gameIdParam,
            scoringFeaturesParam,
            {
              name: 'x-teamstation-protocol',
              in: 'header',
              required: false,
              description:
                'Playback (replay source) requires version 7 or newer, as every replay read (events, and box-score with view=playback) does; older or missing versions receive 503 replayOutdated before the game is read. API keys and machine actors are exempt.',
              schema: { type: 'integer' }
            },
            {
              name: 'view',
              in: 'query',
              required: false,
              description:
                'Omitted: final/current totals. playback: full historical scoring revision. board or line: only that timeline for video overlays.',
              schema: { type: 'string', enum: ['playback', 'board', 'line'] }
            },
            ...['at', 'from', 'to'].map(name => ({
              name,
              in: 'query',
              required: false,
              description:
                'Optional non-negative integer wall-clock milliseconds; requires a historical view. at excludes from/to; to must be >= from. Omitted bounds return the whole timeline.',
              schema: { type: 'integer', minimum: 0 }
            }))
          ],
          responses: {
            200: {
              description:
                'A line per batter and pitcher, with rates, and `stats` for ' +
                "the builder's status; view=playback returns the historical scoring revision",
              content: {
                'application/json': {
                  schema: {
                    anyOf: [
                      { $ref: '#/components/schemas/GameStatistics' },
                      {
                        $ref: '#/components/schemas/GameStatistics/properties/board'
                      },
                      {
                        $ref: '#/components/schemas/GameStatistics/properties/line'
                      },
                      {
                        type: 'object',
                        required: ['batting', 'pitching', 'stats'],
                        properties: {
                          batting: {
                            type: 'array',
                            items: { $ref: '#/components/schemas/BattingRow' }
                          },
                          pitching: {
                            type: 'array',
                            items: { $ref: '#/components/schemas/PitchingRow' }
                          },
                          stats: { type: 'object' }
                        }
                      }
                    ]
                  }
                }
              }
            },
            400: errorResponse,
            403: errorResponse,
            404: errorResponse,
            503: errorResponse
          }
        }
      },
      '/games/{gameId}/recap': {
        get: {
          summary: "A finished game's written recap",
          description:
            'A short newspaper-style text written by a language model from ' +
            "the game's plays, the same for every reader. `status` is " +
            '`absent` for a game that is not final or holds no play to tell ' +
            'of, `pending` while it is being written, `failed` when it could ' +
            'not be, or `ready`; `document` is null unless `ready`. Reading ' +
            'one that is missing, whose names, teams, venue or date have ' +
            'changed since it was written, or that failed ten minutes ago or ' +
            'more for a reason outside the game, asks for it to be written ' +
            'and answers `pending`. The game socket sends a `recap` change ' +
            'when a recap is asked for, written, fails or is dropped, so a ' +
            'client need not poll for the text; a change of names, teams, ' +
            'venue, date or videos sends none and is seen at the next read. ' +
            'Players are named by first name and last initial, or by less ' +
            "where their team's privacy setting shows less. Each sentence lists the " +
            'plays it tells of by number (`atBatIndex`), and `clips` says ' +
            'where each play on video is, by the same number: `start` and ' +
            '`end` are seconds into the video `videoId`. Anybody signed in ' +
            'who cannot see the game is answered 403 `membersOnly`.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam],
          responses: {
            200: {
              description: 'The recap, or why there is none to read',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/GameRecap' }
                }
              }
            },
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/videos/{videoId}/highlights': {
        get: {
          summary: 'Where to seek to in this video for each play',
          description:
            'Highlights are never stored: they are worked out from the plays ' +
            'and the current settings on every read, so a corrected lag or a ' +
            're-synced video fixes them all at once. A highlight is a ' +
            'timestamp into the full video, never a separate clip: it starts ' +
            'at `startOffsetSec` and stops at `endOffsetSec`, the node’s ' +
            '`highlights.tailSec` past the play or the end of the recording. When the ' +
            "game's plays did not add up to its imported line score, " +
            '`withheld` is `scoreMismatch` and the list is empty. Guests and ' +
            'nonmembers may read the list and signed stills; playback remains members-only.',
          security: [],
          parameters: [
            {
              name: 'personalized',
              in: 'query',
              schema: { type: 'string', enum: ['1'] },
              description:
                'Omitted: public preview behavior. 1 requires signed-in playback access (404 otherwise) and adds preferred, true when the viewer or a guarded player is credited, including assists.'
            },
            {
              name: 'participant',
              in: 'query',
              schema: { type: 'string' },
              description:
                'With personalized=1: return only highlights crediting this player, including assists and historical merged identities. Omitted: all highlights with viewer/family preference.'
            },
            {
              name: 'videoId',
              in: 'path',
              required: true,
              schema: { type: 'string' }
            }
          ],
          responses: {
            200: { description: 'Highlights in game order, oldest first' },
            404: errorResponse
          }
        }
      },
      '/players/{userId}': {
        get: {
          summary: 'One person, for their own page',
          description:
            'Their name as the caller may read it, avatar, bats and throws, whether the caller ' +
            'may change their name (`canEditName`), how the caller may ' +
            'invite a guardian of them (`guardianInviteAs`), and the teams ' +
            'they have played for that the caller may see: every one to the ' +
            'person and their guardians. A merged row answers 303 to the ' +
            'person it was merged into. `forTeam` names a team the caller may ' +
            'see them on now, and the name then follows that team; anything ' +
            'else is ignored, and the name follows the most restrictive ' +
            'format of the teams they play for.',
          security: [{ bearer: [] }],
          parameters: [
            userIdParam,
            {
              name: 'forTeam',
              in: 'query',
              required: false,
              schema: { type: 'string' }
            }
          ],
          responses: {
            200: {
              description: 'The person, with `teams` newest division first',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['userId', 'gumboId', 'name', 'teams'],
                    properties: {
                      userId: userIdSchema,
                      gumboId: nullableGumboIdSchema,
                      name: {
                        type: 'string',
                        description: PUBLIC_NAME
                      },
                      canEditName: { type: 'boolean' },
                      openAddTeams: {
                        type: 'array',
                        items: { type: 'string' },
                        description:
                          'Teams that hold them only by an add their side may still reject.'
                      },
                      guardianInviteAs: {
                        type: ['string', 'null'],
                        enum: ['guardian', 'team', null],
                        description:
                          '`guardian`: the caller is a guardian of the person ' +
                          'and invites another with no `sender`. `team`: the ' +
                          'caller administers, coaches or assists a team the ' +
                          'person plays on now, and the person has no ' +
                          'guardian yet (a site administrator, always), so ' +
                          'invites from that team as `sender`. `null`: the ' +
                          'caller may not invite one.'
                      },
                      avatarUrl: { type: ['string', 'null'] },
                      bats: {
                        type: ['string', 'null'],
                        enum: ['left', 'right', 'switch', null]
                      },
                      throws: {
                        type: ['string', 'null'],
                        enum: ['left', 'right', null]
                      },
                      birthMonth: {
                        type: ['string', 'null'],
                        description:
                          '`YYYY-MM`, or null when unset; only for site ' +
                          'administrators and the person\u2019s guardians'
                      },
                      ageBand: {
                        type: 'string',
                        enum: ['unknown', 'under13', 'minor', 'adult'],
                        description:
                          'Beside `birthMonth`: the band it and 18 or older give'
                      },
                      mayClearAge: {
                        type: 'boolean',
                        description:
                          'Beside `birthMonth`: whether the caller may clear ' +
                          'it (a site administrator)'
                      },
                      teams: {
                        type: 'array',
                        items: { $ref: '#/components/schemas/PlayerTeam' }
                      }
                    }
                  }
                }
              }
            },
            303: { description: 'A merged row: the person it was merged into' },
            404: errorResponse
          }
        }
      },
      '/players/{userId}/name': {
        get: {
          summary: 'A person’s name in full, to change it',
          description:
            'For whoever may change the name: the person, a guardian of ' +
            'them, their team’s staff and a site administrator. Anybody ' +
            'else gets 404. A merged row answers 303 to the person it was ' +
            'merged into. An API key needs `gameEvents:read`.',
          security: [{ bearer: [] }],
          parameters: [userIdParam],
          responses: {
            200: {
              description: 'The name and its parts',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: [
                      'userId',
                      'displayName',
                      'firstName',
                      'lastName'
                    ],
                    properties: {
                      userId: userIdSchema,
                      displayName: { type: 'string' },
                      firstName: { type: ['string', 'null'] },
                      lastName: { type: ['string', 'null'] }
                    }
                  }
                }
              }
            },
            303: { description: 'A merged row: the person it was merged into' },
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/players/{userId}/stats': {
        get: {
          summary: "A player's batting and pitching, narrowed as asked",
          description:
            'Every figure is a sum of that player\u2019s per-game stat lines, ' +
            'so a total here and a line in a box score are the same rows ' +
            'added up differently. Unfiltered is a career. The answer carries ' +
            'the divisions, teams and years there are to choose from, which is ' +
            'what the filter on the page offers. `rates.era` is earned runs ' +
            "per game, a game being the division's or league's ERA innings " +
            '(six unless set), and is absent for a pitcher with no outs. ' +
            '`splits`, last in the answer, holds the rows the totals are ' +
            'the sum of: `by` `team` for a career, one row per team; `by` ' +
            '`game` under a division, team or year, one row per game with its ' +
            'opponent and side. Each of `splits.batting` and ' +
            '`splits.pitching` lists only rows with that kind of line, ' +
            'newest first, each `{ split, line }`, its rates worked out the ' +
            'same way as the totals. A softball game\u2019s ERA is over 7 ' +
            'innings. `statFlags`, before `splits`, ' +
            'says which counts the rules of the games counted keep, and ' +
            '`rates.mba` (hits plus times reached on error, per at-bat, over ' +
            'the softball games) is there where any is one. ' +
            '`byOpponentDivision`, before `splits` and only when the softball ' +
            'games span more than one opponent division, is a row per ' +
            'division `{ divisionId, divisionName, startAt, ab, h, roe, ' +
            'mba }`. ' +
            'Batting lines carry `hrx` (home runs over the limit, each an at-bat and an out), and pitching lines `ilp` (illegal pitches); each is 0 on a game that has none. ' +
            'A pitching line in a `by` `game` split has `lbfp`, the pitch count at the first pitch to the last batter; no other line here does. With `advanced=true` every line has `advanced`.',
          security: [{ bearer: [] }],
          parameters: [
            userIdParam,
            playerDivisionParam,
            {
              name: 'includeExhibitions',
              in: 'query',
              schema: { type: 'boolean', default: true },
              description:
                'False leaves out exhibitions. Omission counts every game.'
            },
            {
              name: 'teamId',
              in: 'query',
              schema: { type: 'string' },
              description: 'Only games played for this team'
            },
            {
              name: 'year',
              in: 'query',
              schema: { type: 'integer' },
              description: 'Only games played in this calendar year'
            },
            advancedParam,
            {
              name: 'opponentDivisionId',
              in: 'query',
              schema: { type: 'string' },
              description:
                'Only games against a team of this division, as the game locked it'
            }
          ],
          responses: {
            200: {
              description: 'The totals, and what they can be narrowed to'
            },
            404: errorResponse
          }
        }
      },
      '/players/{userId}/highlights': {
        get: {
          summary: 'Every highlight a player is credited on, newest first',
          description:
            'A page at a time: `nextBefore` is what to pass as `before` for ' +
            'the next page, and `withoutVideo` counts plays read for the page ' +
            'that no recording covers. A page is full unless the list ends ' +
            'or 500 plays were read for it, so a short page can still have a ' +
            '`nextBefore`, and only a null one ends the list. `divisionId`, `teamId` and `year` ' +
            'narrow the games the same way `/players/{userId}/stats` does, ' +
            'before the page is cut; `teamId` is the team the player played ' +
            'for. With none of them the answer is the career. Each highlight ' +
            'plays from `startOffsetSec` to `endOffsetSec`.',
          security: [{ bearer: [] }],
          parameters: [
            userIdParam,
            {
              name: 'before',
              in: 'query',
              schema: { type: 'string' },
              description:
                'A `nextBefore`, `<iso>|<id>`: only the plays after it. A bare date-time still reads, as only plays before that moment. Anything else is a 400'
            },
            {
              name: 'limit',
              in: 'query',
              schema: { type: 'integer', minimum: 1, maximum: 50 },
              description: 'Page size; 20 unless set, never more than 50'
            },
            playerDivisionParam,
            {
              name: 'teamId',
              in: 'query',
              schema: { type: 'string' },
              description: 'Only games played for this team'
            },
            {
              name: 'year',
              in: 'query',
              schema: { type: 'integer' },
              description: 'Only games played in this calendar year'
            }
          ],
          responses: {
            200: {
              description:
                'Highlights, newest first, with `nextBefore` and `withoutVideo`'
            },
            400: errorResponse,
            404: errorResponse
          }
        }
      },
      '/players/{userId}/plays': {
        get: {
          summary: 'The plays a figure was worked out from',
          security: [{ bearer: [] }],
          parameters: [
            userIdParam,
            {
              name: 'divisionId',
              in: 'query',
              schema: { type: 'string' },
              description:
                "Only plays that count in this division: a play counts where its team's " +
                `line does, and ${COUNTED_IN}. Each play's \`divisionId\` is the ` +
                'division it counts in. This route takes no team, so a stats figure ' +
                'read with a team as well as a division, which also keeps that ' +
                "team's lines from games filed in the division, has no plays here " +
                'for those games'
            },
            {
              name: 'eventType',
              in: 'query',
              schema: { type: 'string' },
              description: 'Only this kind of play, e.g. `single`'
            },
            {
              name: 'role',
              in: 'query',
              schema: {
                type: 'string',
                enum: [
                  'batter',
                  'pitcher',
                  'runner',
                  'scorer',
                  'fielder',
                  'catcher'
                ]
              },
              description: 'Only plays where they had this part in it'
            }
          ],
          responses: {
            200: { description: 'The plays, newest game first' },
            401: errorResponse
          }
        }
      },
      '/divisions': {
        ...(creationPaths(errorResponse)['/divisions'] as object),
        get: {
          summary: 'The divisions you may watch',
          description:
            'Each division carries `startsOn` and `endsOn` (`YYYY-MM-DD`, or ' +
            'null), reference dates for sorting, independent of game dates. ' +
            '`team` may be repeated, and narrows the list to the divisions ' +
            'those teams play in. Asked that way, a division the caller may ' +
            'schedule games in counts as one they may see. Leaving it out ' +
            'lists every division the caller may watch. `leagueId` is the ' +
            'division\u2019s league or null, and `leaguePictureUrl` that ' +
            'league\u2019s signed picture (null without one), which a division ' +
            'with no `logoUrl` of its own is drawn with.',
          security: [{}, { bearer: [] }],
          parameters: [
            {
              name: 'view',
              in: 'query',
              schema: { type: 'string', enum: ['public'] },
              description:
                'Public minimal summaries. Omitted keeps the authenticated private collection.'
            },
            {
              name: 'query',
              in: 'query',
              schema: { type: 'string', maxLength: 120, default: '' },
              description:
                'Public discovery by name or parent league locality; used with view=public'
            },
            {
              name: 'league',
              in: 'query',
              schema: { type: 'string', maxLength: 100 },
              description:
                'Every division of this league, in a season or in none; used ' +
                'with view=public, and not with query (400). Each is the ' +
                'public group `GET /divisions/{id}` gives, with its season: ' +
                'newest start date first, then name and id, the newest 500 of ' +
                'a league with more. 404 for a league there is not. Left out, ' +
                'no league narrows the list.'
            },
            {
              name: 'team',
              in: 'query',
              schema: { type: 'array', items: { type: 'string' } },
              style: 'form',
              explode: true,
              description: 'Teams whose divisions to list'
            }
          ],
          responses: {
            200: {
              description:
                'Explicit division viewing grants are bounded to its games. Competition membership creates no private team or division scope.'
            },
            400: errorResponse,
            401: errorResponse
          }
        }
      },
      '/divisions/{divisionId}/teams': {
        get: {
          summary: "A division's teams",
          security: [{ bearer: [] }],
          parameters: [
            {
              name: 'divisionId',
              in: 'path',
              required: true,
              schema: { type: 'string' }
            }
          ],
          responses: {
            200: {
              description:
                'Division-owned child teams, active competition members and canonical committed game participants, including placeholders and canceled historical participants. TeamSummary adds divisionCategory inSeason/exhibition/unscheduled and canViewPrivate matching private team endpoint visibility; parent-only teams without games and canceled-only participants are unscheduled. Membership/management links are never created by this read.'
            },
            404: errorResponse
          }
        }
      },
      '/divisions/{divisionId}/games': {
        get: {
          summary: "The games a division's public page shows",
          description:
            'To anybody, signed in or not, and only with `public` and ' +
            '`paged`: a member reads a division through `GET /events?division=…`. ' +
            "A division's games include its teams' games filed in another " +
            'division of its season. ' +
            '`counts` take in the whole public list. Without `public` the ' +
            'path answers 404. A final game holding an official result (a forfeit or a double forfeit, `POST /games/{gameId}/forfeit`) serves its official scores as `homeScore` and `awayScore`, and `officialResult` says how it counts; `officialResult` is null for every other game.',
          security: [{}, { bearer: [] }],
          parameters: [
            {
              name: 'divisionId',
              in: 'path',
              required: true,
              schema: { type: 'string' }
            },
            ...scheduleListParams,
            ...schedulePageParams.filter(param => param.name !== 'around'),
            publicGamesParam
          ],
          responses: {
            200: { description: '`Page<PublicGame>`' },
            400: errorResponse,
            404: errorResponse
          }
        }
      },
      '/node/ios-app-banner': {
        get: {
          summary: 'The App Store product offered by Safari on this website',
          security: [],
          responses: {
            200: {
              description:
                'Current product ID, or null when no valid link is set',
              headers: {
                'Cache-Control': {
                  schema: { type: 'string', const: 'no-store' }
                }
              },
              content: {
                'text/css': {
                  schema: { type: 'string' },
                  example: ':root{--teamstation-ios-app-id:123}'
                },
                'application/json': {
                  schema: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['appId'],
                    properties: {
                      appId: { type: ['string', 'null'], pattern: '^[0-9]+$' }
                    }
                  }
                }
              }
            },
            503: errorResponse
          }
        }
      },
      '/node/settings': {
        get: {
          summary: 'Every node setting, for a node administrator',
          description:
            "Where the scoreboard sits over video (fractions of the video, from its top-left: x right, y down; a height is the full board's), the overlay's start date, the pitch-speed hold and the highlight timings.",
          security: [{ bearer: [] }],
          responses: {
            200: {
              description: 'The node settings',
              content: {
                'application/json': {
                  schema: nodeSettingsSchema
                }
              }
            },
            401: errorResponse,
            403: errorResponse
          }
        },
        put: {
          summary: 'A node administrator sets every node setting at once',
          description:
            'Every field is required and checked: positions from 0 to under 1, heights above 0 up to 1, the speed hold above 0 up to 600 seconds, the highlight timings from 0 to 600 seconds, a real date.',
          security: [{ bearer: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: nodeSettingsSchema
              }
            }
          },
          responses: {
            200: {
              description: 'The settings as stored',
              content: {
                'application/json': {
                  schema: nodeSettingsSchema
                }
              }
            },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse
          }
        }
      },
      '/node/sponsor-sample': {
        put: {
          summary: 'A node administrator replaces the sponsor sample video',
          description:
            'The raw bytes of an MP4 the previews of a league with no footage of its own play. The server only checks it, never changes it: H.264 or HEVC, 1920 × 1080, at most 60 fps, 2 minutes and 120 MB. A refusal is a 400 with the sentence the screen shows. Nothing past 120 MB is kept: the rest of a body up to 240 MB is read and dropped before the refusal, and a longer one is cut off. The file is stored at a new key, which becomes `sponsors.sampleKey`. Node administrators only; nobody else’s body is read. Each server process lets one account upload at most 20 times in 15 minutes; past that the upload is a 429 `rateLimited`, read no further, its `details.retryAfterSec` the wait.',
          security: [{ bearer: [] }],
          requestBody: {
            required: true,
            content: {
              'video/mp4': { schema: { type: 'string', format: 'binary' } }
            }
          },
          responses: {
            200: {
              description: 'The node’s sponsor settings, with the new sample',
              content: {
                'application/json': { schema: sponsorSettingsSchema }
              }
            },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            429: errorResponse,
            503: errorResponse
          }
        }
      },
      '/node/jev-key': {
        put: {
          summary: 'A node administrator sets or replaces the Jev API key',
          description:
            "Search's Jev ranking calls TypeSafe's System One API with this key. It is stored on the node and never returned by any route or written to a log; `GET /node/settings` says only `jev.configured`. Node administrators only.",
          security: [{ bearer: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['apiKey'],
                  properties: {
                    apiKey: {
                      type: 'string',
                      minLength: 1,
                      maxLength: 512,
                      pattern: '^\\s*[\\x21-\\x7e]+\\s*$',
                      description:
                        'The key, printable characters with no spaces inside; surrounding spaces are trimmed'
                    }
                  }
                }
              }
            }
          },
          responses: {
            200: {
              description: 'The key is set',
              content: { 'application/json': { schema: jevKeyStateSchema } }
            },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse
          }
        },
        delete: {
          summary: 'A node administrator removes the Jev API key',
          description:
            'Search then ranks without Jev, by its lexicographic order alone. Node administrators only.',
          security: [{ bearer: [] }],
          responses: {
            200: {
              description: 'No key is set',
              content: { 'application/json': { schema: jevKeyStateSchema } }
            },
            401: errorResponse,
            403: errorResponse
          }
        }
      },
      '/node/model-settings': {
        get: {
          summary:
            'The Anthropic models the node uses, for a node administrator',
          description:
            'The Anthropic model slug of Tess, the AI chatbot, and of the written game recaps, and how many tokens of context Tess gets. Node administrators only.',
          security: [{ bearer: [] }],
          responses: {
            200: {
              description: 'The model settings',
              content: {
                'application/json': { schema: modelSettingsAnswerSchema }
              }
            },
            401: errorResponse,
            403: errorResponse
          }
        },
        put: {
          summary: 'A node administrator changes any of the model settings',
          description:
            'Takes one setting or more; null puts one back to its default. The next question to Tess and the next recap use what is stored, with no restart. Anthropic is asked about each Anthropic model slug that changes: one it does not know, or that cannot do what its feature needs, is a 400 and nothing is stored. When Anthropic cannot be asked, the slug is stored and named in `unchecked`. Node administrators only.',
          security: [{ bearer: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  additionalProperties: false,
                  properties: modelSettingSchemas(true)
                }
              }
            }
          },
          responses: {
            200: {
              description: 'The settings as stored',
              content: {
                'application/json': { schema: modelSettingsAnswerSchema }
              }
            },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse
          }
        }
      },
      '/node/logins': {
        get: {
          summary:
            'Every stored sign-in, newest first, for a node administrator',
          description:
            'Each sign-in is a login, so one person signing in three times is three rows; a restored session or a refreshed token is none. ' +
            'Pages walk down from a cursor, so sign-ins that arrive meanwhile never repeat or skip a row. Anything but `limit` and `cursor` is a 400. ' +
            'Signed-in node administrators only: machines, API keys and Tess get 403.',
          security: [{ bearer: [] }],
          parameters: activityParameters,
          responses: {
            200: {
              description: 'A page of logins',
              content: { 'application/json': { schema: activityPage(false) } }
            },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            429: errorResponse
          }
        }
      },
      '/node/sessions': {
        get: {
          summary:
            'Every device session, newest start first, for a node administrator',
          description:
            'A device session starts when a sign-in is used for the first time, or after an hour or more without use; each sign-in is one device. ' +
            'Paged as `/node/logins` is. The first page carries `recordedSince`.',
          security: [{ bearer: [] }],
          parameters: activityParameters,
          responses: {
            200: {
              description: 'A page of sessions',
              content: { 'application/json': { schema: activityPage(true) } }
            },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            429: errorResponse
          }
        }
      },
      '/node/mail': {
        get: {
          summary:
            'Whether a node administrator is sending invitations, added notices and merged-account notices',
          description:
            'Sign-in codes and merge codes are not this setting. False, the default, sends none of the other mail.',
          security: [{ bearer: [] }],
          responses: {
            200: {
              description: 'The current account-mail switch',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['accountMessages'],
                    properties: { accountMessages: { type: 'boolean' } }
                  }
                }
              }
            },
            401: errorResponse,
            403: errorResponse
          }
        },
        put: {
          summary: 'A node administrator turns account mail on or off',
          description:
            'Invitations, notices that somebody was added, and the notices to the owners of two accounts that were merged follow this switch. Sign-in codes and merge codes keep sending either way.',
          security: [{ bearer: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['accountMessages'],
                  properties: { accountMessages: { type: 'boolean' } }
                }
              }
            }
          },
          responses: {
            200: {
              description: 'The switch after the change',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['accountMessages'],
                    properties: { accountMessages: { type: 'boolean' } }
                  }
                }
              }
            },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse
          }
        }
      },
      '/users/{userId}/administration': {
        get: {
          summary:
            'A node administrator reads one account: every address, its last use, and every team, division and league it belongs to, holds a role on or follows',
          description:
            'Across every row merged into the account. Each affiliation is `{kind, id, name, roles}`, teams first, then divisions, then leagues, by name; roles are any of admin, head coach, coach, assistant, scorekeeper, songkeeper, videographer, player, member and following, in that order. A team’s owner or manager is its admin. Merged-away teams are left out. A merged or unknown account is 404. An administrator’s API key needs `people:read`; a machine token and Tess get 403.',
          security: [{ bearer: [] }],
          parameters: [
            {
              name: 'userId',
              in: 'path',
              required: true,
              schema: userIdSchema
            }
          ],
          responses: {
            200: { description: 'The account, its addresses and affiliations' },
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        },
        patch: {
          summary:
            'A node administrator changes node role or reversible account suspension',
          security: [{ bearer: [] }],
          parameters: [
            {
              name: 'userId',
              in: 'path',
              required: true,
              schema: userIdSchema
            }
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    isNodeAdmin: { type: 'boolean' },
                    suspended: { type: 'boolean' }
                  },
                  minProperties: 1
                }
              }
            }
          },
          description:
            'Requires node authority, preserves identity/history, protects the final active node and every last active direct group administrator. Suspension revokes sessions and machine tokens; reactivation requires a new sign-in. Audited without credentials. An administrator’s API key needs `people:write`; a machine token gets 403.',
          responses: {
            200: { description: 'Account state changed' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse,
            409: errorResponse
          }
        }
      },
      '/users': {
        get: {
          summary:
            'Who people are here, by the ids another service has, or the players you guard',
          description:
            'With forGroupKind and forGroupId, only administrators of that group may search sign-in accounts. q matches only the name mayViewFullNames permits: full name or first name and last initial. Returns at most five {userId, displayName, avatarUrl, affiliations} rows with a signed photo URL (or null) and the affiliation line: the guarded players, guardians and teams the caller may see, named as the caller may read them, empty when none is visible; prefix matches first and stable name/id ties. Empty q returns []. Repeated exclude removes selected account IDs before the limit. This mode cannot be combined with other filters. ' +
            'A play names people by their numeric gumboId, so a sender ' +
            'asks this with the ids it holds first. Each answer is ' +
            '`{ userId, gumboId, externalIds, shortName, avatarUrl }`: a person, ' +
            'their canonical account userId and separate scoring gumboId ' +
            '(null until allocated), ' +
            'which of the asked ids are theirs, their short name and their ' +
            'signed picture (null when none). A merged row answers as the ' +
            'person it was merged ' +
            'into. Only people you could see the page of are answered. ' +
            '`externalId` is required and may be given more than once; an ' +
            'empty one is refused. With `guardedBy=me` instead, the answer ' +
            'is the players you are a guardian of, sorted by short name, ' +
            'each with empty `externalIds`; any other `guardedBy` is 400, ' +
            'and so is `guardedBy` beside `externalId`. ' +
            'With view=administration, a node ' +
            'administrator instead receives account identity and node/suspension ' +
            'state, filtered by query (name or verified email, at most 120 ' +
            'characters). This view requires no externalId and does not alter ' +
            'the default identity-lookup response. ' +
            'With view=directory, a node administrator (or an API key of ' +
            'theirs, but no machine token or Tess) searches ' +
            'open accounts by name or any address, and receives at most 10 ' +
            '`{userId, displayName, avatarUrl, email, affiliations}`: `email` ' +
            'is the address that matched, else the primary, and ' +
            '`affiliations` the line Add Person shows under a name. ' +
            'With `forTeam` instead, the answer is the players a roster ' +
            'manager of that team (or, with `forGame`, a scorekeeper of either ' +
            'team in that game) may add to it, as the search socket finds ' +
            'people in mode `people`, lexicographic only: everybody live in ' +
            "the caller's reach (a membership or role on the caller's teams, " +
            'divisions and leagues, their divisions and leagues, and this ' +
            "team's division and league), and the caller's own wards; nobody " +
            'outside it, however much `q` holds. With no `q`, nearest first ' +
            'by `tier` (`mine`: on a team you are on or hold a role on, or ' +
            "a person you guard; `division`: on a team in the game's division, " +
            'or any division the team is in; `league`: anybody else in the ' +
            'reach), then by name; with `q`, by how well the name you are ' +
            'shown matches it. ' +
            'Players already on the team, and with `forGame` ' +
            'anybody already in that game, are left out. Each row adds ' +
            '`shortParts`, `bats`, `throws`, `teams` (the teams they play for ' +
            'in a division ending today or later), `affiliations` (the line ' +
            'under the name, as on the account search), `tier` and `cursor` ' +
            '(always empty: the search answers once, at most 20 rows, with ' +
            'no further pages, and a request with `after` answers `[]`), and ' +
            'nothing else about the person; `nameFormat` when `shortName` is ' +
            'not in the built-in format, and beside a name full only for the ' +
            'asker, the public name in `compactName` (its format in ' +
            '`compactFormat` unless built in). `forTeam` beside `externalId` or ' +
            '`guardedBy` is 400. A team or game you cannot see is 404; one you ' +
            'see but may not add to is 403. ' +
            'With `forSeason` instead, the answer is `{ items, nextCursor }`: ' +
            'the people an administrator of the season’s league may add to ' +
            'it, by name, a page at a time, each as with `forTeam`. They are ' +
            'whoever plays or has played on a team the league owns, and ' +
            'whoever was added to another of its seasons; not those in this ' +
            'one already, nor a visiting team’s players. A page of a search ' +
            'may be empty and still have a `nextCursor`. It takes `q`, ' +
            '`after` and `limit` alone (400 beside any other filter); 403 ' +
            'for anybody else, 404 for a season there is not. ' +
            'An API key needs `people:read`, and finds whom its owner would.',
          security: [{ bearer: [] }],
          parameters: [
            {
              name: 'poolLeague',
              in: 'query',
              schema: { type: 'string' },
              description:
                'League whose administrator is selecting assessment or draft participants. Requires poolRole. Returns {items:[{id,name,sources}],nextCursor}. Pass a non-null nextCursor as after even when a filtered page has no matches.'
            },
            {
              name: 'poolRole',
              in: 'query',
              schema: { type: 'string' },
              description:
                'player or assessor. Players are anybody associated with the league: a member of it or of one of its divisions, a role holder on it, its divisions or the teams it owns (created in it or parented by one of its divisions), a member of one of those teams, or one of its pool identities. Assessors are those of them whose account can sign in (sign-in enabled, with an email).'
            },
            ...['registrationFirstName', 'registrationLastName'].map(name => ({
              name,
              in: 'query',
              allowEmptyValue: true,
              schema: { type: 'string', maxLength: 100 },
              description:
                'Supply both known name parts with only poolLeague and poolRole=player to review eligible exact matches as {matches:[{userId,name,registrationVersion,sources?}]}. Multiple matches include league-scoped team and division labels. One name part may be blank.'
            })),
            {
              name: 'sourceTeam',
              in: 'query',
              schema: { type: 'string' },
              description: 'Optional historical team ID; poolRole=player only.'
            },
            {
              name: 'sourceDivision',
              in: 'query',
              schema: { type: 'string' },
              description:
                'Optional historical division ID; poolRole=player only.'
            },

            {
              name: 'forGroupKind',
              in: 'query',
              schema: { type: 'string', enum: ['team', 'division', 'league'] },
              description:
                'Account search destination kind; requires forGroupId. Omitted: existing collection modes.'
            },
            {
              name: 'forGroupId',
              in: 'query',
              schema: { type: 'string' },
              description: 'Account search destination; requires forGroupKind.'
            },
            {
              name: 'exclude',
              in: 'query',
              schema: { type: 'array', maxItems: 100, items: userIdSchema },
              style: 'form',
              explode: true,
              description:
                'With forGroupKind: selected accounts to omit. Default: none.'
            },
            ...videoCollectionParameters,
            {
              name: 'view',
              in: 'query',
              schema: { type: 'string', enum: ['administration', 'directory'] },
              description:
                'Omitted: existing external-ID lookup. administration: node administrator account view. directory: User Management’s people search for a node administrator, which takes only q and limit.'
            },
            {
              name: 'query',
              in: 'query',
              schema: { type: 'string', maxLength: 120 },
              description: 'Optional account filter for administration view.'
            },
            {
              name: 'nodeAdmin',
              in: 'query',
              schema: { type: 'boolean', default: false },
              description:
                'Administration view only: true lists only accounts with node access. Omitted or false includes all matching accounts. All matching accounts are returned.'
            },
            {
              name: 'externalId',
              in: 'query',
              required: false,
              schema: { type: 'array', items: { type: 'string' } },
              style: 'form',
              explode: true,
              description: "Another service's ids for the people"
            },
            {
              name: 'system',
              in: 'query',
              schema: { type: 'string', minLength: 1 },
              description: 'Restrict external IDs to this source system'
            },
            {
              name: 'forTeam',
              in: 'query',
              schema: { type: 'string', minLength: 1 },
              description:
                'Players who may be added to this team. Omitted: the other ways of asking.'
            },
            {
              name: 'forGame',
              in: 'query',
              schema: { type: 'string', minLength: 1 },
              description:
                'With forTeam: a game the team plays in. Its division ranks players, and anybody already in it is left out.'
            },
            {
              name: 'forSeason',
              in: 'query',
              schema: { type: 'string', minLength: 1 },
              description:
                'The league’s people who may be added to this season (`szn_`), for its administrators. Omitted: the other ways of asking.'
            },
            {
              name: 'q',
              in: 'query',
              schema: { type: 'string', maxLength: 100, default: '' },
              description:
                'With hasVideo: results add optional recentVideoTeams [{id,name}], up to two teams from actual participation in accessible recordings, newest first; case-insensitive public name substring (omitted: all); never private names. With forTeam: matched as the search socket matches people, ignoring case and accents: the more words of the name you are shown it matches, the higher; a stored surname you are not shown finds nobody unless the stored first and last names are typed whole. Text with no letters or digits finds nobody. With forSeason: every typed word must start a word of the name you are shown. With view=directory: at most 120 characters, matched anywhere in the display name or any address, ignoring case; those whose name or an address starts with it come first, then by name; empty answers [].'
            },
            {
              name: 'limit',
              in: 'query',
              schema: {
                type: 'integer',
                minimum: 1,
                maximum: 100,
                default: 100
              },
              description:
                'With hasVideo: default 50, maximum 100. With forTeam: at most 100 is accepted, and the answer is at most 20; a smaller one answers fewer only beside capped=1. With forSeason: the page, 50 by default, at most 100. With view=directory: default and maximum 10.'
            },
            {
              name: 'capped',
              in: 'query',
              schema: { type: 'string', enum: ['1'] },
              description:
                'With forTeam: the caller tells the user when the answer is full, so limit is read. Omitted: the answer is the whole list (at most 20) whatever limit says, for installed builds that send limit=30 and page on with after.'
            },
            {
              name: 'after',
              in: 'query',
              schema: { type: 'string' },
              description:
                'With forTeam: the search has no further pages, so a request with after answers []. Installed builds send it to scroll on. With forSeason: the `nextCursor` of the page before, with the same `q`.'
            },
            {
              name: 'guardedBy',
              in: 'query',
              required: false,
              schema: { type: 'string', enum: ['me'] },
              description:
                'The players the caller is a guardian of, in place of externalId'
            }
          ],
          responses: {
            200: {
              description:
                'By externalId, in user id order; by guardedBy, by short name; by forTeam, a bare array of at most 100, nearest first; by forSeason, `{ items, nextCursor }`, by name. Empty when nobody matches'
            },
            400: errorResponse,
            401: errorResponse
          }
        }
      },
      '/teams/search': {
        get: {
          summary: 'Find a team to follow',
          description:
            'Anybody signed in. `q` needs at least 2 characters (400 ' +
            'otherwise) and matches anywhere in the name, ignoring case. At ' +
            'most 20 full, unmerged teams, by name, each ' +
            '`{id, name, logoUrl, divisions: [{id, title}], following}`, where ' +
            'a division title is `<league> <division>` when it has a league.',
          security: [{ bearer: [] }],
          parameters: [
            {
              name: 'q',
              in: 'query',
              required: true,
              schema: { type: 'string', minLength: 2 }
            }
          ],
          responses: {
            200: { description: 'The matching teams, possibly none' },
            400: errorResponse,
            401: errorResponse
          }
        }
      },
      '/teams/{teamId}/follow': {
        put: {
          summary: 'Follow a team',
          description:
            'Anybody signed in, with nobody’s permission. A fan sees the ' +
            'team’s public listing and eligible fan chat, with no private access. ' +
            'Idempotent. A missing, external or merged team gets 404.',
          security: [{ bearer: [] }],
          parameters: [teamIdParam],
          responses: {
            200: { description: '`{following: true}`' },
            401: errorResponse,
            404: errorResponse
          }
        },
        delete: {
          summary: 'Stop following a team',
          description:
            'Idempotent. A missing, external or merged team gets 404.',
          security: [{ bearer: [] }],
          parameters: [teamIdParam],
          responses: {
            200: { description: '`{following: false}`' },
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/me/team-follows': {
        get: {
          summary: 'The teams the caller follows',
          description:
            'In the shape `GET /teams/search` answers, every one with ' +
            '`following: true`.',
          security: [{ bearer: [] }],
          responses: {
            200: { description: 'The followed teams, by name' },
            401: errorResponse
          }
        }
      },
      '/teams/{teamId}/schedule': {
        get: {
          summary: "A team's games, as a fan may read them",
          description:
            'For anybody who can see the team or follows it. Oldest first, ' +
            'cancelled games left out, each ' +
            '`{gameId, startsAt, homeTeam: {id, name}, awayTeam: {id, name}, ' +
            'venue}`, with no status, score, poster or video.',
          security: [{ bearer: [] }],
          parameters: [teamIdParam],
          responses: {
            200: { description: 'The schedule' },
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/teams/{teamId}/staff': {
        get: {
          summary: "A team's staff and their roles on it",
          description:
            'For anybody who can see the team or follows it. The people ' +
            'with a direct `admin`, `coach`, `assistant`, `scorekeeper` or `songkeeper` ' +
            'role on the team, and its owners and managers as `admin`; ' +
            'roles on its division or league do not count. Each is ' +
            '`{userId, shortName, avatarUrl, roles, isHeadCoach?}`, administrators first. isHeadCoach marks the designated team Manager/Head Coach.',
          security: [{ bearer: [] }],
          parameters: [teamIdParam],
          responses: {
            200: { description: 'The staff' },
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/teams/{teamId}/roster': {
        get: {
          summary:
            'Everybody on a team: administrators, staff, players, family, spectators and followers',
          description:
            'Every member of the team, every member of its divisions and its ' +
            'league, everybody given a role on the team, its divisions or its ' +
            'league, every guardian of one of its players, and everybody ' +
            'who follows it (or a team merged into it) from an account that ' +
            'is open and not disabled, each once, in the first `section` ' +
            'that fits: admin, staff, player, family, spectator, follower. ' +
            'Within a section the team\u2019s own people come first, then ' +
            'those given their place above it (`inheritedFrom`), each by ' +
            'name. Anybody signed in who is not a member of the team (the ' +
            'non-member view) reads the same roster, followers included, ' +
            'with `avatarUrl` null on every entry. ' +
            'Somebody the caller may read in full (`mayViewFullNames`) is named in ' +
            "full, with the public name in `compactName` (its format in `compactFormat`); everybody else follows the team's player name privacy, a first name and last " +
            'initial by default, and a row in another format says so in ' +
            '`nameFormat`. includeFullNames=true ' +
            'adds nameDetails (displayName, firstName, lastName) for roster managers: ' +
            'coach, assistant, scorekeeper or admin on this team or its parents. Others get 404. ' +
            '`walkUpSong` is the WalkUpSong the person has ' +
            'on this team, or null. Whether the caller may change the songs ' +
            'is `GET /me/roles`: `songkeeper` (which every scorekeeper ' +
            'holds) or `admin` on the team.',
          security: [{ bearer: [] }],
          parameters: [
            teamIdParam,
            {
              name: 'includeFullNames',
              in: 'query',
              schema: { type: 'boolean', default: false },
              description:
                'Request private names for authorized roster management.'
            }
          ],
          responses: {
            200: {
              description: 'The roster, administrators first',
              content: {
                'application/json': {
                  schema: {
                    type: 'array',
                    items: { $ref: '#/components/schemas/RosterEntry' }
                  }
                }
              }
            },
            400: errorResponse,
            404: errorResponse
          }
        }
      },
      '/teams/{teamId}/rules': {
        get: {
          summary: 'The rules a team plays under by default',
          description:
            "The rules the team plays under by itself (its division's, or its league's for a team in none, or its own for a team in neither), for its plan grid and its players' positions. **Who may call:** a member of the team (or a site admin), or a schedule admin of the team (an admin of the team, its division or its league). Anybody else, and a team that does not exist, gets 404.",
          security: [{ bearer: [] }],
          parameters: [teamIdParam],
          responses: {
            200: {
              description: "The team's rules",
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/TeamRulesAnswer' }
                }
              }
            },
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/teams/{teamId}/roster-players': {
        post: {
          summary: 'Create a player on a team',
          description:
            'Makes a user who cannot sign in, with no e-mail address, and a ' +
            'player membership on the team. A coach, assistant or scorekeeper ' +
            'of the team — the flag set on the team, its division or its league ' +
            '— an admin of any of those, or a site admin. Anybody else, and a ' +
            'team that does not exist, gets 404. At least one name part is ' +
            'required. `jersey` and `positions` are this membership. `bats` ' +
            'and `throws` are the player\u2019s own and are marked set by ' +
            'hand, so a roster import does not overwrite them. The person ' +
            'can be merged later because they are a real user. Audited. ' +
            'With `{ userId, jersey?, positions? }` instead, an existing player joins the ' +
            'team: 201 with their entry (named as the caller may read them) and `notice` (`requestId`, and `told`: ' +
            'guardians, player or coaches) when their side was told, 200 with `unchanged` when ' +
            'they already play for it, or 202 `{ pending: { requestId } }` ' +
            'when their side must accept first. Any other key beside `userId` is 400. ' +
            "Answers with the player's authorized roster entry, including " +
            'the whole name, as GET /teams/{teamId}/roster lists it for a ' +
            'roster manager.',
          security: [{ bearer: [] }],
          parameters: [teamIdParam, idempotencyKeyParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: [
                    'firstName',
                    'lastName',
                    'jersey',
                    'positions',
                    'bats',
                    'throws'
                  ],
                  properties: {
                    firstName: {
                      type: 'string',
                      maxLength: PLAYER_NAME_MAX_LENGTH
                    },
                    lastName: {
                      type: 'string',
                      maxLength: PLAYER_NAME_MAX_LENGTH
                    },
                    jersey: {
                      type: 'string',
                      nullable: true,
                      maxLength: JERSEY_MAX_LENGTH,
                      description: 'Trimmed; empty or null is no number.'
                    },
                    positions: {
                      type: 'array',
                      items: {
                        type: 'string',
                        enum: [...STORED_PLAYER_POSITIONS]
                      }
                    },
                    bats: {
                      type: 'string',
                      nullable: true,
                      enum: ['left', 'right', 'switch']
                    },
                    throws: {
                      type: 'string',
                      nullable: true,
                      enum: ['left', 'right']
                    }
                  }
                }
              }
            }
          },
          responses: {
            201: {
              description:
                "The new player's roster entry, as GET /teams/{teamId}/roster lists it",
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/RosterEntry' }
                }
              }
            },
            400: errorResponse,
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/teams/{teamId}/players/{userId}/guardians': {
        get: {
          summary: "A player's guardians and adult family members",
          description:
            'For the team’s administrators and coaches (inherited roles ' +
            'count), the player, and the player’s guardians; anybody else, ' +
            'and a user who is not a player on the team, gets 404. Each is ' +
            '`{userId, name, email, kind}`, `kind` `guardian` or `family`, ' +
            'guardians first.',
          security: [{ bearer: [] }],
          parameters: [teamIdParam, userIdParam],
          responses: {
            200: { description: 'The guardians and family' },
            401: errorResponse,
            404: errorResponse
          }
        },
        post: {
          summary: 'Link a guardian or adult family member',
          description:
            'For the team’s administrators and coaches. The body is ' +
            '`{userId}` or `{email}`, with `kind` `guardian` (the default) ' +
            'or `family`. A `userId` must be on a team the caller can see. ' +
            'An address with an account links it at once; any other address ' +
            'is sent an invitation that only that address can redeem. A ' +
            'guardian is put on the team as a member, by the link; a family ' +
            'link grants nothing. Somebody with no way to sign in is 400 with ' +
            '`details.reason` `guardianNeedsAccount`. Audited. Answers 201 ' +
            '`{guardians, invited?}`.',
          security: [{ bearer: [] }],
          parameters: [teamIdParam, userIdParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    userId: userIdSchema,
                    email: { type: 'string' },
                    kind: { type: 'string', enum: ['guardian', 'family'] }
                  }
                }
              }
            }
          },
          responses: {
            201: { description: 'The guardians now, and any invitation sent' },
            400: errorResponse,
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/teams/{teamId}/players/{userId}/guardians/{guardianId}': {
        delete: {
          summary: 'Unlink a guardian or adult family member',
          description:
            'For the team’s administrators and coaches, and the guardian ' +
            'themselves. The membership the link granted goes too, unless ' +
            'they guard another player on the team, whose link then holds ' +
            'it. Audited. Answers `{removed}`.',
          security: [{ bearer: [] }],
          parameters: [
            teamIdParam,
            userIdParam,
            {
              name: 'guardianId',
              in: 'path',
              required: true,
              schema: { type: 'string' }
            }
          ],
          responses: {
            200: { description: '`{removed}`' },
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/people/{userId}/age': {
        put: {
          summary: "Change a person's age",
          description:
            'For a site administrator, or one of the person’s guardians; ' +
            'anybody else gets 404, and only they see the birth month on ' +
            '`GET /players/{userId}`. `{year, month}` (never a day, not in ' +
            'the future), `{adult: true}`, or `{year: null, month: null}` to ' +
            'clear it. A guardian cannot make an adult a minor (403 ' +
            '`adultToMinor`), cannot clear it (403 `clearNotAllowed`), and ' +
            'cannot give the first age of somebody who has none (409 ' +
            '`ageNotSet`). Audited. Answers `{userId, band, birthMonth, ' +
            'isAdult}`.',
          security: [{ bearer: [] }],
          parameters: [userIdParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    year: { type: ['integer', 'null'] },
                    month: {
                      type: ['integer', 'null'],
                      minimum: 1,
                      maximum: 12
                    },
                    adult: { type: 'boolean', enum: [true] }
                  }
                }
              }
            }
          },
          responses: {
            200: { description: '`{userId, band, birthMonth, isAdult}`' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse,
            409: errorResponse
          }
        }
      },
      '/chat/conversations': {
        get: {
          summary: 'The chats the caller is in',
          description:
            'Scope chats (Staff, Members and Fans of a team; Staff, All Staff ' +
            'and Announcements of a division; a league’s Org and, while it ' +
            'manages umpires, its Umpires, `leagueUmpires`) and DMs, each ' +
            '`{id, kind, title, scope, scopeName, lastSeq, lastMessageAt, ' +
            'unread, canPost, canModerate, locked, noHolder, closed, ' +
            'memberCount, people}`. `title` and `scopeName` are null for a ' +
            'DM; `people` lists, for a DM, everybody else who was in it ' +
            'with the caller as `{userId, shortName, left, avatarUrl}` (current ' +
            'members, and those who left after the caller joined), and is ' +
            'empty for a scope chat. `lastMessageAt` is null before the ' +
            'first message. A chat of a kind added since the first eight ' +
            '(`leagueUmpires`, and from 2.0 `divisionStaff`, `divisionAllStaff` ' +
            'and `divisionAnnouncements`) is listed only when the request names it in ' +
            '`x-teamstation-chat-kinds` (comma-separated), so a client built ' +
            'before it never meets a kind it cannot read. Somebody who is not an account, or is under ' +
            '13 by birth month, is in none. Additive `preferences` describes ' +
            'only the caller: `{pinned, muted, manualUnread, manualUnreadRevision}`. ' +
            '`lastPostId`, `lastPostSeq`, `lastPostAt` describe the latest post, ' +
            'including a deleted post; edits, reactions and preferences do not change post recency. ' +
            'Additive `avatarName` and `avatarUrl` describe the scope’s own identity ' +
            'and signed image URL, or null for a DM. Additive `leagueId` and ' +
            '`leaguePictureUrl` are a division chat\u2019s league and its signed ' +
            'picture, which its tile falls back on; null for every other chat. ' +
            'DM people have an optional ' +
            '`avatarUrl`, null for former members. Older responses may omit these fields.',
          security: [{ bearer: [] }],
          responses: {
            200: { description: 'The chats' },
            401: errorResponse
          }
        }
      },
      '/chat/conversations/{conversationId}/preferences': {
        patch: {
          summary: 'Update personal conversation preferences',
          description:
            'Current members only. Accepts one or more boolean fields: pinned, muted, manualUnread. Never changes membership, message timestamps or public read receipts. Setting manualUnread increments its revision. Only the caller and their signed-in clients see these preferences.',
          security: [{ bearer: [] }],
          parameters: [conversationIdParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  minProperties: 1,
                  properties: {
                    pinned: { type: 'boolean' },
                    muted: { type: 'boolean' },
                    manualUnread: { type: 'boolean' }
                  }
                }
              }
            }
          },
          responses: {
            200: { description: 'Personal preferences and unread revision' },
            400: errorResponse,
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/chat/conversations/{conversationId}/pins': {
        get: {
          summary: 'List personal message pins',
          description:
            'Current members only. Returns only the caller’s [{messageId, pinnedAt}], newest pin first. Contains no decrypted message content.',
          security: [{ bearer: [] }],
          parameters: [conversationIdParam],
          responses: {
            200: { description: 'Personal pin references' },
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/chat/conversations/{conversationId}/pins/{messageId}': {
        put: {
          parameters: [
            conversationIdParam,
            {
              name: 'messageId',
              in: 'path',
              required: true,
              schema: { type: 'string' }
            }
          ],
          summary: 'Pin a message personally',
          description:
            'Current members only; the target is an uncleared post in this conversation. Idempotent. Returns the caller’s complete personal pin list; not a shared conversation pin.',
          security: [{ bearer: [] }],
          responses: {
            200: { description: 'Personal pin references' },
            401: errorResponse,
            404: errorResponse
          }
        },
        delete: {
          parameters: [
            conversationIdParam,
            {
              name: 'messageId',
              in: 'path',
              required: true,
              schema: { type: 'string' }
            }
          ],
          summary: 'Unpin a message personally',
          description:
            'Current members only. Idempotent. Returns the caller’s complete personal pin list.',
          security: [{ bearer: [] }],
          responses: {
            200: { description: 'Personal pin references' },
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/chat/conversations/{conversationId}/members': {
        get: {
          summary: "A chat's members",
          description:
            'For members only; anybody else gets 404. Each is `{userId, ' +
            'shortName, compactName?, avatarUrl, label, affiliations, ' +
            'isModerator, isApprover, eligible, hasIdentity, identityKey, ' +
            'generation}`. ' +
            '`shortName` is full for somebody the caller may read in full; ' +
            '`compactName` is then the public label, what a mention writes. ' +
            '`affiliations` is the line under the name: the guarded players, ' +
            'guardians and teams the caller may see, empty when none is.',
          security: [{ bearer: [] }],
          parameters: [conversationIdParam],
          responses: {
            200: { description: 'The members' },
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/chat/conversations/{conversationId}/reads': {
        get: {
          summary: "Every member's read cursor",
          description:
            'For members only. `[{userId, seq}]` for every member with a ' +
            'cursor.',
          security: [{ bearer: [] }],
          parameters: [conversationIdParam],
          responses: {
            200: { description: 'The cursors' },
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/chat/conversations/{conversationId}/log': {
        get: {
          summary: "A chat's membership log",
          description:
            'For members only. The hash-chained rows after `after` (0 for ' +
            'all), oldest first, at most 1,000: `{seq, event, userId, ' +
            'actorUserId, reason, prevHash, hash, at}`, the hashes in ' +
            'base64url and `at` in milliseconds.',
          security: [{ bearer: [] }],
          parameters: [
            conversationIdParam,
            {
              name: 'after',
              in: 'query',
              required: false,
              schema: { type: 'integer', minimum: 0 }
            }
          ],
          responses: {
            200: { description: 'The rows' },
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/chat/dm-candidates': {
        get: {
          summary: 'The people the caller may start a DM with',
          description:
            'Exactly those the DM rules let the caller name, whose name holds ' +
            '`q`, at most 50: `{userId, shortName, compactName?, ' +
            'avatarUrl, affiliations}`, `compactName` the public label beside a full ' +
            '`shortName`, `affiliations` the line under the name (guarded ' +
            'players, guardians and teams the caller may see, empty when none ' +
            'is). Empty for ' +
            'somebody whose only tie is following a team, and for a minor ' +
            '(13–17) who plays on no team and has no guardian; such a minor ' +
            'is in nobody else’s list either. 403 `ageRequired` for a ' +
            'caller with no age, `underAge` under 13.',
          security: [{ bearer: [] }],
          parameters: [
            {
              name: 'userId',
              in: 'query',
              required: false,
              description:
                'Optional exact recipient filter (merged identities resolve to the surviving user); omitted returns all matching candidates.',
              schema: { type: 'string' }
            },
            {
              name: 'q',
              in: 'query',
              required: false,
              schema: { type: 'string' }
            }
          ],
          responses: {
            200: { description: 'The candidates' },
            401: errorResponse
          }
        }
      },
      '/chat/dm-reach': {
        get: {
          summary: 'How the caller can message a person',
          description:
            '`{reach}`: `direct` when the DM rules let the caller start a DM ' +
            'with `userId`; `proxies` when `userId` is a player who cannot ' +
            'sign in (no eligible account), whom the caller may name as a ' +
            'player, and who has somebody the caller can message instead ' +
            '(`GET /chat/dm-proxies`); null otherwise. Merged identities ' +
            'resolve to the surviving user.',
          security: [{ bearer: [] }],
          parameters: [
            {
              name: 'userId',
              in: 'query',
              required: true,
              schema: { type: 'string' }
            }
          ],
          responses: {
            200: { description: 'The reach' },
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/chat/dm-proxies': {
        get: {
          summary: 'Whom to message for a player who cannot be messaged',
          description:
            '`{player: {userId, shortName}, kind, why, people}`: the guardians ' +
            'and adult family members of player `userId` the caller can ' +
            'message (`kind: guardians`), or, with none, the player’s ' +
            'current coaches the caller can message (`kind: coaches`), never ' +
            'the caller, each `{userId, shortName, compactName?, avatarUrl, ' +
            'affiliations}` and ordered by name. `why` is `noAccount` when ' +
            'the player has no account they can sign in with, and ' +
            '`tooYoung` when they have one but are under 13. 404 when `GET ' +
            '/chat/dm-reach` would not answer `proxies` for the player.',
          security: [{ bearer: [] }],
          parameters: [
            {
              name: 'userId',
              in: 'query',
              required: true,
              schema: { type: 'string' }
            }
          ],
          responses: {
            200: { description: 'The people' },
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/chat/included-adults': {
        get: {
          summary: 'Adults to include beside minors (MAAPP)',
          description:
            'For minors (13–17) the caller may name (comma-separated ' +
            '`playerIds`); otherwise 403 `notCandidate`. Their included ' +
            'adults: guardians, adult family members, and the adult ' +
            'admins, coaches, assistants, owners and managers of the teams ' +
            'they play on, whose name holds `q` when given. Never the ' +
            'caller. Each is `{userId, shortName, compactName?, label}`.',
          security: [{ bearer: [] }],
          parameters: [
            {
              name: 'playerIds',
              in: 'query',
              required: true,
              schema: { type: 'string' }
            },
            {
              name: 'q',
              in: 'query',
              required: false,
              schema: { type: 'string' }
            }
          ],
          responses: {
            200: { description: 'The adults' },
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/chat/dms': {
        post: {
          summary: 'Start a DM',
          description:
            '`{userIds}`: 1 to 19 others (400 `dmSize` otherwise). Each must ' +
            'be somebody the caller may name (a minor, 13–17, only by their ' +
            'staff, peers and relatives), and the DM must keep the pair rule: ' +
            'every other member of a minor’s DM is their team’s admin, ' +
            'coach, assistant, owner or manager, a player of 13–17 or one no ' +
            'more than 4 years older sharing a team or division, or their adult ' +
            'guardian or family (403 `notCandidate` with `userIds` or ' +
            '`playerIds`); and, in a SafeSport LAO league, the MAAPP rule ' +
            '(409 `adultRequired` with `playerIds`). An open one-to-one between the same two is ' +
            'answered 200 instead of a new one (201). Answers the chat as ' +
            '`GET /chat/conversations` lists it. Audited.',
          security: [{ bearer: [] }],
          requestBody: userIdsBody,
          responses: {
            200: { description: 'The open one-to-one already there' },
            201: { description: 'The new DM' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            409: errorResponse
          }
        }
      },
      '/chat/dms/{conversationId}/members': {
        post: {
          summary: 'Add people to a DM',
          description:
            'For a member of the DM; anybody else gets 404. The same rules ' +
            'as starting one, and never past 20 members. A closed DM is 409 ' +
            '`closed`. Answers `{added}`. Audited.',
          security: [{ bearer: [] }],
          parameters: [conversationIdParam],
          requestBody: userIdsBody,
          responses: {
            200: { description: '`{added}`' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse,
            409: errorResponse
          }
        }
      },
      '/chat/dms/{conversationId}/members/me': {
        delete: {
          summary: 'Leave a DM',
          description:
            'Always allowed for a member. When those left break the pair ' +
            'rule or the MAAPP rule, the DM closes. Answers `{left, ' +
            'closed}`. Audited.',
          security: [{ bearer: [] }],
          parameters: [conversationIdParam],
          responses: {
            200: { description: '`{left, closed}`' },
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/chat/devices': {
        post: {
          summary: 'Register this device for chat',
          description:
            '`{name, platform, boxPublicKey, signPublicKey}` (X25519 and ' +
            'Ed25519 public keys, base64url). The device is bound to the ' +
            'session (taking the binding from any other device on it) and ' +
            'holds no keys until it enrols, is linked or resets. A machine ' +
            'token is refused (403 `sessionRequired`), on every chat key ' +
            'route. Answers the device as `GET /chat/devices` lists it. ' +
            'Notifies `{u, k: devices}`. Audited.',
          security: [{ bearer: [] }],
          requestBody: keyBody({
            name: { type: 'string' },
            platform: { type: 'string', enum: ['web', 'ios', 'android'] },
            boxPublicKey: b64,
            signPublicKey: b64
          }),
          responses: {
            201: { description: 'The device' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse
          }
        },
        get: {
          summary: "The caller's chat devices",
          description:
            'Revoked ones included, oldest first: `{id, name, platform, ' +
            'boxPublicKey, signPublicKey, createdAt, lastSeenAt, revokedAt, ' +
            'linked, current}`. `linked`: holds the current per-user key ' +
            'generation and is not revoked; `current`: bound to this session.',
          security: [{ bearer: [] }],
          responses: {
            200: { description: 'The devices' },
            401: errorResponse,
            403: errorResponse
          }
        }
      },
      '/chat/devices/{deviceId}': {
        delete: {
          summary: 'Revoke a chat device',
          description:
            "One of the caller's devices, from a linked device or from the " +
            'device itself (signing out); otherwise 403 `notHolder`. Its ' +
            'session is ended. When it held the current identity, every chat ' +
            'of the user is flagged for a new epoch and `GET /chat/me/keys` ' +
            'reports `pukNeedsRotation`. Revoking again changes nothing. ' +
            '`?keepSession=true` revokes the device bound to this session ' +
            'and keeps the session signed in (a device whose saved keys ' +
            'cannot be read, reset in place); 403 `notThisDevice` for any ' +
            'other device. Audited.',
          security: [{ bearer: [] }],
          parameters: [
            pathParam('deviceId'),
            {
              name: 'keepSession',
              in: 'query',
              schema: { type: 'boolean' },
              description:
                'Keep the session signed in; only for the device bound to it.'
            }
          ],
          responses: {
            200: { description: 'The device' },
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/chat/devices/{deviceId}/resume-challenge': {
        post: {
          summary: 'A nonce to resume a device with',
          description:
            '`{nonce, sessionId, expiresAt}`: 32 random bytes, good once and ' +
            'for two minutes, and the session the signature must name. 403 ' +
            '`unknownDevice` for a device the server does not have or that is ' +
            "another user's, `deviceRevoked` for a revoked one.",
          security: [{ bearer: [] }],
          parameters: [pathParam('deviceId')],
          responses: {
            200: { description: 'The challenge' },
            401: errorResponse,
            403: errorResponse
          }
        }
      },
      '/chat/devices/{deviceId}/resume': {
        post: {
          summary: 'Bind a device to this session again',
          description:
            "`{nonce, signature}`: the device's Ed25519 signature over " +
            '`lp(nonce) ‖ lp(deviceId) ‖ lp(sessionId)`. The nonce is spent ' +
            'by the attempt. 403 `badChallenge` (unknown, used or expired ' +
            'nonce), `badSignature`, `unknownDevice` or `deviceRevoked`. ' +
            'Answers the device. Audited.',
          security: [{ bearer: [] }],
          parameters: [pathParam('deviceId')],
          requestBody: keyBody({ nonce: b64, signature: b64 }),
          responses: {
            200: { description: 'The device' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse
          }
        }
      },
      '/chat/identity': {
        put: {
          summary: 'Enrol: publish the first identity',
          description:
            "The identity's id and public key, PUK generation 1's public key " +
            "with the identity's signature over `identity(userId) ‖ u64(1) ‖ " +
            "lp(publicKey)`, and the PUK private key boxed to this session's " +
            'device. `identity(userId)` is the eight-byte big-endian value ' +
            'for legacy account values through 2^53−1, otherwise `ff` followed ' +
            'by the full sixteen-byte big-endian value. The box uses ' +
            'HPKE `puk`; the device is then linked. 409 ' +
            '`identityExists` the second time, `idTaken` for a used id; 400 ' +
            '`badSignature`; 403 `noDevice` without a registered device. ' +
            'Opens a grant request (notifying `grant`) in every chat of the ' +
            "user's that has an epoch. Answers `{identityId, generation, " +
            'grantRequests}`. Audited.',
          security: [{ bearer: [] }],
          requestBody: identityBody,
          responses: {
            201: { description: 'Enrolled' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            409: errorResponse
          }
        }
      },
      '/chat/identity/reset': {
        post: {
          summary: 'Replace the identity from the device in hand',
          description:
            'The same body as enrolling. The old identity is replaced; every ' +
            "other device of the user's is revoked and its session ended; in " +
            'every chat of the user an `identityReset` row is logged, a new ' +
            'epoch flagged, and a grant request only an approver may fill ' +
            'opened where there is an epoch. 409 `noIdentity` with nothing ' +
            'to reset. Answers `{identityId, generation, revokedDeviceIds}`. ' +
            'Audited.',
          security: [{ bearer: [] }],
          requestBody: identityBody,
          responses: {
            201: { description: 'Reset' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            409: errorResponse
          }
        }
      },
      '/chat/puk': {
        post: {
          summary: 'Post the next per-user key generation',
          description:
            'From a linked device (403 `notHolder` otherwise): `{generation, ' +
            'publicKey, signature, previousKeysBox, boxes: [{deviceId, ' +
            'box}]}`. `generation` must be the current one plus 1 (409 ' +
            '`generationTaken`), signed by the current identity (400 ' +
            '`badSignature`), and boxed to exactly the linked devices at the ' +
            'current generation (400 `boxSet`). Flags every chat of the user ' +
            'for a new epoch and opens grant requests at the new generation. ' +
            'Answers `{generation, grantRequests}`. Audited.',
          security: [{ bearer: [] }],
          requestBody: keyBody({
            generation: { type: 'integer', minimum: 2 },
            publicKey: b64,
            signature: b64,
            previousKeysBox: b64,
            boxes: {
              type: 'array',
              items: {
                type: 'object',
                properties: { deviceId: { type: 'string' }, box: b64 }
              }
            }
          }),
          responses: {
            201: { description: 'Posted' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            409: errorResponse
          }
        }
      },
      '/chat/me/keys': {
        get: {
          summary: "The caller's keys, as this device holds them",
          description:
            '`{deviceId, linked, identity: {id, publicKey, createdAt} | ' +
            'null, generations: [{generation, publicKey, signature, ' +
            'previousKeysBox, box}], pukNeedsRotation}`: every generation of ' +
            "the current identity with this session's device's box of it.",
          security: [{ bearer: [] }],
          responses: {
            200: { description: 'The keys' },
            401: errorResponse,
            403: errorResponse
          }
        }
      },
      '/chat/users/{userId}/keys': {
        get: {
          summary: "Somebody's current identity and per-user key",
          description:
            'For a user who is or was a member of a chat the caller is in ' +
            'now (or the caller); 404 otherwise. `{userId, identity: {id, ' +
            'publicKey, createdAt} | null, puk: {generation, publicKey, ' +
            'signature} | null}`.',
          security: [{ bearer: [] }],
          parameters: [userIdParam],
          responses: {
            200: { description: 'The keys' },
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/chat/identities/{identityId}': {
        get: {
          summary: 'An identity, current or replaced',
          description:
            '`{id, userId, publicKey, createdAt, replacedAt}`, with the same ' +
            'reach as a user’s keys; 404 otherwise.',
          security: [{ bearer: [] }],
          parameters: [pathParam('identityId')],
          responses: {
            200: { description: 'The identity' },
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/chat/links': {
        post: {
          summary: 'Ask to link this device',
          description:
            "This session's device, not yet linked (409 `alreadyLinked`), " +
            "asks the user's linked devices for the identity. 409 " +
            '`noIdentity` or `noLinkedDevice` (reset instead), 403 ' +
            '`noDevice`. Lasts ten minutes. Answers `{id, newDeviceId, ' +
            'createdAt, expiresAt, approved, declined, expired, approvedByDeviceId, ' +
            'box}`. Notifies `{u, k: link}`. Audited.',
          security: [{ bearer: [] }],
          responses: {
            201: { description: 'The link' },
            401: errorResponse,
            403: errorResponse,
            409: errorResponse
          }
        },
        get: {
          summary: 'Open link requests',
          description:
            "The user's unapproved, unexpired requests from unrevoked " +
            'devices: `{id, newDevice: {id, name, platform, boxPublicKey}, ' +
            'createdAt, expiresAt}`. Both screens show the six digits of ' +
            '`linkCode(boxPublicKey, id)`.',
          security: [{ bearer: [] }],
          responses: {
            200: { description: 'The requests' },
            401: errorResponse,
            403: errorResponse
          }
        }
      },
      '/chat/links/{linkId}': {
        get: {
          summary: 'One link request',
          description:
            "One of the user's links, with `box` once approved; 404 " +
            'otherwise. The new device polls it.',
          security: [{ bearer: [] }],
          parameters: [pathParam('linkId')],
          responses: {
            200: { description: 'The link' },
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/chat/links/{linkId}/approve': {
        post: {
          summary: 'Approve a link',
          description:
            'From a linked device of the same user (403 `notHolder`): `{box, ' +
            'pukBoxes: [{generation, box}]}`, the identity private key boxed ' +
            'to the new device (HPKE `link`) and one PUK box per generation ' +
            '(HPKE `puk`; 400 `boxSet` otherwise). 409 `linkExpired`, ' +
            '`linkDeclined`; 403 `deviceRevoked` for a revoked new device. ' +
            'Repeated approval returns the original decision without replacing boxes. ' +
            'Answers the link. Notifies `{u, k: link}`. Audited.',
          security: [{ bearer: [] }],
          parameters: [pathParam('linkId')],
          requestBody: keyBody({
            box: b64,
            pukBoxes: {
              type: 'array',
              items: {
                type: 'object',
                properties: { generation: { type: 'integer' }, box: b64 }
              }
            }
          }),
          responses: {
            200: { description: 'The approved link' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse,
            409: errorResponse
          }
        }
      },
      '/chat/links/{linkId}/decline': {
        post: {
          summary: 'Decline a chat device link request',
          description:
            'A linked device of the same user declines the request (403 `notHolder`). ' +
            'This does not revoke any device. 403 `deviceRevoked` for a revoked new device. ' +
            'First decision wins: 409 `linkApproved` or `linkExpired`; repeated decline returns the original result. ' +
            'The inbox and live prompts share this state.',
          security: [{ bearer: [] }],
          parameters: [pathParam('linkId')],
          responses: {
            200: { description: 'The declined link' },
            401: errorResponse,
            403: errorResponse,
            404: errorResponse,
            409: errorResponse
          }
        }
      },
      '/chat/conversations/{conversationId}/epochs': {
        get: {
          summary: "A chat's epochs and the caller's boxes",
          description:
            'For members only. `{latest, needsRotation, noHolder, epochs, ' +
            'boxes}`: `epochs` after `after` (0 for all), oldest first, each ' +
            '`{epoch, createdByUserId, identityId, previousKeyBox, ' +
            'chainBreak, signature, createdAt}`; `boxes` are the caller’s ' +
            'epoch keys under their current identity, from epoch `after` on, ' +
            'each `{epoch, identityId, pukGeneration, box, grantedByUserId}` ' +
            '(HPKE `epoch`, or `grant` when `grantedByUserId` is set). Bytes ' +
            'are base64url. historyRecoveryVersion=1 advertises historical recovery independently of freshEpochsEnabled. With boxesAfter, boxes are independently paginated by delivery order, with nextBoxesCursor and hasMoreBoxes; the cursor is a decimal bigint string, not a number.',
          security: [{ bearer: [] }],
          parameters: [
            conversationIdParam,
            {
              name: 'boxesAfter',
              in: 'query',
              required: false,
              description:
                'Independent exclusive box delivery cursor. Omission keeps legacy epoch filtering; use 0 to begin.',
              schema: { type: 'string', pattern: '^(0|[1-9][0-9]*)$' }
            },
            {
              name: 'boxLimit',
              in: 'query',
              required: false,
              description: 'Requires boxesAfter.',
              schema: {
                type: 'integer',
                minimum: 1,
                maximum: 100,
                default: 100
              }
            },
            {
              name: 'after',
              in: 'query',
              required: false,
              schema: { type: 'integer', minimum: 0 }
            }
          ],
          responses: {
            200: { description: 'The epochs and boxes' },
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        },
        post: {
          summary: 'Make the next epoch',
          description:
            'From a member’s linked device (403 `notHolder` otherwise): ' +
            '`{epoch, previousKeyBox, signature, boxes: [{userId, ' +
            'pukGeneration, box}]}`. `epoch` is the latest plus 1 (409 ' +
            '`epochTaken` when somebody made it first; 400 `epochGap` past ' +
            'it). Epoch 1 has no `previousKeyBox` and may come from any ' +
            'eligible member. A later one needs a creator holding the latest ' +
            'epoch and its `previousKeyBox` (403 `notHolder`), unless no ' +
            'current member holds it: then any member with an identity makes ' +
            'it with no `previousKeyBox`, as a chain break, which supersedes ' +
            'every open grant request. The signature is the creator’s current ' +
            'identity’s (400 `badSignature`). The boxes name exactly the ' +
            'eligible members (at a chain break, every member with an ' +
            'identity) at their current generations (400 `boxSet`). Clears ' +
            '`needs_rotation`, fills the boxed members’ requests, opens ' +
            'requests for the rest, notifies `epoch`. A closed chat is 409 ' +
            '`closed`. Answers `{epoch, chainBreak, boxed, grantRequests}`. ' +
            'Optional mode=fresh is feature-gated and allows a current posting member whose identity has no latest box to publish a null-backlink epoch. Existing holders receive repairRequired; a disabled switch returns freshDisabled. Future recipients include reset identities, while historical approval remains pending. Omission or continue uses legacy rules. Audited.',
          security: [{ bearer: [] }],
          parameters: [conversationIdParam],
          requestBody: keyBody({
            mode: {
              type: 'string',
              enum: ['continue', 'fresh'],
              default: 'continue'
            },
            epoch: { type: 'integer', minimum: 1 },
            previousKeyBox: { ...b64, nullable: true },
            signature: b64,
            boxes: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  userId: userIdSchema,
                  pukGeneration: { type: 'integer' },
                  box: b64
                }
              }
            }
          }),
          responses: {
            201: { description: 'Made' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse,
            409: errorResponse
          }
        }
      },
      '/chat/grants': {
        get: {
          summary: 'Open grant requests in the caller’s chats',
          description:
            'Every open request of a current member in a chat the caller is ' +
            'in, oldest first: `{id, conversationId, epoch, userId, ' +
            'identityId, identityKey, pukGeneration, pukPublicKey, ' +
            'pukSignature, identityReset, canApprove, openedAt}`. `epoch` is ' +
            'the latest, the one to box; `identityReset` marks an identity ' +
            'that replaced one the chat had seen, which only an approver ' +
            '(`canApprove`) may fill; `canApprove` is false on the caller’s ' +
            'own reset request. scope=history instead returns {requests,nextCursor}, with string IDs, segmentStartEpoch, fixed targetEpoch, coveredThroughEpoch, recipient identity/PUK, requiresApproval and canApprove. Legacy default remains an array.',
          security: [{ bearer: [] }],
          parameters: [
            {
              name: 'scope',
              in: 'query',
              required: false,
              description:
                'Omitted: current legacy requests. history: closed-segment requests.',
              schema: { type: 'string', enum: ['history'] }
            },
            {
              name: 'cursor',
              in: 'query',
              required: false,
              description:
                'Requires history scope; exclusive ascending request ID.',
              schema: {
                type: 'string',
                default: '0',
                pattern: '^(0|[1-9][0-9]*)$'
              }
            },
            {
              name: 'limit',
              in: 'query',
              required: false,
              description: 'Requires history scope.',
              schema: {
                type: 'integer',
                default: 100,
                minimum: 1,
                maximum: 100
              }
            }
          ],
          responses: {
            200: { description: 'The requests' },
            401: errorResponse,
            403: errorResponse
          }
        },
        post: {
          summary: 'Fill grant requests',
          description:
            'From a linked device (403 `notHolder`): `{boxes: [{conversationId, ' +
            'epoch, userId, identityId, pukGeneration, box}]}`, 1 to 500 (400 ' +
            'otherwise), each the latest epoch’s key boxed (HPKE `grant`) to ' +
            'an open request. The caller must be a member holding the latest ' +
            'epoch of each chat named (404, 403 `notHolder`) and an approver ' +
            'for a reset identity other than their own (403 `notApprover`); ' +
            'any refusal refuses the ' +
            'whole batch. A box for an older epoch or a request no longer ' +
            'open is skipped. Closes each request it fills and notifies ' +
            '`grant`. Answers `{filled, skipped: [{conversationId, userId, ' +
            'identityId, pukGeneration, reason}]}`. Audited.',
          security: [{ bearer: [] }],
          parameters: [
            {
              name: 'scope',
              in: 'query',
              required: false,
              description:
                'Omitted: legacy latest grants; history: fixed segment grants, maximum 100 boxes. Each adds requestId, targetEpoch, and optional approveHistory=false. epoch is the actual supplied prefix, not necessarily the target. Returns {filled,results}; results contain requestId, coveredThroughEpoch and completed/partial/alreadyCovered/skipped status. Explicit approval requires another current approver with a distribution path to the supplied key; malformed or unauthorized batches roll back.',
              schema: { type: 'string', enum: ['history'] }
            }
          ],
          requestBody: keyBody({
            boxes: {
              type: 'array',
              maxItems: 500,
              items: {
                type: 'object',
                properties: {
                  conversationId: { type: 'string' },
                  epoch: { type: 'integer' },
                  userId: userIdSchema,
                  identityId: { type: 'string' },
                  pukGeneration: { type: 'integer' },
                  box: b64
                }
              }
            }
          }),
          responses: {
            200: { description: 'Filled' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/chat/conversations/{conversationId}/messages': {
        get: {
          summary: "A chat's messages",
          description:
            'For members only, oldest first: the first `limit` (default ' +
            '100, at most 500) with `seq` after `after`, or, given only ' +
            '`before`, the last `limit` before it. Each is `{id, ' +
            'conversationId, seq, epoch, senderUserId, senderIdentityId, ' +
            'kind, targetIds, nonce, ciphertext, signature, attachmentIds, ' +
            'clearedAt, createdAt}`; a cleared message has an empty ' +
            '`ciphertext`. Bytes are base64url.',
          security: [{ bearer: [] }],
          parameters: [
            conversationIdParam,
            ...['after', 'before', 'limit'].map(name => ({
              name,
              in: 'query',
              required: false,
              schema: { type: 'integer', minimum: 0 }
            }))
          ],
          responses: {
            200: { description: 'The messages' },
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        },
        post: {
          summary: 'Post a message',
          description:
            'From a member’s linked device (403 `notHolder`): `{id, epoch, ' +
            'kind, senderIdentityId, targetIds?, attachmentIds?, ' +
            'previewAttachmentId?, nonce, ciphertext, signature}`. `id` is ' +
            'the client’s `msg_` id: a ' +
            'repeat by the same sender in the same chat answers 200 with the ' +
            'stored row, the id anywhere else is 409 `idTaken`. `kind` is ' +
            '`post`, `reaction`, `edit`, `delete` or `moderatorDelete`; ' +
            '`targetIds` come with the two deletes and nothing else, ' +
            '`attachmentIds` (completed uploads by the sender in this chat, ' +
            '400 `attachment`) with posts only (400 otherwise). ' +
            '`previewAttachmentId` names the link preview’s encrypted ' +
            'thumbnail, an upload checked the same way, on a `post` or an ' +
            '`edit` only and not repeating one of its `attachmentIds` (400 ' +
            '`Invalid preview attachment`); it is stored with the message’s ' +
            'other attachments and listed among its `attachmentIds`. The ' +
            'ciphertext is at most 64 KiB. 409: `closed`, `staleIdentity` ' +
            '(not the sender’s current identity), `staleEpoch` (not the ' +
            'latest epoch), `locked` (no box for it). In Announcements only ' +
            'division staff post, edit and delete (403 `notStaff`); anybody ' +
            'reacts. `delete` targets the sender’s own messages (403 ' +
            '`notYours`), `moderatorDelete` needs a moderator (403 ' +
            '`notModerator`); targets are posts, edits or reactions in this ' +
            'chat (400 `target`). Both clear their targets and delete the ' +
            'attachments only those referenced. The signature is the ' +
            'sender identity’s (400 `badSignature`). Notifies `message` with ' +
            'the `seq`. A DM recipient blocking the sender returns 403 ' +
            '`forbidden` with `details.reason: recipientBlocked`. ' +
            'Answers 201 with the message. Not audited.',
          security: [{ bearer: [] }],
          parameters: [conversationIdParam],
          requestBody: keyBody({
            id: { type: 'string', pattern: '^msg_[a-z2-7]{26}$' },
            epoch: { type: 'integer', minimum: 1 },
            kind: {
              type: 'string',
              enum: ['post', 'reaction', 'edit', 'delete', 'moderatorDelete']
            },
            senderIdentityId: { type: 'string' },
            nonce: b64,
            ciphertext: b64,
            signature: b64
          }),
          responses: {
            200: { description: 'The stored message, for a repeat' },
            201: { description: 'Posted' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse,
            409: errorResponse
          }
        }
      },
      '/chat/conversations/{conversationId}/read': {
        put: {
          summary: 'Move the read cursor',
          description:
            'For members only: `{seq}`, at most the chat’s last `seq` (400 ' +
            '`seq`). The cursor never moves back; a move notifies `read`. ' +
            'Optional `clearManualUnreadRevision` clears personal manual unread only ' +
            'when it matches the current revision, so an older in-flight read cannot ' +
            'clear a later Mark unread. Answers `{seq}` as the cursor stands. Not audited.',
          security: [{ bearer: [] }],
          parameters: [conversationIdParam],
          requestBody: keyBody(
            {
              seq: { type: 'integer', minimum: 0 },
              clearManualUnreadRevision: { type: 'integer', minimum: 0 }
            },
            ['seq']
          ),
          responses: {
            200: { description: 'The cursor' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/chat/blocks': {
        get: {
          summary: 'List the signed-in person’s blocked chat participants',
          description:
            'Session only. Returns userId, shortName, avatarUrl, historical userIds and createdAt for each personal block. No encryption keys are required.',
          security: [{ bearer: [] }],
          responses: {
            200: { description: 'Personal blocked people' },
            401: errorResponse,
            403: errorResponse
          }
        }
      },
      '/chat/blocks/{userId}': {
        put: {
          parameters: [
            {
              name: 'userId',
              in: 'path',
              required: true,
              schema: { type: 'string' }
            }
          ],
          summary: 'Block a chat participant',
          description:
            'Idempotent, session only. Requires a shared current or historical chat. Hides their past and future messages and attachments for the caller and prevents their direct messages. Notifies only the caller’s devices; memberships and roles remain unchanged. Returns the caller’s block list.',
          security: [{ bearer: [] }],
          responses: {
            200: { description: 'Blocked' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        },
        delete: {
          parameters: [
            {
              name: 'userId',
              in: 'path',
              required: true,
              schema: { type: 'string' }
            }
          ],
          summary: 'Unblock a chat participant',
          description:
            'Idempotent, session only. Removes only the caller’s block and returns their block list. Remains available after leaving the shared chat; previous messages become readable again.',
          security: [{ bearer: [] }],
          responses: {
            200: { description: 'Unblocked' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/chat/reports': {
        post: {
          summary: 'Report a message',
          description:
            'By a member of its chat (404 otherwise): `{messageId, ' +
            'plaintext, messageKey}`, the message’s own key (base64url, 32 ' +
            'bytes), never the epoch’s. The server copies the message into ' +
            'the report and stores it `verified` when the sender’s signature ' +
            'holds and opening the ciphertext with the key gives exactly the ' +
            'plaintext. A deleted message is 409 `cleared`. Answers 201 ' +
            '`{id, verified}`. Optional blockSender atomically blocks the stored sender, using the same personal block policy, and adds blockedUserIds containing every merged identity of that sender so clients can hide cached messages immediately. Audited.',
          security: [{ bearer: [] }],
          requestBody: keyBody(
            {
              messageId: { type: 'string' },
              plaintext: { type: 'string' },
              messageKey: b64,
              blockSender: { type: 'boolean', default: false }
            },
            ['messageId', 'plaintext', 'messageKey']
          ),
          responses: {
            201: { description: 'Reported' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse,
            409: errorResponse
          }
        }
      },
      '/leagues/{leagueId}/sponsors': {
        get: {
          summary: "A league's sponsor features",
          description:
            'For an administrator of the league (404 for a league that is ' +
            'not there): `{totals: {logoCredits, reelCredits, eventSlots}, ' +
            'logos, reels, placements, keptSlots}`. Every league holds 300 ' +
            'game logo credits, 1,000 reel broadcast credits and 10 event ' +
            'stream slots. Logos and reels are in the order they were ' +
            'accepted, inactive ones included; `placements` are the listed ' +
            'sponsored rows, by start time. Every change below answers this.',
          security: [{ bearer: [] }],
          parameters: [pathParam('leagueId')],
          responses: {
            200: { description: 'What the league holds' },
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/leagues/{leagueId}/sponsors/media': {
        post: {
          summary: 'Upload a sponsor logo, reel or row picture',
          description:
            'The raw bytes of a file the client has already shrunk; the ' +
            'server only checks it, in order: its size, its magic bytes, ' +
            'then its dimensions or ffprobe’s reading. A logo is a PNG ' +
            'within 480 × 270 (at most 1 MB); a reel an H.264 MP4 of 10–15 ' +
            's, within 640 × 360, at most 30 fps, 1.7 Mbit/s and 3.2 MB; a ' +
            'row logo a JPEG or PNG of 128 × 128 and a row background one ' +
            'within 1,920 × 224 (each at most 4 MB). A refusal is a 400 ' +
            'with the sentence the screen shows. Answers 201 `{mediaId, ' +
            'url, width, height, durationMs}`; an upload nothing uses ' +
            'within a day is deleted. For an administrator of the league; ' +
            'the body is read only once that is known.',
          security: [{ bearer: [] }],
          parameters: [
            pathParam('leagueId'),
            {
              name: 'purpose',
              in: 'query',
              required: true,
              schema: {
                type: 'string',
                enum: ['logo', 'reel', 'rowLogo', 'rowBackground']
              }
            }
          ],
          requestBody: {
            required: true,
            content: {
              'application/octet-stream': {
                schema: { type: 'string', format: 'binary' }
              }
            }
          },
          responses: {
            201: { description: 'Stored' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse,
            503: errorResponse
          }
        }
      },
      '/leagues/{leagueId}/sponsors/logos': {
        post: {
          summary: 'List a sponsor logo',
          description:
            '`{mediaId, name, allocation}`: one of the league’s unused logo ' +
            'uploads, after every logo it has accepted, with `allocation` ' +
            'game logo credits (a whole number, at least 1, within what the ' +
            'league has left). A logo’s image never changes: a new image is ' +
            'a new logo. Answers 201 with the league’s sponsor features.',
          security: [{ bearer: [] }],
          parameters: [pathParam('leagueId')],
          requestBody: keyBody({
            mediaId: { type: 'string' },
            name: { type: 'string' },
            allocation: { type: 'integer', minimum: 1 }
          }),
          responses: {
            201: { description: 'Listed' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/sponsors/logos/{logoId}': {
        patch: {
          summary: "Change an active sponsor logo's allocation",
          description:
            '`{allocation}`: at least what it has used, within the league’s ' +
            'credits. An inactive logo’s cannot change.',
          security: [{ bearer: [] }],
          parameters: [pathParam('logoId')],
          requestBody: keyBody({ allocation: { type: 'integer', minimum: 1 } }),
          responses: {
            200: { description: 'Changed' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/sponsors/logos/{logoId}/deactivate': {
        post: {
          summary: 'Deactivate a sponsor logo',
          description:
            'A logo that has used credits stays, inactive, its allocation ' +
            'still counted; an unused one is removed and its allocation ' +
            'returns.',
          security: [{ bearer: [] }],
          parameters: [pathParam('logoId')],
          responses: {
            200: { description: 'Deactivated' },
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/leagues/{leagueId}/sponsors/reels': {
        post: {
          summary: 'List a sponsor reel',
          description:
            '`{mediaId, name, allocation}`, as a logo is listed, with reel ' +
            'broadcast credits. Answers 201 with the league’s sponsor ' +
            'features.',
          security: [{ bearer: [] }],
          parameters: [pathParam('leagueId')],
          requestBody: keyBody({
            mediaId: { type: 'string' },
            name: { type: 'string' },
            allocation: { type: 'integer', minimum: 1 }
          }),
          responses: {
            201: { description: 'Listed' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/sponsors/reels/{reelId}': {
        patch: {
          summary: "Change an active sponsor reel's allocation",
          description: '`{allocation}`, as for a logo.',
          security: [{ bearer: [] }],
          parameters: [pathParam('reelId')],
          requestBody: keyBody({ allocation: { type: 'integer', minimum: 1 } }),
          responses: {
            200: { description: 'Changed' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/sponsors/reels/{reelId}/deactivate': {
        post: {
          summary: 'Deactivate a sponsor reel',
          description: 'As for a logo.',
          security: [{ bearer: [] }],
          parameters: [pathParam('reelId')],
          responses: {
            200: { description: 'Deactivated' },
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/leagues/{leagueId}/sponsors/rows': {
        post: {
          summary: "Place a sponsored row in the league's event stream",
          description:
            '`{logoMediaId, backgroundMediaId, title, message, url, ' +
            'textColor, startsAt}`: the league’s own row logo and ' +
            'background uploads, a title of at most 20 characters, a ' +
            'message of at most 90, an https URL, `dark` or `white` text ' +
            '(dark when left out) and the ISO date-time the row shows at. ' +
            'Uses one of the league’s event stream slots; refused when none ' +
            'is left. Answers 201 with the league’s sponsor features.',
          security: [{ bearer: [] }],
          parameters: [pathParam('leagueId')],
          requestBody: keyBody(
            {
              logoMediaId: { type: 'string' },
              backgroundMediaId: { type: 'string' },
              title: { type: 'string', maxLength: 20 },
              message: { type: 'string', maxLength: 90 },
              url: { type: 'string', format: 'uri' },
              textColor: { type: 'string', enum: ['dark', 'white'] },
              startsAt: { type: 'string', format: 'date-time' }
            },
            [
              'logoMediaId',
              'backgroundMediaId',
              'title',
              'message',
              'url',
              'startsAt'
            ]
          ),
          responses: {
            201: { description: 'Placed' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/sponsors/rows/{rowId}': {
        patch: {
          summary: 'Change a sponsored row',
          description:
            'Any of the fields a row is placed with, only within 24 hours ' +
            'of placing it; after that it can only be deleted. A picture ' +
            'left out keeps the row’s current one.',
          security: [{ bearer: [] }],
          parameters: [pathParam('rowId')],
          requestBody: keyBody(
            {
              logoMediaId: { type: 'string' },
              backgroundMediaId: { type: 'string' },
              title: { type: 'string', maxLength: 20 },
              message: { type: 'string', maxLength: 90 },
              url: { type: 'string', format: 'uri' },
              textColor: { type: 'string', enum: ['dark', 'white'] },
              startsAt: { type: 'string', format: 'date-time' }
            },
            []
          ),
          responses: {
            200: { description: 'Changed' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        },
        delete: {
          summary: 'Delete a sponsored row',
          description:
            'Within 24 hours of placing it the slot returns; after that ' +
            'the slot stays used.',
          security: [{ bearer: [] }],
          parameters: [pathParam('rowId')],
          responses: {
            200: { description: 'Deleted' },
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/leagues/{leagueId}/sponsors/sample': {
        get: {
          summary: "The video a league's sponsor previews play",
          description:
            'The league’s newest recording with a home-plate angle (a title ' +
            'with the word “home”), else its newest recording, from a game ' +
            'in one of its divisions or with one of its teams: `{kind: ' +
            '"recording", videoId, url, window, codecs, overlay}`, `url` and ' +
            '`codecs` (`hvc1`, `avc1` or null) as `/videos/{videoId}/playback` ' +
            'answers them and `window` 30:00–32:00 ' +
            'of a recording that long, else its first two minutes. Another ' +
            'league’s footage is never used. With none, `{kind: "node", ' +
            'url, window: [0, 120], overlay}`, the node’s sample video. ' +
            '`overlay` places the logo and reel as the node’s settings do.',
          security: [{ bearer: [] }],
          parameters: [pathParam('leagueId')],
          responses: {
            200: { description: 'The sample video' },
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/games/{gameId}/division': {
        get: {
          summary: 'Where a game counts, and where it could',
          description:
            'For a signed-in caller who can see the game (404 otherwise): ' +
            '`{divisionId, options, canMove, movable}`. `divisionId` is the ' +
            'division the game counts in, or null. `options` are the home ' +
            'and then the away team’s division for the game, those they ' +
            'have, each `{divisionId, name, teamId, canMove}`: the team’s ' +
            'active division in the season of the game’s division, or, for ' +
            'a division with no season, that division when the team plays ' +
            'in it. An option’s `canMove` says the caller may move the game ' +
            'there by the rules `PUT` gives, the host division’s included; ' +
            'the answer’s, that they may move it to any of ' +
            'them. `movable` says it is still before the first pitch and ' +
            'not withdrawn. Nobody may move a game the Auto-Scheduler placed ' +
            'between two divisions.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam],
          responses: {
            200: {
              description: 'Where the game counts',
              content: gameDivisionAnswer
            },
            401: errorResponse,
            404: errorResponse
          }
        },
        put: {
          summary: "Move a game to its home or its away team's division",
          description:
            'Body `{divisionId}`: one of the game’s `options` (400 for any ' +
            'other division, or an id that names none). Only before the ' +
            'first pitch: a game under way or final, with plays stored or ' +
            'its at-bat past the pregame, answers 409, as does a withdrawn ' +
            'game, and one the Auto-Scheduler placed between two divisions, ' +
            'which counts where its schedule says. **Who may call:** a site admin, or a caller who may ' +
            'schedule one of the game’s teams in its division (an admin of ' +
            'the team, of the game’s division or of its league) and ' +
            'administers the division the game moves to. A game that counts ' +
            'in a division that is neither team’s (a host division) moves ' +
            'only for an administrator of that division too. Anybody else ' +
            'who can see the game gets 403, and a game the caller cannot see ' +
            '404. Naming the division the game counts in already changes ' +
            'nothing. A move tells both divisions’ and both teams’ screens, ' +
            'and the game’s, drops its umpire assignments in positions the ' +
            'new division does not have, files an Auto-Scheduler game under ' +
            'the new division on the rescheduling list, and rebuilds its ' +
            'stats. Answers as ' +
            '`GET` does, after the move, in the same transaction.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['divisionId'],
                  additionalProperties: false,
                  properties: { divisionId: { type: 'string', minLength: 1 } }
                }
              }
            }
          },
          responses: {
            200: {
              description: 'Where the game counts now',
              content: gameDivisionAnswer
            },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse,
            409: errorResponse
          }
        }
      },
      '/games/{gameId}/sponsors': {
        get: {
          summary: "The sponsor logo and reels a game's players draw",
          description:
            'For anybody who may watch the game’s video (404 otherwise): ' +
            '`{leagueId, logo, reels, overlay}`. `logo` is `{url, width, ' +
            'height}`, the logo the game was given when its first recording ' +
            'began, or null; `reels` the reel broadcasts on its clock, in ' +
            'start order, each `{id, reelId, url, width, height, startMs, ' +
            'durationMs}` with `startMs` on the wall clock in epoch ms; ' +
            '`overlay` where the node’s settings put them. The league is the ' +
            'home team’s, or the away team’s when home is in none; null with ' +
            'no logo and no reels when it gave the game none. Reading it ' +
            'never charges a credit.',
          security: [{ bearer: [] }],
          parameters: [pathParam('gameId')],
          responses: {
            200: { description: 'The game’s sponsorship' },
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/sponsor-rows': {
        get: {
          summary: 'The sponsored rows a Schedule shows',
          description:
            'Exactly one of `team`, `division` or `scope=me`: the live ' +
            'sponsored rows of every league that manages a team in that ' +
            'Schedule (`teams.league_id`), by start, each `{id, leagueId, ' +
            'logoUrl, backgroundUrl, title, message, url, textColor, ' +
            'startsAt}`. A team is read as its Schedule is: by anybody ' +
            'signed in who may open the team (404 otherwise), and with ' +
            '`public=1` by anybody, signed out too. A division by its members ' +
            'and role holders (404 otherwise), and with `public=1` by ' +
            'anybody. `scope=me` reads the teams of the signed-in person’s ' +
            'own Schedule: their teams and every team of their divisions.',
          security: [{}, { bearer: [] }],
          parameters: [
            {
              name: 'team',
              in: 'query',
              schema: { type: 'string' },
              description: 'A team’s Schedule'
            },
            {
              name: 'division',
              in: 'query',
              schema: { type: 'string' },
              description: 'A division’s Schedule'
            },
            {
              name: 'scope',
              in: 'query',
              schema: { type: 'string', enum: ['me'] },
              description: 'The signed-in person’s own Schedule'
            },
            {
              name: 'public',
              in: 'query',
              schema: { type: 'string', enum: ['1'] },
              description:
                'With `team` or `division`: read as its public page, signed in or not'
            }
          ],
          responses: {
            200: { description: 'The sponsored rows, by start' },
            400: errorResponse,
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/chat/attachments': {
        post: {
          summary: 'Open an encrypted attachment upload',
          description:
            'In a chat the caller may post in (404 for a non-member, 403 ' +
            '`readOnly` for an Announcements reader or a closed chat): ' +
            '`{conversationId, size, digest}`, the sealed blob’s length (1 ' +
            'to what a 100 MiB file seals to) and its SHA-256 (base64url, ' +
            '32 bytes). Answers 201 `{id, conversationId, size, completed: ' +
            'false, partSize, parts, missing}`: send `parts` parts of ' +
            '`partSize` (8 MiB) bytes, the last short. 400 `noSpace` when ' +
            'the server has no Space. Needs a signed-in session. Audited.',
          security: [{ bearer: [] }],
          requestBody: keyBody({
            conversationId: { type: 'string' },
            size: { type: 'integer', minimum: 1 },
            digest: b64
          }),
          responses: {
            201: { description: 'Opened' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/chat/attachments/{attachmentId}': {
        get: {
          summary: 'An encrypted attachment',
          description:
            'For a member of its chat: a finished attachment as `{id, ' +
            'conversationId, size, digest, completed: true, url, ' +
            'expiresAt}`, `url` a presigned GET of the blob good for 10 ' +
            'minutes. To its uploader, an unfinished one as `{…, completed: ' +
            'false, partSize, parts, missing}`, so an interrupted upload ' +
            'sends only what is missing. Anybody else gets 404.',
          security: [{ bearer: [] }],
          parameters: [pathParam('attachmentId')],
          responses: {
            200: { description: 'The attachment' },
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/chat/attachments/{attachmentId}/parts/{index}': {
        put: {
          summary: 'One part of an attachment',
          description:
            'The uploader’s, while unfinished: the raw bytes of part ' +
            '`index` (from 0), exactly `partSize` bytes but the last. ' +
            'Sending one again replaces it. Answers `{received, parts, ' +
            'missing}`. 400 `part` for a wrong index or length, 413 `part` ' +
            'over 9 MiB, 409 `completed` once finished. Not audited.',
          security: [{ bearer: [] }],
          parameters: [pathParam('attachmentId'), pathParam('index')],
          requestBody: {
            required: true,
            content: {
              'application/octet-stream': {
                schema: { type: 'string', format: 'binary' }
              }
            }
          },
          responses: {
            200: { description: 'Stored' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse,
            409: errorResponse,
            413: errorResponse
          }
        }
      },
      '/chat/attachments/{attachmentId}/complete': {
        post: {
          summary: 'Finish an attachment',
          description:
            'The uploader’s, with every part sent (409 `partsMissing` with ' +
            '`missing` otherwise): the parts are joined and must hash to the ' +
            'declared digest (400 `digestMismatch`, and the parts are ' +
            'dropped), then the blob goes to the Space at ' +
            '`chat/<conversationId>/<attachmentId>`. Answers `{id, ' +
            'conversationId, size, digest, completed: true}`; again, the ' +
            'same. Audited.',
          security: [{ bearer: [] }],
          parameters: [pathParam('attachmentId')],
          responses: {
            200: { description: 'Finished' },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse,
            409: errorResponse
          }
        }
      },
      '/admin/chat/reports': {
        get: {
          summary: 'Reported messages',
          description:
            'Site administrators only. Newest first, at most 500; only the ' +
            'unresolved with `open=true`. Each is `{id, conversation: {id, ' +
            'kind, title}, messageId, reporter: {userId, shortName}, sender: ' +
            '{userId, shortName}, kind, sentAt, plaintext, verified, ' +
            'createdAt, resolvedAt}`. A report from a chat of a newer kind ' +
            '(`leagueUmpires`, `divisionStaff`, `divisionAllStaff`, ' +
            '`divisionAnnouncements`) is listed only when the request names that kind ' +
            'in `x-teamstation-chat-kinds`.',
          security: [{ bearer: [] }],
          parameters: [
            {
              name: 'open',
              in: 'query',
              required: false,
              schema: { type: 'boolean' }
            }
          ],
          responses: {
            200: { description: 'The reports' },
            401: errorResponse,
            403: errorResponse
          }
        }
      },
      '/admin/chat/reports/{reportId}/resolve': {
        put: {
          summary: 'Resolve a report',
          description:
            'Site administrators only. Marks the report resolved (once) and ' +
            'answers it as the list shows it. Audited.',
          security: [{ bearer: [] }],
          parameters: [pathParam('reportId')],
          responses: {
            200: { description: 'The report' },
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/teams/{teamId}/players/{userId}/settings': {
        put: {
          summary: "Set a player's name, jersey, positions, bats and throws",
          description:
            'For a coach, assistant or scorekeeper of the team — the flag ' +
            'set on the team, its division or its league — an admin of any of ' +
            'those, a guardian of the player, or a site admin. ' +
            'Anybody else, and a user who is not a player on the team, gets ' +
            '404. Send only the fields to change; a body with none is 400. ' +
            "`jersey` and `positions` are the player's place on this team. " +
            "`bats` and `throws` are the player's own and read the same on " +
            'every team; setting either marks them set by hand, so a ' +
            'roster import no longer overwrites them. Audited. ' +
            'The optional `name` replaces both trimmed name parts, with at least ' +
            'one nonblank part; it also requires permission to edit the player name. ' +
            'All submitted changes save atomically. ' +
            "Answers with the player's authorized roster entry as it now reads.",
          security: [{ bearer: [] }],
          parameters: [teamIdParam, userIdParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  minProperties: 1,
                  properties: {
                    name: {
                      type: 'object',
                      required: ['firstName', 'lastName'],
                      properties: {
                        firstName: {
                          type: 'string',
                          maxLength: PLAYER_NAME_MAX_LENGTH
                        },
                        lastName: {
                          type: 'string',
                          maxLength: PLAYER_NAME_MAX_LENGTH
                        }
                      },
                      description:
                        'Trimmed; at least one part must be nonblank.'
                    },
                    jersey: {
                      type: 'string',
                      nullable: true,
                      maxLength: JERSEY_MAX_LENGTH,
                      description: 'Trimmed; empty or null is no number.'
                    },
                    positions: {
                      type: 'array',
                      items: {
                        type: 'string',
                        enum: [...STORED_PLAYER_POSITIONS]
                      },
                      description:
                        'Replaces every position; stored once each, in this order.'
                    },
                    bats: {
                      type: 'string',
                      nullable: true,
                      enum: ['left', 'right', 'switch']
                    },
                    throws: {
                      type: 'string',
                      nullable: true,
                      enum: ['left', 'right']
                    }
                  }
                }
              }
            }
          },
          responses: {
            200: {
              description:
                "The player's roster entry, as GET /teams/{teamId}/roster lists it",
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/RosterEntry' }
                }
              }
            },
            400: errorResponse,
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/players/{userId}/settings': {
        put: {
          summary: 'Set how a player bats and throws',
          description:
            'The hands are the player\u2019s own and read the same on every ' +
            'team. For a guardian of the player, a coach, assistant, ' +
            'scorekeeper or admin of any team the player plays on, or a site ' +
            'admin; anybody else, and a ' +
            'merged row, gets 404. Only `bats` and `throws` are accepted: ' +
            '`jersey` and `positions` belong to a team ' +
            '(PUT /teams/{teamId}/players/{userId}/settings) and are 400 ' +
            'here, as is a body that changes nothing. Setting either hand ' +
            'marks them set by hand, so a roster import no longer ' +
            'overwrites them. Audited as `playerSettings`.',
          security: [{ bearer: [] }],
          parameters: [userIdParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  minProperties: 1,
                  properties: {
                    bats: {
                      type: 'string',
                      nullable: true,
                      enum: ['left', 'right', 'switch']
                    },
                    throws: {
                      type: 'string',
                      nullable: true,
                      enum: ['left', 'right']
                    }
                  }
                }
              }
            }
          },
          responses: {
            200: {
              description: 'The hands as they now read',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['userId', 'bats', 'throws'],
                    properties: {
                      userId: userIdSchema,
                      bats: {
                        type: 'string',
                        nullable: true,
                        enum: ['left', 'right', 'switch']
                      },
                      throws: {
                        type: 'string',
                        nullable: true,
                        enum: ['left', 'right']
                      }
                    }
                  }
                }
              }
            },
            400: errorResponse,
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/teams/{teamId}/players/{userId}/walk-up-song': {
        put: {
          summary: "Set a player's walk-up song on a team",
          description:
            'For a songkeeper or scorekeeper of the team — the flag set on ' +
            'the team, its division or its league — an admin of any of those, ' +
            'a guardian of the player, or a site ' +
            'admin. Anybody else, and a user who is not a player on the ' +
            'team, gets 404; a bad body is 400. Replaces any song the player ' +
            'had on the team. Audited, and announced on the game socket as a ' +
            '`walkUpSong` change to every subscribed game the team plays in. ' +
            'Answers with the song as stored.',
          security: [{ bearer: [] }],
          parameters: [teamIdParam, userIdParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/WalkUpSong' }
              }
            }
          },
          responses: {
            200: {
              description: 'The song as stored',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/WalkUpSong' }
                }
              }
            },
            400: errorResponse,
            401: errorResponse,
            404: errorResponse
          }
        },
        delete: {
          summary: "Remove a player's walk-up song on a team",
          description:
            'The same rights as setting one. Removing a song the player does ' +
            'not have is also 204. Audited, and a removal is announced on the ' +
            'game socket with `song: null`.',
          security: [{ bearer: [] }],
          parameters: [teamIdParam, userIdParam],
          responses: {
            204: { description: 'The player has no song on the team' },
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/teams/{teamId}/stats': {
        get: {
          summary: "A team's batting or pitching",
          description:
            'For members. Anybody else signed in is answered 403 ' +
            '`membersOnly`; a team that is not there (or merged into ' +
            'another), 404. An array of lines, a softball game\u2019s ERA over ' +
            '7 innings, and `rates.mba` on a batting line with softball ' +
            'games. With `withFlags=true` the answer is `{ lines, statFlags }` ' +
            'instead, each batting line with `byOpponentDivision` where its ' +
            'softball games span more than one opponent division. ' +
            'Batting lines carry `hrx` (home runs over the limit, each an at-bat and an out), and pitching lines `ilp` (illegal pitches); each is 0 on a game that has none. ' +
            'With `advanced=true` every line has `advanced`.',
          security: [{ bearer: [] }],
          parameters: [
            teamIdParam,
            {
              name: 'kind',
              in: 'query',
              schema: {
                type: 'string',
                enum: ['batting', 'pitching'],
                default: 'batting'
              }
            },
            {
              name: 'divisionId',
              in: 'query',
              schema: { type: 'string' },
              description:
                "This team's lines that count in this division, and also its " +
                `lines from games filed in this division. Here ${COUNTED_IN}. ` +
                'Every division when unset'
            },
            {
              name: 'withFlags',
              in: 'query',
              schema: { type: 'string', enum: ['true'] },
              description:
                'Answer `{ lines, statFlags }` rather than the array installed apps read'
            },
            advancedParam
          ],
          responses: {
            200: { description: 'A row per player' },
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/director/events/{gameId}/stream': {
        get: {
          summary: 'What this Director\u2019s camera on a game is doing',
          description:
            'Asked when a publish fails: the ingest writes why on the row, ' +
            'and that sentence beats the socket\u2019s, which can only say ' +
            'that a connection closed. The camera is the one the claim ' +
            'resolves.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam],
          responses: {
            200: {
              description: 'The state of this account\u2019s camera',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      gameId: { type: 'string' },
                      state: { type: 'string' },
                      lastError: { type: ['string', 'null'] }
                    }
                  }
                }
              }
            },
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/invites': {
        get: {
          summary: 'The invite codes for one league, division or team',
          description:
            'Answers `canInvite: false` with an empty list for somebody who ' +
            'can see the page but does not administer it, so the panel ' +
            'simply does not draw itself.',
          security: [{ bearer: [] }],
          parameters: [
            {
              name: 'scopeType',
              in: 'query',
              required: true,
              schema: { type: 'string', enum: ['league', 'division', 'team'] }
            },
            {
              name: 'scopeId',
              in: 'query',
              required: true,
              schema: { type: 'string' }
            }
          ],
          responses: {
            200: {
              description: 'What may be done here, and what is already made',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['canInvite', 'invites'],
                    properties: {
                      canInvite: { type: 'boolean' },
                      invites: {
                        type: 'array',
                        items: { $ref: '#/components/schemas/Invite' }
                      }
                    }
                  }
                }
              }
            },
            400: errorResponse,
            401: errorResponse
          }
        },
        post: {
          summary: 'Make an invite code',
          description:
            'Administrators only, of the very league, division or team named ' +
            '— and rights inherit downwards, so a league administrator may ' +
            'invite to any of its teams. A code of your own is allowed; ' +
            'left out, one is generated.',
          security: [{ bearer: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['scopeType', 'scopeId'],
                  properties: {
                    scopeType: {
                      type: 'string',
                      enum: ['league', 'division', 'team']
                    },
                    scopeId: { type: 'string' },
                    code: { type: 'string' },
                    label: { type: 'string' },
                    maxUses: { type: 'integer', minimum: 1 },
                    expiresAt: { type: 'string', format: 'date-time' }
                  }
                }
              }
            }
          },
          responses: {
            201: {
              description: 'The invite, with the address to hand out',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Invite' }
                }
              }
            },
            400: errorResponse,
            401: errorResponse,
            404: errorResponse,
            409: errorResponse
          }
        }
      },
      '/invites/{id}': {
        delete: {
          summary: 'Stop an invite code',
          description:
            'The row stays, so who came in through it can still be read.',
          security: [{ bearer: [] }],
          parameters: [
            {
              name: 'id',
              in: 'path',
              required: true,
              schema: { type: 'string' }
            }
          ],
          responses: {
            204: { description: 'Stopped' },
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/join/{code}': {
        get: {
          summary: 'What an invite code is worth',
          description:
            'Answered whether or not anybody is signed in: somebody with no ' +
            'account has to be told what they are being invited to before ' +
            'they hand over an address. An unknown code answers 404.',
          parameters: [
            {
              name: 'code',
              in: 'path',
              required: true,
              schema: { type: 'string' }
            }
          ],
          responses: {
            200: {
              description: 'The invitation',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/InviteInfo' }
                }
              }
            },
            404: errorResponse
          }
        }
      },
      '/join/{code}/redeem': {
        post: {
          summary: 'Take up an invitation as whoever is signed in',
          description:
            '`granted` is false when they already had the access, which is ' +
            'not a failure and does not cost the invite a use.',
          security: [{ bearer: [] }],
          parameters: [
            {
              name: 'code',
              in: 'path',
              required: true,
              schema: { type: 'string' }
            }
          ],
          responses: {
            200: {
              description: 'What they were let into',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['granted', 'scope'],
                    properties: {
                      granted: { type: 'boolean' },
                      scope: {
                        type: 'object',
                        properties: {
                          kind: {
                            type: 'string',
                            enum: ['league', 'division', 'team']
                          },
                          id: { type: 'string' },
                          name: { type: 'string' }
                        }
                      }
                    }
                  }
                }
              }
            },
            400: errorResponse,
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/join/{code}/email-code': {
        post: {
          summary: 'Ask for a sign-in code that carries this invitation',
          description:
            'The way somebody with no account comes in through a link. The ' +
            'account is made when that code is typed or its link opened — ' +
            'never here — so an address nobody can read gets nowhere. The ' +
            'answer is the same whether or not the address already has an ' +
            'account.',
          parameters: [
            {
              name: 'code',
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
                  type: 'object',
                  required: ['email'],
                  properties: {
                    email: { type: 'string' },
                    displayName: {
                      type: 'string',
                      description: 'What an account made by this will be called'
                    },
                    origin: {
                      type: 'string',
                      enum: ['web', 'ios', 'android'],
                      default: 'web'
                    },
                    next: { type: 'string' },
                    appOrigin: {
                      type: 'string',
                      description:
                        'The link host of the app asking (an origin such as ' +
                        '`https://app1.example.test`), so the link in the ' +
                        'e-mail opens that app and names this server in ' +
                        '`server`. Must be one of the apps this server is ' +
                        'configured to sign in; any other value is refused ' +
                        'with 400. Absent on the web, where the link stays ' +
                        'on this server.'
                    }
                  }
                }
              }
            }
          },
          responses: {
            202: {
              description: 'The sign-in this client is now waiting on',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['sent', 'requestId', 'clientSecret'],
                    properties: {
                      sent: { type: 'boolean' },
                      requestId: { type: 'string' },
                      clientSecret: {
                        type: 'string',
                        description:
                          'Held by this client, so a link opened elsewhere ' +
                          'can finish the sign-in it is waiting on'
                      }
                    }
                  }
                }
              }
            },
            400: errorResponse,
            404: errorResponse,
            429: errorResponse
          }
        }
      },
      '/manage/{scopeType}/{scopeId}': {
        get: {
          summary: 'Who can see this, and how',
          description:
            'The page behind the gear on a team, division or league card. ' +
            '`tree` names the levels around this one, so a tick in the ' +
            'people table can say which division or league it stands for. ' +
            'Answers 404 to anybody who does not administer the scope.',
          security: [{ bearer: [] }],
          parameters: [scopeTypeParam, scopeIdParam],
          responses: {
            200: {
              description: 'The people, the pending invitations and the links',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ManagePage' }
                }
              }
            },
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/manage/league/{leagueId}/safesport': {
        put: {
          summary: 'Say whether a league is a SafeSport LAO',
          description:
            'For the league’s own administrators and site admins; anybody ' +
            'else, a division admin included, gets 404. `{lao: true}` marks the ' +
            'league as a SafeSport Local Affiliated Organization, which binds ' +
            'it to the MAAPP. Audited. Answers `{leagueId, safesportLao}`.',
          security: [{ bearer: [] }],
          parameters: [
            {
              name: 'leagueId',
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
                  type: 'object',
                  required: ['lao'],
                  properties: { lao: { type: 'boolean' } }
                }
              }
            }
          },
          responses: {
            200: { description: '`{leagueId, safesportLao}`' },
            400: errorResponse,
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/manage/{scopeType}/{scopeId}/field': {
        put: {
          summary: "Set or clear a league's or division's fence distance",
          description:
            'Whole feet, 1 to 600, from home plate to the fence on this ' +
            "league's or division's fields. A game takes its own, else its " +
            "division's, else its league's, else 200. `null` clears this " +
            "level's. A team has no field of its own: `team` answers 400. " +
            'Answers 404 to anybody who does not administer the scope.',
          security: [{ bearer: [] }],
          parameters: [scopeTypeParam, scopeIdParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: fenceDistanceBody
              }
            }
          },
          responses: {
            200: {
              description: 'What the level holds now',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['scopeType', 'scopeId', 'fenceDistanceFt'],
                    properties: {
                      scopeType: {
                        type: 'string',
                        enum: ['league', 'division']
                      },
                      scopeId: { type: 'string' },
                      fenceDistanceFt
                    }
                  }
                }
              }
            },
            400: errorResponse,
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/manage/{scopeType}/{scopeId}/people': {
        post: {
          summary: 'Add one person by address or selected account',
          description:
            'Send exactly one of email or userId. A selected userId must still be a sign-in account; its person response contains userId and the name the caller may read, without email. Selected accounts use the same grant, notification and mail rules. ' +
            'An address an account has verified adds that account at once, ' +
            'as a member of this level with the roles asked for, Admin ' +
            'included: `added` true and `person` (`added` false when they ' +
            'held all of it already). They are told in their inbox, with a ' +
            'way to leave, and mailed at the address; a failed mail undoes ' +
            'the add (500), so a retry adds and mails again. An address ' +
            'nobody has verified gets a seven-day invitation (`invited`), ' +
            'applied when somebody signs in with it or verifies it, or ' +
            'accepted from its link. Inviting creates no account. A pending ' +
            'replacement does not count as an active administrator. ' +
            'Only an administrator of the level may call; anybody else gets ' +
            '404.',
          security: [{ bearer: [] }],
          parameters: [scopeTypeParam, scopeIdParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  oneOf: [
                    { required: ['email'], not: { required: ['userId'] } },
                    { required: ['userId'], not: { required: ['email'] } }
                  ],
                  properties: {
                    email: { type: 'string', format: 'email' },
                    userId: userIdSchema,
                    admin: { type: 'boolean', default: false },
                    flags: {
                      type: 'array',
                      items: {
                        type: 'string',
                        enum: [
                          'coach',
                          'assistant',
                          'scorekeeper',
                          'songkeeper',
                          'videographer'
                        ]
                      },
                      default: []
                    },
                    idempotencyKey: {
                      type: 'string',
                      minLength: 8,
                      maxLength: 120,
                      description:
                        'Stable retry key; omitted by legacy clients.'
                    }
                  }
                }
              }
            }
          },
          responses: {
            201: {
              description:
                'Added at once (`person`), or invited by address (`invited`)',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['added'],
                    properties: {
                      added: { type: 'boolean' },
                      person: {
                        type: 'object',
                        properties: {
                          userId: userIdSchema,
                          displayName: { type: 'string' },
                          email: { type: 'string' }
                        }
                      },
                      invited: {
                        $ref: '#/components/schemas/PendingPerson'
                      }
                    }
                  }
                }
              }
            },
            400: errorResponse,
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/manage/{scopeType}/{scopeId}/people/{userId}': {
        delete: {
          summary: 'Take away what this level grants',
          description:
            'Only this level. A team administrator cannot remove the division ' +
            'membership that also lets somebody watch, which is not theirs ' +
            'and would drop that person from every other team in it.',
          security: [{ bearer: [] }],
          parameters: [scopeTypeParam, scopeIdParam, userIdParam],
          responses: {
            200: {
              description: 'Whether there was anything here to remove',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['removed'],
                    properties: { removed: { type: 'boolean' } }
                  }
                }
              }
            },
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/manage/{scopeType}/{scopeId}/people/{userId}/roles': {
        put: {
          summary: 'Set everything somebody may do at this level',
          description:
            'Replaces their roles on this one level: `admin`, and any of ' +
            'the flags `coach`, `assistant`, `scorekeeper`, `songkeeper` and ' +
            '`videographer`. A role set here reaches everything inside ' +
            'this level. Only at the level named: a team page sets team ' +
            'roles and nothing wider. It adds them to the level as well, so ' +
            'they can see what they hold a role on, at once, and tells them ' +
            'of what is new. Its administrators, coaches and assistants (set ' +
            'here or on a level above) may call; changing `admin` is for an ' +
            'administrator (403), and anybody else gets 404, as does somebody ' +
            'not on the level\u2019s people list. Nobody may clear their own ' +
            '`admin` here.',
          security: [{ bearer: [] }],
          parameters: [scopeTypeParam, scopeIdParam, userIdParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['admin', 'flags'],
                  properties: {
                    admin: { type: 'boolean' },
                    flags: {
                      type: 'array',
                      items: { $ref: '#/components/schemas/RoleFlag' }
                    }
                  }
                }
              }
            }
          },
          responses: {
            200: {
              description: 'The roles they hold on this level now',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['userId', 'roles'],
                    properties: {
                      userId: userIdSchema,
                      roles: {
                        type: 'array',
                        items: { $ref: '#/components/schemas/Role' }
                      }
                    }
                  }
                }
              }
            },
            400: errorResponse,
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/manage/{scopeType}/{scopeId}/people/{userId}/roles/{role}': {
        put: {
          summary: 'Give one role at this level, or its membership, at once',
          description:
            '`headCoach` designates a Coach on a team only. Other roles are admin, a flag, or member. A role brings the ' +
            'level\u2019s membership with it. Nothing waits for acceptance: ' +
            'the person is told in their inbox, and mailed when they were ' +
            'not in the level before. Its administrators, coaches and ' +
            'assistants may call; `admin` is for an administrator (403). ' +
            'Anybody else, and anybody not on the level\u2019s people list, ' +
            'gets 404. A role needs an account that signs in (409).',
          security: [{ bearer: [] }],
          parameters: [scopeTypeParam, scopeIdParam, userIdParam, roleParam],
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    expectedHeadCoach: {
                      type: 'string',
                      description:
                        'For team headCoach replacement, the confirmed incumbent’s user ID. A mismatch returns 409.'
                    }
                  }
                }
              }
            }
          },
          responses: {
            200: heldAtResponse,
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse,
            409: errorResponse
          }
        },
        delete: {
          summary: 'Take one role at this level away, or take them out of it',
          description:
            'A role, or with `member` the level\u2019s membership and every ' +
            'role there. What a level above gives stays. Taking away ' +
            '`admin`, or taking an administrator out, is for an ' +
            'administrator (403), and the last effective administrator stays ' +
            '(409). A player of a team is not taken out of it this way ' +
            '(409): their membership is their place on its roster.',
          security: [{ bearer: [] }],
          parameters: [scopeTypeParam, scopeIdParam, userIdParam, roleParam],
          responses: {
            200: heldAtResponse,
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse,
            409: errorResponse
          }
        }
      },
      '/me/groups/{kind}/{id}': {
        delete: {
          summary: 'Leave a team, division or league',
          description:
            'Takes away your membership of it and every role you hold ' +
            'there. What a level above gives you is left there, to leave ' +
            'at that level. The last effective administrator stays (409).',
          security: [{ bearer: [] }],
          parameters: [kindParam, idParam],
          responses: {
            200: {
              description: 'Whether there was anything to leave',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['removed'],
                    properties: { removed: { type: 'boolean' } }
                  }
                }
              }
            },
            401: errorResponse,
            404: errorResponse,
            409: errorResponse
          }
        }
      },
      '/me/groups/{kind}/{id}/roles/{role}': {
        delete: {
          summary: 'Step down from one of your roles at a level',
          description:
            'Keeps the level\u2019s membership and your other roles. A role ' +
            'you do not hold there changes nothing. Refuses (409) only when ' +
            'no active administrator would remain, counting inherited league ' +
            'and division administrators. Site-wide status alone does not count.',
          security: [{ bearer: [] }],
          parameters: [kindParam, idParam, roleOnlyParam],
          responses: {
            200: heldAtResponse,
            400: errorResponse,
            401: errorResponse,
            404: errorResponse,
            409: errorResponse
          }
        }
      },
      ...Object.fromEntries(
        (['divisions', 'leagues'] as const).map(collection => [
          `/${collection}/{id}/people`,
          {
            get: {
              summary: `A ${collection.slice(0, -1)}\u2019s people, in the roster\u2019s sections`,
              description:
                'Admins and Staff: roles given here and on the league ' +
                'above. Family members: the guardians of everybody ' +
                'playing now on a team this level reaches. Spectators: ' +
                'members here and of the league above. Followers: people ' +
                'following this level. Each person once, in the first ' +
                'that fits, with a pill for a level above. There is no ' +
                'Players section: a player with another tie here is in ' +
                'that section with `isPlayer: true` and `teamNames`, and ' +
                'one who only plays is left out, though their profile ' +
                'still opens from this level. For its members and role ' +
                'holders and site ' +
                'administrators; anybody else gets 404. `manages` and ' +
                '`admin` say what this viewer may do with them.',
              security: [{ bearer: [] }],
              parameters: [idParam],
              responses: {
                200: {
                  description: 'The people, and what this viewer may do',
                  content: {
                    'application/json': {
                      schema: {
                        type: 'object',
                        required: ['people', 'manages', 'admin'],
                        properties: {
                          people: {
                            type: 'array',
                            items: { $ref: '#/components/schemas/RosterEntry' }
                          },
                          manages: { type: 'boolean' },
                          admin: { type: 'boolean' }
                        }
                      }
                    }
                  }
                },
                401: errorResponse,
                404: errorResponse
              }
            }
          }
        ])
      ),
      ...Object.fromEntries(
        (['teams', 'divisions', 'leagues'] as const).map(collection => [
          `/${collection}/{id}/people/{userId}`,
          {
            get: {
              summary: `One person, as a ${collection.slice(0, -1)} sees them`,
              description:
                'For the level\u2019s administrators, coaches and assistants, ' +
                'and the person themselves; anybody else gets 404, as does ' +
                'somebody not on the level\u2019s people list.' +
                (collection === 'leagues'
                  ? ' A league\u2019s umpires are readable whether or not ' +
                    'its list holds them: in full, read only, by its ' +
                    'administrators; and, while the league manages ' +
                    'umpires, as their card alone (`guardianOf` and ' +
                    '`sections` empty, `viewer.manages` false), to message ' +
                    'them from a game, by anybody else accepted into the ' +
                    'league, its coaches and assistants included. A token ' +
                    'or Tess opens no card. `umpireAvailability`, the ' +
                    'person\u2019s saved umpire filter for the league, is ' +
                    'answered to the person and, while they hold the ' +
                    'league\u2019s umpire role, to its administrators.'
                  : ''),
              security: [{ bearer: [] }],
              parameters: [idParam, userIdParam],
              responses: {
                200: {
                  description: 'The profile',
                  content: {
                    'application/json': {
                      schema: { $ref: '#/components/schemas/PersonProfile' }
                    }
                  }
                },
                401: errorResponse,
                404: errorResponse
              }
            }
          }
        ])
      ),
      '/manage/{scopeType}/{scopeId}/people/{userId}/role': {
        put: {
          summary: 'Make somebody an administrator of this level, or not',
          description:
            'The route from before the role flags, kept for older apps. ' +
            '`admin` makes them this level\u2019s administrator and `member` ' +
            'takes that away; either leaves their flags as they were, and ' +
            'leaves them able to watch. Only at the level named. Nobody may ' +
            'demote themselves.',
          security: [{ bearer: [] }],
          parameters: [scopeTypeParam, scopeIdParam, userIdParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['role'],
                  properties: {
                    role: { type: 'string', enum: ['admin', 'member'] }
                  }
                }
              }
            }
          },
          responses: {
            200: {
              description: 'What they are now',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['userId', 'role'],
                    properties: {
                      userId: userIdSchema,
                      role: { type: 'string', enum: ['admin', 'member'] }
                    }
                  }
                }
              }
            },
            400: errorResponse,
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/live': {
        get: {
          summary: 'The games being played right now that you may watch',
          description:
            'Each is `{videoId, gameId, title, homeTeamId, awayTeamId, ' +
            'homeTeamName, awayTeamName, startedAt, gameStartAt, angles}`; ' +
            'the team ids pick each team\u2019s tile colour.',
          security: [{ bearer: [] }],
          responses: {
            200: {
              description:
                'Newest first, and empty on every day when nothing is on'
            },
            401: errorResponse
          }
        }
      },
      '/games/{gameId}/stream-access': {
        get: {
          summary: 'Whether I film this game, and if not whether I can ask to',
          description:
            '`canFilm` is the Videographer role on either team, which ' +
            'administrators hold. `teamId` is the team a request goes to: the ' +
            'home team if I am a member of it, otherwise the away team. ' +
            '`canRequest` is true for a member of that team who cannot film, ' +
            'on a game whose date is today or later in the game\u2019s own ' +
            'time, unless the team is a placeholder. `requested` says my ' +
            'request to film `teamId` is waiting. Asking is `POST ' +
            '/relationship-requests` with kind `videographer`. 404 for somebody ' +
            'who cannot see the game.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam],
          responses: {
            200: {
              description: 'What I may do about filming this game',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/StreamAccess' }
                }
              }
            },
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/games/{gameId}/live-streams': {
        get: {
          summary: 'Every camera pointed at this game',
          description:
            'Split into `mine` and `others`. A key is a person\u2019s: their own ' +
            'cameras come back whole enough to act on, and everybody ' +
            'else\u2019s are named — whose, what it is called, what it is doing ' +
            '— and never carry a key. Active cameras come first, then ended ' +
            'ones, each oldest first. An item also says `createdAt`, `source`, ' +
            '`publishedAt`, `endedAt`, `ownerPicture`, `playableVideoId` (its ' +
            'newest finished upload when visible, otherwise its live video ' +
            'when visible, otherwise the upload that replaced it) and that ' +
            'video\u2019s `durationSec`. `canAdd` is the ' +
            'smaller of the room left under my limit and the game\u2019s, ' +
            'counting active cameras; `gameCanAdd` is the game\u2019s alone, ' +
            'and `maxGameCameras` its limit; ' +
            '`discarded` lists the ids of cameras I deleted.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam],
          responses: {
            200: {
              description: 'Mine, theirs, and how many more I may add',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/LiveStream' }
                }
              }
            },
            404: errorResponse
          }
        },
        post: {
          summary: 'Another camera of my own on this game',
          description:
            `Up to ${MAX_CAMERAS} active per person and ${MAX_GAME_CAMERAS} active per game; an ended ` +
            'camera counts against neither, and a Director\u2019s counts. The ' +
            'slot is the lowest I do not already hold, so ending one and ' +
            'asking again gives that number back rather than counting ' +
            'upwards.\n\n' +
            'With `deviceId`, the stream that device holds under that camera ' +
            'name: the same one again, in any case (200); else one an ' +
            'installed TS Director claimed under that name, which the device ' +
            'adopts with its key and video (200); else a new one (201), ' +
            'leaving an ended stream of that device and name beside it. A ' +
            'camera name is unique among my active device streams on the game ' +
            '(409). A redial sends `heldStreamId`; if that stream was ended ' +
            'or revoked the answer is 410 and nothing is created.\n\n' +
            'With `source`, an external camera tied to my account: `deviceId` ' +
            'does not apply.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam],
          requestBody: {
            required: false,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    label: { type: 'string' },
                    deviceId: {
                      type: 'string',
                      description: 'The install id of the device asking'
                    },
                    deviceModel: { type: 'string', maxLength: 60 },
                    recordsLocally: {
                      type: 'boolean',
                      description:
                        'A phone keeps its own recording: only its own ' +
                        'upload replaces this stream\u2019s live copy'
                    },
                    heldStreamId: {
                      type: 'string',
                      description:
                        'The stream a redial already holds. Only an explicit ' +
                        'start leaves it out'
                    },
                    source: {
                      type: 'string',
                      enum: ['rtmp', 'gopro', 'mevo', 'mevoStudio'],
                      description: 'What an external camera is'
                    }
                  }
                }
              }
            }
          },
          responses: {
            201: {
              description: 'Created, with the URL and its key',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/LiveStream' }
                }
              }
            },
            200: {
              description:
                'The stream this device already holds or adopted, or the ' +
                'one that won a race for the same slot'
            },
            400: errorResponse,
            404: errorResponse,
            409: errorResponse,
            410: errorResponse
          }
        }
      },
      '/videos/{videoId}/wall-timeline': {
        get: {
          summary: "Where each moment of a video falls on the server's clock",
          description:
            '`{ anchors, source, confidence, live, startAt }`. `anchors` are ' +
            '`[mediaMs, wallMs]` pairs in media order: `mediaMs` is a ' +
            "position as a player's `currentTime` reports it, `wallMs` the " +
            'server-clock instant (epoch ms) of the frame there. A position ' +
            'falls at the last anchor at or before it, plus the media time ' +
            'since, at 1×. `source` is `sei` (a wall clock in every frame), ' +
            '`arrival` (when the server took each live segment in; any such ' +
            'anchor makes the whole video `arrival`) or `start` (no anchors ' +
            'stored: one at media time zero from `startAt` less the ' +
            "video's sync offset, none without a `startAt`). `confidence` " +
            'is `frame` for `sei` stamped on the server clock throughout, ' +
            '`clock` for a start moved onto the server clock by a measured ' +
            'offset, and `approximate` for everything else. `live` is true ' +
            'while the video is still streaming and more anchors may come. ' +
            '404 for no such video or a hidden one; 403 `membersOnly` for ' +
            'somebody who cannot see its game.',
          security: [{ bearer: [] }],
          parameters: [
            videoIdParam,
            {
              name: 'afterMs',
              in: 'query',
              schema: { type: 'integer', minimum: 0, maximum: 2147483647 },
              description:
                'Only the anchors after this media time, for a live player ' +
                'that holds the rest. `source` and `confidence` still ' +
                'describe the whole video. Omitted, every anchor.'
            }
          ],
          responses: {
            200: {
              description: '`{ anchors, source, confidence, live, startAt }`'
            },
            400: errorResponse,
            401: errorResponse,
            403: errorResponse,
            404: errorResponse
          }
        }
      },
      '/videos/{videoId}/download': {
        get: {
          summary: 'A link that downloads a recording as one file',
          description:
            'For whoever may play the video. `url` fetches the whole MP4 ' +
            'with no other credential until `expiresAt`, ten minutes on, and ' +
            'takes a `Range`. A recording stored in pieces (every upload and ' +
            'finished stream) is joined as it is sent. 409, with the reason ' +
            'in `message`, for a video that is live or still being ' +
            'processed, one whose files are gone, and one whose camera ' +
            'changed its video format part way, which cannot be one file. ' +
            '404 for no such video or a hidden one; 403 ' +
            '`membersOnly` for somebody who cannot see its game. 503 when ' +
            'the store cannot be read.',
          security: [{ bearer: [] }],
          parameters: [videoIdParam],
          responses: {
            200: {
              description: 'Where the file is, and what to call it',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: [
                      'videoId',
                      'url',
                      'expiresAt',
                      'filename',
                      'sizeBytes'
                    ],
                    properties: {
                      videoId: { type: 'string' },
                      url: { type: 'string', format: 'uri' },
                      expiresAt: { type: 'string', format: 'date-time' },
                      filename: { type: 'string' },
                      sizeBytes: { type: 'integer' }
                    }
                  }
                }
              }
            },
            401: errorResponse,
            403: errorResponse,
            404: errorResponse,
            409: errorResponse,
            503: errorResponse
          }
        }
      },
      '/videos/{videoId}': {
        delete: {
          summary: 'Delete a recording, its files, and its copy in the Space',
          description:
            'For whoever runs the game, and for the person whose camera made ' +
            'it. Refused while something is still streaming into it, and ' +
            'refused for a legacy recording, which lives in a tree this ' +
            'server reads and does not own.',
          security: [{ bearer: [] }],
          parameters: [videoIdParam],
          responses: {
            200: {
              description: 'What went, and how much of it left the Space',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      id: { type: 'string' },
                      removedFromSpace: { type: 'integer' }
                    }
                  }
                }
              }
            },
            400: errorResponse,
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/games/{gameId}/live-streams/{streamId}': {
        delete: {
          summary: 'Take one of my cameras off this game',
          description:
            'Not the same as ending it. Ending stops a camera; this removes ' +
            'it and gives its number back. Mine only, and refused while it ' +
            'is streaming. An empty recording goes with it; one that holds ' +
            'video stays, and is deleted on its own. Its upload reminder is ' +
            'settled. 410 for a camera I deleted.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam, streamIdParam],
          responses: {
            200: {
              description: 'What is left pointed at this game',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/LiveStream' }
                }
              }
            },
            400: errorResponse,
            401: errorResponse,
            404: errorResponse,
            410: errorResponse
          }
        },
        patch: {
          summary:
            'Rename one of my cameras, or say a phone holds its recording',
          description:
            'A device stream\u2019s new name must not be one of my other ' +
            'active device streams\u2019 on the game (409). ' +
            '`localRecording` takes `recorded` or `removed`, and only on a ' +
            'device stream; each change to `recorded` records an upload ' +
            'reminder for me, and `removed` (the phone no longer holds its ' +
            'copy) settles it. `localCopyFrom`, on a device stream, says when ' +
            'a take recorded before the 30-day limit started counting them, ' +
            'which is what its warning counts from. `liveStartedAt` says when the stream\u2019s first picture ' +
            'was captured, on the server\u2019s clock (`GET /time`): the live ' +
            'video is placed there unless a publisher already placed it, or ' +
            'the instant is too far from when the publish arrived to be of it. ' +
            '410 for a camera I deleted.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam, streamIdParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    label: { type: 'string' },
                    localRecording: {
                      type: 'string',
                      enum: ['recorded', 'removed']
                    },
                    localCopyFrom: { type: 'string', format: 'date-time' },
                    liveStartedAt: { type: 'string', format: 'date-time' }
                  }
                }
              }
            }
          },
          responses: {
            200: { description: 'The camera as it now stands' },
            400: errorResponse,
            404: errorResponse,
            409: errorResponse,
            410: errorResponse
          }
        }
      },
      '/games/{gameId}/live-streams/{streamId}/reveal': {
        post: {
          summary: 'Show one of my URLs again, key and all',
          description:
            'Mine only — somebody else\u2019s key is answered 404, because it ' +
            'publishes video as them. Written to the audit log every time. ' +
            '410 for a camera I deleted.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam, streamIdParam],
          responses: {
            200: { description: 'The camera, with its URL' },
            400: errorResponse,
            404: errorResponse,
            410: errorResponse
          }
        }
      },
      '/games/{gameId}/live-streams/{streamId}/rotate': {
        post: {
          summary: 'Replace one of my keys. The old one stops at once',
          description: '410 for a camera I deleted.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam, streamIdParam],
          responses: {
            200: { description: 'The camera, with its new URL' },
            404: errorResponse,
            410: errorResponse
          }
        }
      },
      '/games/{gameId}/live-streams/{streamId}/revoke': {
        post: {
          summary:
            'Stop one of my cameras, and remove it if it never published',
          description:
            'Mine only, under the game\u2019s lock. A camera no accepted ' +
            'publish ever reached is ended and removed, with its empty ' +
            'recording; any other is only ended, and keeps what it recorded. ' +
            'An encoder still being refused does not hold this up, and its ' +
            'next try finds the key gone. `removed` says which it was; a ' +
            'camera removed has its upload reminder settled. 410 for a ' +
            'camera I deleted.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam, streamIdParam],
          responses: {
            200: {
              description: 'Which it was, and what is left on this game',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['removed', 'streams'],
                    properties: {
                      removed: { type: 'boolean' },
                      streams: { $ref: '#/components/schemas/LiveStream' }
                    }
                  }
                }
              }
            },
            401: errorResponse,
            404: errorResponse,
            410: errorResponse
          }
        }
      },
      '/games/{gameId}/live-streams/{streamId}/discard': {
        post: {
          summary: 'Delete one of my ended cameras and everything it made',
          description:
            'Mine only. Refused for an active camera, and for one still ' +
            '`publishing` after End. Deletes its live video and every upload ' +
            'of it, settles its upload reminder, and takes it off the list; ' +
            'its id then appears in `discarded`. An upload opened or finished ' +
            'for it afterwards is refused with 410, as is every other route ' +
            'of the camera but this one, which can be asked again until it ' +
            'has finished.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam, streamIdParam],
          responses: {
            200: {
              description: 'What is left pointed at this game',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/LiveStream' }
                }
              }
            },
            400: errorResponse,
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/games/{gameId}/live-streams/{streamId}/end': {
        post: {
          summary: 'End one camera now',
          description:
            'Mine, or anybody\u2019s if I run the team: a stream on their game ' +
            'that should not be there is theirs to stop. Closes the window ' +
            'rather than the playlist — only the ingest may touch a file its ' +
            'own ffmpeg is writing, and it notices within the second. 410 ' +
            'for a camera its owner deleted.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam, streamIdParam],
          responses: {
            200: { description: 'The camera, ending' },
            404: errorResponse,
            410: errorResponse
          }
        }
      },
      '/events': {
        post: createEventOperation(errorResponse),
        get: {
          summary: 'Games and team events, filtered by the query string',
          description:
            'A final game holding an official result (a forfeit or a double forfeit, `POST /games/{gameId}/forfeit`) serves its official scores as `homeScore` and `awayScore`, and `officialResult` says how it counts; `officialResult` is null for every other game. ' +
            'A forfeit counts as played once its game has started. ' +
            'The one list. `scope=visible` (the default) is every game you ' +
            'may see: your teams, and every game of a division opened to you. ' +
            'A site administrator sees every game. `scope=run` is every game ' +
            'you may score — owner, manager, or an admin of the team, its ' +
            'division or its league — and omits cancelled games. Somebody who ' +
            'runs nothing gets an empty array. `scope=film` is every game ' +
            'you may film — a videographer of the team, its division or its ' +
            'league, which every admin of them is — and omits cancelled ' +
            'games. Somebody who films nothing gets an empty array.\n\n' +
            '`division` may be repeated. On `scope=visible`, a division you ' +
            'cannot see is 404. `when` is `all` (newest first), `upcoming` ' +
            '(no score and still ahead, soonest first), `past` (the rest), ' +
            '`future` (still ahead, scored or not, soonest first), ' +
            '`finished` (started before the look-back, latest first), or ' +
            '`recent` (started inside the look-back, up to now, latest ' +
            'first). `lookbackHours` is how far `finished` (default 2), ' +
            '`recent` (default 3), and `when=all` reach; on `when=all` the ' +
            'list runs forward from that instant. `since` and `until` are ' +
            'instants, `until` exclusive. `order` is `asc` or `desc`. ' +
            '`limit` is a whole number of at least 1; omit it for no cap. ' +
            '`externalId` may be repeated. `played=1` keeps games that have ' +
            'a score. `scoreboard=open` keeps games whose scoreboard is ' +
            'still open, and answers 503 while that store is away. ' +
            '`hasVideo=1` keeps games with a video that is not hidden.\n\n' +
            '`paged=1` answers `{items, nextCursor, prevCursor, anchorId, ' +
            'counts}` rather than the bare array, `limit` rows at a time ' +
            '(50 by default, 100 at most), and does not take ' +
            '`scoreboard=open`. `nextCursor` is null at the end, and ' +
            '`prevCursor` is set on any page with rows before it; send either ' +
            'back as `cursor` with the same query to read on. A first page ' +
            'has `counts`: `total`, `upcoming`, `withVideo`, `videos` and ' +
            '`newestDivisionId`, for the whole list leaving out `when` and ' +
            '`hasVideo`. `around=next` opens a first page on the row the app ' +
            'opens a schedule on, named by `anchorId`, with `limit / 2` rows ' +
            'before it and `limit` from it, in `asc` order, and its cursors ' +
            'read on with `order=asc`.\n\n' +
            'Pending schedules carry exhibition/timezone and pendingApproval, with pendingRequestId only for an actor authorized to read the request. Existing revisions retain approved fields, canceled originals remain canceled, and new proposals have a reserved event ID with no scoring access. Scope run/film and scoreboard=open omit unpublished proposals. No private request terms are returned. ' +
            'Each row is a schedule game plus `gameId`, both teams\u2019 logo ' +
            'URLs, `liveState`, and `opponentFixed`: true when a schedule ' +
            "can never change the game's opponent, because it was scored in " +
            'TeamStation (scored by its scorer, a play carrying its ' +
            '`teamStation` record, or an at-bat under way) or neither team ' +
            'is a placeholder.',
          security: [{ bearer: [] }],
          parameters: [
            {
              name: 'q',
              in: 'query',
              schema: { type: 'string', default: '' },
              description:
                'With hasVideo: case-insensitive matchup substring; omitted: all.'
            },
            ...videoCollectionParameters,
            {
              name: 'scope',
              in: 'query',
              schema: { type: 'string', enum: ['visible', 'run', 'film'] }
            },
            {
              name: 'division',
              in: 'query',
              schema: { type: 'array', items: { type: 'string' } },
              style: 'form',
              explode: true,
              description:
                "Only these divisions' schedules. A division's games include " +
                "its teams' games filed in another division of its season"
            },
            {
              name: 'when',
              in: 'query',
              schema: {
                type: 'string',
                enum: [
                  'all',
                  'upcoming',
                  'past',
                  'future',
                  'finished',
                  'recent'
                ]
              }
            },
            {
              name: 'lookbackHours',
              in: 'query',
              schema: { type: 'number' }
            },
            {
              name: 'since',
              in: 'query',
              schema: { type: 'string', format: 'date-time' }
            },
            {
              name: 'until',
              in: 'query',
              schema: { type: 'string', format: 'date-time' }
            },
            {
              name: 'order',
              in: 'query',
              schema: { type: 'string', enum: ['asc', 'desc'] }
            },
            {
              name: 'limit',
              in: 'query',
              description:
                'Without `paged` or `hasVideo`, no cap. With `hasVideo` alone: 50 by default and 100 at most. With `paged`, 50 by default and 100 at most.',
              schema: { type: 'integer', minimum: 1 }
            },
            {
              name: 'externalId',
              in: 'query',
              schema: { type: 'array', items: { type: 'string' } },
              style: 'form',
              explode: true
            },
            {
              name: 'played',
              in: 'query',
              schema: { type: 'string', enum: ['1', 'true'] }
            },
            {
              name: 'scoreboard',
              in: 'query',
              schema: { type: 'string', enum: ['open'] }
            },
            // `hasVideo` is in `videoCollectionParameters`, read either way.
            ...schedulePageParams.filter(param => param.name !== 'hasVideo')
          ],
          responses: {
            200: { description: 'The games that match' },
            400: errorResponse,
            401: errorResponse,
            404: errorResponse,
            503: errorResponse
          }
        }
      },
      '/scoreboard/{gameId}': {
        get: {
          summary: "A game's scoreboard, as it is drawn",
          description:
            'No sign-in. `{ state }`, the board with every override applied, ' +
            "while the scoreboard is open: from the game's creation until two " +
            'hours after its start, and after that until two hours after the ' +
            'last write, never later than three days after the start. 404 ' +
            'for a cancelled or unknown game or a closed scoreboard, and 503 ' +
            'while the scoreboard store is unreachable.',
          parameters: [gameIdParam],
          responses: {
            200: { description: '`{ state }`' },
            404: errorResponse,
            503: errorResponse
          }
        }
      },
      '/scoreboard/{gameId}/dashboard': {
        get: {
          summary: "The override dashboard's state, or its socket",
          description:
            'As JSON: `{ automated, overrides, final, gameAt, watcherAt }`, ' +
            'where `gameAt` and `watcherAt` are when (epoch ms) each ' +
            'automated source last reported a contested field. ' +
            'With `Upgrade: websocket` it is the dashboard socket: it sends ' +
            "`{ type: 'state', automated, overrides, final, gameAt, " +
            'watcherAt }` on open and after every change, and takes ' +
            "`{ type: 'overrides', data }`, stored whole, or " +
            "`{ type: 'reset' }`, which clears every override and TS " +
            "Watcher's stored state, so the board shows the game's own " +
            'scoring. An unreadable message is answered with ' +
            '`{ error }` and the socket stays open; one the server had no ' +
            'database connection to check is answered with `{ error, retry: ' +
            'true }`, was not stored, and may be sent again. **Who may call:** a site ' +
            'admin or an admin of either team; anybody else gets 404, or ' +
            'close 4403 on the socket. Socket close codes: 4401 not signed ' +
            'in, 4403 may not override this game, 4404 no such game or its ' +
            'scoreboard is closed, 1011 the store is unreachable.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam],
          responses: {
            101: { description: 'The dashboard socket' },
            200: { description: 'The dashboard state' },
            401: errorResponse,
            404: errorResponse,
            503: errorResponse
          }
        }
      },
      '/scoreboard/{gameId}/socket': {
        get: {
          summary: "A game's scoreboard as a WebSocket",
          description:
            'No sign-in. Sends the board as it is drawn, `ScoreState` JSON, ' +
            'on open and after every change from any source. After a radar hit, ' +
            '`exitReading` holds mph, startedAt and receivedAt (server epoch milliseconds). ' +
            '`serverNow` is the live delivery time. Historical board states retain ' +
            'the reading for playback at the corresponding video time. Inbound ' +
            'messages are ignored. Closes with 4404 when there is no such ' +
            'game or its scoreboard is closed, and 1011 while the store is ' +
            'unreachable. With `timeline=1` it sends no boards: it sends ' +
            "`{ type: 'changed' }` (an exit reading or reset also carries its server time in fromMs) each time the game's board timeline " +
            '(`GET /games/{gameId}/scoreboard-timeline`) changes, once the ' +
            'change has been stored, and it stays open for as long as the ' +
            'game exists, whether or not its scoreboard is open. **Who may ' +
            'call with `timeline=1`:** what the timeline asks, somebody ' +
            'signed in, by bearer token or session cookie, who can see the ' +
            'game; asked again every minute while it is open. Its close ' +
            'codes add 4401 not signed in and 4403 cannot see the game.',
          parameters: [
            gameIdParam,
            {
              name: 'timeline',
              in: 'query',
              schema: { type: 'string', enum: ['1'] },
              description:
                '`1` for change notices instead of boards, for somebody ' +
                'signed in who can see the game. Omitted, the socket sends ' +
                'the board as before, to anybody.'
            }
          ],
          responses: { 101: { description: 'The viewer socket' } }
        }
      },
      '/scoreboard/{gameId}/publish': {
        get: {
          summary: "Publish to a game's scoreboard over a WebSocket",
          description:
            "TS Watcher's socket. Each message is a bare partial " +
            '`ScoreState` JSON object, merged into what Watcher has sent ' +
            'before. Team names are ignored: they come from the game. An ' +
            'unreadable message is answered with `{ error }` and the socket ' +
            'stays open; one the server had no database connection to check ' +
            'is answered with `{ error, retry: true }`, was not stored, and ' +
            'may be sent again. **Who may call:** a site admin or an admin of ' +
            'either team, by bearer token or session cookie. Close codes: ' +
            '4401 not signed in, 4403 may not publish this game, 4404 no ' +
            'such game or its scoreboard is closed, 1011 the store is ' +
            'unreachable.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam],
          responses: { 101: { description: 'The publisher socket' } }
        }
      },
      '/search': {
        get: {
          summary:
            'Search leagues, divisions, teams and people over a WebSocket',
          description:
            'The search field\u2019s socket. Opening a socket can return HTTP 429 with Retry-After. A search refused by the traffic limit closes the socket with 1013 and a wait in seconds. Frames are JSON text of at most ' +
            "4096 bytes. Send `{ type: 'search', seq, text, location, " +
            'mode, forTeam?, forGame? }` on every change to the text or the ' +
            'location pill: `seq` a growing integer, `location` a pill ' +
            '(`{ kind: city | region | country, id, label, city?, region?, ' +
            'country, latitude?, longitude? }`) or null, `mode` `all`, ' +
            '`people` or `adminLeagues`, and in mode `people` the ' +
            '`forTeam` (and maybe `forGame`) a player would be added to. ' +
            'Mode `adminLeagues` answers only leagues the reader ' +
            'administers, at most 20 (any league for a site administrator, ' +
            'none signed out), each with `hasSeason`, whether it has a ' +
            'season to schedule, and no locations. Each is answered at once ' +
            "with `{ type: 'results', seq, stage: 'lexicographic', results, " +
            'locations }`. A second after the last frame, Jev\u2019s ranking ' +
            "of the same rows follows as `stage: 'jev'`, for the latest " +
            '`seq` only; a newer frame cancels it, and with no Jev key or ' +
            'no Jev answer it never comes. No answer is sent once a newer ' +
            'frame\u2019s has been. An empty text with no pill answers ' +
            '`results: []`. A row is `{ kind: league | division | team, id, ' +
            'name, imageUrl, cityLine, associations, follow }`, `follow` ' +
            'being `follow`, `following` or null (signed out, or the ' +
            "reader's own group), or `{ kind: 'person', userId, name, " +
            'avatarUrl, associations, roster? }`. In mode `people` with ' +
            '`forTeam` (Add Existing Player) every person row carries ' +
            '`roster`: `{ gumboId, shortName, nameFormat?, compactName?, ' +
            'compactFormat?, shortParts, bats, throws, teams, tier }`, the ' +
            'card `GET /users?forTeam=` answers, and an empty text lists ' +
            'the reach nearest first instead of nothing. ' +
            'A frame the server refuses is ' +
            "answered with `{ type: 'error', seq?, code, message }`: " +
            '`malformed`, `tooLarge` (over 4096 bytes; past 16384 the socket ' +
            'closes with 1009), `internal`, or, for `forTeam`, `notFound`, ' +
            '`forbidden` or `badRequest`, as `GET /users?forTeam=` answers. ' +
            '**Who may call:** anybody. A session token, by bearer header or ' +
            'session cookie, searches as that person and finds people within ' +
            'their groups; no token, or one that signs nobody in, searches ' +
            'signed out and finds no people. A browser page whose `Origin` ' +
            'is not the app\u2019s is refused with 403. Close codes: 4401 the ' +
            'session was signed out, 1001 the server is restarting.',
          security: [{}, { bearer: [] }],
          responses: {
            101: { description: 'The search socket' },
            403: errorResponse
          }
        }
      },
      '/director/events/{gameId}/claim': {
        post: {
          summary: 'Take a game, and get the URL to publish it to',
          description:
            'For a videographer of either team, which every admin of it ' +
            'is. Anybody else gets 404. Kept for the TS Director builds ' +
            'already installed: it returns the stream it returned before, ' +
            'even once ended, or else my oldest active one that no device ' +
            'holds and nobody has published on, renamed to `cameraName`, or ' +
            'makes one in my lowest free slot, and never returns or renames ' +
            'a device\u2019s stream. 410 once the stream it returned was ' +
            'deleted, so a redial puts no camera back on the air. ' +
            'Newer builds ask `POST /games/{gameId}/live-streams` with their ' +
            'install id.',
          security: [{ bearer: [] }],
          parameters: [gameIdParam],
          responses: {
            200: {
              description:
                'The URL with its key, which the operator never sees or types'
            },
            400: errorResponse,
            404: errorResponse,
            410: errorResponse
          }
        }
      },
      '/director/uploads': {
        post: {
          summary: 'Open an upload of a finished recording',
          description:
            'TS Director and TS Distributor send a take in parts, so an ' +
            'upload cut off half way carries on rather than starting again. ' +
            'For a videographer of either team of the game, which every ' +
            'admin of it is; anybody else gets 404. 400 when the server has ' +
            'nowhere to put a recording, or the recording is empty. The ' +
            'answer says how big each part is and how many to send. An ' +
            'upload with no `liveStreamId` replaces the live copies it ' +
            'covers by the 120-second coverage rule, among streams that do ' +
            'not keep their own recording. `liveStreamId` counts only for a ' +
            'stream of mine on this game that keeps its own recording and ' +
            'has not been replaced, ended or revoked streams included. That ' +
            'stream\u2019s live copy alone is replaced when the upload lands: ' +
            'always with `wholeStream`, else only if the upload covers it, ' +
            'and never while it is publishing; a stream with no live copy is ' +
            'settled by the upload all the same. Any other stream of mine ' +
            'makes the upload replace nothing. 409 when it is publishing as ' +
            'the upload opens.',
          security: [{ bearer: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['gameId', 'title', 'filename', 'sizeBytes'],
                  properties: {
                    gameId: { type: 'string' },
                    title: { type: 'string' },
                    kind: {
                      type: 'string',
                      description:
                        '`program` (the default) for the programme output, ' +
                        "or the camera's own name"
                    },
                    filename: { type: 'string' },
                    sizeBytes: { type: 'integer', minimum: 1 },
                    startAt: {
                      type: 'string',
                      format: 'date-time',
                      description:
                        "When the recording began, on the app's clock. The " +
                        'video starts here. Left out, or more than a year ' +
                        "from now, the game's own start is used instead"
                    },
                    serverClockOffsetMs: {
                      type: 'integer',
                      description:
                        "The server's clock less the app's while it " +
                        'recorded, in ms, as the app measured it from ' +
                        '`GET /time`. Added to `startAt`, so the video ' +
                        "starts on the server's clock and its wall " +
                        'timeline says `clock`. Left out, `startAt` is used ' +
                        'as it is. A value that is not finite or is more ' +
                        'than a day either way is ignored, and the upload ' +
                        'goes in as one without it'
                    },
                    liveStreamId: {
                      type: 'string',
                      description:
                        'The phone stream this recording was made alongside'
                    },
                    wholeStream: {
                      type: 'boolean',
                      description:
                        'The recording ran for every moment that stream ' +
                        'published, so its live copy is replaced whatever ' +
                        'the coverage test says'
                    }
                  }
                }
              }
            }
          },
          responses: {
            201: {
              description: '`{ uploadId, partSize, parts, received: [] }`'
            },
            400: errorResponse,
            401: errorResponse,
            404: errorResponse,
            409: errorResponse,
            410: errorResponse
          }
        }
      },
      '/director/uploads/{uploadId}': {
        get: {
          summary: 'What of an upload has arrived, and what is left',
          description:
            '`{ uploadId, state, step, partSize, parts, received, missing, ' +
            'receivedBytes, videoId, message }`. `state` is `open`, ' +
            '`assembling` (with `step` saying which part of taking it in), ' +
            '`ready` (with `videoId`), `failed` (with `message`) or ' +
            '`abandoned`. Somebody else’s upload is 404.',
          security: [{ bearer: [] }],
          parameters: [uploadIdParam],
          responses: {
            200: { description: 'The upload as it stands' },
            401: errorResponse,
            404: errorResponse
          }
        },
        delete: {
          summary: 'Give an upload up, and its parts with it',
          security: [{ bearer: [] }],
          parameters: [uploadIdParam],
          responses: {
            204: { description: 'Abandoned' },
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/director/uploads/{uploadId}/parts/{index}': {
        put: {
          summary: 'One part of an upload',
          description:
            'The raw bytes of part `index`, counting from zero, exactly as ' +
            'long as the open said. Sending a part again replaces it. 400 ' +
            'for a part of the wrong length or not in the recording, and ' +
            'once the upload is past taking parts.',
          security: [{ bearer: [] }],
          parameters: [
            uploadIdParam,
            {
              name: 'index',
              in: 'path',
              required: true,
              schema: { type: 'integer', minimum: 0 }
            }
          ],
          requestBody: {
            required: true,
            content: {
              'application/octet-stream': {
                schema: { type: 'string', format: 'binary' }
              }
            }
          },
          responses: {
            200: { description: '`{ received, parts, missing }`' },
            400: errorResponse,
            401: errorResponse,
            404: errorResponse
          }
        }
      },
      '/director/uploads/{uploadId}/finish': {
        post: {
          summary: 'Make a complete upload a video',
          description:
            'Answered at once with 202 `{ state: "assembling" }` while the ' +
            'parts are joined, remuxed and copied to the Space; `GET ' +
            '/director/uploads/{uploadId}` says when it is `ready` and its ' +
            '`videoId`. The video starts at the open’s `startAt` plus its ' +
            '`serverClockOffsetMs`, less any pre-roll the file holds. The ' +
            'live recording of the game it replaces is hidden. Asked again ' +
            'once ready, the same `videoId`; a failed upload can be asked ' +
            'again. 400 while parts are missing. 410 when its camera was ' +
            'deleted.',
          security: [{ bearer: [] }],
          parameters: [uploadIdParam],
          responses: {
            200: { description: '`{ videoId, state: "ready" }`, already done' },
            202: { description: '`{ state: "assembling", step }`' },
            400: errorResponse,
            401: errorResponse,
            404: errorResponse,
            410: errorResponse
          }
        }
      },
      '/auth/link/verify': {
        post: {
          summary: 'Spend the link from the e-mail',
          description:
            'Never reached by a bare page load: the address opens the app, ' +
            'which asks for this once it is running, so a mail scanner that ' +
            'follows links without running scripts cannot spend it.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['token'],
                  properties: {
                    token: { type: 'string' },
                    deviceName: {
                      type: 'string',
                      description:
                        'Set by a device spending its own link: the session ' +
                        'is named for it and lasts 180 days, as a device ' +
                        'session from a typed code does'
                    },
                    requestId: {
                      type: 'string',
                      description:
                        'The sign-in request the spender is itself polling ' +
                        'for. When it is this link’s, the poll is not ' +
                        'approved as well, so the spender gets one session'
                    },
                    deviceModel: deviceModelSchema
                  }
                }
              }
            }
          },
          responses: {
            200: {
              description: 'A session',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Session' }
                }
              }
            },
            401: errorResponse
          }
        }
      },
      '/auth/tv/start': {
        post: {
          summary: 'Start a two-minute TV approval request',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    platform: {
                      type: 'string',
                      enum: ['Apple TV', 'Google TV']
                    },
                    appOrigin: {
                      type: 'string',
                      format: 'uri',
                      description:
                        'Build-selected registered phone app origin. Omitted uses this server’s configured environment default.'
                    }
                  },
                  required: ['platform']
                }
              }
            }
          },
          responses: {
            '200': {
              description:
                'Private TV request credentials; do not log or share clientSecret',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      requestId: {
                        type: 'string',
                        pattern: '^[A-Za-z0-9_-]{43}$'
                      },
                      clientSecret: {
                        type: 'string',
                        pattern: '^[A-Za-z0-9_-]{43}$'
                      },
                      displayCode: {
                        type: 'string',
                        description:
                          'Eight uppercase letters grouped four\u2013four'
                      },
                      qrUrl: {
                        type: 'string',
                        format: 'uri'
                      },
                      expiresAt: {
                        type: 'number',
                        description: 'Unix milliseconds'
                      }
                    },
                    required: [
                      'requestId',
                      'clientSecret',
                      'displayCode',
                      'qrUrl',
                      'expiresAt'
                    ]
                  }
                }
              }
            },
            '400': {
              description: 'Malformed request'
            },
            '401': {
              description:
                'Expired, consumed, invalid request or missing session'
            },
            '429': {
              description: 'Rate limited'
            }
          }
        }
      },
      '/auth/tv/claim': {
        post: {
          summary: 'Claim a TV session once approved',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    requestId: {
                      type: 'string',
                      pattern: '^[A-Za-z0-9_-]{43}$'
                    },
                    clientSecret: {
                      type: 'string',
                      pattern: '^[A-Za-z0-9_-]{43}$'
                    }
                  },
                  required: ['requestId', 'clientSecret']
                }
              }
            }
          },
          responses: {
            '200': {
              description: 'One-time claim of a 180-day named TV session',
              content: {
                'application/json': {
                  schema: {
                    $ref: '#/components/schemas/Session'
                  }
                }
              }
            },
            '202': {
              description: 'Waiting for approval',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      ready: {
                        type: 'boolean',
                        enum: [false]
                      }
                    },
                    required: ['ready']
                  }
                }
              }
            },
            '400': {
              description: 'Malformed request'
            },
            '401': {
              description:
                'Expired, consumed, invalid request or missing session'
            },
            '429': {
              description: 'Rate limited'
            }
          }
        }
      },
      '/auth/tv/inspect': {
        post: {
          summary: 'Preview a QR request for a signed-in human',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    token: {
                      type: 'string',
                      pattern: '^[A-Za-z0-9_-]{43}$'
                    }
                  },
                  required: ['token']
                }
              }
            }
          },
          responses: {
            '200': {
              description:
                'Approximate device location, or null when unavailable; does not approve',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      platform: {
                        type: 'string',
                        enum: ['Apple TV', 'Google TV']
                      },
                      location: {
                        type: ['string', 'null']
                      },
                      expiresAt: {
                        type: 'number',
                        description: 'Unix milliseconds'
                      }
                    },
                    required: ['platform', 'location', 'expiresAt']
                  }
                }
              }
            },
            '400': {
              description: 'Malformed request'
            },
            '401': {
              description:
                'Expired, consumed, invalid request or missing session'
            },
            '429': {
              description: 'Rate limited'
            },
            '403': {
              description: 'Human session required'
            },
            '409': {
              description: 'Approved by another account'
            }
          },
          description:
            'Requires a signed-in human session; API keys, machine tokens and delegated agents cannot approve.'
        }
      },
      '/auth/tv/approve': {
        post: {
          summary: 'Approve a TV as the signed-in human',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  oneOf: [
                    {
                      type: 'object',
                      properties: {
                        code: {
                          type: 'string',
                          description:
                            'Eight alphabetic letters, case insensitive; grouping optional'
                        }
                      },
                      required: ['code']
                    },
                    {
                      type: 'object',
                      properties: {
                        token: {
                          type: 'string',
                          pattern: '^[A-Za-z0-9_-]{43}$'
                        }
                      },
                      required: ['token']
                    }
                  ]
                }
              }
            }
          },
          responses: {
            '204': {
              description: 'Approved; TV claims its own session'
            },
            '400': {
              description: 'Malformed request'
            },
            '401': {
              description:
                'Expired, consumed, invalid request or missing session'
            },
            '429': {
              description: 'Rate limited'
            },
            '403': {
              description: 'Human session required'
            },
            '409': {
              description: 'Approved by another account'
            }
          },
          description:
            'Requires a signed-in human session; API keys, machine tokens and delegated agents cannot approve.'
        }
      },
      '/auth/request/claim': {
        post: {
          summary: 'What the client that asked for the sign-in is waiting on',
          description:
            'Tap the link on a laptop while TS Director is still waiting, and ' +
            'this is how the iPad finds out: it polls with a secret only it ' +
            'holds. `deviceName` asks for a session that lasts a season and ' +
            'is named, which is what a Director wants and a browser does not.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['requestId', 'clientSecret'],
                  properties: {
                    requestId: { type: 'string' },
                    clientSecret: { type: 'string' },
                    deviceName: { type: 'string' },
                    deviceModel: deviceModelSchema
                  }
                }
              }
            }
          },
          responses: {
            200: {
              description: 'A session',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Session' }
                }
              }
            },
            202: { description: 'Still waiting, which is the ordinary answer' },
            401: errorResponse
          }
        }
      },
      '/divisions/{divisionId}/stats': {
        get: {
          summary: 'Authorized division batting and pitching aggregates',
          description:
            'Requires private division access. Adds only stored stat rows ' +
            `from visible games, the lines that count in this division: ${COUNTED_IN}. ` +
            "So the table takes in its teams' games filed in another division " +
            'of its season. Each name is full where the caller may read it and ' +
            'shortened otherwise. Public discovery never receives this resource. ' +
            '`statFlags`, after `divisionId`, says which counts the rules of the division\u2019s games keep; a softball game\u2019s ERA is over 7 innings; a batting line has `rates.mba` where it has softball games, and `byOpponentDivision` where they span more than one opponent division. ' +
            'Batting lines carry `hrx` (home runs over the limit, each an at-bat and an out), and pitching lines `ilp` (illegal pitches); each is 0 on a game that has none.',
          security: [{ bearer: [] }],
          parameters: [
            {
              name: 'divisionId',
              in: 'path',
              required: true,
              schema: { type: 'string' }
            },
            {
              name: 'includeExhibitions',
              in: 'query',
              schema: { type: 'boolean', default: true },
              description:
                'False leaves out exhibitions. Omission counts every game.'
            }
          ],
          responses: {
            200: {
              description:
                'Division aggregates using the same rate calculations as team stats.',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/DivisionStats' }
                }
              }
            },
            404: errorResponse
          }
        }
      },
      '/divisions/{divisionId}/standings': {
        get: {
          summary: "A division's table",
          description:
            'For anybody in the division or a division or league that opened ' +
            'itself to them, and for anybody else signed in once a team is ' +
            'active in it (each team page shows its place); a division with ' +
            'no active team answers them 404. A final game holding an ' +
            'official result (a forfeit or a double forfeit) counts by its ' +
            'kind with its official scores once its game has started; one ' +
            'entered ahead of its start is not played until then.',
          security: [{ bearer: [] }],
          parameters: [
            {
              name: 'divisionId',
              in: 'path',
              required: true,
              schema: { type: 'string' }
            },
            {
              name: 'includeExhibitions',
              in: 'query',
              schema: { type: 'boolean', default: true },
              description:
                'False excludes exhibitions. Omission preserves inclusion of every division game.'
            }
          ],
          responses: {
            200: {
              description:
                'StandingsRow array: teamId/teamName/teamKind/logoUrl, w/l/t, played, winningPct (ties count half), gamesBehind, runsFor/runsAgainst/runDifferential, streak, home/away {w,l,t}. Zero results have null percentage, GB and streak. Sort by percentage, differential, name and ID.',
              content: {
                'application/json': {
                  schema: {
                    type: 'array',
                    items: { $ref: '#/components/schemas/StandingsRow' }
                  }
                }
              }
            },
            400: errorResponse,
            404: errorResponse
          }
        }
      }
    }
  }
}

/** Where a game counts, as `GET /games/{gameId}/division` answers it. */
const gameDivisionAnswer = {
  'application/json': {
    schema: {
      type: 'object',
      required: ['divisionId', 'options', 'canMove', 'movable'],
      properties: {
        divisionId: { type: 'string', nullable: true },
        options: {
          type: 'array',
          items: {
            type: 'object',
            required: ['divisionId', 'name', 'teamId', 'canMove'],
            properties: {
              divisionId: { type: 'string' },
              name: { type: 'string' },
              teamId: { type: 'string' },
              canMove: { type: 'boolean' }
            }
          }
        },
        canMove: { type: 'boolean' },
        movable: { type: 'boolean' }
      }
    }
  }
}
