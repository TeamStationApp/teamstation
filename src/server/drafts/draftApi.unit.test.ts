import assert from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import { type Request, type Response, Router } from 'express'
import { type Kysely, sql } from 'kysely'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import * as access from '../access'
import * as assess from '../assessments/access'
import * as matching from '../assessments/candidates'
import * as registrations from '../assessments/playerRegistrations'
import * as results from '../assessments/results'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import * as policy from '../groups/noticePolicy'
import * as rights from '../groups/rights'
import { imageUrl, PROFILE_SIZE } from '../media/imageUrls'
import { registerLeagueDraftRoutes } from '../routes/leagueDrafts'
import { PERSON_ASSOCIATIONS_MAX } from '../search/engine'
import * as rosters from '../teams/addExistingPlayer'
import * as identities from '../teams/addPlayers'
import * as coaches from '../teams/teamHeadCoach'
import * as names from '../users/nameBook'
import * as affiliations from '../users/personAffiliations'
import * as candidates from '../users/rosterCandidates'
import { draftTeamSearch } from './board'
import { draftPaths } from './openApi'
import type { PlacementReview } from './publication'

const admin: Actor = { userId: 'manager', isAdmin: false, scopes: [] }
const space = {
  endpoint: 'https://media.example.test',
  region: 'test',
  bucket: 'media',
  accessKeyId: 'key',
  secretAccessKey: 'secret'
}
const collection = '/leagues/league/drafts'
const one = collection + '/spring'
const draft = {
  id: 'spring',
  name: 'Spring',
  season_id: 'season',
  seasonName: 'Spring 2026',
  league_id: 'league',
  state: 'setup',
  version: 1,
  mappings: [],
  pick_order: 'snake'
}
const team = { teamId: 'team', name: 'Comets', allowProxy: false }
const pick = {
  id: 'selection',
  player_id: 'player',
  team_id: 'team',
  turn: 1,
  actor_id: 'manager',
  proxy: false,
  created_at: new Date('2026-01-01'),
  undone_at: null,
  undone_by: null
}
async function request(
  db: Kysely<Database>,
  method: string,
  url: string,
  body?: unknown,
  query: Record<string, unknown> = {}
): Promise<unknown> {
  return await new Promise((resolve, reject) => {
    const router = Router()
    registerLeagueDraftRoutes(router, db, space)
    const res = { json: resolve, status: () => res }
    router(
      { method, url, actor: admin, body, query } as unknown as Request,
      res as unknown as Response,
      reject
    )
  })
}
describe('league draft API decisions at the database boundary', () => {
  let storedCreation:
    { body_hash: string; response: { userId: string } } | undefined
  let canAdminister: boolean
  let state: string
  let sourceState: string
  let existing: boolean,
    eligibility: boolean,
    designated: boolean,
    picked: boolean,
    playing: boolean,
    registered: boolean,
    delivered: boolean,
    receipt: boolean,
    approved: boolean
  const writes: Array<{ statement: string; parameters: readonly unknown[] }> =
    []
  beforeEach(() => {
    canAdminister = true
    state = 'setup'
    sourceState = 'open'
    storedCreation = undefined
    existing = true
    eligibility = true
    designated = true
    picked = false
    playing = false
    registered = false
    delivered = false
    receipt = false
    approved = false
    writes.length = 0
    mock.method(rights, 'currentActor', async () => admin)
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    mock.method(rights, 'canAdminister', async () => canAdminister)
    mock.method(
      coaches,
      'activeHeadCoaches',
      async (_db: unknown, teamIds: string[]) =>
        new Map(
          designated
            ? teamIds.map(id => [id, { userId: 'manager', name: 'Manager' }])
            : []
        )
    )
    mock.method(assess, 'eligiblePoolPlayer', () => sql`true`)
    mock.method(
      assess,
      'lockedAssessment',
      async (_db: unknown, _league: string, id: string) => ({
        id,
        name: id,
        season_id: 'season',
        version: 1,
        state: sourceState
      })
    )
    mock.method(
      results,
      'readDraftSource',
      async (_db: unknown, _a: unknown, _league: string, id: string) => ({
        assessment: {
          id,
          name: id,
          state: 'open',
          rubric: [
            {
              id: 'arm',
              name: 'Arm',
              letter: 'A',
              description: '',
              type: 'integer',
              minimum: 0,
              maximum: id === 'Saturday' ? 5 : 8
            }
          ],
          assessors: []
        },
        players: [
          {
            userId: 'player',
            name: 'Ichiro',
            number: 10,
            combined: { arm: { value: 3, contributors: 1 } },
            observations: []
          }
        ]
      })
    )
    mock.method(
      names,
      'shortNamesOf',
      async () =>
        new Map([
          ['player', 'Ichiro'],
          ['parent', 'Babe Ruth']
        ])
    )
    mock.method(identities, 'createPlayerIdentity', async () => 'new-player')
    mock.method(policy, 'personOf', async (_db: unknown, id: string) => ({
      userId: id,
      userIds: [id]
    }))
    mock.method(policy, 'playerAddApprovers', async () => ({
      userIds: registered ? [] : ['parent']
    }))
    mock.method(policy, 'playerAddPolicy', async () => 'notice')
    mock.method(candidates, 'hasTie', async () => false)
    mock.method(access, 'guardiansWhoCanAct', async () => ['parent'])
    mock.method(rosters, 'addByPolicy', async () => ({
      kind: approved ? 'added' : 'pending',
      requestId: 'approval'
    }))
    mock.method(policy, 'applyPlayerAdd', async () => ({}))
  })
  afterEach(() => {
    mock.restoreAll()
  })
  async function fixture(
    run: (db: Kysely<Database>) => Promise<void>
  ): Promise<void> {
    await withQueryReplies(({ sql: statement, parameters }) => {
      if (/^\s*(insert|delete|update)/.test(statement)) {
        writes.push({ statement, parameters })
        if (statement.includes('into "creation_idempotency"'))
          storedCreation = {
            body_hash: String(parameters[2]),
            response: JSON.parse(String(parameters[3])) as { userId: string }
          }
        return []
      }
      if (
        statement.includes('pg_advisory_xact_lock') ||
        statement.includes('from "scope_roles"')
      )
        return []
      // The versions behind the board's token.
      if (statement.includes('from league_assessments a')) return []
      // In the season, and picked in none of its other drafts.
      if (statement.includes('join draft_picks k')) return []
      if (statement.includes('join season_players sp'))
        return [{ asked: 'player' }]
      if (statement.includes('from "creation_idempotency"'))
        return storedCreation == null ? [] : [storedCreation]
      if (statement.includes('from "league_drafts"'))
        return existing ? [{ ...draft, state }] : []
      if (statement.includes('from "draft_teams"')) return [team]
      if (statement.includes('from "draft_players"')) {
        if (statement.includes('count(')) return [{ n: 2, count: 2 }]
        return [{ user_id: 'player' }]
      }
      if (statement.includes('from "draft_player_sources"'))
        return ['Saturday', 'Sunday'].map(assessmentId => ({
          assessment_id: assessmentId,
          user_id: 'player'
        }))
      if (statement.includes('from "draft_picks"')) return picked ? [pick] : []
      if (statement.includes('from "seasons"'))
        return eligibility ? [{ id: 'season', name: 'Spring 2026' }] : []
      if (statement.includes('from "teams"'))
        return eligibility ? [{ id: 'team' }] : []
      if (statement.includes('from "assessment_players"'))
        return [{ user_id: 'player' }]
      if (statement.includes('select "id", "merged_into" from "users"'))
        return [{ id: 'player', merged_into: null }]
      if (statement.includes('lower(trim(users.first_name))')) return []
      if (statement.includes('from "users"'))
        return eligibility
          ? [
              {
                id: 'player',
                login_enabled: !registered,
                disabled_at: null,
                deleted_at: null
              }
            ]
          : []
      if (
        statement.includes('from "games"') ||
        statement.includes('from "group_requests"')
      )
        return []
      if (statement.includes('from "memberships"'))
        return playing ? [{ team_id: 'team' }] : []
      if (statement.includes('from "league_pool_identities"'))
        return registered ? [{ user_id: 'player' }] : []
      if (statement.includes('from "draft_confirmations"'))
        return receipt ? [{ version: 1 }] : []
      if (statement.includes('from "draft_announcements"'))
        return delivered ? [{ recipient_id: 'parent' }] : []
      throw Error('Unexpected read ' + statement)
    }, run)
  }
  const error =
    (code: string) =>
    (e: unknown): boolean => {
      expect(e).to.have.property('code', code)
      return true
    }
  it('gives each draft team to add the picture, city line and associations the search engine reads', async () => {
    const logo = 'images/team/' + '0123456789abcdef'.repeat(2)
    const found = mock.method(matching, 'draftTeamCandidates', async () => ({
      items: [
        { id: 'comets', name: 'Comets', sources: [] },
        // Gone between the eligibility read and this one.
        { id: 'merged', name: 'Merged', sources: [] }
      ],
      nextCursor: 'merged'
    }))
    const statements: string[] = []
    await withQueryReplies(
      ({ sql: statement }) => {
        statements.push(statement)
        if (statement.includes('from "teams"'))
          return [
            {
              id: 'comets',
              name: 'Comets',
              logo_path: logo,
              league_id: 'league',
              city: 'Demo City',
              region: 'Demo Region',
              country: 'US'
            }
          ]
        if (statement.includes('"follows"')) return []
        if (statement.includes('"leagues"'))
          return [{ id: 'league', name: 'Demo League' }]
        if (statement.includes('division_team_parents'))
          return [{ team_id: 'comets', name: 'Spring', league: 'Demo League' }]
        throw Error('Unexpected SQL: ' + statement)
      },
      async db => {
        const page = await draftTeamSearch(db, admin, space, {
          draftLeague: 'league',
          division: 'division'
        })
        expect(page.nextCursor).eq('merged')
        const [comets, merged] = page.items
        expect(comets).deep.include({ id: 'comets', name: 'Comets' })
        expect(comets.imageUrl).eq(imageUrl(space, logo, PROFILE_SIZE))
        expect(comets.cityLine).includes('Demo City')
        expect(comets.associations).eq('Spring · Demo League')
        expect(merged).deep.eq({
          id: 'merged',
          name: 'Merged',
          sources: [],
          imageUrl: null,
          cityLine: null,
          associations: ''
        })
      }
    )
    // One read of the page's teams, then the engine's own group facts.
    expect(statements.filter(q => q.includes('from "teams"'))).length(1)
    statements.length = 0
    // The same mock: `restoreAll` would leave the first of two in place.
    found.mock.mockImplementation(async () => ({
      items: [],
      nextCursor: null
    }))
    await withQueryReplies(
      ({ sql: statement }) => {
        statements.push(statement)
        return []
      },
      async db => {
        expect(
          await draftTeamSearch(db, admin, space, { draftLeague: 'league' })
        ).deep.eq({ items: [], nextCursor: null })
      }
    )
    expect(statements.filter(q => q.includes('from "teams"'))).deep.eq([])
  })
  it('CH1: answers the draft teams’ and pool players’ pictures and lines to the administrator or a participating head coach', async () => {
    const logo = 'images/team/' + '0123456789abcdef'.repeat(2)
    const avatar = 'images/user/' + 'fedcba9876543210'.repeat(2)
    const visible = { teamIds: new Set(['comets']) }
    const grants = { reader: 'manager' }
    mock.method(access, 'visibleScopes', async () => visible)
    mock.method(access, 'fullNameGrants', async () => grants)
    const lines = mock.method(
      affiliations,
      'personAffiliations',
      async (_db: unknown, ids: string[]) =>
        new Map(ids.map(id => [id, 'Family of ' + id]))
    )
    let coach = true
    const statements: string[] = []
    const replies = ({ sql: statement }: { sql: string }): unknown[] => {
      statements.push(statement)
      if (statement.includes('from "league_drafts"')) {
        expect(statement).not.includes('for share')
        return existing ? [{ id: 'spring', season_id: 'season' }] : []
      }
      if (statement.includes('with recursive closed'))
        return [{ id: 'manager' }, { id: 'old-manager' }]
      if (statement.startsWith('select exists')) {
        expect(statement)
          .includes('"draft_teams"')
          .and.includes('"is_head_coach"')
          .and.includes('st.active')
        return [{ coach }]
      }
      if (statement.includes('from "draft_teams"'))
        return [{ team_id: 'comets' }, { team_id: 'merged' }]
      if (statement.includes('from "draft_players" as "p" inner join "users"'))
        return [{ userId: 'player', avatarPath: avatar }]
      if (statement.includes('from "teams"'))
        return [
          {
            id: 'comets',
            name: 'Comets',
            logo_path: logo,
            league_id: 'league',
            city: 'Demo City',
            region: 'Demo Region',
            country: 'US'
          }
        ]
      if (statement.includes('"follows"')) return []
      if (statement.includes('"leagues"'))
        return [{ id: 'league', name: 'Demo League' }]
      if (statement.includes('division_team_parents'))
        return [{ team_id: 'comets', name: 'Spring', league: 'Demo League' }]
      throw Error('Unexpected SQL: ' + statement)
    }
    const choices = async (kind: unknown): Promise<unknown> => {
      let answer: unknown
      await withQueryReplies(replies, async db => {
        answer = await request(db, 'GET', one + '/choices', undefined, {
          kind
        })
      })
      return answer
    }
    const teams = {
      teams: [
        {
          teamId: 'comets',
          imageUrl: imageUrl(space, logo, PROFILE_SIZE),
          cityLine: 'Demo City, Demo Region',
          associations: 'Spring · Demo League'
        },
        // Gone from the teams table: drawn by name alone.
        { teamId: 'merged', imageUrl: null, cityLine: null, associations: '' }
      ]
    }
    expect(await choices('team')).deep.eq(teams)
    // One read of the teams, after the draft's own: no read per team.
    expect(statements.filter(q => q.includes('from "teams"'))).length(1)
    expect(statements.some(q => q.includes('scope_roles'))).eq(false)
    statements.length = 0
    expect(await choices('player')).deep.eq({
      players: [
        {
          userId: 'player',
          avatarUrl: imageUrl(space, avatar),
          associations: 'Family of player'
        }
      ]
    })
    const [, ids, options] = lines.mock.calls[0].arguments
    expect(ids).deep.eq(['player'])
    expect(options).deep.eq({
      reader: { userId: admin.userId, isAdmin: false },
      scopes: visible,
      grants,
      budget: PERSON_ASSOCIATIONS_MAX
    })
    expect(statements).length(2)
    // A head coach of one of its eligible teams reads them too, through one
    // `exists` over the draft's teams, never a read per team.
    canAdminister = false
    statements.length = 0
    expect(await choices('team')).deep.eq(teams)
    expect(
      statements.filter(q => q.includes('scope_roles')).map(q => q.slice(0, 13))
    ).deep.eq(['select exists'])
    coach = false
    for (const kind of ['team', 'player'])
      await assert.rejects(choices(kind), error('notFound'))
    canAdminister = true
    existing = false
    await assert.rejects(choices('team'), error('notFound'))
    for (const kind of [undefined, 'coach', ['team']])
      await assert.rejects(choices(kind), error('badRequest'))
    expect(lines.mock.callCount()).eq(1)
  })
  it('projects manager-visible summaries in one filtered draft query regardless of history size', async () => {
    canAdminister = false
    const past = Array.from({ length: 20 }, (_, i) => ({
      ...draft,
      id: 'draft-' + i
    }))
    await withQueryReplies(
      [
        ['pg_advisory_xact_lock_shared', []],
        ['with recursive closed', [{ id: 'manager' }, { id: 'old-manager' }]],
        [
          'from "league_drafts"',
          past,
          q => {
            expect(q.sql)
              .to.include('from "draft_teams"')
              .and.include('"is_head_coach"')
              .and.include('st.active')
            expect(q.parameters).deep.include(['manager', 'old-manager'])
            expect(q.sql).not.include('select *')
          }
        ]
      ],
      async db => {
        const result = (await request(db, 'GET', collection)) as {
          drafts: Array<{ id: string }>
        }
        expect(result.drafts.map(d => d.id)).deep.eq(past.map(d => d.id))
      }
    )
  })
  it('reads Home’s state-filtered list outside any transaction and lock, and refuses a state it does not take', async () => {
    canAdminister = false
    const live = [
      { ...draft, id: 'live', state: 'live' },
      { ...draft, id: 'paused', state: 'paused' }
    ]
    await withQueryReplies(
      [
        ['with recursive closed', [{ id: 'manager' }]],
        [
          'from "league_drafts"',
          live,
          q => {
            expect(q.sql).includes('"league_drafts"."state" in ($')
            expect(q.parameters).include.members(['live', 'paused'])
            expect(q.sql).include('from "draft_teams"')
          }
        ]
      ],
      async db => {
        const opened = mock.method(db, 'transaction')
        const result = (await request(db, 'GET', collection, undefined, {
          state: ['live', 'paused']
        })) as { drafts: Array<{ id: string }> }
        expect(result.drafts.map(d => d.id)).deep.eq(['live', 'paused'])
        // No `begin`, and (by the script) no pg_advisory_xact_lock_shared.
        expect(opened.mock.callCount()).eq(0)
      }
    )
    // Unfiltered, the Drafts screen's read keeps its transaction and lock.
    await withQueryReplies(
      [
        ['pg_advisory_xact_lock_shared', []],
        ['with recursive closed', [{ id: 'manager' }]],
        [
          'from "league_drafts"',
          live,
          q => expect(q.sql).not.includes('"league_drafts"."state" in')
        ]
      ],
      async db => {
        const opened = mock.method(db, 'transaction')
        await request(db, 'GET', collection)
        expect(opened.mock.callCount()).eq(1)
      }
    )
    for (const state of ['bogus', ['live', 'bogus'], ''])
      await withQueryReplies([], async db => {
        await assert.rejects(
          request(db, 'GET', collection, undefined, { state }),
          (e: unknown) => {
            expect(e).to.have.property('code', 'badRequest')
            if (state !== '')
              expect(String((e as Error).message)).includes('bogus')
            return true
          }
        )
      })
    const list = draftPaths({})['/leagues/{leagueId}/drafts'] as {
      get: { parameters: Array<{ name: string; in: string }> }
    }
    expect(
      list.get.parameters.filter(p => p.in === 'query' && p.name === 'state')
    ).deep.eq([
      {
        name: 'state',
        in: 'query',
        required: false,
        schema: {
          type: 'array',
          items: {
            type: 'string',
            enum: ['setup', 'live', 'paused', 'finished', 'published']
          }
        },
        style: 'form',
        explode: true,
        description:
          'Only drafts in these states; repeat it for several. Left out, every state.'
      }
    ])
  })
  it('creates and retries an independent division draft, validates teams, roster identities and source versions, and maps imported metrics', async () => {
    await fixture(async db => {
      const create = async (
        params: Record<string, unknown>
      ): Promise<unknown> => await request(db, 'POST', collection, params)
      const edit = async (
        action: string,
        params: Record<string, unknown> = {}
      ): Promise<unknown> =>
        await request(db, 'PATCH', one, { version: 1, action, ...params })
      const data = { id: 'spring', name: 'Spring', seasonId: 'season' }
      await assert.rejects(create({ ...data, name: '' }), error('badRequest'))
      existing = false
      expect(await create(data)).deep.eq({ id: 'spring' })
      existing = true
      expect(await create(data)).deep.eq({ id: 'spring' })
      await assert.rejects(
        create({ ...data, name: 'Other' }),
        error('conflict')
      )
      eligibility = false
      await assert.rejects(create(data), error('notFound'))
      eligibility = true
      expect(await request(db, 'GET', collection)).to.have.property(
        'canAdmin',
        true
      )
      expect(
        await edit('teams', { teamIds: ['team'], proxyTeamIds: ['team'] })
      ).deep.eq({ version: 2, state: 'setup' })
      await assert.rejects(
        edit('teams', { teamIds: ['team', 'team'] }),
        error('badRequest')
      )
      await assert.rejects(
        edit('teams', { teamIds: [], proxyTeamIds: ['outside'] }),
        error('badRequest')
      )
      const days = ['Saturday', 'Sunday']
      const preview = (await request(db, 'POST', one + '/import-preview', {
        assessmentIds: days
      })) as { players: Array<{ sources: unknown[] }> }
      expect(preview.players[0].sources).length(2)
      const inputs = {
        assessmentIds: days,
        sourceVersions: { Saturday: 1, Sunday: 1 }
      }
      await assert.rejects(
        edit('import', { ...inputs, playerIds: [] }),
        error('badRequest')
      )
      await assert.rejects(
        edit('import', { ...inputs, playerIds: ['other'] }),
        error('conflict')
      )
      await edit('import', { ...inputs, playerIds: ['player'] })
      expect(
        writes.some(
          w =>
            w.statement.includes('insert into draft_player_sources') &&
            w.parameters.flat().includes('Sunday')
        )
      ).eq(true)
      const mapping = {
        assessmentId: 'Saturday',
        ratingId: 'arm',
        targetAssessmentId: 'Sunday',
        targetRatingId: 'arm'
      }
      await edit('mappings', { mappings: [mapping] })
      const savedMappings = writes.findLast(w =>
        w.statement.includes('update "league_drafts" set "mappings"')
      )
      const stored = JSON.parse(String(savedMappings?.parameters[0]))[0]
      expect(stored).includes(mapping)
      expect(stored.sourceDefinition).a('string')
      expect(stored.targetDefinition).a('string')
      for (const mappings of [
        'invalid',
        [null],
        [{ ...mapping, targetAssessmentId: 'Saturday' }],
        [{ ...mapping, ratingId: 'absent' }],
        [mapping, mapping]
      ])
        await assert.rejects(
          edit('mappings', { mappings }),
          error('badRequest')
        )
      await edit('addPlayer', { userId: 'player' })
      await edit('addPlayer', {
        name: { firstName: 'Ted', lastName: 'Williams' }
      })
      await assert.rejects(edit('addPlayer', { name: {} }), error('badRequest'))
      await assert.rejects(
        edit('addPlayer', { userId: 'player', name: {} }),
        error('badRequest')
      )
      await edit('removePlayer', { userId: 'player' })
      await assert.rejects(edit('removePlayer', {}), error('badRequest'))
      await assert.rejects(edit('other'), error('badRequest'))
      eligibility = false
      await assert.rejects(
        edit('addPlayer', { userId: 'outside' }),
        error('notFound')
      )
      state = 'live'
      await assert.rejects(edit('teams', { teamIds: [] }), error('conflict'))
    })
  })
  it('refuses to preview an import from an assessment still in setup', async () => {
    await fixture(async db => {
      sourceState = 'setup'
      await assert.rejects(
        request(db, 'POST', one + '/import-preview', {
          assessmentIds: ['Saturday']
        }),
        (e: unknown) => {
          expect(e).to.have.property('code', 'conflict')
          expect(e)
            .to.have.property('message')
            .eq('Choose an open or closed assessment')
          return true
        }
      )
    })
  })
  it('returns the reserved identity through a keyed create retry and never reapplies a changed form', async () => {
    await fixture(async db => {
      const body = {
        action: 'addPlayer',
        version: 1,
        operationId: 'opened-form',
        name: { firstName: 'Ted', lastName: 'Williams' }
      }
      const create = async (
        change: Record<string, unknown> = {}
      ): Promise<unknown> =>
        await request(db, 'PATCH', one, { ...body, ...change })
      expect(await create()).to.have.property('userId', 'new-player')
      const count = writes.length
      expect(await create({ version: 2 })).to.have.property(
        'userId',
        'new-player'
      )
      expect(writes.length).eq(count)
      await assert.rejects(
        create({ name: { firstName: 'Rod', lastName: 'Carew' } }),
        error('conflict')
      )
      await assert.rejects(create({ operationId: '/' }), error('badRequest'))
      await assert.rejects(
        create({ operationId: 'new', name: {} }),
        error('badRequest')
      )
    })
  })
  it('asks the administrator to choose and binds their choice and dated version to the receipt', async () => {
    const matches = [
      { userId: 'player', name: 'Ichiro', registrationVersion: 2 }
    ]
    mock.method(matching, 'registrationMatches', async () => matches)
    const save = mock.method(
      registrations,
      'savePlayerRegistration',
      async () => ({ version: 3, birthDate: null })
    )
    await fixture(async db => {
      const name = { firstName: 'Ichiro', lastName: 'Suzuki', birthDate: null }
      const body = {
        action: 'addPlayer',
        operationId: 'review',
        version: 1,
        name
      }
      const edit = async (choice: Record<string, unknown>): Promise<unknown> =>
        await request(db, 'PATCH', one, { ...body, ...choice })
      await assert.rejects(edit({}), e => {
        expect(e).to.have.property('details').deep.eq({ matches })
        return true
      })
      await assert.rejects(
        edit({ matchUserId: 'unavailable' }),
        error('conflict')
      )
      await assert.rejects(
        edit({ matchUserId: 'player', registrationVersion: 0 }),
        error('conflict')
      )
      await assert.rejects(edit({ matchUserId: 'player' }), error('badRequest'))
      await assert.rejects(
        edit({ createDistinct: true, matchUserId: 'player' }),
        error('badRequest')
      )
      await assert.rejects(
        edit({ registrationVersion: 2 }),
        error('badRequest')
      )
      const use = { matchUserId: 'player', registrationVersion: 2 }
      expect(await edit(use)).to.have.property('userId', 'player')
      expect(save.mock.callCount()).eq(1)
      state = 'live'
      expect(await edit(use)).to.have.property('userId', 'player')
      await assert.rejects(edit({ createDistinct: true }), error('conflict'))
      expect(save.mock.callCount()).eq(1)
      state = 'setup'
      storedCreation = undefined
      expect(await edit({ createDistinct: true })).to.have.property(
        'userId',
        'new-player'
      )
    })
  })
  it('validates current designation and state on confirmations, including undo, replay and pause', async () => {
    await fixture(async db => {
      const act = async (
        action: string,
        other: Record<string, unknown> = {}
      ): Promise<unknown> =>
        await request(db, 'POST', one + '/state', {
          action,
          version: 1,
          ...other
        })
      const choose = async (
        other: Record<string, unknown> = {}
      ): Promise<unknown> =>
        await request(db, 'POST', one + '/picks', {
          pickId: 'selection',
          playerId: 'player',
          teamId: 'team',
          version: 1,
          ...other
        })
      expect(await act('start')).deep.eq({ version: 2, state: 'live' })
      eligibility = false
      await assert.rejects(act('start'), error('conflict'))
      eligibility = true
      designated = false
      await assert.rejects(act('start'), error('conflict'))
      await assert.rejects(choose(), error('forbidden'))
      designated = true
      await assert.rejects(choose({ pickId: '' }), error('badRequest'))
      await assert.rejects(choose({ pickId: 'selection' }), error('conflict'))
      state = 'live'
      await assert.rejects(act('start'), error('conflict'))
      await choose()
      expect(writes.at(-2)?.parameters).includes('manager')
      await choose({ proxy: true })
      expect(await act('pause')).deep.eq({ version: 2, state: 'paused' })
      state = 'paused'
      await assert.rejects(act('pause'), error('conflict'))
      await act('resume')
      await act('finish')
      state = 'live'
      await assert.rejects(act('resume'), error('conflict'))
      picked = true
      expect(await choose()).deep.eq({ state: 'live', version: 1 })
      await assert.rejects(choose({ proxy: true }), error('conflict'))
      const b = (await request(db, 'GET', one)) as {
        picks: unknown[]
        nextTeamId: string
      }
      expect(b.picks).length(1)
      expect(b.nextTeamId).eq('team')
      state = 'finished'
      await act('undo', { pickId: 'selection' })
      await assert.rejects(act('finish'), error('conflict'))
      await assert.rejects(act('undo', { pickId: 'stale' }), error('conflict'))
      state = 'published'
      await assert.rejects(act('undo'), error('conflict'))
      await assert.rejects(act('rename'), error('badRequest'))
      existing = false
      await assert.rejects(request(db, 'GET', one), error('notFound'))
    })
  })
  it('binds publication and delivery to a reviewed projection and preserves confirmation receipts', async () => {
    await fixture(async db => {
      const post = async (
        suffix: string,
        body: unknown = {}
      ): Promise<unknown> => await request(db, 'POST', one + suffix, body)
      state = 'finished'
      picked = true
      const review = async (mode: string): Promise<PlacementReview> =>
        (await post('/' + mode + '/preview')) as PlacementReview
      await assert.rejects(post('/publication/commit'), error('badRequest'))
      const inspected = await review('publication')
      expect(inspected.rows[0].status).eq('approval')
      await assert.rejects(
        post('/publication/commit', { ...inspected, token: 'old' }),
        error('conflict')
      )
      approved = true
      await assert.rejects(
        post('/publication/commit', inspected),
        error('conflict')
      )
      approved = false
      expect(await post('/publication/commit', inspected)).deep.eq({
        version: 2
      })
      expect(
        writes.some(
          w =>
            w.parameters.includes('approval') &&
            w.parameters.includes('pending')
        )
      ).eq(true)
      registered = true
      const newPlayer = await review('publication')
      expect(newPlayer.rows[0].newIdentity).eq(true)
      await post('/publication/commit', newPlayer)
      registered = false
      state = 'published'
      playing = true
      const family = await review('announcements')
      expect(family.rows[0].recipients.map(r => r.id)).deep.eq([
        'parent',
        'player'
      ])
      await post('/announcements/send', family)
      expect(
        writes.filter(w =>
          w.statement.includes('insert into "notification_events"')
        )
      ).length(2)
      delivered = true
      expect((await review('announcements')).rows[0].recipients[0].sent).eq(
        true
      )
      receipt = true
      expect(await post('/announcements/send', family)).deep.eq({ version: 1 })
      await assert.rejects(review('publication'), error('conflict'))
      playing = false
      expect((await review('announcements')).rows).length(0)
    })
  })
  it('documents both explicit review/confirmation workflows', () => {
    const contract = draftPaths({})
    expect(Object.keys(contract)).length(10)
    expect(contract).to.have.property(
      '/leagues/{leagueId}/drafts/{draftId}/announcements/send'
    )
  })
})
