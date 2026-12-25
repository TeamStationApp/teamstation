import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import { makeId } from '../../common/ids'
import { type TessWorld, tessWorld } from '../../test/tessFakes'
import { hashToken, makeToken } from '../auth/tokens'
import { currentActor } from '../groups/rights'
import { TESS_HEADER } from '../middleware/withAuth'
import { activeHuman } from '../oauth/provider'
import { apiKeyRoutes } from '../routes/apiKeys'
import { deviceEventControlRoutes } from '../routes/deviceEventControl'
import { locationRoutes } from '../routes/location'
import { meRoutes } from '../routes/me'
import { onboardingRoutes } from '../routes/onboarding'
import { pictureRoutes } from '../routes/pictures'
import { apiCall } from './loopback'

const SECRET =
  '00000000000000000000000000000000000000000000000000000000000000a1'

/**
 * The routes for the person alone refuse Tess on the server itself, not only
 * on her deny list: a request her tools send carries the person's own
 * session, and the server takes it as a machine's. A client that sends the
 * header itself is taken the same way, so the header never lets anyone
 * further than they could go without it.
 */
describe('Routes for the person alone, asked by Tess', function () {
  this.timeout(60000)
  let w: TessWorld

  before(async () => {
    w = await tessWorld({
      mountExtra: (app, { db, media }) => {
        app.use('/api/v1', meRoutes(db, 'https://builds.example.test', media))
        app.use(
          '/api/v1',
          deviceEventControlRoutes(db, {
            secret: SECRET,
            issuer: 'https://app.example.test'
          })
        )
        app.use('/api/v1', onboardingRoutes(db, media))
        app.use('/api/v1', apiKeyRoutes(db, { sessionSecret: 'k'.repeat(32) }))
        app.use('/api/v1', pictureRoutes(db, media.space))
        app.use(
          '/api/v1',
          locationRoutes(undefined, {
            db,
            googlePlaces: {
              autocomplete: async () => [
                { id: 'google:demo', primary: 'Demo City', secondary: 'Demo' }
              ],
              locality: async () => {
                throw new Error('Not in this test')
              },
              eventPlaces: async () => [],
              coordinates: async () => {
                throw new Error('Not in this test')
              },
              venueDetails: async () => {
                throw new Error('Not in this test')
              }
            }
          })
        )
      }
    })
  })
  after(async () => {
    await w?.close()
  })

  /** A request of the person's, sent by them or by Tess. */
  const sent = async (
    tess: boolean,
    method: string,
    path: string,
    body?: unknown
  ): Promise<Response> =>
    await fetch(`${w.h.origin}/api/v1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${w.h.tokens.get(101) ?? ''}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(tess ? { [TESS_HEADER]: '1' } : {})
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
  const statusOf = async (
    ...request: Parameters<typeof sent>
  ): Promise<number> => (await sent(...request)).status
  /** The status a request answers as the person, and as Tess. */
  const statuses = async (
    method: string,
    path: string,
    body?: unknown
  ): Promise<{ person: number; tess: number }> => ({
    person: await statusOf(false, method, path, body),
    tess: await statusOf(true, method, path, body)
  })

  it('keeps the device key and the test builds link, which ask activeHuman, from Tess', async () => {
    expect(await statuses('GET', '/device-event-control/key')).deep.equals({
      person: 200,
      tess: 401
    })
    expect(await statuses('GET', '/me/builds')).deep.equals({
      person: 200,
      tess: 401
    })
    const actor = {
      userId: w.userId(101),
      isAdmin: false,
      scopes: [],
      sessionId: 'ses_1'
    }
    expect(await activeHuman(w.h.db, { ...actor, viaTess: true })).equals(
      undefined
    )
  })

  it('gives Tess the account and its first-run setup, and a machine token neither', async () => {
    const token = makeToken()
    await w.h.db
      .insertInto('api_tokens')
      .values({
        id: makeId('apiToken'),
        user_id: w.userId(101),
        label: 'Distributor',
        token_hash: hashToken(token)
      })
      .execute()
    for (const [method, path, body, answers, machine] of [
      ['GET', '/me/account', undefined, 200, 403],
      ['GET', '/me/onboarding', undefined, 200, 401],
      // Nothing is chosen, so the picture stays as it is.
      ['PUT', '/me/account/catalog-picture', {}, 400, 401],
      ['PUT', '/me/account/name', {}, 400, 403],
      ['PUT', '/me/account/photo', {}, 400, 403],
      ['POST', '/me/account/emails/request', {}, 400, 403],
      ['PUT', '/me/onboarding/photo', {}, 400, 401]
    ] as const) {
      expect(await statuses(method, path, body), path).deep.equals({
        person: answers,
        tess: answers
      })
      expect(
        (await w.h.request(method, path, body, token)).status,
        `${path} by a machine`
      ).equals(machine)
    }
  })

  it('tells Tess nothing of how the password is kept nor the slug, whatever she asks of the account', async () => {
    const answered = async (
      tess: boolean,
      method: string,
      path: string,
      body?: unknown
    ): Promise<Record<string, unknown>> => {
      const response = await sent(tess, method, path, body)
      expect(response.status, path).equals(200)
      return (await response.json()) as Record<string, unknown>
    }
    const { emails, user } = (await answered(false, 'GET', '/me/account')) as {
      emails: Array<{ id: string }>
      user: { displayName: string }
    }
    for (const [method, path, body] of [
      ['GET', '/me/account', undefined],
      ['PUT', '/me/account/name', { displayName: user.displayName }],
      ['PUT', '/me/account/emails/primary', { emailId: emails[0].id }]
    ] as const) {
      const {
        passwordParameters,
        newPasswordSalt: salt,
        slug,
        ...rest
      } = await answered(false, method, path, body)
      expect(passwordParameters, path).not.equals(undefined)
      expect(salt, path).a('string')
      expect(slug, path).a('string')
      // All the rest of it, and none of these.
      expect(await answered(true, method, path, body), path).deep.equals(rest)
    }
  })

  it('refuses her the password, the person’s own age, deletion and API keys on the server too', async () => {
    const before = await w.h.db
      .selectFrom('users')
      .selectAll()
      .where('id', '=', w.userId(101))
      .executeTakeFirstOrThrow()
    for (const [method, path, body] of [
      ['PUT', '/me/account/password', { salt: 'demo', hash: 'demo' }],
      ['POST', '/me/account/password/reset', {}],
      ['GET', '/me/account/age', undefined],
      ['PUT', '/me/account/age', { birthDate: '1990-01-01' }],
      ['DELETE', '/me/account', {}],
      ['GET', '/me/api-keys', undefined],
      ['POST', '/me/api-keys', { name: 'Demo', permissions: ['schedule:read'] }]
    ] as const) {
      expect([401, 403], `${method} ${path}`).includes(
        await statusOf(true, method, path, body)
      )
    }
    expect(
      await w.h.db
        .selectFrom('users')
        .selectAll()
        .where('id', '=', w.userId(101))
        .executeTakeFirstOrThrow()
    ).deep.equals(before)
    expect(
      await w.h.db.selectFrom('user_api_keys').select('id').execute()
    ).deep.equals([])
  })

  it('gives Tess the built-in city catalogue, never the paid suggestions', async () => {
    const providers = async (tess: boolean): Promise<unknown> =>
      (
        (await (
          await fetch(`${w.h.origin}/api/v1/locations?query=Demo&session=s1`, {
            headers: {
              authorization: `Bearer ${w.h.tokens.get(101) ?? ''}`,
              ...(tess ? { [TESS_HEADER]: '1' } : {})
            }
          })
        ).json()) as { provider: string }
      ).provider
    expect(await providers(false)).equals('google')
    expect(await providers(true)).equals('geonames')
    const place = await fetch(
      `${w.h.origin}/api/v1/locations/google:demo?session=s1`,
      {
        headers: {
          authorization: `Bearer ${w.h.tokens.get(101) ?? ''}`,
          [TESS_HEADER]: '1'
        }
      }
    )
    expect(place.status).equals(401)
  })

  it('keeps her own routes from her', async () => {
    expect((await statuses('GET', '/me/tess')).tess).equals(403)
  })

  it('refuses these at the deny list first, so nothing is sent', async () => {
    let sent = 0
    const answer = await apiCall(
      w.h.origin,
      { authorization: `Bearer ${w.h.tokens.get(101) ?? ''}` },
      'GET',
      '/device-event-control/key',
      undefined,
      undefined,
      {
        fetch: (async () => {
          sent += 1
          return new Response('{}')
        }) as unknown as typeof fetch
      }
    )
    expect(answer.status).equals(403)
    expect(sent).equals(0)
  })

  it('lets her manage organizations for the person, since each change waits for their hold', async () => {
    const actor = {
      userId: w.userId(101),
      isAdmin: false,
      scopes: [],
      sessionId: 'ses_1',
      viaTess: true as const
    }
    expect((await currentActor(w.h.db, actor)).userId).equals(w.userId(101))
  })
})
