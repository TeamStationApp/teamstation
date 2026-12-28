import { expect } from 'chai'
import type { Response } from 'express'
import { describe, it } from 'mocha'

import { userIdOfGumbo } from '../../common/userId'
import { withQueryReplies } from '../../test/queryReplies'
import { pictureFor, sessionOptionsFor, setSessionCookie } from './auth'

const id = userIdOfGumbo(1)
const space = {
  endpoint: 'https://space.example.test',
  region: 'test',
  bucket: 'pictures',
  accessKeyId: 'key',
  secretAccessKey: 'secret',
  pathStyle: true
}

describe('the pieces of a session answer', () => {
  it('gives a named device half a year and a browser the usual month', () => {
    expect(sessionOptionsFor(undefined)).deep.equals({})
    expect(sessionOptionsFor(' ', 'iPhone')).deep.equals({
      deviceName: 'iPhone'
    })
    expect(sessionOptionsFor(' Field iPad ', 'iPad')).deep.equals({
      days: 180,
      deviceName: 'Field iPad'
    })
  })

  it('sets the one cookie, secure where the site is', () => {
    const cookies: string[] = []
    const res = {
      append: (_name: string, value: string) => cookies.push(value)
    } as unknown as Response
    const later = new Date(Date.now() + 60_500)
    setSessionCookie(res, 'a b', later, true)
    setSessionCookie(res, 'a b', later, false)
    const plain = 'ts_session=a%20b; HttpOnly; Path=/; SameSite=Lax; Max-Age=60'
    expect(cookies).deep.equals([`${plain}; Secure`, plain])
  })

  it('signs the picture of somebody who has one, where there is a Space', async () => {
    await withQueryReplies(
      [
        ['select "avatar_path"', [{ avatar_path: 'players/1' }]],
        ['select "avatar_path"', []]
      ],
      async db => {
        expect(await pictureFor(db, undefined, id)).equals(null)
        expect(await pictureFor(db, space, id)).match(
          /^https:\/\/space\.example\.test\/.*players\/1/
        )
        expect(await pictureFor(db, space, id)).equals(null)
      }
    )
  })
})
