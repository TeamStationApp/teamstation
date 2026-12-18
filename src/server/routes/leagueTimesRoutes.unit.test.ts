import assert from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import type { Request, Response, Router } from 'express'
import type { CompiledQuery } from 'kysely'
import { afterEach, describe, it } from 'mocha'

import { openAllDay } from '../../common/fieldAvailability'
import {
  asLeagueTimes,
  type LeagueTimes
} from '../../common/leagueTimesSummary'
import { withQueryReplies } from '../../test/queryReplies'
import * as access from '../access'
import type { Actor } from '../auth/sessions'
import * as pictures from '../media/imageUrls'
import type { MediaContext } from '../media/mediaContext'
import { venueRoutes } from './venues'

const NOW = new Date('2027-01-15T12:00:00Z')
const DAY = 24 * 60 * 60 * 1000
const clock = { now: () => NOW }
const viewer: Actor = { userId: 'usr_viewer', isAdmin: false, scopes: [] }
// No bucket: no league has a picture unless a test gives it one.
const media = {
  space: { bucket: '', accessKeyId: '', secretAccessKey: '' }
} as unknown as MediaContext
const path = '/venues/ven_1/fields/fld_1/league-times'
const SATURDAY = [{ weekday: 6, start: '09:00', end: '14:00' }]
const venueWindows = [{ from: '2027-03-01', hours: SATURDAY }]

/** The field's row with its venue's, as the read joins them. */
const fieldRow = (overrides: Record<string, unknown> = {}): unknown => ({
  name: 'Example Park',
  timezone: 'America/New_York',
  default_windows: venueWindows,
  default_hours: [],
  default_blackouts: [],
  default_timed_blackouts: [],
  field_name: 'Main field',
  starts_on: null,
  ends_on: null,
  hours: null,
  windows: null,
  blackouts: [],
  timed_blackouts: [],
  by_venue: true,
  ...overrides
})

/** A claim on the venue, `days` before now. */
const claim = (
  league: string,
  days: number,
  status: 'pending' | 'approved'
): unknown => ({
  id: `vcl_${league}`,
  venue_id: 'ven_1',
  league_id: league,
  kind: 'claim',
  status,
  requested_at: new Date(NOW.getTime() - days * DAY),
  approves_at: new Date(NOW.getTime() + (7 - days) * DAY)
})

const row = (league: string, windows: unknown = null): unknown => ({
  league_id: league,
  windows,
  // A date column reads as the local midnight it names.
  blackouts: [new Date(2027, 3, 17)],
  timed_blackouts: [{ date: '2027-04-18', start: '09:00', end: '12:00' }]
})

const leagueRows = (...ids: string[]): unknown[] =>
  ids.map(id => ({ id, name: NAMES[id], logo_path: `logos/${id}` }))
const NAMES: Record<string, string> = {
  lea_first: 'Demo League North',
  lea_second: 'Demo League South',
  lea_alpha: 'Demo League Alpha',
  lea_zulu: 'Demo League Zulu',
  lea_mine: 'Demo League West',
  lea_owned: 'Demo League East',
  lea_asked: 'Demo League Central'
}

async function request(
  router: Router,
  query: Record<string, unknown> = {},
  actor: Actor | null = viewer
): Promise<LeagueTimes> {
  return await new Promise((resolve, reject) => {
    router(
      {
        url: path,
        method: 'GET',
        query,
        headers: {},
        actor
      } as unknown as Request,
      { locals: {}, json: resolve } as unknown as Response,
      reject
    )
  })
}

function scopes(...leagueIds: string[]): void {
  mock.method(access, 'adminScopes', async () => ({
    leagueIds: new Set(leagueIds),
    divisionIds: new Set(),
    teamIds: new Set(),
    isAdmin: false
  }))
}

describe('league times HTTP route', () => {
  afterEach(() => {
    mock.restoreAll()
  })

  it('lists owners first in their claims’ order, then the rest by name, and the viewer’s leagues with no times', async () => {
    mock.method(
      pictures,
      'imageUrl',
      (_space: unknown, prefix: string | null) =>
        `https://images.example.test/${prefix}`
    )
    scopes('lea_alpha', 'lea_mine', 'lea_owned')
    const reads: string[] = []
    await withQueryReplies(
      [
        [
          'from "venue_fields" inner join "venues"',
          [fieldRow()],
          query => {
            reads.push(query.sql)
            expect(query.parameters).deep.equals(['fld_1', 'ven_1'])
          }
        ],
        [
          'from "venue_claims"',
          // As `liveClaims` orders them, the oldest claim first. One pending
          // past its seven days counts; one pending inside them does not.
          [
            claim('lea_first', 20, 'approved'),
            claim('lea_second', 9, 'pending'),
            claim('lea_owned', 8, 'approved'),
            claim('lea_zulu', 2, 'pending')
          ],
          query => {
            reads.push(query.sql)
          }
        ],
        [
          'from "league_field_windows"',
          [
            row('lea_zulu'),
            row('lea_alpha', []),
            row('lea_second', venueWindows),
            row('lea_first')
          ],
          (query: CompiledQuery) => {
            expect(query.parameters).deep.equals(['fld_1'])
          }
        ],
        [
          'from "leagues"',
          leagueRows(
            'lea_zulu',
            'lea_alpha',
            'lea_second',
            'lea_first',
            'lea_mine',
            'lea_owned'
          )
        ]
      ],
      async db => {
        const answer = await request(venueRoutes(db, media, { clock }))
        // One read of the field by its id and venue, live, with its venue's
        // name and whether that name alone names it.
        expect(reads[0]).includes('"venue_fields"."deleted_at" is null')
        expect(reads[0]).includes('main_sibling')
        expect(reads[1]).includes('order by "requested_at", "id"')
        expect(
          answer.leagues.map(league => [
            league.name,
            league.owner,
            league.canEdit
          ])
        ).deep.equals([
          ['Demo League North', true, false],
          ['Demo League South', true, false],
          ['Demo League Alpha', false, true],
          ['Demo League Zulu', false, false]
        ])
        expect(answer.leagues[0]).deep.equals({
          leagueId: 'lea_first',
          name: 'Demo League North',
          imageUrl: 'https://images.example.test/logos/lea_first',
          owner: true,
          canEdit: false,
          windows: null,
          blackouts: ['2027-04-17'],
          timedBlackouts: [{ date: '2027-04-18', start: '09:00', end: '12:00' }]
        })
        expect(answer.leagues[1].windows).deep.equals(venueWindows)
        expect(answer.leagues[2].windows).deep.equals([])
        // The viewer's leagues with no times, by name, an owner marked.
        expect(answer.viewerLeagues).deep.equals([
          { leagueId: 'lea_owned', name: 'Demo League East', owner: true },
          { leagueId: 'lea_mine', name: 'Demo League West', owner: false }
        ])
        expect(answer).include({
          fieldName: 'Main field',
          venueName: 'Example Park',
          byVenue: true
        })
        // On the venue's hours, the field's windows are the venue's.
        expect(answer.fieldWindows).deep.equals(venueWindows)
        expect('asked' in answer).equals(false)
        // What the app's cleaner reads.
        expect(asLeagueTimes(answer)).deep.equals({
          ...answer,
          asked: undefined
        })
      }
    )
  })

  it('reads the field’s own windows, all day with none, and a field the venue’s name does not name', async () => {
    scopes()
    const own = [{ from: '2027-04-01', until: '2027-05-31', hours: SATURDAY }]
    await withQueryReplies(
      [
        [
          'from "venue_fields"',
          [fieldRow({ windows: own, field_name: 'Field 1', by_venue: false })]
        ],
        ['from "venue_claims"', []],
        ['from "league_field_windows"', []],
        ['from "venue_fields"', [fieldRow({ default_windows: [] })]],
        ['from "venue_claims"', []],
        ['from "league_field_windows"', []]
      ],
      async db => {
        const router = venueRoutes(db, media, { clock })
        const owned = await request(router)
        expect(owned.fieldWindows).deep.equals(own)
        expect(owned).include({ fieldName: 'Field 1', byVenue: false })
        // No league and no viewer league: no league read.
        expect(owned.leagues).deep.equals([])
        expect(owned.viewerLeagues).deep.equals([])
        // Nobody gave it windows: open all day, every day.
        expect((await request(router)).fieldWindows).deep.equals(openAllDay())
      }
    )
  })

  it('marks only the leagues a site administrator runs as theirs', async () => {
    scopes('lea_mine')
    await withQueryReplies(
      [
        ['from "venue_fields"', [fieldRow()]],
        ['from "venue_claims"', []],
        ['from "league_field_windows"', [row('lea_first')]],
        ['from "leagues"', leagueRows('lea_first', 'lea_mine')]
      ],
      async db => {
        const answer = await request(
          venueRoutes(db, media, { clock }),
          {},
          { userId: 'usr_site', isAdmin: true, scopes: [] }
        )
        expect(answer.leagues.map(league => league.canEdit)).deep.equals([
          false
        ])
        expect(answer.viewerLeagues.map(league => league.leagueId)).deep.equals(
          ['lea_mine']
        )
        const [call] = (
          access.adminScopes as unknown as {
            mock: { calls: Array<{ arguments: unknown[] }> }
          }
        ).mock.calls
        expect(call.arguments.slice(1)).deep.equals(['usr_site', true])
      }
    )
  })

  it('answers the league a screen asks about, listed or not, and null for no such league', async () => {
    scopes()
    await withQueryReplies(
      [
        ['from "venue_fields"', [fieldRow()]],
        ['from "venue_claims"', [claim('lea_asked', 30, 'approved')]],
        ['from "league_field_windows"', []],
        [
          'from "leagues"',
          leagueRows('lea_asked'),
          query => {
            expect(query.parameters).deep.equals(['lea_asked'])
          }
        ],
        ['from "venue_fields"', [fieldRow()]],
        ['from "venue_claims"', []],
        ['from "league_field_windows"', []],
        ['from "leagues"', []]
      ],
      async db => {
        const router = venueRoutes(db, media, { clock })
        expect(
          (await request(router, { leagueId: 'lea_asked' })).asked
        ).deep.equals({
          leagueId: 'lea_asked',
          name: 'Demo League Central',
          imageUrl: null,
          owner: true
        })
        expect((await request(router, { leagueId: 'lea_gone' })).asked).equals(
          null
        )
      }
    )
  })

  it('refuses a deleted field or one on another venue, a malformed league, and anyone signed out', async () => {
    scopes()
    await withQueryReplies([['from "venue_fields"', []]], async db => {
      const router = venueRoutes(db, media, { clock })
      await assert.rejects(request(router), { code: 'notFound' })
      for (const leagueId of [['lea_a', 'lea_b'], ''])
        await assert.rejects(request(router, { leagueId }), {
          code: 'badRequest'
        })
      await assert.rejects(request(router, {}, null), {
        code: 'unauthorized'
      })
    })
  })
})
