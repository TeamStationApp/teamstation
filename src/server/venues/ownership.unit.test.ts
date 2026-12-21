import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import type { VenueRights } from '../../common/venues'
import { withQueryReplies } from '../../test/queryReplies'
import { type StoredRow, venueClaimsStore } from '../../test/venueClaimsStore'
import * as access from '../access'
import type { Actor } from '../auth/sessions'
import * as groupRights from '../groups/rights'
import * as warnings from './fieldWarnings'
import {
  bookingHold,
  type ClaimRow,
  decideClaim,
  endClaim,
  fileClaim,
  settleClaims,
  venueRights,
  venueRoles
} from './ownership'
import * as venueNotices from './venueNotices'
import { settle } from './venues'

const NOW = new Date('2027-03-01T12:00:00Z')
const clock = { now: () => NOW }
const LATER = new Date('2027-03-08T12:00:00Z')

const claim = (
  league: string,
  status: 'pending' | 'approved',
  kind: 'claim' | 'coOwner' = 'claim'
): ClaimRow => ({
  id: `vcl_${league}`,
  venue_id: 'ven_demo',
  league_id: `lea_${league}`,
  kind,
  status,
  requested_by: 'usr_ruth',
  requested_at: NOW,
  approves_at: LATER,
  decided_by: null,
  decided_at: null
})

/** What an admin of `leagues` may do with a venue these claims are on. */
async function rights(
  claims: ClaimRow[],
  {
    leagues = [],
    isAdmin = false,
    venueId = 'ven_demo',
    heard
  }: {
    leagues?: string[]
    isAdmin?: boolean
    venueId?: string | null
    /** Hears the leagues that may use its fields without owning it. */
    heard?: (leagueIds: string[]) => void
  }
): Promise<VenueRights> {
  const actor: Actor = {
    userId: 'usr_ruth',
    sessionId: 'ses_demo',
    // Read afresh from the account, never from the session.
    isAdmin: !isAdmin,
    scopes: []
  }
  let answer: VenueRights | undefined
  await withQueryReplies(
    query => {
      if (query.sql.includes('from "users"'))
        return [
          {
            id: actor.userId,
            is_admin: isAdmin,
            disabled_at: null,
            merged_into: null,
            login_enabled: true
          }
        ]
      if (query.sql.includes('from "scope_roles"'))
        return leagues.map(league => ({
          user_id: actor.userId,
          scope_type: 'league',
          scope_id: `lea_${league}`,
          role: 'admin'
        }))
      if (query.sql.includes('from "venue_claims"')) return claims
      return []
    },
    async db => {
      answer = await venueRights(db, actor, venueId, clock, heard)
    }
  )
  return answer!
}

describe('who owns a venue', () => {
  const owned = [
    claim('home', 'approved'),
    claim('shared', 'approved', 'coOwner')
  ]

  it('is its leagues’ admins, a co-owner’s too, and a site administrator', async () => {
    for (const league of ['home', 'shared'])
      expect((await rights(owned, { leagues: [league] })).owns, league).equals(
        true
      )
    expect((await rights(owned, { isAdmin: true })).owns).equals(true)
    expect((await rights([], { isAdmin: true })).owns).equals(true)
  })

  it('is not another league’s admin, nor one still waiting to co-own it', async () => {
    expect((await rights(owned, { leagues: ['away'] })).owns).equals(false)
    const asking = await rights(
      [claim('home', 'approved'), claim('away', 'pending', 'coOwner')],
      { leagues: ['away'] }
    )
    expect([asking.canEdit, asking.owns]).deep.equals([false, false])
  })

  it('is not a first claimant still waiting, who may edit it', async () => {
    const waiting = await rights([claim('home', 'pending')], {
      leagues: ['home']
    })
    expect([waiting.canEdit, waiting.owns]).deep.equals([true, false])
  })

  it('is a first claimant once its seven days have passed', async () => {
    const matured = await rights(
      [{ ...claim('home', 'pending'), approves_at: NOW }],
      { leagues: ['home'] }
    )
    expect(matured.owns).equals(true)
  })

  it('is nobody for a place with no venue yet', async () => {
    const none = await rights([], { isAdmin: true, venueId: null })
    expect([none.canEdit, none.owns]).deep.equals([false, false])
  })

  it('names the leagues the person runs as users of a place, and an owner never as a user of its venue', async () => {
    const users = async (
      claims: ClaimRow[],
      who: Parameters<typeof rights>[1]
    ): Promise<string[]> => {
      let heard: string[] = []
      await rights(claims, {
        ...who,
        heard: leagueIds => {
          heard = leagueIds
        }
      })
      return heard.sort()
    }
    expect(
      await users([], { leagues: ['home', 'away'], venueId: null })
    ).deep.equals(['lea_away', 'lea_home'])
    // Never every league, for a site administrator who runs none.
    expect(await users([], { isAdmin: true, venueId: null })).deep.equals([])
    expect(await users(owned, { leagues: ['home', 'away'] })).deep.equals([
      'lea_away'
    ])
  })
})

describe('a league’s claim ending', () => {
  /** The venue's live fields, in its order. */
  const FIELDS = ['fld_diamond', 'fld_annex', 'fld_pond']
  const ending = claim('home', 'approved')

  interface Ended {
    answer?: ClaimRow
    /** The advisory lock keys, in the order taken. */
    locks: string[]
    statements: string[]
    /** The league's added fields, when its setup row is written. */
    listed?: unknown
    /** The parameters of each division settings read. */
    divisionReads: unknown[][]
  }

  /**
   * An admin of the home league leaves its claim on the venue. `kept` are
   * the league's live claims on it once this one has ended; `games` and
   * `practices` the venue's fields its divisions choose for each.
   */
  async function leave({
    kept = [],
    games = [],
    practices = [],
    setup
  }: {
    kept?: ClaimRow[]
    games?: string[]
    practices?: string[]
    setup?: { added_field_ids: string[]; field_ids: string[] }
  }): Promise<Ended> {
    const actor: Actor = {
      userId: 'usr_ruth',
      sessionId: 'ses_demo',
      isAdmin: false,
      scopes: []
    }
    const ended: Ended = { locks: [], statements: [], divisionReads: [] }
    await withQueryReplies(
      query => {
        const { sql } = query
        ended.statements.push(sql)
        if (sql.includes('pg_advisory_xact_lock')) {
          ended.locks.push(...(query.parameters[0] as string[]))
          return []
        }
        if (sql.includes('from "venues"')) return [{ id: 'ven_demo' }]
        if (sql.includes('from "users"'))
          return [
            {
              id: actor.userId,
              is_admin: false,
              disabled_at: null,
              merged_into: null,
              login_enabled: true
            }
          ]
        if (sql.includes('from "scope_roles"'))
          return [
            {
              user_id: actor.userId,
              scope_type: 'league',
              scope_id: 'lea_home',
              role: 'admin'
            }
          ]
        // Settling matures nothing; ending answers the claim as left.
        if (sql.startsWith('update "venue_claims"'))
          return sql.includes('"decided_by"')
            ? [{ ...ending, status: 'left', decided_by: actor.userId }]
            : []
        if (sql.includes('from "venue_claims"')) {
          if (!sql.includes('"league_id"')) return [ending]
          expect(query.parameters.slice(0, 2)).deep.equals([
            'ven_demo',
            'lea_home'
          ])
          return kept
        }
        if (sql.includes('from "venue_fields"')) {
          expect(query.parameters).deep.equals(['ven_demo'])
          return FIELDS.map(id => ({ id }))
        }
        for (const [table, chosen] of [
          ['division_schedule_settings', games],
          ['division_practice_settings', practices]
        ] as const)
          if (sql.includes(`from "${table}"`)) {
            // Only the league's divisions, and only those choosing one of
            // the venue's fields.
            expect(sql).includes(
              'division_id in (select id from divisions where league_id = $1)'
            )
            expect(sql).includes('field_ids && $2::text[]')
            ended.divisionReads.push(query.parameters as unknown[])
            return chosen.map(id => ({ field_id: id }))
          }
        if (sql.startsWith('select "added_field_ids", "field_ids"')) {
          expect(sql).includes('where "league_id" = $1')
          return setup == null ? [] : [setup]
        }
        if (sql.startsWith('insert into "league_schedule_setups"')) {
          expect(sql).includes('on conflict ("league_id") do update')
          ended.listed = query.parameters[1]
          return []
        }
        return []
      },
      async db => {
        ended.answer = await endClaim(db, actor, 'ven_demo', ending.id, clock)
      }
    )
    return ended
  }
  const setupWrites = (ended: Ended): string[] =>
    ended.statements.filter(sql => sql.includes('"league_schedule_setups"'))

  it('lists the venue’s fields the league’s divisions choose, for games or practices, keeping its list', async () => {
    const ended = await leave({
      games: ['fld_diamond'],
      practices: ['fld_pond'],
      setup: { added_field_ids: ['fld_elsewhere'], field_ids: ['fld_run'] }
    })
    expect(ended.listed).deep.equals([
      'fld_elsewhere',
      'fld_diamond',
      'fld_pond'
    ])
    // The setup lock after the venue's; the answer is the claim, as before.
    expect(ended.locks).deep.equals([
      'venue:ven_demo',
      'schedule-setup:lea_home'
    ])
    expect(ended.answer).deep.include({ id: ending.id, status: 'left' })
    expect(ended.divisionReads).deep.equals([
      ['lea_home', FIELDS, FIELDS],
      ['lea_home', FIELDS, FIELDS]
    ])
    // A league with no setup row yet gets one listing them.
    const fresh = await leave({
      games: ['fld_annex'],
      practices: ['fld_annex']
    })
    expect(fresh.listed).deep.equals(['fld_annex'])
  })

  it('lists nothing while another claim of the league on the venue counts', async () => {
    const coOwner = { ...claim('home', 'approved', 'coOwner'), id: 'vcl_more' }
    const matured = {
      ...claim('home', 'pending'),
      id: 'vcl_more',
      approves_at: NOW
    }
    for (const other of [coOwner, matured]) {
      const ended = await leave({ kept: [other], games: ['fld_diamond'] })
      expect(ended.locks).deep.equals(['venue:ven_demo'])
      // No division of the league is read. The write's warning refresh reads
      // the venue's fields, which are not listed.
      expect(ended.divisionReads).deep.equals([])
      expect(ended.listed).equals(undefined)
      expect(ended.answer).deep.include({ status: 'left' })
    }
    // One still waiting its seven days does not count: the fields join.
    const waiting = { ...claim('home', 'pending'), id: 'vcl_more' }
    expect(
      (await leave({ kept: [waiting], games: ['fld_diamond'] })).listed
    ).deep.equals(['fld_diamond'])
  })

  it('writes nothing when no division of the league chooses one of the venue’s fields', async () => {
    const ended = await leave({
      setup: { added_field_ids: ['fld_elsewhere'], field_ids: [] }
    })
    expect(ended.divisionReads).length(2)
    expect(setupWrites(ended)).deep.equals([])
    expect(ended.answer).deep.include({ status: 'left' })
  })

  it('does not list again a field either of the league’s lists holds', async () => {
    const some = await leave({
      games: ['fld_diamond', 'fld_annex'],
      practices: ['fld_pond', 'fld_diamond'],
      setup: { added_field_ids: ['fld_diamond'], field_ids: ['fld_annex'] }
    })
    expect(some.listed).deep.equals(['fld_diamond', 'fld_pond'])
    const all = await leave({
      games: ['fld_diamond', 'fld_annex'],
      practices: ['fld_pond'],
      setup: {
        added_field_ids: ['fld_pond', 'fld_diamond'],
        field_ids: ['fld_annex']
      }
    })
    expect(all.listed).equals(undefined)
    expect(setupWrites(all)).length(1)
  })
})

describe('a claim write and the times of the leagues on the venue’s fields', () => {
  const site: Actor = { userId: 'usr_site', isAdmin: true, scopes: [] }
  /** `league`'s claim, filed `days` before now. */
  const filed = (
    league: string,
    status: 'pending' | 'approved',
    days: number,
    kind: 'claim' | 'coOwner' = 'claim'
  ): ClaimRow => {
    const requested = new Date(+NOW - days * 86400000)
    return {
      ...claim(league, status, kind),
      league_id: league,
      id: `vcl_${league}`,
      venue_id: 'venue',
      requested_at: requested,
      approves_at: new Date(+requested + 7 * 86400000)
    }
  }
  /** A row that only narrows the field's Saturday to 10:00 AM to noon. */
  const narrowing = (): StoredRow => ({
    windows: [
      {
        from: '0001-01-01',
        hours: [{ weekday: 6, start: '10:00', end: '12:00' }]
      }
    ],
    blackouts: ['2027-05-01'],
    timed_blackouts: []
  })
  /** Frozen: the narrowed times inside the field's dates, its blackout added. */
  const frozen = (
    hours = [{ weekday: 6, start: '10:00', end: '12:00' }]
  ): StoredRow => ({
    windows: [{ from: '2027-03-01', until: '2027-06-30', hours }],
    blackouts: ['2027-04-03', '2027-05-01'],
    timed_blackouts: []
  })
  let refreshed: ReturnType<typeof mock.method>
  beforeEach(() => {
    mock.method(
      groupRights,
      'currentActor',
      async (_db: unknown, actor: Actor) => actor
    )
    mock.method(
      access,
      'adminScopes',
      async (_db: unknown, userId: string) => ({
        isAdmin: userId === site.userId,
        leagueIds: new Set([userId.replace('usr_', 'lea_')])
      })
    )
    mock.method(venueNotices, 'noticeClaimDecided', async () => undefined)
    refreshed = mock.method(
      warnings,
      'refreshFieldWarnings',
      async () => undefined
    )
  })
  afterEach(() => {
    mock.restoreAll()
  })
  /** Runs `write` on the venue, and what it did. */
  async function onVenue(
    claims: ClaimRow[],
    rows: Record<string, StoredRow>,
    write: (db: Parameters<typeof settle>[0]) => Promise<unknown>
  ): Promise<ReturnType<typeof venueClaimsStore>> {
    const store = venueClaimsStore(NOW, claims, rows)
    await withQueryReplies(store.reply, async db => {
      await write(db)
    })
    return store
  }
  const refreshedFields = (): unknown[] =>
    refreshed.mock.calls.map(call => call.arguments[1])

  it('freezes an owner’s narrowing row when its claim ends, and refreshes the venue’s fields', async () => {
    const store = await onVenue(
      [
        filed('lea_own', 'approved', 30),
        filed('lea_co', 'approved', 20, 'coOwner')
      ],
      { lea_own: narrowing(), lea_co: narrowing() },
      async db =>
        await endClaim(db, site, 'venue', 'vcl_lea_own', { now: () => NOW })
    )
    expect(store.rows.get('lea_own')).deep.equals(frozen())
    // A co-owner still keeps the field's times: its row narrows as before.
    expect(store.rows.get('lea_co')).deep.equals(narrowing())
    expect(refreshedFields()).deep.equals([['field']])
  })

  it('freezes a first claimant’s row when its claim is rejected, filling a row with no windows from the field’s', async () => {
    const store = await onVenue(
      [filed('lea_first', 'pending', 2)],
      {
        lea_first: {
          windows: null,
          blackouts: ['2027-05-01'],
          timed_blackouts: []
        }
      },
      async db =>
        await decideClaim(db, site, 'venue', 'vcl_lea_first', 'reject', {
          now: () => NOW
        })
    )
    expect(store.rows.get('lea_first')).deep.equals(
      frozen([{ weekday: 6, start: '08:00', end: '19:00' }])
    )
    expect(refreshedFields()).deep.equals([['field']])
  })

  it('leaves a league with no row without one, and the copy of a league that comes to keep the times as it is', async () => {
    const copy = {
      windows: [
        {
          from: '2027-03-01',
          until: '2027-06-30',
          hours: [{ weekday: 6, start: '06:00', end: '21:00' }]
        }
      ],
      blackouts: [],
      timed_blackouts: []
    }
    // Approving a co-owner request keeps its widened copy.
    const approved = await onVenue(
      [
        filed('lea_own', 'approved', 30),
        filed('lea_x', 'pending', 2, 'coOwner')
      ],
      { lea_x: copy },
      async db =>
        await decideClaim(db, site, 'venue', 'vcl_lea_x', 'approve', {
          now: () => NOW
        })
    )
    expect(approved.rows.get('lea_x')).deep.equals(copy)
    expect(approved.rows.has('lea_own')).equals(false)
    expect(approved.log.some(line => line.startsWith('froze'))).equals(false)
    // Filing a venue's first claim keeps it too, and refreshes the fields.
    const first = await onVenue([], { lea_x: copy }, async db => {
      await fileClaim(
        db,
        { userId: 'usr_x', isAdmin: false, scopes: [] },
        'venue',
        'lea_x',
        {
          now: () => NOW
        }
      )
    })
    expect(first.rows.get('lea_x')).deep.equals(copy)
    expect(refreshedFields()).deep.equals([['field'], ['field']])
    // A co-owner request refreshes nothing: no owner changes yet.
    await onVenue([filed('lea_own', 'approved', 30)], {}, async db => {
      await fileClaim(
        db,
        { userId: 'usr_x', isAdmin: false, scopes: [] },
        'venue',
        'lea_x',
        {
          now: () => NOW
        }
      )
    })
    expect(refreshed.mock.callCount()).equals(2)
  })

  it('reads a first claimant’s row as narrowing until a matured co-owner request is written down, which freezes it under the venue’s key', async () => {
    const claims = [
      filed('lea_first', 'pending', 2),
      filed('lea_co', 'pending', 8, 'coOwner')
    ]
    await onVenue(claims, {}, async db => {
      const roles = (await venueRoles(db, ['venue'], { now: () => NOW })).get(
        'venue'
      )!
      // The matured request counts as an owner; the claimant still keeps.
      expect(roles.owners).deep.equals(['lea_co'])
      expect([...roles.keepers]).deep.equals(['lea_first'])
    })
    const store = await onVenue(
      claims,
      { lea_first: narrowing() },
      async db => {
        await settle(db, 'venue', { now: () => NOW })
      }
    )
    expect(store.log).deep.equals([
      'lock venue:venue',
      'settle',
      'claims read',
      'froze lea_first'
    ])
    expect(store.rows.get('lea_first')).deep.equals(frozen())
    expect(refreshedFields()).deep.equals([['field']])
  })

  it('writes a matured claim down when its freeze holds more blackouts than a league’s row can, keeping the soonest that fit', async () => {
    const claims = [
      filed('lea_first', 'pending', 2),
      filed('lea_co', 'pending', 8, 'coOwner')
    ]
    // The row's own 366 days to come, and the field's one besides.
    const days = Array.from({ length: 366 }, (_, i) =>
      new Date(Date.UTC(2027, 4, 1 + i)).toISOString().slice(0, 10)
    )
    const store = await onVenue(
      claims,
      { lea_first: { ...narrowing(), blackouts: days } },
      async db => {
        await settle(db, 'venue', { now: () => NOW })
        // Written down once: the next read settles nothing.
        expect(await settleClaims(db, 'venue', { now: () => NOW })).deep.equals(
          []
        )
      }
    )
    expect(store.log).include('froze lea_first')
    // The field's blackout and the row's 365 soonest; its farthest goes.
    expect(store.rows.get('lea_first')).deep.equals({
      ...frozen(),
      blackouts: ['2027-04-03', ...days.slice(0, 365)]
    })
  })

  it('takes no lock and refreshes nothing for a venue with no matured claim', async () => {
    const store = await onVenue(
      [filed('lea_own', 'pending', 2)],
      { lea_own: narrowing() },
      async db => {
        await settle(db, 'venue', { now: () => NOW })
        expect(await settleClaims(db, 'venue', { now: () => NOW })).deep.equals(
          []
        )
      }
    )
    expect(store.log).deep.equals(['settle'])
    expect(refreshed.mock.callCount()).equals(0)
  })

  it('says how a league’s run reads another booking on the field', () => {
    expect(bookingHold(['lea_own'], 'lea_own', 'lea_x')).equals('none')
    expect(bookingHold(['lea_own', 'lea_co'], 'lea_own', 'lea_co')).equals(
      'hard'
    )
    expect(bookingHold(['lea_own'], 'lea_x', 'lea_own')).equals('soft')
    expect(bookingHold([], 'lea_x', 'lea_y')).equals('soft')
    for (const [league, other] of [
      ['lea_x', 'lea_x'],
      [null, 'lea_x'],
      ['lea_x', undefined]
    ])
      expect(bookingHold(['lea_own'], league, other)).equals('hard')
  })
})
