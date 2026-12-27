import assert from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import type { Request, Response } from 'express'
import { afterEach, describe, it } from 'mocha'

import { conflict, forbidden } from '../../common/errors'
import { withQueryReplies } from '../../test/queryReplies'
import * as previews from '../autoScheduler/previews'
import * as rights from '../groups/rights'
import { schedulePreviewRoutes } from './schedulePreviews'

const actor = { userId: 'admin', scopes: [], isAdmin: true }

describe('device preview HTTP boundary', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  it('returns preparation separately from completion and maps only malformed results to bad requests', async () => {
    const prepared = { id: 'preview', input: { divisions: [] } }
    const prepare = mock.method(
      previews,
      'preparePreview',
      async () => prepared
    )
    let failure: Error | undefined
    let admin = true
    mock.method(rights, 'requireGroupAdmin', async () => {
      if (!admin) throw forbidden()
    })
    // Every answered preview carries options and divisions, which the route
    // fills for installed apps; these have none to fill.
    const completed = {
      id: 'preview',
      status: 'open',
      options: [],
      divisions: []
    }
    const complete = mock.method(previews, 'completePreview', async () => {
      if (failure != null) throw failure
      return completed
    })
    await withQueryReplies(
      query => {
        if (query.sql.includes('from "schedule_previews"'))
          return [{ league_id: 'league' }]
        throw new Error(query.sql)
      },
      async db => {
        const router = schedulePreviewRoutes(db)
        let status = 200
        const request = async (
          url: string,
          method: string,
          body: unknown,
          signedIn = true
        ): Promise<unknown> =>
          await new Promise((resolve, reject) => {
            const response = {
              locals: {},
              json: resolve,
              status: (value: number) => {
                status = value
                return response
              }
            }
            router(
              {
                url,
                method,
                body,
                headers: {},
                actor: signedIn ? actor : undefined
              } as unknown as Request,
              response as unknown as Response,
              reject
            )
          })
        expect(
          await request(
            '/leagues/league/schedule-previews/preparations',
            'POST',
            {
              mode: 'full',
              existing: 'workAround',
              supportsRunInput: true
            }
          )
        ).deep.equals(prepared)
        expect(status).equals(201)
        expect(prepare.mock.calls[0].arguments[2]).equals('league')
        // An app from before device builds is told to update, and nothing is prepared.
        await assert.rejects(
          request('/leagues/league/schedule-previews', 'POST', {
            mode: 'full',
            existing: 'workAround'
          }),
          { status: 410, message: 'Update the app to build schedules.' }
        )
        expect(prepare.mock.callCount()).equals(1)
        const blocked = { options: [], blocking: 'No selected fields' }
        expect(
          await request('/schedule-previews/preview/result', 'PUT', blocked)
        ).deep.equals(completed)
        expect(complete.mock.calls[0].arguments[2]).equals('preview')
        await assert.rejects(
          request('/schedule-previews/preview/result', 'PUT', {}),
          { status: 400 }
        )
        // A fault inside completion is the server's, not a bad request.
        failure = new TypeError('Internal fault')
        await assert.rejects(
          request('/schedule-previews/preview/result', 'PUT', blocked),
          (error: unknown) => error instanceof TypeError && !('status' in error)
        )
        failure = conflict('Changed source')
        await assert.rejects(
          request('/schedule-previews/preview/result', 'PUT', blocked),
          { status: 409 }
        )
        await assert.rejects(
          request('/schedule-previews/preview/result', 'PUT', blocked, false),
          { status: 401 }
        )
        // Somebody who does not administer the league is refused before the
        // body is read.
        admin = false
        await assert.rejects(
          request('/schedule-previews/preview/result', 'PUT', blocked),
          { status: 403 }
        )
        expect(complete.mock.callCount()).equals(3)
        // A canceled build's preparation is discarded.
        admin = true
        const discard = mock.method(
          previews,
          'discardPreparation',
          async () => undefined
        )
        expect(
          await request('/schedule-previews/preview/preparation', 'DELETE', {})
        ).deep.equals({ discarded: true })
        expect(discard.mock.calls[0].arguments[2]).equals('preview')
      }
    )
  })
})
