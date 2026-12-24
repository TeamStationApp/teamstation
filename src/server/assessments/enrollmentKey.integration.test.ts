import { expect } from 'chai'
import { describe, it } from 'mocha'

import { type ApiKeyPermission, asApiKey } from '../../common/apiKeys'
import type { EnrollmentReview } from '../../common/assessmentEnrollment'
import {
  DEMO_SEASON,
  groupFixture,
  seasonOfLeagueA
} from '../../test/groupFixtures'
import { apiKeyRoutes } from '../routes/apiKeys'

describe('personal API keys for league registration', function () {
  this.timeout(60000)
  it('lets a league administrator review and commit with a league write key and requires both its scope and its holder’s current role', async () => {
    const f = await groupFixture(undefined, undefined, (app, { db }) => {
      app.use(
        '/api/v1',
        apiKeyRoutes(db, { sessionSecret: 'key-enrollment-fixture' })
      )
    })
    try {
      await seasonOfLeagueA(f)
      const key = async (
        person: number,
        permissions: ApiKeyPermission[]
      ): Promise<string> => {
        const res = await f.h.request(
          'POST',
          '/me/api-keys',
          { name: 'Registration', permissions },
          person
        )
        expect(res.status).eq(201)
        return asApiKey(await res.json()).secret!
      }
      const write = await key(101, ['league:write'])
      const read = await key(101, ['league:read'])
      const other = await key(102, ['league:write'])
      const collection = '/leagues/' + f.leagueA + '/assessments'
      expect(
        (
          await f.h.request(
            'POST',
            collection,
            {
              id: 'registration-key',
              name: 'Registrations',
              seasonId: DEMO_SEASON
            },
            write
          )
        ).status
      ).eq(201)
      const path = collection + '/registration-key/enrollment'
      const rows = [
        { rowKey: '1', firstName: 'Cal', lastName: 'Ripken', number: 14 }
      ]
      for (const token of [other, read])
        expect(
          (await f.h.request('POST', path + '/preview', { rows }, token)).status
        ).eq(403)
      const reviewed = await f.h.request(
        'POST',
        path + '/preview',
        { rows },
        write
      )
      expect(reviewed.status).eq(200)
      const payload = (await reviewed.json()) as { rows: EnrollmentReview[] }
      const commit = {
        key: 'api-registration',
        rows: [{ ...payload.rows[0], action: 'create' }]
      }
      expect(
        (await f.h.request('POST', path + '/commit', commit, write)).status
      ).eq(200)
      expect(
        (await f.h.request('POST', path + '/commit', commit, read)).status
      ).eq(403)
      expect(
        (await f.h.request('POST', path + '/commit', commit, other)).status
      ).eq(403)
    } finally {
      await f.h.close()
    }
  })
})
