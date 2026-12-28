import type { AddressInfo } from 'node:net'
import { mock } from 'node:test'

import { expect } from 'chai'
import express from 'express'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { userIdOfGumbo } from '../../common/userId'
import { withQueryReplies } from '../../test/queryReplies'
import * as administration from '../admin/nodeAdministration'
import * as people from '../admin/people'
import { errorHandler } from '../middleware/withErrors'
import { accountRoutes } from './account'

const id = userIdOfGumbo(1)
const merged = userIdOfGumbo(2)
const LINK = {
  id: 'glk_1',
  email: 'ichiro.suzuki@example.test',
  created_at: new Date('2026-05-02T15:00:00Z')
}

describe('Google accounts in the account settings', () => {
  let password: string | null
  let verified: boolean
  let links: Array<typeof LINK>
  let removed: number

  beforeEach(() => {
    password = null
    verified = true
    links = [LINK]
    removed = 0
    mock.method(people, 'onePerson', async () => ({
      userId: id,
      userIds: [id, merged]
    }))
    mock.method(
      administration,
      'requireSignedInNodeAdmin',
      async () => undefined
    )
  })
  afterEach(() => {
    mock.restoreAll()
  })

  const call = async (method: string, path: string): Promise<Response> => {
    let response: Response | undefined
    await withQueryReplies(
      query => {
        const { sql, parameters } = query
        if (sql.startsWith('delete from "google_links"')) {
          removed += 1
          links = []
          return []
        }
        if (sql.includes('from "google_links"')) {
          expect(parameters).includes(merged)
          return links.filter(
            link => !sql.includes('where "id"') || parameters.includes(link.id)
          )
        }
        if (sql.includes('"verified_at" is not null') && sql.includes('limit'))
          return verified ? [{ id: 'uem_1' }] : []
        if (sql.includes('from "user_emails"') || sql.includes('gumbo_ids'))
          return []
        return [
          {
            id,
            display_name: 'Ichiro Suzuki',
            is_admin: false,
            avatar_path: null,
            password_hash: password
          }
        ]
      },
      async db => {
        const app = express()
        app.use((req, _res, next) => {
          req.actor = { userId: id, isAdmin: false, scopes: [] }
          next()
        })
        app.use(
          accountRoutes(db, {
            sendCode: async () => undefined,
            publicUrl: 'https://site.example.test',
            ffmpegPath: '',
            space: {
              endpoint: '',
              region: '',
              bucket: '',
              accessKeyId: '',
              secretAccessKey: '',
              pathStyle: false
            }
          })
        )
        app.use(errorHandler)
        const server = app.listen(0, '127.0.0.1')
        await new Promise(resolve => server.once('listening', resolve))
        const { port } = server.address() as AddressInfo
        response = await fetch(`http://127.0.0.1:${port}${path}`, { method })
        server.close()
      }
    )
    return response!
  }

  it("lists every row's links to the person, and none to an administrator", async () => {
    const mine = await (await call('GET', '/me/account')).json()
    expect(mine.googleLinks).deep.equals([
      { id: LINK.id, email: LINK.email, linkedAt: '2026-05-02T15:00:00.000Z' }
    ])
    const theirs = await (await call('GET', `/users/${id}/account`)).json()
    expect(theirs.googleLinks).deep.equals([])
  })

  it('unlinks one while a password or a verified address remains', async () => {
    const unlinked = await call('DELETE', '/me/account/google/glk_1')
    expect(unlinked.status).equals(200)
    expect((await unlinked.json()).googleLinks).deep.equals([])
    links = [LINK]
    password = 'a password'
    verified = false
    expect((await call('DELETE', '/me/account/google/glk_1')).status).equals(
      200
    )
    expect(removed).equals(2)
  })

  it("refuses the only way in, and says nothing of somebody else's link", async () => {
    verified = false
    for (password of [null, ''])
      expect((await call('DELETE', '/me/account/google/glk_1')).status).equals(
        409
      )
    expect((await call('DELETE', '/me/account/google/glk_2')).status).equals(
      404
    )
    expect(removed).equals(0)
  })
})
