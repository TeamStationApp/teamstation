import { expect } from 'chai'
import { sql } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import type { ParentPreview } from '../../common/groupLinks'
import { asGroupDetail } from '../../common/publicGroups'
import { asSchedulePreview } from '../../common/schedulePreviews'
import { storedUmpireSort } from '../../common/umpireSort'
import { userIdOfGumbo } from '../../common/userId'
import type { Actor } from '../../server/auth/sessions'
import { USER_API_KEY_PREFIX } from '../../server/auth/sessions'
import { hashToken, makeToken } from '../../server/auth/tokens'
import { latestPreview, previewView } from '../../server/autoScheduler/previews'
import { publishPreview } from '../../server/autoScheduler/publish'
import { afterCommitsSettled, atomic } from '../../server/db/atomic'
import { previewParents } from '../../server/groups/relationships'
import {
  finishRelationshipRequest,
  realClock
} from '../../server/groups/requests'
import { inbox } from '../../server/notifications/inbox'
import { groupRoutes } from '../../server/routes/groups'
import { occupancy } from '../../server/venues/occupancy'
import { type AccountHarness, accountHarness } from '../../test/accountHarness'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { migrateDown, migrateUp } from '../runner'
import { type SchemaSnapshot, schemaSnapshot } from '../schemaSnapshot'
import { testDatabaseUrlOf } from '../testDatabase'
import { migration156SeasonsToDivisions as migration } from './156seasonsToDivisions'
import { migrations } from './index'

/**
 * What 1.x named a division, and what 2.0 names it: its kind, its id's key,
 * a game's hosts' key, its list's key and table, its members' table and its
 * id's column.
 */
const OLD = {
  kind: 'season',
  id: 'seasonId',
  hosts: 'hostSeasonIds',
  list: 'seasons',
  members: 'season_members',
  column: 'season_id'
} as const
const NEW = {
  kind: 'division',
  id: 'divisionId',
  hosts: 'hostDivisionIds',
  list: 'divisions',
  members: 'division_members',
  column: 'division_id'
} as const
type Words = typeof OLD | typeof NEW

const DAY = 86400000
const LEAGUE_A = 'lea_demo_a'
const LEAGUE_B = 'lea_demo_b'
const SPRING = 'sea_spring'
/** A division a pending request moves from League A to League B. */
const SUMMER = 'sea_summer'
const OWLS = 'tem_owls'
const NORTH = 'tem_north'
const VISITORS = 'tem_visitors'
/** A team in no league that asks to join Spring Season. */
const FREE = 'tem_free'
const FIELD = 'fld_demo'
const PERSON = 'inv_person'
const PARENT = 'inv_parent'
const GAME = 'inv_game'
const ADOPT = 'inv_adopt'
const PENDING_GAME = 'gam_pending'
const PREVIEW = 'spv_open'
const ADDED = 'added:gam_added'
const TESS_NAMES_PATH = '00000000-0000-4000-8000-000000000001'
const TESS_NAMES_BODY = '00000000-0000-4000-8000-000000000002'
const TESS_OTHER = '00000000-0000-4000-8000-000000000003'
const TESS_DONE = '00000000-0000-4000-8000-000000000004'
const TESS_TIME_SPAN = '00000000-0000-4000-8000-000000000006'
const EVENT = '00000000-0000-4000-8000-000000000005'
const TROUT_EMAIL = 'trout@example.com'

const ruth = userIdOfGumbo(101)
const gehrig = userIdOfGumbo(102)
const trout = userIdOfGumbo(103)
const ichiro = userIdOfGumbo(104)
const actor = (userId: string): Actor => ({
  userId,
  isAdmin: false,
  scopes: []
})

/** The test's days, from now: the divisions run from day 7 to day 120. */
const now = Date.now()
const day = (offset: number): string =>
  new Date(now + offset * DAY).toISOString().slice(0, 10)
const at = (offset: number, minutes: number): string =>
  new Date(
    Date.parse(`${day(offset)}T00:00:00Z`) + minutes * 60000
  ).toISOString()

const WEEK = [0, 1, 2, 3, 4, 5, 6].map(weekday => ({
  weekday,
  start: '08:00',
  end: '20:00'
}))
const SETTINGS = {
  fieldIds: [FIELD],
  fieldSize: '50/70',
  gameMinutes: 90,
  bufferMinutes: 0,
  regularGames: 3,
  exhibitionGames: 0,
  doubleheaders: 'allowed',
  maxGamesOnWeekdays: 5,
  maxGamesOnWeekend: 5,
  preferGameOn: 'weekend',
  startsOn: day(7),
  endsOn: day(120),
  blackouts: [],
  windows: [{ from: '0001-01-01', hours: WEEK }]
}

// The JSON live code reads, as 1.x wrote it (`OLD`) and as 2.0 reads it
// (`NEW`). Names people gave stay as they were either way.

const personTerms = (w: Words): object => ({
  kind: 'person',
  scope: { kind: w.kind, id: SPRING },
  recipientEmail: TROUT_EMAIL,
  recipientUserId: trout,
  admin: false,
  flags: []
})
/** The line a parent preview adds when a division moves to another league. */
const leagueChange = (w: Words): string =>
  `Changing a ${w.kind}’s league clears its umpire requirements, assignments, credits and custom umpire notes. Competition memberships, rosters, games and results are preserved.`
/** A division's parent state in League A, as `applyParents` checks it. */
const IN_LEAGUE_A = JSON.stringify([
  LEAGUE_A,
  { startsOn: day(7), endsOn: day(120), timezone: 'UTC' }
])
const parentTerms = (w: Words): object => {
  const summer = { kind: w.kind, id: SUMMER }
  const from = { kind: 'league', id: LEAGUE_A }
  const to = { kind: 'league', id: LEAGUE_B }
  return {
    kind: 'parent',
    preview: {
      actions: [
        { operation: 'detach', child: summer, parent: from },
        { operation: 'attach', child: summer, parent: to }
      ],
      effects: [
        { child: summer, parent: from, operation: 'detach' },
        { child: summer, parent: to, operation: 'attach' }
      ],
      expected: {
        [`league:${LEAGUE_A}`]: 'league',
        [`league:${LEAGUE_B}`]: 'league',
        [`${w.kind}:${SUMMER}`]: IN_LEAGUE_A
      },
      explanation: [
        'Remove Demo League A as parent of Demo Summer',
        'Add Demo League B as parent of Demo Summer',
        leagueChange(w)
      ]
    }
  }
}
/**
 * Joining Spring Season puts the team in League A as well: one team with a
 * league effect and a division one, in the order 1.x sorted them, the league
 * first. 2.0 sorts the division first.
 */
const adoptTerms = (w: Words): object => {
  const free = { kind: 'team', id: FREE }
  const spring = { kind: w.kind, id: SPRING }
  return {
    kind: 'parent',
    preview: {
      actions: [{ operation: 'attach', child: free, parent: spring }],
      effects: [
        {
          child: free,
          parent: { kind: 'league', id: LEAGUE_A },
          operation: 'attach'
        },
        { child: free, parent: spring, operation: 'attach' }
      ],
      expected: {
        [`${w.kind}:${SPRING}`]: IN_LEAGUE_A,
        [`team:${FREE}`]: JSON.stringify([null, []])
      },
      explanation: [
        'Add Demo League A as parent of Demo Free Agents',
        'Add Spring Season as parent of Demo Free Agents'
      ]
    }
  }
}
const pendingGame = {
  homeTeamId: OWLS,
  awayTeamId: NORTH,
  startAt: at(28, 600),
  endAt: at(28, 690),
  venue: 'Demo Park',
  outsideTournament: null,
  exhibition: false,
  timezone: 'UTC',
  status: 'scheduled',
  fieldId: FIELD,
  fieldSize: '50/70'
}
const gameTerms = (w: Words): object => ({
  kind: 'game',
  game: { ...pendingGame, [w.id]: SPRING },
  affectedTeamIds: [NORTH, OWLS],
  [w.hosts]: [SPRING],
  gameId: null,
  expected: null,
  previous: null,
  consentTeamIds: [OWLS, NORTH],
  proposedGameId: PENDING_GAME,
  replacesGameId: null,
  hostingAuthorizerUserId: gehrig,
  hostingAuthorizationSource: 'initiator'
})
const personNotice = (w: Words): object => ({
  senderGroupName: 'Spring Season',
  frozen: {
    groups: { [`${w.kind}:${SPRING}`]: 'Spring Season' },
    zones: { [SPRING]: 'UTC' }
  }
})
const parentNotice = (w: Words): object => ({
  senderGroupName: 'Demo League B',
  frozen: {
    groups: {
      [`league:${LEAGUE_A}`]: 'Demo League A',
      [`league:${LEAGUE_B}`]: 'Demo League B',
      [`${w.kind}:${SUMMER}`]: 'Demo Summer'
    },
    zones: { [SUMMER]: 'UTC' }
  }
})
const gameNotice = (w: Words): object => ({
  senderGroupName: 'Spring Season',
  frozen: {
    groups: {
      [`${w.kind}:${SPRING}`]: 'Spring Season',
      [`team:${NORTH}`]: 'division:North',
      [`team:${OWLS}`]: 'Demo Owls'
    },
    zones: { [SPRING]: 'UTC' }
  }
})
const grantNotice = (w: Words): object => ({
  scope: { kind: w.kind, id: SPRING },
  roles: ['scorekeeper']
})
const publishedNotice = (w: Words): object => ({
  title: 'Spring Season schedule updated for Demo Owls',
  description: '1 game scheduled.',
  teamId: OWLS,
  [w.id]: SPRING
})
const planned = (
  w: Words,
  key: string,
  offset: number,
  homeTeamId: string,
  awayTeamId: string
): object => ({
  key,
  [w.id]: SPRING,
  homeTeamId,
  awayTeamId,
  exhibition: false,
  fieldId: FIELD,
  size: '50/70',
  startAt: at(offset, 600),
  endAt: at(offset, 690)
})
const previewInput = (w: Words): object => ({
  avoidHeadCoachConflicts: true,
  engine: {
    [w.list]: [
      {
        id: SPRING,
        name: 'Spring Season',
        settings: SETTINGS,
        participants: [NORTH, OWLS],
        exhibitionTeams: []
      }
    ],
    fields: [
      {
        id: FIELD,
        name: 'Demo Field 1',
        venueName: 'Demo Park',
        sizes: ['50/70'],
        availability: {
          startsOn: null,
          endsOn: null,
          hours: WEEK,
          windows: [{ from: '0001-01-01', hours: WEEK }],
          blackouts: [],
          timezone: 'UTC'
        },
        switchMinutes: 0
      }
    ],
    bookings: [
      {
        key: PENDING_GAME,
        fieldId: FIELD,
        size: '50/70',
        teamIds: [OWLS, NORTH],
        start: Date.parse(pendingGame.startAt),
        end: Date.parse(pendingGame.endAt)
      }
    ],
    fixed: [],
    weeklyGames: [
      {
        [w.id]: SPRING,
        fieldId: FIELD,
        teamIds: [OWLS, NORTH],
        start: Date.parse(pendingGame.startAt)
      }
    ],
    teamNames: { [NORTH]: 'division:North', [OWLS]: 'Demo Owls' },
    notBefore: now - 3600000,
    seed: 1
  },
  existing: 'workAround',
  teamIds: null,
  replaceGameIds: [],
  knownGameIds: [],
  reschedules: [],
  [w.list]: [{ id: SPRING, name: 'Spring Season', timezone: 'UTC' }],
  fields: [
    {
      id: FIELD,
      name: 'Demo Field 1',
      venueName: 'Demo Park',
      sizes: ['50/70']
    }
  ],
  teams: [
    { id: NORTH, name: 'division:North' },
    { id: OWLS, name: 'Demo Owls' }
  ]
})
const previewOptions = (w: Words): object => [
  {
    games: [
      planned(w, `${SPRING}:${NORTH}:${OWLS}:1`, 14, NORTH, OWLS),
      planned(w, `${SPRING}:${NORTH}:${OWLS}:2`, 15, OWLS, NORTH)
    ],
    fairness: [NORTH, OWLS].map(teamId => ({
      teamId,
      [w.id]: SPRING,
      exhibitionTeam: false,
      regularGames: 2,
      exhibitionGames: 0,
      mornings: 2,
      afternoons: 0,
      evenings: 0,
      weekdays: [0, 0, 0, 0, 0, 1, 1],
      shortestGapDays: 1,
      longestGapDays: 1,
      doubleheaders: 0
    })),
    reasons: [],
    unmet: [
      {
        [w.id]: SPRING,
        message: 'every team gets 2 of the 3 requested regular games',
        cause: 'not enough 50/70 field time to give every team 3 games'
      }
    ],
    score: [1, 0, 0]
  }
]
const previewEdits = (w: Words): object => ({
  option: 0,
  rejectedGameKeys: [],
  addedGames: [planned(w, ADDED, 21, OWLS, NORTH)]
})

/** Each JSON value live code reads, by its row's id. */
const LIVE: Array<{
  table: string
  column: string
  id: string
  value: (w: Words) => object
}> = [
  { table: 'group_requests', column: 'terms', id: PERSON, value: personTerms },
  { table: 'group_requests', column: 'terms', id: PARENT, value: parentTerms },
  { table: 'group_requests', column: 'terms', id: GAME, value: gameTerms },
  { table: 'group_requests', column: 'terms', id: ADOPT, value: adoptTerms },
  {
    table: 'notification_events',
    column: 'metadata',
    id: 'aud_person',
    value: personNotice
  },
  {
    table: 'notification_events',
    column: 'metadata',
    id: 'aud_parent',
    value: parentNotice
  },
  {
    table: 'notification_events',
    column: 'metadata',
    id: 'aud_game',
    value: gameNotice
  },
  {
    table: 'notification_events',
    column: 'metadata',
    id: 'aud_grant',
    value: grantNotice
  },
  {
    table: 'notification_events',
    column: 'metadata',
    id: 'aud_published',
    value: publishedNotice
  },
  {
    table: 'schedule_previews',
    column: 'input',
    id: PREVIEW,
    value: previewInput
  },
  {
    table: 'schedule_previews',
    column: 'options',
    id: PREVIEW,
    value: previewOptions
  },
  {
    table: 'schedule_previews',
    column: 'edits',
    id: PREVIEW,
    value: previewEdits
  }
]

/** JSON kept as a record of what was said or done: never rewritten. */
const HISTORICAL = [
  { table: 'audit_log', column: 'before', key: 'id', id: 'aud_rename' },
  { table: 'audit_log', column: 'after', key: 'id', id: 'aud_rename' },
  {
    table: 'creation_idempotency',
    column: 'response',
    key: 'key',
    id: 'create-spring'
  },
  { table: 'tess_messages', column: 'content', key: 'user_id', id: ruth },
  { table: 'tess_changes', column: 'body', key: 'id', id: TESS_NAMES_PATH },
  { table: 'tess_changes', column: 'body', key: 'id', id: TESS_NAMES_BODY },
  { table: 'tess_changes', column: 'body', key: 'id', id: TESS_DONE },
  {
    table: 'analytics.events',
    column: 'properties',
    key: 'event_id',
    id: EVENT
  }
]

/**
 * The firing mode of each chat trigger 156 drops and makes again: two were
 * set to another mode than the default before it ran.
 */
const modesOf = (w: Words): object => ({
  [`chat_dirty_${w.kind}_members`]: 'O',
  [`chat_dirty_${w.kind}_members_update`]: 'R',
  [`chat_dirty_${w.kind}_teams`]: 'O',
  [`chat_dirty_${w.kind}_teams_update`]: 'D',
  [`chat_dirty_${w.kind}s`]: 'O',
  [`chat_dirty_${w.kind}s_update`]: 'O'
})

/** The values the rows hold in each version, and the names people gave. */
const valuesOf = (w: Words): object => ({
  follows: [{ group_type: w.kind }],
  roles: [
    { scope_type: w.kind, role: 'admin' },
    { scope_type: w.kind, role: 'scorekeeper' }
  ],
  invites: [{ scope_type: w.kind }, { scope_type: w.kind }],
  custodians: [{ custodian_type: w.kind }],
  senders: [{ sender_scope_type: w.kind }, { sender_scope_type: w.kind }],
  sides: [{ scope_type: w.kind }, { scope_type: w.kind }],
  chats: [
    { kind: `${w.kind}AllStaff`, scope_type: w.kind },
    { kind: `${w.kind}Announcements`, scope_type: w.kind },
    { kind: `${w.kind}Staff`, scope_type: w.kind }
  ],
  dirty: [{ scope_type: w.kind }],
  audit: [{ entity_type: w.kind }],
  divisions: [
    { name: 'Demo Summer', spectator_access: 'team' },
    { name: 'Spring Season', spectator_access: w.kind }
  ],
  teams: [
    { name: 'Demo Owls' },
    { name: 'Demo Visitors' },
    { name: 'division:North' }
  ],
  members: [{ user_id: ichiro }],
  keys: [{ permissions: [`${w.kind}:read`] }],
  sorts: [
    { umpire_sort: [`-${w.kind}Priority`, w.kind] },
    { umpire_sort: [`-${w.kind}Priority`, 'date'] }
  ]
})

describe('156: seasons become divisions', function () {
  this.timeout(240000)
  const through155 = migrations.slice(0, migrations.indexOf(migration))
  // 134 is checked on a database that stops at it; 135's thin seasons come
  // after, before any 2.0 code reads the database.
  const through156 = migrations.slice(0, migrations.indexOf(migration) + 1)
  /** Those after it, by name, in order. */
  const later = migrations.slice(through156.length).map(each => each.name)
  const apiKey = `${USER_API_KEY_PREFIX}${makeToken()}`
  let h: AccountHarness | undefined
  let pool: Pool | undefined
  let schema133: SchemaSnapshot
  let body133: string
  const seeded = new Map<string, string>()
  const historical = new Map<string, string>()

  const live = (): Pool => {
    if (pool == null) throw new Error('no database')
    return pool
  }
  const harness = (): AccountHarness => {
    if (h == null) throw new Error('no harness')
    return h
  }
  const rows = async (
    text: string,
    values: unknown[] = []
  ): Promise<unknown[]> => (await live().query(text, values)).rows
  const jsonOf = async (
    table: string,
    column: string,
    key: string,
    id: string
  ): Promise<{ value: unknown; text: string }> => {
    const found = (
      await live().query<{ value: unknown; text: string }>(
        `select ${column} as value, ${column}::text as text from ${table} where ${key} = $1`,
        [id]
      )
    ).rows
    expect(found, `${table}.${column} of ${id}`).length(1)
    return found[0]
  }
  const storedValues = async (w: Words): Promise<object> => ({
    follows: await rows('select group_type from follows where group_id = $1', [
      SPRING
    ]),
    roles: await rows(
      'select scope_type, role from scope_roles where scope_id = $1 order by role',
      [SPRING]
    ),
    invites: await rows(
      'select scope_type from invites where scope_id = $1 order by id',
      [SPRING]
    ),
    custodians: await rows(
      'select custodian_type from teams where custodian_id = $1',
      [SPRING]
    ),
    senders: await rows(
      'select sender_scope_type from group_requests where id = any($1) order by id',
      [[PERSON, GAME]]
    ),
    sides: await rows(
      `select scope_type from group_request_sides
      where request_id = any($1) and scope_id = any($2) order by request_id`,
      [
        [PERSON, PARENT],
        [SPRING, SUMMER]
      ]
    ),
    chats: await rows(
      'select kind, scope_type from chat_conversations where scope_id = $1 order by kind',
      [SPRING]
    ),
    dirty: await rows(
      'select distinct scope_type from chat_dirty where scope_id = $1',
      [SPRING]
    ),
    audit: await rows(
      "select entity_type from audit_log where id = 'aud_rename'"
    ),
    divisions: await rows(
      `select name, spectator_access from ${w.list} where id = any($1) order by name`,
      [[SPRING, SUMMER]]
    ),
    teams: await rows(
      'select name from teams where id = any($1) order by name',
      [[OWLS, NORTH, VISITORS]]
    ),
    members: await rows(
      `select user_id from ${w.members} where ${w.column} = $1 and user_id = $2`,
      [SPRING, ichiro]
    ),
    keys: await rows(
      "select permissions from user_api_keys where id = 'uak_reader'"
    ),
    sorts: await rows(
      'select umpire_sort from leagues where id = any($1) order by id',
      [[LEAGUE_A, LEAGUE_B]]
    )
  })
  const storedModes = async (w: Words): Promise<object> =>
    Object.fromEntries(
      (
        await live().query<{ name: string; mode: string }>(
          `select t.tgname as name, t.tgenabled as mode from pg_trigger t
          join pg_class c on c.oid = t.tgrelid
          join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and t.tgname = any($1)`,
          [Object.keys(modesOf(w))]
        )
      ).rows.map(row => [row.name, row.mode])
    )
  const sortedSchema = (
    snapshot: SchemaSnapshot,
    line: (text: string) => string = text => text
  ): SchemaSnapshot => ({
    columns: snapshot.columns.map(line).sort(),
    constraints: snapshot.constraints.map(line).sort(),
    indexes: snapshot.indexes.map(line).sort(),
    triggers: snapshot.triggers.map(line).sort(),
    functions: snapshot.functions.map(line).sort()
  })
  const parentsBody = async (): Promise<string> =>
    (
      await live().query<{ body: string }>(
        "select prosrc as body from pg_proc where proname = 'creation_check_parents'"
      )
    ).rows[0].body

  /** 1.x rows, under the names and in the shapes 1.x wrote. */
  async function seed(): Promise<void> {
    const run = async (text: string, values: unknown[] = []): Promise<void> => {
      await live().query(text, values)
    }
    // Organization setup is finished, so games may be proposed.
    await run(
      `insert into system_settings (key, value) values ('creation.hierarchyReady', 'true')`
    )
    await insertFixtureUsers(harness().db, [
      {
        id: 103,
        legacyId: 'usr_division_rename_103',
        display_name: 'Mike Trout',
        login_enabled: true,
        email: TROUT_EMAIL
      },
      {
        id: 104,
        legacyId: 'usr_division_rename_104',
        display_name: 'Ichiro',
        login_enabled: true,
        email: 'ichiro@example.com'
      }
    ])
    await run(
      `insert into leagues (id, name, umpire_sort) values
        ($1, 'Demo League A', array['-seasonPriority', 'season']),
        ($2, 'Demo League B', array['-seasonPriority', 'date'])`,
      [LEAGUE_A, LEAGUE_B]
    )
    await run(
      `insert into seasons (id, league_id, name, year, starts_on, ends_on, spectator_access) values
        ($1, $3, 'Spring Season', 2027, $4, $5, 'season'),
        ($2, $3, 'Demo Summer', 2027, $4, $5, 'team')`,
      [SPRING, SUMMER, LEAGUE_A, day(7), day(120)]
    )
    await run(
      `insert into teams (id, name, league_id, kind, custodian_type, custodian_id) values
        ($1, 'Demo Owls', $4, 'full', null, null),
        ($2, 'division:North', $4, 'full', null, null),
        ($3, 'Demo Visitors', null, 'external', 'season', $5),
        ($6, 'Demo Free Agents', null, 'full', null, null)`,
      [OWLS, NORTH, VISITORS, LEAGUE_A, SPRING, FREE]
    )
    await run(
      `insert into season_teams (season_id, team_id) values ($1, $2), ($1, $3)`,
      [SPRING, OWLS, NORTH]
    )
    await run(
      `insert into season_team_parents (season_id, team_id) values ($1, $2), ($1, $3)`,
      [SPRING, OWLS, NORTH]
    )
    await run(
      `insert into season_members (id, user_id, season_id) values ('smb_ichiro', $1, $2)`,
      [ichiro, SPRING]
    )
    await run(
      `insert into season_umpire_priorities (season_id, position) values ($1, 1)`,
      [SPRING]
    )
    await run(
      `insert into scope_roles (id, user_id, scope_type, scope_id, role) values
        ('rol_ruth_a', $1, 'league', $4, 'admin'),
        ('rol_gehrig_b', $2, 'league', $5, 'admin'),
        ('rol_gehrig_spring', $2, 'season', $6, 'admin'),
        ('rol_ichiro_spring', $3, 'season', $6, 'scorekeeper'),
        ('rol_trout_free', $7, 'team', $8, 'admin')`,
      [ruth, gehrig, ichiro, LEAGUE_A, LEAGUE_B, SPRING, trout, FREE]
    )
    await run(
      `insert into follows (user_id, group_type, group_id) values ($1, 'season', $2)`,
      [trout, SPRING]
    )
    await run(
      `insert into chat_conversations (id, kind, scope_type, scope_id, created_by) values
        ('cnv_staff', 'seasonStaff', 'season', $1, $2),
        ('cnv_all_staff', 'seasonAllStaff', 'season', $1, $2),
        ('cnv_news', 'seasonAnnouncements', 'season', $1, $2)`,
      [SPRING, gehrig]
    )
    await run(
      `insert into user_api_keys (id, user_id, name, token_hash, secret_sealed, permissions)
      values ('uak_reader', $1, 'Demo reader', $2, 'sealed', array['season:read'])`,
      [ruth, hashToken(apiKey)]
    )
    await run(
      `insert into venues (id, google_place_id, name, address, latitude, longitude, timezone)
      values ('ven_demo', 'demo-place-134', 'Demo Park', '1 Demo Way', 40.7, -74, 'UTC')`
    )
    await run(
      `insert into venue_fields (id, venue_id, name, sizes) values ($1, 'ven_demo', 'Demo Field 1', array['50/70'])`,
      [FIELD]
    )
    await run(
      `insert into league_schedule_setups (league_id, season_ids, field_ids) values ($1, $2, $3)`,
      [LEAGUE_A, [SPRING], [FIELD]]
    )
    await run(
      `insert into season_schedule_settings (season_id, field_size, game_minutes, buffer_minutes,
        regular_games, exhibition_games, doubleheaders, starts_on, ends_on, windows,
        max_games_on_weekdays, max_games_on_weekend, field_ids)
      values ($1, '50/70', 90, 0, 3, 0, 'allowed', $2, $3, $4, 5, 5, $5)`,
      [SPRING, day(7), day(120), JSON.stringify(SETTINGS.windows), [FIELD]]
    )
    // Four pending requests: a person invited to Spring Season, Demo Summer
    // asked to move to League B, a game awaiting both teams, and Demo Free
    // Agents asking to join Spring Season.
    const sent = new Date(now - 3600000)
    const expires = new Date(now + 7 * DAY)
    await run(
      `insert into group_requests (id, kind, sender_id, sender_scope_type, sender_scope_id, terms, sent_at, expires_at) values
        ($1, 'person', $4, 'season', $5, $7, $10, $11),
        ($2, 'parent', $4, 'league', $6, $8, $10, $11),
        ($3, 'game', $4, 'season', $5, $9, $10, $11)`,
      [
        PERSON,
        PARENT,
        GAME,
        gehrig,
        SPRING,
        LEAGUE_B,
        JSON.stringify(personTerms(OLD)),
        JSON.stringify(parentTerms(OLD)),
        JSON.stringify(gameTerms(OLD)),
        sent,
        expires
      ]
    )
    await run(
      `insert into group_request_sides (request_id, scope_type, scope_id, approved_by, approved_at) values
        ($1, 'season', $4, $6, $8),
        ($1, 'user', $7, null, null),
        ($2, 'season', $5, null, null),
        ($2, 'league', $9, $6, $8),
        ($3, 'team', $10, null, null),
        ($3, 'team', $11, null, null)`,
      [
        PERSON,
        PARENT,
        GAME,
        SPRING,
        SUMMER,
        gehrig,
        trout,
        sent,
        LEAGUE_B,
        OWLS,
        NORTH
      ]
    )
    await run(
      `insert into group_requests (id, kind, sender_id, sender_scope_type, sender_scope_id, terms, sent_at, expires_at)
      values ($1, 'parent', $2, 'team', $3, $4, $5, $6)`,
      [ADOPT, trout, FREE, JSON.stringify(adoptTerms(OLD)), sent, expires]
    )
    await run(
      `insert into group_request_sides (request_id, scope_type, scope_id, approved_by, approved_at) values
        ($1, 'team', $2, $3, $5),
        ($1, 'season', $4, null, null)`,
      [ADOPT, FREE, trout, SPRING, sent]
    )
    await run(
      `insert into invites (id, code, scope_type, scope_id, created_by, for_email, request_id) values
        ('inv_code_join', 'DEMOJOIN134', 'season', $1, $2, null, null),
        ('inv_code_person', 'DEMOPERSON134', 'season', $1, $2, $3, $4)`,
      [SPRING, gehrig, TROUT_EMAIL, PERSON]
    )
    const notice = async (
      id: string,
      type: string,
      source: string,
      metadata: object,
      recipient: string
    ): Promise<void> => {
      await run(
        `insert into notification_events (id, source_type, source_id, revision, actor_id, metadata, recorded_recipients, created_at)
        values ($1, $2, $3, 1, $4, $5, $6, $7)`,
        [id, type, source, gehrig, JSON.stringify(metadata), [recipient], sent]
      )
    }
    await notice(
      'aud_person',
      'groupRequest',
      PERSON,
      personNotice(OLD),
      gehrig
    )
    await notice(
      'aud_parent',
      'groupRequest',
      PARENT,
      parentNotice(OLD),
      gehrig
    )
    await notice('aud_game', 'groupRequest', GAME, gameNotice(OLD), gehrig)
    await notice('aud_grant', 'grant', 'aud_grant', grantNotice(OLD), ichiro)
    await notice(
      'aud_published',
      'schedulePublished',
      'aud_published',
      publishedNotice(OLD),
      ruth
    )
    await run(
      `insert into schedule_previews (id, league_id, created_by, created_at, mode, input, options, edits, status, proven_optimal)
      values ($1, $2, $3, $4, 'full', $5, $6, $7, 'open', true)`,
      [
        PREVIEW,
        LEAGUE_A,
        ruth,
        sent,
        JSON.stringify(previewInput(OLD)),
        JSON.stringify(previewOptions(OLD)),
        JSON.stringify(previewEdits(OLD))
      ]
    )
    // Tess's changes: two still waiting that name the old paths or fields,
    // two waiting that name neither (one says season only as a time of
    // year), and one done long ago.
    await run(
      `insert into tess_changes (id, user_id, method, path, body, summary, status, expires_at) values
        ($1, $5, 'PUT', '/groups/season/' || $6, '{"name": "Spring Season 2027"}', 'Rename Spring Season', 'pending', $7),
        ($2, $5, 'PUT', '/teams/' || $8, '{"seasonId": "sea_spring"}', 'Move Demo Owls', 'pending', $7),
        ($3, $5, 'PUT', '/groups/team/' || $8, '{"name": "Demo Owls 2027"}', 'Rename Demo Owls', 'pending', $7),
        ($4, $5, 'POST', '/seasons', '{"name": "Demo Fall", "leagueId": "lea_demo_a"}', 'Add Demo Fall', 'done', $7),
        ($9, $5, 'PUT', '/groups/team/' || $8, '{"name": "Fall Season Owls", "note": "Until the end of season"}', 'Rename Demo Owls for the fall season', 'pending', $7)`,
      [
        TESS_NAMES_PATH,
        TESS_NAMES_BODY,
        TESS_OTHER,
        TESS_DONE,
        ruth,
        SPRING,
        new Date(now + 1800000),
        OWLS,
        TESS_TIME_SPAN
      ]
    )
    await run(
      `insert into tess_messages (user_id, role, content) values ($1, 'assistant', $2)`,
      [
        ruth,
        JSON.stringify([
          { type: 'text', text: 'Spring Season is open.' },
          {
            type: 'tool_use',
            input: { path: `/seasons/${SPRING}`, seasonId: SPRING }
          }
        ])
      ]
    )
    await run(
      `insert into audit_log (id, actor_user_id, method, path, entity_type, entity_id, before, after)
      values ('aud_rename', $1, 'PUT', '/groups/season/' || $2, 'season', $2,
        '{"kind": "season", "name": "Spring"}', '{"kind": "season", "name": "Spring Season"}')`,
      [gehrig, SPRING]
    )
    await run(
      `insert into creation_idempotency (user_id, key, body_hash, response)
      values ($1, 'create-spring', 'demo-hash', $2)`,
      [gehrig, JSON.stringify({ id: SPRING, kind: 'season', seasonId: SPRING })]
    )
    await run(
      `insert into analytics.events (occurred_at, event_id, app, event_name, user_id, schema_revision, properties)
      values (now(), $1, 'TS', 'pageView', $2, 1, $3)`,
      [EVENT, ruth, JSON.stringify({ pg: 'season', ty: 'season', id: SPRING })]
    )
    // Triggers that fire only under replication, or not at all.
    await run(
      'alter table season_members enable replica trigger chat_dirty_season_members_update'
    )
    await run(
      'alter table season_teams disable trigger chat_dirty_season_teams_update'
    )
  }

  before(async function () {
    h = await accountHarness(
      undefined,
      (app, { db, media }) => {
        app.use('/api/v1', groupRoutes(db, media))
      },
      undefined,
      undefined,
      through155
    )
    const { rows: named } = await sql<{
      name: string
    }>`select current_database() as name`.execute(h.db)
    pool = new Pool({ connectionString: testDatabaseUrlOf(named[0].name) })
    await seed()
    schema133 = await schemaSnapshot(live())
    body133 = await parentsBody()
    for (const each of LIVE)
      seeded.set(
        `${each.table}.${each.column}:${each.id}`,
        (await jsonOf(each.table, each.column, 'id', each.id)).text
      )
    for (const each of HISTORICAL)
      historical.set(
        `${each.table}.${each.column}:${each.id}`,
        (await jsonOf(each.table, each.column, each.key, each.id)).text
      )
  })
  after(async () => {
    await pool?.end()
    await h?.close()
  })

  it('comes right after 155, and 157 right after it', () => {
    expect(through156.at(-1)).equals(migration)
    expect(through155.at(-1)?.name).equals('155leaguePoolIdentitiesLeague')
    expect(migrations[migrations.indexOf(migration) + 1]?.name).equals(
      '157thinSeasons'
    )
  })

  it('renames every season table, column, constraint, index, trigger and function', async () => {
    expect(await storedValues(OLD)).deep.equals(valuesOf(OLD))
    expect(await storedModes(OLD)).deep.equals(modesOf(OLD))
    // 2.0 drops the 1.x sort keys it does not know.
    expect(storedUmpireSort(['-seasonPriority', 'date'])).deep.equals(['date'])
    expect((await migrateUp(live(), through156)).applied).deep.equals([
      migration.name
    ])
    expect(sortedSchema(await schemaSnapshot(live()))).deep.equals(
      sortedSchema(schema133, text => text.replaceAll('season', 'division'))
    )
    expect(await parentsBody()).equals(body133.replaceAll('season', 'division'))
    expect(await storedModes(NEW)).deep.equals(modesOf(NEW))
    expect(
      await rows(
        `select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and relname like '%season%'`
      )
    ).deep.equals([])
    // A new row is marked for chat under its new kind.
    await live().query('delete from chat_dirty where scope_id = $1', [SUMMER])
    await live().query(
      `insert into division_members (id, user_id, division_id) values ('smb_trout_134', $1, $2)`,
      [trout, SUMMER]
    )
    expect(
      await rows(
        'select distinct scope_type from chat_dirty where scope_id = $1',
        [SUMMER]
      )
    ).deep.equals([{ scope_type: 'division' }])
    await live().query(
      "delete from division_members where id = 'smb_trout_134'"
    )
  })

  it("rewrites the stored values, chat kinds, key permissions and umpire sorts, and keeps people's names", async () => {
    expect(await storedValues(NEW)).deep.equals(valuesOf(NEW))
    const [league] = (await rows(
      'select umpire_sort from leagues where id = $1',
      [LEAGUE_B]
    )) as Array<{ umpire_sort: unknown }>
    expect(storedUmpireSort(league.umpire_sort)).deep.equals([
      '-divisionPriority',
      'date'
    ])
  })

  it('rewrites the JSON live code reads, and leaves the historical JSON as written', async () => {
    for (const each of LIVE) {
      const { value, text } = await jsonOf(
        each.table,
        each.column,
        'id',
        each.id
      )
      expect(value, `${each.table}.${each.column} of ${each.id}`).deep.equals(
        each.value(NEW)
      )
      expect(text).not.match(/"season|SeasonIds"/)
    }
    for (const each of HISTORICAL)
      expect(
        (await jsonOf(each.table, each.column, each.key, each.id)).text
      ).equals(historical.get(`${each.table}.${each.column}:${each.id}`))
  })

  it("words a pending parent request's 1.x explanation as 2.0 does", async () => {
    const requests = (
      await inbox(harness().db, actor(ruth), {}, realClock)
    ).items.filter(item => item.requestId === PARENT)
    expect(requests).length(1)
    expect(requests[0].description)
      .contains(leagueChange(NEW))
      .and.not.match(/season/i)
  })

  it('expires a pending Tess change that names the old paths or fields, and keeps one that says season only as a time of year', async () => {
    expect(
      await rows('select id, status from tess_changes order by id')
    ).deep.equals([
      { id: TESS_NAMES_PATH, status: 'expired' },
      { id: TESS_NAMES_BODY, status: 'expired' },
      { id: TESS_OTHER, status: 'pending' },
      { id: TESS_DONE, status: 'done' },
      { id: TESS_TIME_SPAN, status: 'pending' }
    ])
  })

<<<<<<< origin/develop:src/migrate/migrations/156seasonsToDivisions.integration.test.ts
  it('applies those after it before the 2.0 cases', async () => {
    // Every 2.0 case below reads a database with seasons, as 2.0 does.
    expect((await migrateUp(live(), migrations)).applied).deep.equals(later)
=======
  it('applies 144 to 149 before the 2.0 cases', async () => {
    // Every 2.0 case below reads a database with seasons, as 2.0 does.
    expect((await migrateUp(live(), migrations)).applied).deep.equals([
      '144thinSeasons',
      '145practiceWindows',
      '146fieldRanks',
      '147crossSchedule',
      '148crossDivisionGames',
      '149scheduleIndexes'
    ])
>>>>>>> paul/schedulingImprovements:src/migrate/migrations/143seasonsToDivisions.integration.test.ts
  })

  it('accepts the pending person and parent requests through 2.0', async () => {
    const db = harness().db
    // Each waiting side approves, as an acceptance records it.
    await live().query(
      `update group_request_sides set approved_by = $2, approved_at = now()
      where request_id = $1 and approved_by is null`,
      [PERSON, trout]
    )
    await live().query(
      `update group_request_sides set approved_by = $2, approved_at = now()
      where request_id = $1 and approved_by is null`,
      [PARENT, ruth]
    )
    for (const id of [PERSON, PARENT])
      expect(
        await atomic(
          db,
          async trx => await finishRelationshipRequest(trx, id, realClock)
        ),
        id
      ).equals(true)
    await afterCommitsSettled()
    expect(
      await rows(
        'select id, status from group_requests where id = any($1) order by id',
        [[PARENT, PERSON]]
      )
    ).deep.equals([
      { id: PARENT, status: 'accepted' },
      { id: PERSON, status: 'accepted' }
    ])
    expect(
      await rows(
        'select user_id from division_members where division_id = $1 and user_id = $2',
        [SPRING, trout]
      )
    ).deep.equals([{ user_id: trout }])
    const [granted] = (await rows(
      `select metadata from notification_events
      where source_type = 'grant' and recorded_recipients @> $1::text[]`,
      [[trout]]
    )) as Array<{ metadata: { scope: unknown } }>
    expect(granted.metadata.scope).deep.equals({ kind: 'division', id: SPRING })
    expect(
      await rows('select league_id from divisions where id = $1', [SUMMER])
    ).deep.equals([{ league_id: LEAGUE_B }])
  })

  it('applies a parent request whose effects 1.x sorted in its own order', async () => {
    const db = harness().db
    const [stored] = (await rows(
      'select terms from group_requests where id = $1',
      [ADOPT]
    )) as Array<{ terms: { preview: ParentPreview } }>
    const current = await previewParents(db, stored.terms.preview.actions)
    expect(current.effects).deep.equals(
      [...stored.terms.preview.effects].reverse()
    )
    await live().query(
      `update group_request_sides set approved_by = $2, approved_at = now()
      where request_id = $1 and approved_by is null`,
      [ADOPT, gehrig]
    )
    expect(
      await atomic(
        db,
        async trx => await finishRelationshipRequest(trx, ADOPT, realClock)
      )
    ).equals(true)
    await afterCommitsSettled()
    expect(
      await rows('select league_id from teams where id = $1', [FREE])
    ).deep.equals([{ league_id: LEAGUE_A }])
    expect(
      await rows(
        'select division_id from division_team_parents where team_id = $1',
        [FREE]
      )
    ).deep.equals([{ division_id: SPRING }])
  })

  it("names the grant notice's division in the inbox and offers its Leave action", async () => {
    const db = harness().db
    const grants = (
      await inbox(db, actor(ichiro), { history: true }, realClock)
    ).items.filter(item => item.type === 'grant')
    expect(grants).length(1)
    expect(grants[0].title).contains('Spring Season')
    expect(grants[0].leave).deep.equals({
      kind: 'division',
      id: SPRING,
      name: 'Spring Season'
    })
    const published = (
      await inbox(db, actor(ruth), { history: true }, realClock)
    ).items.filter(item => item.type === 'schedulePublished')
    expect(published.map(item => item.divisionId)).deep.equals([SPRING])
  })

  it('loads the open preview and publishes it, added game included', async () => {
    const db = harness().db
    expect(
      (await occupancy(db, { teamIds: [OWLS] }, realClock)).map(booking => [
        booking.key,
        booking.divisionId
      ])
    ).deep.equals([[PENDING_GAME, SPRING]])
    expect(await latestPreview(db, actor(ruth), LEAGUE_A)).includes({
      id: PREVIEW,
      status: 'open'
    })
    expect(
      (await latestPreview(db, actor(ruth), LEAGUE_A))?.divisionIds
    ).deep.equals([SPRING])
    const row = await db
      .selectFrom('schedule_previews')
      .selectAll()
      .where('id', '=', PREVIEW)
      .executeTakeFirstOrThrow()
    // As the app reads it.
    const view = asSchedulePreview(
      JSON.parse(JSON.stringify(await previewView(db, row, realClock)))
    )
    expect(
      view.divisions.map(division => [division.id, division.name])
    ).deep.equals([[SPRING, 'Spring Season']])
    expect(view.options[0].games.map(game => game.divisionId)).deep.equals([
      SPRING,
      SPRING
    ])
    expect(
      view.edits.addedGames.map(game => [game.key, game.divisionId])
    ).deep.equals([[ADDED, SPRING]])
    const publication = await publishPreview(
      db,
      actor(ruth),
      PREVIEW,
      0,
      realClock
    )
    await afterCommitsSettled()
    expect(publication.preview.status).equals('published')
    expect(publication.scheduled + publication.awaiting).equals(3)
    expect(
      await rows(
        `select game_key, division_id from schedule_preview_games
        where preview_id = $1 order by game_key`,
        [PREVIEW]
      )
    ).deep.equals(
      [
        ADDED,
        `${SPRING}:${NORTH}:${OWLS}:1`,
        `${SPRING}:${NORTH}:${OWLS}:2`
      ].map(key => ({ game_key: key, division_id: SPRING }))
    )
  })

  it('lets an API key given season:read read a division', async () => {
    const response = await harness().request(
      'GET',
      `/divisions/${SPRING}`,
      undefined,
      apiKey
    )
    expect(response.status, await response.clone().text()).equals(200)
    expect(asGroupDetail(await response.json()).group).includes({
      id: SPRING,
      kind: 'division',
      name: 'Spring Season'
    })
  })

  it('goes back down to the old names, values and JSON text', async () => {
    await afterCommitsSettled()
<<<<<<< origin/develop:src/migrate/migrations/156seasonsToDivisions.integration.test.ts
    const down = [migration.name, ...later].reverse()
    expect(await migrateDown(live(), migrations, down.length)).deep.equals(down)
=======
    expect(await migrateDown(live(), migrations, 7)).deep.equals([
      '149scheduleIndexes',
      '148crossDivisionGames',
      '147crossSchedule',
      '146fieldRanks',
      '145practiceWindows',
      '144thinSeasons',
      migration.name
    ])
>>>>>>> paul/schedulingImprovements:src/migrate/migrations/143seasonsToDivisions.integration.test.ts
    expect(sortedSchema(await schemaSnapshot(live()))).deep.equals(
      sortedSchema(schema133)
    )
    expect(await parentsBody()).equals(body133)
    expect(await storedModes(OLD)).deep.equals(modesOf(OLD))
    expect(await storedValues(OLD)).deep.equals(valuesOf(OLD))
    for (const each of LIVE)
      expect(
        (await jsonOf(each.table, each.column, 'id', each.id)).text,
        `${each.table}.${each.column} of ${each.id}`
      ).equals(seeded.get(`${each.table}.${each.column}:${each.id}`))
    for (const each of HISTORICAL)
      expect(
        (await jsonOf(each.table, each.column, each.key, each.id)).text
      ).equals(historical.get(`${each.table}.${each.column}:${each.id}`))
    // A change once expired stays expired.
    expect(
      await rows('select status from tess_changes where id = $1', [
        TESS_NAMES_PATH
      ])
    ).deep.equals([{ status: 'expired' }])
  })
})
