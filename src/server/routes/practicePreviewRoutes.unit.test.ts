import assert from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import type { Request, Response, Router } from 'express'
import { afterEach, describe, it } from 'mocha'

import { forbidden } from '../../common/errors'
import { withQueryReplies } from '../../test/queryReplies'
import * as practices from '../autoScheduler/practices'
import * as rights from '../groups/rights'
import { practicePreviewRoutes } from './practicePreviews'

const actor = { userId: 'admin', isAdmin: false, scopes: [] }
async function request(
  router: Router,
  method: string,
  url: string,
  body?: unknown,
  signedIn = true
): Promise<{ status: number; body?: unknown }> {
  return await new Promise((resolve, reject) => {
    let status = 200
    const response = {
      status(s: number) {
        status = s
        return response
      },
      set() {
        return response
      },
      json(value: unknown) {
        resolve({ status, body: value })
      },
      sendStatus(s: number) {
        resolve({ status: s })
      }
    }
    router(
      {
        method,
        url,
        body,
        headers: {},
        actor: signedIn ? actor : null
      } as unknown as Request,
      response as unknown as Response,
      e => {
        reject(e ?? new Error('Route did not answer'))
      }
    )
  })
}
describe('practice preview HTTP routes', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  it('prepares selected divisions, completes, reads, publishes and discards by preview id', async () => {
    const clock = { now: () => new Date('2026-12-01T00:00:00Z') }
    const answers = { id: 'p', status: 'open' }
    const prepare = mock.method(
      practices,
      'preparePracticePreview',
      async () => ({ id: 'p', input: {} })
    )
    const complete = mock.method(
      practices,
      'completePracticePreview',
      async () => answers
    )
    const get = mock.method(
      practices,
      'practicePreviewFor',
      async () => answers
    )
    const publish = mock.method(
      practices,
      'publishPracticePreview',
      async () => ({ ...answers, status: 'published' })
    )
    const discard = mock.method(
      practices,
      'discardPracticePreview',
      async () => undefined
    )
    const abandon = mock.method(
      practices,
      'discardPracticePreparation',
      async () => undefined
    )
    const check = mock.method(
      rights,
      'requireGroupAdmin',
      async () => undefined
    )
    const result = { practices: [], shortfalls: [] }
    await withQueryReplies(
      [['from "practice_previews"', [{ league_id: 'league' }]]],
      async db => {
        const router = practicePreviewRoutes(db, { clock, testSettings: true })
        const url = '/practice-previews/p'
        expect(
          await request(
            router,
            'POST',
            '/leagues/league/practice-previews/preparations',
            { divisionIds: ['a', 'b', 'a'], supportsRunInput: true }
          )
        ).deep.equals({ status: 201, body: { id: 'p', input: {} } })
        expect(prepare.mock.calls[0].arguments.slice(1)).deep.equals([
          actor,
          'league',
          ['a', 'b'],
          clock,
          // A test server's builds take the league's own time limit.
          { testSettings: true }
        ])
        expect(
          await request(router, 'PUT', url + '/result', result)
        ).deep.equals({ status: 200, body: answers })
        expect(check.mock.calls[0].arguments.slice(1)).deep.equals([
          actor,
          { kind: 'league', id: 'league' }
        ])
        expect(complete.mock.calls[0].arguments.slice(1)).deep.equals([
          actor,
          'p',
          result,
          clock
        ])
        expect(await request(router, 'GET', url)).deep.equals({
          status: 200,
          body: answers
        })
        expect(get.mock.calls[0].arguments.slice(1)).deep.equals([actor, 'p'])
        expect(
          (await request(router, 'POST', url + '/publications')).body
        ).deep.equals({ ...answers, status: 'published' })
        expect(publish.mock.calls[0].arguments.slice(1)).deep.equals([
          actor,
          'p',
          clock
        ])
        expect(
          await request(router, 'DELETE', url + '/preparation')
        ).deep.equals({ status: 204 })
        expect(abandon.mock.calls[0].arguments.slice(1)).deep.equals([
          actor,
          'p'
        ])
        expect(await request(router, 'DELETE', url)).deep.equals({
          status: 204
        })
        expect(discard.mock.calls[0].arguments.slice(1)).deep.equals([
          actor,
          'p'
        ])
      }
    )
  })
  it('refuses a practice preparation from an app without supportsRunInput, before it prepares anything', async () => {
    const prepare = mock.method(
      practices,
      'preparePracticePreview',
      async () => ({ id: 'p', input: {} })
    )
    await withQueryReplies([], async db => {
      const router = practicePreviewRoutes(db)
      for (const body of [
        null,
        { divisionIds: ['a'] },
        { divisionIds: ['a'], supportsRunInput: false },
        { divisionIds: ['a'], supportsRunInput: 'true' }
      ])
        await assert.rejects(
          request(
            router,
            'POST',
            '/leagues/league/practice-previews/preparations',
            body
          ),
          {
            status: 410,
            message:
              'Update the app or open TeamStation on the web to build schedules.'
          }
        )
    })
    expect(prepare.mock.callCount()).equals(0)
  })
  it('requires sign-in, rejects bad division lists and checks the league before reading a result', async () => {
    mock.method(rights, 'requireGroupAdmin', async () => {
      throw forbidden()
    })
    await withQueryReplies(
      [
        ['from "practice_previews"', []],
        ['from "practice_previews"', [{ league_id: 'another' }]]
      ],
      async db => {
        const route = practicePreviewRoutes(db)
        const start = '/leagues/league/practice-previews/preparations'
        for (const bad of [
          {},
          { divisionIds: [] },
          { divisionIds: [''] },
          { divisionIds: [3] },
          { divisionIds: Array(21).fill('a') }
        ]) {
          await assert.rejects(
            request(route, 'POST', start, { ...bad, supportsRunInput: true }),
            { code: 'badRequest' }
          )
        }
        for (const [verb, path] of [
          ['POST', start],
          ['GET', '/practice-previews/p'],
          ['PUT', '/practice-previews/p/result'],
          ['DELETE', '/practice-previews/p/preparation'],
          ['POST', '/practice-previews/p/publications'],
          ['DELETE', '/practice-previews/p']
        ])
          await assert.rejects(request(route, verb, path, {}, false), {
            code: 'unauthorized'
          })
        await assert.rejects(
          request(route, 'PUT', '/practice-previews/p/result', {}),
          { code: 'notFound' }
        )
        await assert.rejects(
          request(route, 'PUT', '/practice-previews/p/result', {}),
          { code: 'forbidden' }
        )
      }
    )
  })
})
