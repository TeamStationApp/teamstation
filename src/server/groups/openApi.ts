import {
  DEFAULT_HARD_HIT_MPH,
  MAX_HARD_HIT_MPH,
  MIN_HARD_HIT_MPH
} from '../../common/hardHit'
import { PLAYER_NAME_PRIVACY } from '../../common/playerNamePrivacy'
import {
  CATCHER_COUNTS_AS_CHOICES,
  CATCHER_INNING_CHOICES,
  DEFAULT_PLAYING_TIME_RULES,
  DEFENSIVE_OUTS,
  INNING_DEADLINES,
  MEASURED_IN_CHOICES,
  PARTIAL_INNING_CHOICES,
  PLAYING_TIME_RANGES,
  ROTATE_EVERY_CHOICES,
  SITTING_ORDER_CHOICES
} from '../../common/playingTimeRules'
import { userIdSchema } from '../userIdSchema'
const ref = {
  type: 'object',
  required: ['kind', 'id'],
  properties: {
    kind: { type: 'string', enum: ['league', 'division', 'team'] },
    id: { type: 'string' }
  }
}
const locality = {
  type: 'object',
  required: ['city', 'region', 'country'],
  properties: {
    city: { type: 'string' },
    region: { type: 'string' },
    country: { type: 'string' },
    placeId: { type: ['string', 'null'] },
    timezone: { type: ['string', 'null'] }
  }
}
const ownershipReport = {
  type: 'object',
  required: ['ready', 'conflicts', 'parents', 'leftDivisions', 'managedOnly'],
  properties: {
    ready: { type: 'boolean' },
    conflicts: {
      type: 'array',
      items: {
        type: 'object',
        required: ['kind', 'id', 'reason'],
        properties: {
          kind: { type: 'string' },
          id: { type: 'string' },
          reason: { type: 'string' }
        }
      }
    },
    parents: {
      type: 'array',
      items: {
        type: 'object',
        required: ['teamId', 'divisionId', 'leagueId'],
        properties: {
          teamId: { type: 'string' },
          divisionId: { type: 'string' },
          leagueId: { type: ['string', 'null'] }
        }
      }
    },
    leftDivisions: {
      type: 'array',
      items: {
        type: 'object',
        required: ['teamId', 'divisionIds'],
        properties: {
          teamId: { type: 'string' },
          divisionIds: {
            type: 'array',
            description: 'Every division the team played in and has left.',
            items: { type: 'string' }
          }
        }
      }
    },
    managedOnly: {
      type: 'array',
      items: {
        type: 'object',
        required: ['teamId', 'divisionId', 'playsInDivisionIds'],
        properties: {
          teamId: { type: 'string' },
          divisionId: { type: 'string' },
          playsInDivisionIds: {
            type: 'array',
            description:
              'The division of the same season the team plays in. Empty when two divisions of that season manage it and it plays in neither.',
            items: { type: 'string' }
          }
        }
      }
    }
  }
}
const action = {
  type: 'object',
  required: ['operation', 'child', 'parent'],
  properties: {
    operation: { type: 'string', enum: ['attach', 'detach'] },
    child: ref,
    parent: ref,
    seasonId: {
      type: 'string',
      pattern: '^szn_',
      description:
        'Only on an `attach` of a division to a league: the league season it joins, whose dates it takes. Without it the division reports to the league with no season. A season of another league answers 409, as does one where a team of the division already plays in another of its divisions; one there is not answers 404.'
    }
  }
}
const retryKey = { type: 'string', minLength: 8, maxLength: 120 }
/** A division's or team's Playing Time Rules, each rule with its default. */
export const playingTimeRulesSchema = (() => {
  // By the rule's name, a large roster's block's the same as the main one's.
  const choices: Record<string, readonly unknown[]> = {
    measuredIn: MEASURED_IN_CHOICES,
    required: DEFENSIVE_OUTS,
    completeBy: INNING_DEADLINES,
    countPartial: PARTIAL_INNING_CHOICES,
    catcherCountsAs: CATCHER_COUNTS_AS_CHOICES,
    infieldBy: INNING_DEADLINES,
    outfieldBy: INNING_DEADLINES,
    equalSittingOrder: SITTING_ORDER_CHOICES,
    rotateEvery: ROTATE_EVERY_CHOICES,
    catcherMaxInnings: CATCHER_INNING_CHOICES,
    catcherBlocksPitching: CATCHER_INNING_CHOICES
  }
  const ranges: Record<string, { min: number; max: number }> = {
    ...PLAYING_TIME_RANGES,
    players: PLAYING_TIME_RANGES.largeRosterPlayers,
    minimum: PLAYING_TIME_RANGES.minimumInnings
  }
  const integer = (key: string): Record<string, unknown> => ({
    type: 'integer',
    minimum: ranges[key].min,
    maximum: ranges[key].max
  })
  /** Each key of `defaults`, a block as an object of its own. */
  const properties = (defaults: object): Record<string, unknown> =>
    Object.fromEntries(
      Object.entries(defaults).map(([key, value]: [string, unknown]) => [
        key,
        typeof value === 'object' && value != null
          ? { type: 'object', properties: properties(value), default: value }
          : {
              ...(key === 'maxInningsPerPosition'
                ? {
                    oneOf: [
                      integer(key),
                      { type: 'string', enum: ['unlimited'] }
                    ]
                  }
                : choices[key] != null
                  ? { enum: choices[key] }
                  : ranges[key] != null
                    ? integer(key)
                    : { type: 'boolean' }),
              default: value
            }
      ])
    )
  return {
    type: 'object',
    nullable: true,
    description:
      "The whole set. A missing rule takes its default, and a missing block its defaults; a value out of range or not one of its choices is a 400 naming the rule. Null is none on a division, and on a team follows its managing division again. A team stores a full copy, so a later change to the division never reaches it. A league answers 400. A set in the first version's shape (no `measuredIn`, and one of that version's keys such as `mandatoryPlay`) is read into this one. 'none' is no deadline, no catcher limit, or (`catcherBlocksPitching`) no block on pitching.",
    properties: properties(DEFAULT_PLAYING_TIME_RULES)
  }
})()
/** A parent, competition, personal-role or promotion invitation. */
const relationship = {
  type: 'object',
  required: ['kind', 'sender', 'idempotencyKey'],
  properties: {
    kind: {
      type: 'string',
      enum: ['parent', 'participation', 'promotion', 'person']
    },
    sender: ref,
    idempotencyKey: retryKey,
    confirmBoth: {
      type: 'boolean',
      default: false,
      description:
        'Apply all approvals the current actor actually holds, including promotion to their own verified account. Never substitutes for another person or group consent. An immediately accepted result is a completed action; pending results still require the remaining approvals.'
    },
    actions: { type: 'array', items: action },
    teamId: { type: 'string' },
    divisionId: { type: 'string' },
    recipientUserId: userIdSchema,
    recipientEmail: {
      type: 'string',
      format: 'email',
      description:
        'Verified active account email; provide this or recipientUserId' +
        '. A person kind requires recipientEmail: an address an account has verified adds that account at once (201 with status `accepted`, and the id of the notification telling them; 409 when it holds all of it already), and only an address nobody has verified is invited, applied when it is verified.'
    },
    admin: {
      type: 'boolean',
      default: false,
      description: 'Requested personal group administrator role'
    },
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
      }
    }
  }
}
/**
 * A guardian invitation from a team, a guardian's invitation with no sender,
 * or a request with no sender, which names its sender as the guardian.
 */
const guardian = {
  type: 'object',
  required: ['kind', 'playerUserId', 'guardian', 'idempotencyKey'],
  properties: {
    kind: { type: 'string', enum: ['guardian'] },
    playerUserId: userIdSchema,
    guardian: {
      oneOf: [
        {
          type: 'object',
          required: ['userId'],
          properties: {
            userId: {
              ...userIdSchema,
              description:
                'The account; for a request, the sender; for a guardian’s invitation, anybody else'
            }
          }
        },
        {
          type: 'object',
          required: ['email'],
          properties: {
            email: {
              type: 'string',
              format: 'email',
              description:
                'Mailed an invitation; an address no account has verified yet is bound to the account that verifies it and accepts'
            }
          }
        }
      ]
    },
    sender: {
      type: 'object',
      required: ['kind', 'id'],
      description:
        "The team the invitation comes from, while the player has no guardian. Absent for a request to be the guardian yourself, and for an invitation from one of the player's guardians.",
      properties: {
        kind: { type: 'string', enum: ['team'] },
        id: { type: 'string' }
      }
    },
    idempotencyKey: retryKey
  }
}
const body = (schema: unknown): unknown => ({
  required: true,
  content: { 'application/json': { schema } }
})
const parameter = (name: string): unknown => ({
  name,
  in: 'path',
  required: true,
  schema: { type: 'string' }
})

/** Public summaries and private approvals intentionally use separate contracts. */
export function creationPaths(errorResponse: unknown): Record<string, unknown> {
  const responses = {
    200: { description: 'Current group or invitation state' },
    400: errorResponse,
    401: errorResponse,
    403: errorResponse,
    404: errorResponse,
    409: errorResponse,
    503: errorResponse
  }
  const paths: Record<string, unknown> = {
    '/me/groups': {
      get: {
        summary:
          'Your explicitly accessible groups, ordered by division date range',
        security: [{ bearer: [] }],
        parameters: [
          {
            name: 'role',
            in: 'query',
            description:
              'admin: only the groups you administer, directly or through a parent. Omitted: every group you can see.',
            schema: { type: 'string', enum: ['admin'] }
          }
        ],
        responses
      }
    },
    '/me/follows': {
      get: {
        summary:
          'The leagues, divisions and teams you follow as a fan, oldest first; following grants no access',
        security: [{ bearer: [] }],
        responses
      }
    },
    '/me/follows/{kind}/{id}': {
      put: {
        summary: 'Follow a league, division or team; repeating it is harmless',
        security: [{ bearer: [] }],
        parameters: [
          {
            name: 'kind',
            in: 'path',
            required: true,
            schema: { type: 'string', enum: ['league', 'division', 'team'] }
          },
          parameter('id')
        ],
        responses
      },
      delete: {
        summary: 'Stop following a league, division or team',
        security: [{ bearer: [] }],
        parameters: [
          {
            name: 'kind',
            in: 'path',
            required: true,
            schema: { type: 'string', enum: ['league', 'division', 'team'] }
          },
          parameter('id')
        ],
        responses
      }
    },
    '/leagues': {
      get: {
        summary: 'Discover league summaries or list administered leagues',
        parameters: [
          {
            name: 'view',
            in: 'query',
            schema: { type: 'string', enum: ['public'] }
          },
          {
            name: 'query',
            in: 'query',
            schema: { type: 'string', maxLength: 120 }
          }
        ],
        responses
      },
      post: {
        summary:
          'Create a league with confirmed locality and creator administration',
        security: [{ bearer: [] }],
        requestBody: body({
          type: 'object',
          required: ['name', 'locality', 'idempotencyKey'],
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 120 },
            locality,
            idempotencyKey: retryKey,
            picture: { type: 'object' }
          }
        }),
        responses: {
          ...responses,
          201: { description: 'Idempotently created league' }
        }
      }
    },
    '/parent-previews': {
      post: {
        summary: 'Review all management parent changes before consent',
        description:
          'A team attached to a division also plays in it. The `explanation` has a line for each effect, then for each division a team stops or starts playing in. A team that would play in two divisions of one season answers 409, unless the same batch takes it out of the other one.',
        security: [{ bearer: [] }],
        requestBody: body({
          type: 'object',
          required: ['actions'],
          properties: {
            actions: { type: 'array', minItems: 1, maxItems: 50, items: action }
          }
        }),
        responses
      }
    },
    '/parent-links': {
      put: {
        summary:
          'Apply a current preview; either endpoint admin may unlink, attachment needs both sides',
        security: [{ bearer: [] }],
        description:
          'Parent changes affect inherited roles, and a team attached to a division also plays in it: its participation is added, or made active again. A team moved between two divisions of one season in one batch stops playing in the one it leaves; one that plays in another division of that season otherwise answers 409. Detaching alone leaves participation. Rosters, schedules and results are preserved.',
        requestBody: body({
          type: 'object',
          required: ['actions', 'expected'],
          properties: {
            actions: { type: 'array', items: action },
            expected: {
              type: 'object',
              additionalProperties: { type: 'string' }
            }
          }
        }),
        responses
      }
    },
    '/relationship-requests': {
      post: {
        summary:
          'Send a seven-day relationship or guardian invitation, guardian request, team membership request or videographer request',
        security: [{ bearer: [] }],
        description:
          'Membership requests use kind=membership and teamId, without sender. The server binds them to the signed-in user, deduplicates pending requests, and requires a team administrator to accept before granting member access, never staff roles. Missing, merged and placeholder teams are refused. ' +
          'Videographer requests use kind=videographer and teamId, without sender, and ask for the Videographer role on the team. The server binds them to the signed-in user, who must be a member of the team (403) and unable to film its games (409). The same request still waiting is answered with itself. An administrator, coach or assistant of the team approves, which fails with 409 if the requester has left the team since. Missing, merged and placeholder teams are refused. ' +
          'Sending records consent for that scope. confirmBoth explicitly records both sides when the sender administers both. Competition does not grant team permissions. Promotion preserves identity and history. ' +
          "Once a player has a guardian, only their guardians (and the player) say who else becomes one; a team's staff speak only for a player with no guardian. Only a guardian whose account can sign in counts: one a roster import made with no email address leaves the say with the team's staff. A site administrator may do all of it. " +
          "A team's guardian invitation comes from a team (`sender`) whose administrator, coach or assistant sends it, about one of the team's players who has no guardian yet (403 `<player> has a guardian already. Ask them to invite another guardian.` once they have one, also when the invitee accepts), to an account or an email address, which is mailed; the invitee accepts. " +
          "A guardian's invitation has no `sender` and names somebody else as `guardian`: a guardian of the player invites another, by account or address, mailed the same way; the invitee accepts, while the sender is still a guardian. Anybody else sending one is refused (403). " +
          'A guardian request has no `sender` and names the signed-in user as `guardian`, who asks to be the guardian of a player on a team they can see; one approval suffices, read when it is given: from the player if their account signs in, from any guardian of the player, or, only while the player has no guardian, from an administrator, coach or assistant of a team the player plays on. Nobody approves their own request. ' +
          "A player cannot be their own guardian (400), nobody invites themselves (400), and somebody who already guards the player is not asked again (409). The same guardian request still waiting (the same sender for the same player, the same guardian inviting the same account or address, or the same team inviting the same account or address for the same player) is answered with 200 and that request; nothing new is sent, and it counts once. The retry key of a guardian request, sent again, gets its first answer (201 or 200, the same body) and sends nothing again, unless the mail of the invitation failed, which it then sends; it is not authorized again, so it answers the same after the sender lost the team or the player left it. A user may have 5 guardian requests and guardian's invitations waiting, and after three of their requests are declined cannot ask again for 7 days (429 `rateLimited`); a team's invitations count toward neither, and a declined invitation never counts. Guardian requests are never resent. " +
          'An API key needs `people:write`, and sends what its owner may.',
        requestBody: body({
          oneOf: [
            relationship,
            guardian,
            {
              type: 'object',
              required: ['kind', 'teamId', 'idempotencyKey'],
              properties: {
                kind: { const: 'membership' },
                teamId: { type: 'string' },
                idempotencyKey: { type: 'string', minLength: 8, maxLength: 120 }
              }
            },
            {
              type: 'object',
              required: ['kind', 'teamId', 'idempotencyKey'],
              properties: {
                kind: { const: 'videographer' },
                teamId: { type: 'string' },
                idempotencyKey: { type: 'string', minLength: 8, maxLength: 120 }
              }
            }
          ]
        }),
        responses: {
          ...responses,
          200: {
            description: 'The same guardian request, already waiting'
          },
          201: { description: 'One invitation and its shared approval sides' }
        }
      }
    },
    '/divisions/{divisionId}/memberships/{teamId}': {
      delete: {
        summary:
          'Either endpoint admin ends competition membership, and the division’s management of the team where there is any',
        security: [{ bearer: [] }],
        description:
          'A team a division manages always plays in it, so ending its competition membership also removes the division as its parent, and tells the administrators of both. A 409 when that would leave the team with no administrator, and neither changes. A membership that has already ended is left as it is. Rosters, games and results are preserved.',
        parameters: [parameter('divisionId'), parameter('teamId')],
        responses
      },
      put: {
        summary: 'Flag a team in a division as an exhibition team, or not',
        security: [{ bearer: [] }],
        description:
          'For a division admin. The team must be an active or parent-managed team of the division. A flagged team is listed under Exhibition Teams, and the Auto-Scheduler gives it exhibition games only.',
        parameters: [parameter('divisionId'), parameter('teamId')],
        requestBody: body({
          type: 'object',
          required: ['exhibition'],
          properties: { exhibition: { type: 'boolean' } }
        }),
        responses: {
          ...responses,
          200: { description: '{ divisionId, teamId, exhibition }' }
        }
      }
    },
    '/groups/{kind}/{id}': {
      put: {
        summary:
          'Edit an administered group, its own locality, picture or reference dates',
        security: [{ bearer: [] }],
        parameters: [parameter('kind'), parameter('id')],
        description:
          'Changing division dates or timezone never moves a game; affected pending competition invitations are superseded. Dates or a timezone sent for a division with a season set its override: it keeps them as its own, whatever the season\u2019s dates become.',
        requestBody: body({
          type: 'object',
          properties: {
            name: { type: 'string' },
            locality,
            startsOn: { type: 'string', format: 'date' },
            endsOn: { type: 'string', format: 'date' },
            timezone: { type: 'string' },
            seasonId: {
              type: ['string', 'null'],
              pattern: '^szn_',
              description:
                'A division only (400 on a team or a league), for its league\u2019s administrators (403 otherwise). `null` takes it out of its season, back to its league, keeping the dates it had as its own with no override; a division in no season answers unchanged. A season id moves it into a season of its league: 409 when a team of the division already plays in another division of that season, naming the team and that division, or when the season is another league\u2019s. Without an override the division takes the season\u2019s dates; with one it keeps its own.'
            },
            datesOverridden: {
              type: 'boolean',
              description:
                'A division with a season: `false` drops its override and takes the season\u2019s dates back. `true` alone is refused (400); dates sent set the override.'
            },
            picture: { type: 'object' },
            leagueAgeCutoff: {
              type: ['string', 'null'],
              format: 'date',
              description:
                'The league administrator’s explicit civil cutoff for all its drafts. Null clears it. Returned as leagueAgeCutoff on the updated league and group.leagueAgeCutoff in league detail. Rejected for divisions and teams.'
            },
            playerNamePrivacy: {
              type: 'string',
              nullable: true,
              enum: [...PLAYER_NAME_PRIVACY, null],
              description:
                "How the public reads this level's player names. Null is Default, which inherits from the divisions and leagues that manage it. Group detail answers the stored value, the resolved format and the levels it was inherited from."
            },
            playingTimeRules: playingTimeRulesSchema,
            hardHitMph: {
              type: ['integer', 'null'],
              minimum: MIN_HARD_HIT_MPH,
              maximum: MAX_HARD_HIT_MPH,
              description: `A division only (400 on a team or a league): the exit velocity, in mph, at which a ball a radar read counts as hard hit in its games' stats. \`null\` is the default, ${DEFAULT_HARD_HIT_MPH}. A change counts the division's games with a radar reading again. Group detail answers the stored value to the division's administrators.`
            },
            hardHitChoice: {
              type: 'object',
              required: ['page', 'nth'],
              properties: {
                page: { type: 'string', minLength: 1, maxLength: 64 },
                nth: { type: 'integer', minimum: 1, maximum: 1_000_000_000 }
              },
              description:
                'Beside `hardHitMph`: which of a page\u2019s own choices the speed is, counted from 1, `page` naming the page. One that arrives after a later choice of the same page changes nothing and is answered as usual. Without it the speed sent is always taken.'
            },
            gameRules: {
              oneOf: [
                { $ref: '#/components/schemas/StoredGameRules' },
                { type: 'null' }
              ],
              description:
                'A league\u2019s or division\u2019s own Game Rules, or those of a team in neither (409 for any other team), for its administrators. Taken exactly: a bad value or any other field is refused with 400 naming it, and nothing the request sends is stored. Null, or an empty object, is none set here: a division follows its league, and the rest is Baseball. A change is told to the games below the group, not locked yet, that somebody could have open now.'
            }
          }
        }),
        responses
      }
    },
    '/node/ownership-preflight': {
      get: {
        summary:
          'Node admin privately reviews ownership, custody and direct-admin cutover conflicts',
        security: [{ bearer: [] }],
        responses: {
          ...responses,
          200: {
            description:
              'The conflicts and parents of the cutover, and `managedOnly`: each team a division manages that does not play in it, because it has another division of that season. An administrator settles one by ending the other participation and adding the team to its division again, or by removing the management. `leftDivisions` is each team that has left every division it played in and has no choice: the cutover gives it no parent division, and it can be added to a division later. It is empty after the cutover. Neither list affects `ready`; a team in either still needs an active administrator, its own or one it inherits, and is a conflict without one.',
            content: {
              'application/json': {
                schema: ownershipReport
              }
            }
          }
        }
      },
      post: {
        summary:
          'Node admin explicitly resolves parent choices and atomically enables management',
        security: [{ bearer: [] }],
        requestBody: body({
          type: 'object',
          properties: {
            administrators: {
              type: 'array',
              items: {
                type: 'object',
                required: ['group', 'userId'],
                properties: { group: ref, userId: userIdSchema }
              }
            },
            custodians: {
              type: 'array',
              items: {
                type: 'object',
                required: ['teamId', 'custodian'],
                properties: { teamId: { type: 'string' }, custodian: ref }
              }
            },
            choices: {
              type: 'array',
              description:
                'The parent divisions of a team, from those it plays or played in; an empty list is none. A team with no choice gets the divisions it plays in. One it has left becomes its parent only when it is named here, and the team then plays there again. A team that has left every division it played in gets none without a choice.',
              items: {
                type: 'object',
                required: ['teamId', 'parentDivisionIds'],
                properties: {
                  teamId: { type: 'string' },
                  parentDivisionIds: {
                    type: 'array',
                    items: { type: 'string' }
                  }
                }
              }
            }
          }
        }),
        responses: {
          ...responses,
          200: {
            description:
              'The report of the GET, after the cutover. `alreadyApplied` is true when an earlier one had applied it, and this one changed no parent.',
            content: {
              'application/json': {
                schema: {
                  ...ownershipReport,
                  required: [...ownershipReport.required, 'alreadyApplied'],
                  properties: {
                    ...ownershipReport.properties,
                    alreadyApplied: { type: 'boolean' }
                  }
                }
              }
            }
          }
        }
      }
    },
    '/me/notifications': {
      get: {
        summary:
          'Current actionable approvals, oldest first; history=1 selects resolved information',
        security: [{ bearer: [] }],
        parameters: [
          {
            name: 'sent',
            in: 'query',
            schema: { type: 'string', enum: ['1'] },
            description:
              'Pending outgoing invitations; cannot be combined with history'
          },
          {
            name: 'history',
            in: 'query',
            schema: { type: 'string', enum: ['1'] }
          },
          { name: 'cursor', in: 'query', schema: { type: 'string' } },
          {
            name: 'limit',
            in: 'query',
            schema: { type: 'integer', minimum: 1, maximum: 100 }
          }
        ],
        description:
          'hasPending counts the rows with `canAct` across every page: requests this person can answer, and `recordingUpload` reminders and `localCopyExpiring` warnings not yet dismissed. It also counts an `umpireMissingSlots` digest (games of a league still missing umpires, for an admin who turned it on) until it is dismissed or the next day’s replaces it: the default list holds it too, `accepted` without `canAct`. The default list is those rows, reminders first; a reminder is `pending` with `canAct` and carries `gameId` and `liveStreamId`. history holds every other status: decided requests, and every piece of information, grants (somebody added you to a team, division or league), scheduling notices and `umpireSignUp` and `umpireWithdraw` notices included, which are recorded `accepted` and so are history from the start. An umpire notice carries `leagueId` and `gameId`, the game its league’s umpire schedule opens on. A grant carries `leave`, the level it gave, while you are still in it. Viewing an item does not resolve it. Eligibility is recomputed from current roles.',
        responses
      }
    },
    '/me/notifications/summary': {
      get: {
        summary: 'Whether any current approval needs action',
        security: [{ bearer: [] }],
        responses
      }
    },
    '/me/notifications/{id}': {
      get: {
        summary: 'Read an invitation or recorded organization update',
        security: [{ bearer: [] }],
        parameters: [parameter('id')],
        responses
      }
    },
    '/me/notifications/{id}/viewed': {
      put: {
        summary:
          'Record personal viewing without changing shared approval state',
        security: [{ bearer: [] }],
        parameters: [parameter('id')],
        responses
      }
    },
    '/me/notifications/{id}/dismissed': {
      put: {
        summary: 'Dismiss a reminder: it leaves Pending and stays in History',
        description:
          'Records viewing and dismissal for the caller, making the receipt when the notification was never opened. Answers 204. Another person\u2019s notification is 404.',
        security: [{ bearer: [] }],
        parameters: [parameter('id')],
        responses: {
          204: { description: 'Dismissed' },
          401: errorResponse,
          404: errorResponse
        }
      }
    }
  }
  for (const collection of ['leagues', 'divisions', 'teams'])
    paths[`/${collection}/{id}`] = {
      get: {
        summary:
          'Public minimal group profile with optional current management capability',
        parameters: [
          parameter('id'),
          {
            name: 'view',
            in: 'query',
            description:
              collection === 'teams'
                ? '`brief` answers the team alone, `{ group, parents, participatingDivisions, canSeePeople }`, each as the whole answer has it, and reads none of its staff or games: for a page that has those already or needs none. Left out, or any other value, the whole answer.'
                : '`brief` answers the division or the league alone, `{ group, parents, canSeePeople }`, each as the whole answer has it, and reads none of its divisions, teams or games: for a page that has those already or needs none. Any other value is a 400. Left out, the whole answer.',
            schema: { type: 'string', enum: ['brief'] }
          }
        ],
        description:
          'Only group identity, locality, true parents, competition membership, shortened staff names, published schedule and aggregate results. Each of a team\u2019s `staff` carries its account `userId`, which alone picks their tile\u2019s colour, and nothing else of theirs. No roster, statistics, other user IDs, contacts, full staff surname, events or media. `nonMemberView` is true on a team for anybody signed in who is not a member of it, following it or not, whose private team reads are the non-member view; false for members, for nobody signed in, and on every division and league. `canManagePeople` is true for its administrators, coaches and assistants, who open anybody on its people list and give or take away every role there but Admin; `canSeePeople` for its members and role holders, who read that list; `canManageRoster`, on a team only, for its administrators, coaches, assistants and scorekeepers, who add and create its players. For an administrator of a division or team, `playingTimeRules` is its own Playing Time Rules or null; a team\u2019s also has `divisionPlayingTimeRules`, `{ division: { id, name }, rules }` from the latest-starting managing division with rules, or null. Nobody else is sent either field. A division\u2019s `group` carries `leagueId` and `leaguePictureUrl`, its league\u2019s signed picture (null without one), which the division is drawn with when its own `imageUrl` is null; `leaguePictureUrl` is null on a team or a league. A division\u2019s `group` also carries its `season`, `{ id, name }` (null for a division in no season), and `datesOverridden`, true when its dates are its own rather than its season\u2019s; every other group has a null `season` and `datesOverridden` false. `canChangeSeason` is true on a division with a league for a signed-in administrator of that league, who adds it to one of the league\u2019s seasons or takes it out (`seasonId` on `PUT /groups/division/{id}`); false for anybody else, for an API token, and on a league-less division, a team or a league. `resolvedGameRules` is the Game Rules the group resolves to, a `ServedGameRules`, for everybody who reads it: a league\u2019s own, a division\u2019s from its league and its own, and a team\u2019s from the active division that starts latest, else its league, else its own. For an administrator, `gameRules` is the group\u2019s own stored Game Rules, a `StoredGameRules`, or null, and `leagueGameRules` what a division\u2019s league stores; nobody else is sent them, and a team in a league or a division, which sets none, carries neither.',
        responses
      }
    }
  paths['/divisions'] = {
    post: {
      summary:
        'Create a reference date range division; optional parent league requires its admin',
      description:
        'Without a `seasonId`, `startsOn`, `endsOn` and `timezone` are required, and a division with a league `parent` reports to it with no season. A `seasonId` needs a league `parent` whose season it is; the division takes the season\u2019s dates, so `startsOn` or `endsOn` sent with it are refused (400), and a `timezone` sent with it is ignored.',
      security: [{ bearer: [] }],
      requestBody: body({
        type: 'object',
        required: ['name', 'idempotencyKey'],
        properties: {
          name: { type: 'string' },
          startsOn: { type: 'string', format: 'date' },
          endsOn: { type: 'string', format: 'date' },
          timezone: { type: 'string' },
          seasonId: {
            type: 'string',
            pattern: '^szn_',
            description:
              'A season of the `parent` league that the division joins, taking its dates.'
          },
          parent: ref,
          idempotencyKey: retryKey
        }
      }),
      responses: { ...responses, 201: { description: 'Created division' } }
    }
  }
  for (const decision of ['accept', 'decline', 'withdraw', 'resend'])
    paths[`/relationship-requests/{id}/${decision}`] = {
      post: {
        summary: `${decision} a relationship invitation with current authority`,
        description:
          'An API key needs `people:write`, and decides what its owner may.',
        security: [{ bearer: [] }],
        parameters: [parameter('id')],
        requestBody: body({
          type: 'object',
          properties: { idempotencyKey: retryKey }
        }),
        responses: {
          ...responses,
          ...(decision === 'resend'
            ? {
                201: {
                  description:
                    'Prior request atomically cancelled. Current actor approvals apply immediately; an accepted response includes source {kind,id} for returning to the connection. Otherwise a fresh seven-day request remains pending.'
                }
              }
            : {})
        }
      }
    }
  return paths
}
