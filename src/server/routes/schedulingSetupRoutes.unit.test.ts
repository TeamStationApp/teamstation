import assert from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import type { Request, Response, Router } from 'express'
import { afterEach, describe, it } from 'mocha'

import { forbidden } from '../../common/errors'
import { withQueryReplies } from '../../test/queryReplies'
import * as rights from '../groups/rights'
import * as practice from '../scheduler/practiceSettings'
import * as warnings from '../venues/fieldWarnings'
import * as windows from '../venues/leagueFieldWindows'
import { schedulingSetupRoutes } from './schedulingSetup'

const admin = { userId: 'owner', isAdmin: false, scopes: [] }
const url = '/leagues/league/fields/field/league-hours'
const empty = {
  fieldId: 'field',
  windows: null,
  blackouts: [],
  timedBlackouts: []
}

async function request(
  router: Router,
  method: string,
  body?: unknown,
  signedIn = true,
  path = url
): Promise<unknown> {
  return await new Promise((resolve, reject) => {
    router(
      {
        url: path,
        method,
        body,
        headers: {},
        actor: signedIn ? admin : undefined
      } as unknown as Request,
      { locals: {}, json: resolve } as unknown as Response,
      reject
    )
  })
}

describe('league field hours HTTP routes', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  it('returns defaults and saved hours for live fields to the league administrator', async () => {
    const known = { ...empty, blackouts: ['2027-03-09'] }
    const read = mock.method(
      windows,
      'leagueFieldWindowsOf',
      async () => new Map<string, typeof known>()
    )
    const access = mock.method(
      rights,
      'requireGroupAdmin',
      async () => undefined
    )
    await withQueryReplies(
      [
        ['from "venue_fields"', [{ id: 'field' }]],
        ['from "venue_fields"', [{ id: 'field' }]],
        ['from "venue_fields"', []]
      ],
      async db => {
        const router = schedulingSetupRoutes(db)
        expect(await request(router, 'GET')).deep.equals(empty)
        read.mock.mockImplementation(async () => new Map([['field', known]]))
        expect(await request(router, 'GET')).deep.equals(known)
        expect(read.mock.calls[0].arguments.slice(1)).deep.equals([
          'league',
          ['field']
        ])
        expect(access.mock.calls[0].arguments.slice(1)).deep.equals([
          admin,
          { kind: 'league', id: 'league' }
        ])
        await assert.rejects(request(router, 'GET'), { code: 'notFound' })
        access.mock.mockImplementation(async () => {
          throw forbidden()
        })
        await assert.rejects(request(router, 'GET'), { code: 'forbidden' })
        await assert.rejects(request(router, 'GET', undefined, false), {
          code: 'unauthorized'
        })
      }
    )
  })
  it('passes the caller’s update through the service and refreshes field warnings', async () => {
    const clock = { now: () => new Date('2027-01-01T00:00:00Z') }
    const edit = { windows: [], blackouts: ['2027-03-09'], timedBlackouts: [] }
    const refreshed = mock.method(
      warnings,
      'refreshFieldWarnings',
      async () => undefined
    )
    const respond: typeof windows.saveLeagueFieldWindows = async (
      db,
      _actor,
      _league,
      _field,
      _body,
      _clock,
      changed
    ) => {
      await changed?.(db, ['field'])
      return { fieldId: 'field', ...edit }
    }
    const save = mock.method(windows, 'saveLeagueFieldWindows', respond)
    await withQueryReplies([], async db => {
      const router = schedulingSetupRoutes(db, { clock })
      expect(await request(router, 'PUT', edit)).deep.equals({
        fieldId: 'field',
        ...edit
      })
      expect(save.mock.calls[0].arguments.slice(1, 6)).deep.equals([
        admin,
        'league',
        'field',
        edit,
        clock
      ])
      expect(refreshed.mock.calls[0].arguments.slice(1)).deep.equals([
        ['field'],
        clock
      ])
      await assert.rejects(request(router, 'PUT', edit, false), {
        code: 'unauthorized'
      })
    })
  })
})

describe('season practice settings HTTP routes', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  it('authenticates reads and sends the submitted settings and actor to the write service', async () => {
    const path = '/seasons/season/practice-settings'
    const settings = {
      fieldIds: [],
      practiceMinutes: 90,
      sameSlot: true,
      blocks: [],
      blackouts: [],
      timedBlackouts: []
    }
    const check = mock.method(
      rights,
      'requireGroupAdmin',
      async () => undefined
    )
    mock.method(practice, 'practiceSettingsOf', async () => settings)
    const save = mock.method(
      practice,
      'savePracticeSettings',
      async () => settings
    )
    await withQueryReplies(
      [['from "seasons"', [{ id: 'season', league_id: 'league' }]]],
      async db => {
        const router = schedulingSetupRoutes(db)
        expect(await request(router, 'GET', undefined, true, path)).deep.equals(
          { ...settings, selectedFields: [] }
        )
        expect(check.mock.calls[0].arguments.slice(1)).deep.equals([
          admin,
          { kind: 'league', id: 'league' }
        ])
        expect(await request(router, 'PUT', settings, true, path)).deep.equals(
          settings
        )
        expect(save.mock.calls[0].arguments.slice(1, 4)).deep.equals([
          admin,
          'season',
          settings
        ])
        await assert.rejects(request(router, 'GET', undefined, false, path))
        await assert.rejects(request(router, 'PUT', settings, false, path))
      }
    )
  })
})
