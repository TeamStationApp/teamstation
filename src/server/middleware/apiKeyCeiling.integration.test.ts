import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { after, afterEach, before, describe, it } from 'mocha'

import {
  API_KEY_AREAS,
  type ApiKeyPermission,
  asApiKey
} from '../../common/apiKeys'
import { makeId } from '../../common/ids'
import { asSeasonPlayer } from '../../common/seasons'
import { userIdOfGumbo } from '../../common/userId'
import {
  type AccountHarness,
  accountHarness,
  accountTestPicture
} from '../../test/accountHarness'
import {
  type GuardianFixture,
  guardianFixture
} from '../../test/guardianFixture'
import { jpegBytes, pngBytes } from '../../test/sponsorMedia'
import { hashToken, makeToken } from '../auth/tokens'
import { apiKeyRoutes } from '../routes/apiKeys'
import { followRoutes } from '../routes/follows'
import { gameRulesRoutes } from '../routes/gameRules'
import { liveRoutes } from '../routes/live'
import { seasonRoutes } from '../routes/seasons'
import { sponsorRoutes } from '../routes/sponsors'
import { timeRoutes } from '../routes/time'
import { TESS_HEADER } from './withAuth'

/**
 * The ceiling on a user API key, on the routes the server really mounts:
 * what the key was given, and never more than the person may do.
 *
 * On `guardianFixture`: Babe Ruth (101) administers Demo League A, Demo
 * Regular and Demo Hawks; Ichiro (104) coaches Demo Hawks and has nothing to
 * do with Demo Rookies.
 */
describe('the API key ceiling', function () {
  this.timeout(120000)

  let f: GuardianFixture
  let machineToken = ''
  const uploads = mkdtempSync(join(tmpdir(), 'ceiling-uploads-'))

  before(async function () {
    f = await guardianFixture(undefined, undefined, (app, { db, media }) => {
      app.use('/api/v1', apiKeyRoutes(db, { sessionSecret: 'ceiling-test' }))
      app.use('/api/v1', timeRoutes())
      app.use('/api/v1', seasonRoutes(db, media))
      app.use('/api/v1', followRoutes(db, media))
      app.use('/api/v1', sponsorRoutes(db, media, { uploadsDir: uploads }))
      app.use('/api/v1', gameRulesRoutes(db))
    })
    machineToken = makeToken()
    await f.h.db
      .insertInto('api_tokens')
      .values({
        id: makeId('apiToken'),
        user_id: userIdOfGumbo(101),
        label: 'Distributor',
        token_hash: hashToken(machineToken)
      })
      .execute()
  })

  // An account holds only so many keys: each test's go when it ends.
  afterEach(async function () {
    await f.h.db.deleteFrom('user_api_keys').execute()
  })

  after(async function () {
    await f?.h.close()
    rmSync(uploads, { recursive: true, force: true })
  })

  const keyFor = async (
    person: number,
    permissions: ApiKeyPermission[]
  ): Promise<string> => {
    await f.h.resetLimits()
    const made = await f.h.request(
      'POST',
      '/me/api-keys',
      { name: `Key for ${person}`, permissions },
      person
    )
    expect(made.status).equals(201)
    return asApiKey(await made.json()).secret ?? ''
  }

  const status = async (
    method: string,
    path: string,
    token: string | number,
    body?: unknown
  ): Promise<number> => (await f.h.request(method, path, body, token)).status

  const refusal = async (
    method: string,
    path: string,
    token: string,
    body?: unknown
  ): Promise<void> => {
    const answer = await f.h.request(method, path, body, token)
    expect(answer.status, `${method} ${path}`).equals(403)
    expect(((await answer.json()) as { message: string }).message).equals(
      'This API key cannot do that'
    )
  }

  it('reads the account with account read, and cannot change the name', async function () {
    const key = await keyFor(101, ['account:read'])
    expect(await status('GET', '/me/account', key)).equals(200)
    await refusal('PUT', '/me/account/name', key, { displayName: 'Babe Ruth' })
    await refusal('GET', '/me/notifications', key)
    // The person, signed in, still does both.
    expect(await status('GET', '/me/account', 101)).equals(200)
    expect(await status('GET', '/me/notifications', 101)).equals(200)
  })

  it('lists a visible team’s games with schedule read, and needs schedule write to make one', async function () {
    const reader = await keyFor(101, ['schedule:read'])
    expect(await status('GET', `/teams/${f.teamA}/games`, reader)).equals(200)
    const row = {
      games: [
        {
          opponent: { name: 'Demo Owls' },
          side: 'home',
          divisionId: f.divisionA,
          startAt: '2026-09-27T18:00:00.000Z'
        }
      ]
    }
    await refusal('POST', `/teams/${f.teamA}/games`, reader, row)
    const writer = await keyFor(101, ['schedule:write'])
    const made = await f.h.request(
      'POST',
      `/teams/${f.teamA}/games`,
      row,
      writer
    )
    expect(made.status).equals(200)
    expect(
      ((await made.json()) as { results: Array<{ result: string }> }).results[0]
        .result
    ).equals('created')
    // Write did not bring a family it was not given.
    await refusal('GET', '/me/account', writer)
  })

  it('shows a key nothing of a team the person cannot see', async function () {
    const key = await keyFor(104, [
      'schedule:read',
      'team:read',
      'gameEvents:read'
    ])
    // Demo Rookies is not Ichiro's: the key reads it exactly as he does.
    for (const path of [
      `/teams/${f.rookies}/games`,
      `/teams/${f.rookies}/stats`,
      `/teams/${f.rookies}/roster`
    ]) {
      const signedIn = await f.h.request('GET', path, undefined, 104)
      const withKey = await f.h.request('GET', path, undefined, key)
      expect(withKey.status, path).equals(signedIn.status)
      expect(await withKey.text(), path).equals(await signedIn.text())
    }
    expect(await status('GET', `/teams/${f.rookies}/stats`, key)).equals(403)
    const listed = (await (
      await f.h.request('GET', '/teams', undefined, key)
    ).json()) as Array<{ id: string }>
    const signedIn = (await (
      await f.h.request('GET', '/teams', undefined, 104)
    ).json()) as Array<{ id: string }>
    expect(listed.map(team => team.id)).deep.equals(
      signedIn.map(team => team.id)
    )
    expect(listed.map(team => team.id)).not.includes(f.rookies)
  })

  it('refuses every route outside the families, and anything outside the API', async function () {
    const key = await keyFor(101, [
      'account:write',
      'gameEvents:write',
      'schedule:write',
      'league:write',
      'division:write',
      'team:write',
      'umpire:write'
    ])
    await refusal('GET', '/me/notifications', key)
    await refusal('GET', '/users', key)
    await refusal('GET', '/me/api-keys', key)
    await refusal('DELETE', '/me/account', key)
    const outside = await fetch(`${f.h.origin}/oauth/anything`, {
      headers: { authorization: `Bearer ${key}` }
    })
    expect(outside.status).equals(403)
  })

  it('manages people with people write, and only lists them with read', async function () {
    const reader = await keyFor(101, ['people:read'])
    const page = `/manage/team/${f.teamA}`
    expect(await status('GET', page, reader)).equals(200)
    expect(await status('GET', `/leagues/${f.leagueA}/people`, reader)).equals(
      200
    )
    const scorekeeper = `${page}/people/${userIdOfGumbo(210)}/roles/scorekeeper`
    await refusal('PUT', scorekeeper, reader)
    const writer = await keyFor(101, ['people:write'])
    expect(await status('PUT', scorekeeper, writer)).within(200, 204)
    const held = await f.h.db
      .selectFrom('scope_roles')
      .select('role')
      .where('user_id', '=', userIdOfGumbo(210))
      .where('scope_id', '=', f.teamA)
      .execute()
    expect(held.map(row => row.role)).includes('scorekeeper')
    expect(await status('DELETE', scorekeeper, writer)).within(200, 204)
    // Ichiro coaches the team, and his key can run no league.
    const coach = await keyFor(104, ['people:write'])
    const league = `/manage/league/${f.leagueA}`
    expect(await status('GET', league, coach)).equals(
      await status('GET', league, 104)
    )
    expect(await status('GET', league, coach)).not.equals(200)
  })

  it('reads a player’s birth date in a league with league read, and saves it with write', async function () {
    const path = `/leagues/${f.leagueA}/player-registrations/${userIdOfGumbo(201)}`
    const saving = { birthDate: '2015-08-16', version: 0 }
    const reader = await keyFor(101, ['league:read'])
    const before = await f.h.request('GET', path, undefined, reader)
    expect(before.status, await before.clone().text()).equals(200)
    expect(await before.json()).deep.equals({ birthDate: null, version: 0 })
    await refusal('PUT', path, reader, saving)
    const writer = await keyFor(101, ['league:write'])
    const saved = await f.h.request('PUT', path, saving, writer)
    expect(saved.status, await saved.clone().text()).equals(200)
    const kept = { birthDate: '2015-08-16', version: 1 }
    expect(await saved.json()).deep.equals(kept)
    expect(
      await (await f.h.request('GET', path, undefined, reader)).json()
    ).deep.equals(kept)
    // Every other area together does not reach it.
    const others = await keyFor(
      101,
      API_KEY_AREAS.filter(area => area !== 'league').map(
        area => `${area}:write` as const
      )
    )
    await refusal('GET', path, others)
    await refusal('PUT', path, others, { birthDate: null, version: 1 })
    // Ichiro coaches in the league and does not run it: his key is told
    // what he is.
    const coach = await keyFor(104, ['league:write'])
    for (const [method, body] of [
      ['GET', undefined],
      ['PUT', { birthDate: null, version: 1 }]
    ] as const) {
      const signedIn = await f.h.request(method, path, body, 104)
      const withKey = await f.h.request(method, path, body, coach)
      expect(signedIn.status, method).equals(403)
      expect(withKey.status, method).equals(403)
      expect(await withKey.text(), method).equals(await signedIn.text())
    }
    expect(
      await (await f.h.request('GET', path, undefined, 101)).json()
    ).deep.equals(kept)
  })

  it('makes a player in a season and saves its players with league write, birth date included', async function () {
    await f.h.db
      .insertInto('seasons')
      .values({
        id: 'szn_ceiling',
        league_id: f.leagueA,
        name: 'Demo Autumn',
        starts_on: '2027-09-01',
        ends_on: '2027-11-30',
        timezone: 'UTC'
      })
      .execute()
    const path = '/seasons/szn_ceiling/players'
    const body = {
      name: {
        firstName: 'Satchel',
        lastName: 'Paige',
        birthDate: '2015-08-16'
      },
      operationId: 'key-form'
    }
    const reader = await keyFor(101, ['league:read'])
    await refusal('POST', path, reader, body)
    await refusal('PATCH', path, reader, { add: [], remove: [] })
    const writer = await keyFor(101, ['league:write'])
    const made = await f.h.request('POST', path, body, writer)
    expect(made.status, await made.clone().text()).equals(201)
    const { userId } = asSeasonPlayer(await made.json())
    expect(
      await (
        await f.h.request(
          'GET',
          `/leagues/${f.leagueA}/player-registrations/${userId}`,
          undefined,
          reader
        )
      ).json()
    ).deep.equals({ birthDate: '2015-08-16', version: 1 })
    const saved = await f.h.request(
      'PATCH',
      path,
      { add: [], remove: [userId] },
      writer
    )
    expect(await saved.json()).deep.equals({ added: [], removed: [userId] })
    // A coach's key can do no more than the coach.
    const coach = await keyFor(104, ['league:write'])
    expect(await status('POST', path, coach, body)).equals(403)
    expect(
      await status('PATCH', path, coach, { add: [userId], remove: [] })
    ).equals(403)
    await f.h.db.deleteFrom('seasons').where('id', '=', 'szn_ceiling').execute()
  })

  it('reads and changes other people’s accounts with a node administrator’s people key, and nobody else’s', async function () {
    const raines = userIdOfGumbo(106)
    const user = `/users/${raines}`
    // Whether Tess is let in, as she is without any key.
    const routes: Array<[string, string, unknown, boolean]> = [
      ['GET', '/users?view=directory&q=raines', undefined, false],
      ['GET', '/users?view=administration&query=raines', undefined, true],
      ['GET', `${user}/account`, undefined, false],
      ['GET', `${user}/administration`, undefined, false],
      ['PUT', `${user}/account/name`, { displayName: 'Rock Raines' }, false],
      ['PUT', `${user}/account/photo`, { image: accountTestPicture }, false],
      ['DELETE', `${user}/account/photo`, undefined, false],
      [
        'PUT',
        `${user}/account/catalog-picture`,
        { catalogId: 'baseball' },
        false
      ],
      ['PATCH', `${user}/administration`, { isNodeAdmin: true }, true],
      ['PATCH', `${user}/administration`, { isNodeAdmin: false }, true]
    ]
    const others = await keyFor(
      105,
      API_KEY_AREAS.filter(area => area !== 'people').map(
        area => `${area}:write` as const
      )
    )
    const reader = await keyFor(105, ['people:read'])
    const writer = await keyFor(105, ['people:write'])
    const leagueAdmin = await keyFor(101, ['people:write'])
    const machine = makeToken()
    await f.h.db
      .insertInto('api_tokens')
      .values({
        id: makeId('apiToken'),
        user_id: userIdOfGumbo(105),
        label: 'Distributor',
        token_hash: hashToken(machine)
      })
      .execute()
    for (const [method, path, body, tess] of routes) {
      const label = `${method} ${path}`
      // Refused before the route without the permission.
      await refusal(method, path, others, body)
      if (method !== 'GET') await refusal(method, path, reader, body)
      // A league's administrator is told what they are, by their key too.
      const signedIn = await f.h.request(method, path, body, 101)
      const withKey = await f.h.request(method, path, body, leagueAdmin)
      expect(signedIn.status, label).equals(403)
      expect(withKey.status, label).equals(403)
      expect(await withKey.text(), label).equals(await signedIn.text())
      // A machine token is refused, and Tess is where she was.
      expect(await status(method, path, machine, body), label).equals(403)
      const asTess = await fetch(`${f.h.origin}/api/v1${path}`, {
        method,
        headers: {
          authorization: `Bearer ${f.h.tokens.get(105) ?? ''}`,
          'content-type': 'application/json',
          [TESS_HEADER]: '1'
        },
        body: body === undefined ? undefined : JSON.stringify(body)
      })
      expect(asTess.status, `${label} by Tess`).equals(tess ? 200 : 403)
      // The node administrator's own key does it, and reads what they read.
      const answer = await f.h.request(
        method,
        path,
        body,
        method === 'GET' ? reader : writer
      )
      expect(answer.status, label).equals(200)
      if (method === 'GET')
        expect(await answer.json(), label).deep.equals(
          await (await f.h.request(method, path, body, 105)).json()
        )
    }
    const account = (await (
      await f.h.request('GET', `${user}/account`, undefined, reader)
    ).json()) as Record<string, unknown> & { user: { displayName: string } }
    expect(account.user.displayName).equals('Rock Raines')
    expect(account.passwordParameters).equals(null)
    expect(account).not.have.property('newPasswordSalt')
    const kept = await f.h.db
      .selectFrom('users')
      .select(['is_admin', 'picture_catalog_id'])
      .where('id', '=', raines)
      .executeTakeFirstOrThrow()
    expect(kept).deep.equals({
      is_admin: false,
      picture_catalog_id: 'baseball'
    })
  })

  it('is told nothing of how the password is kept, whatever it asks of the account', async function () {
    const key = await keyFor(101, ['account:read', 'account:write'])
    const answered = async (
      as: number | string,
      method: string,
      path: string,
      body?: unknown
    ): Promise<Record<string, unknown>> => {
      const response = await f.h.request(method, path, body, as)
      expect(response.status, path).equals(200)
      return (await response.json()) as Record<string, unknown>
    }
    const { emails, user } = (await answered(101, 'GET', '/me/account')) as {
      emails: Array<{ id: string }>
      user: { displayName: string }
    }
    for (const [method, path, body] of [
      ['GET', '/me/account', undefined],
      ['PUT', '/me/account/name', { displayName: user.displayName }],
      ['PUT', '/me/account/emails/primary', { emailId: emails[0].id }]
    ] as const) {
      const { passwordParameters, newPasswordSalt, ...rest } = await answered(
        101,
        method,
        path,
        body
      )
      // The person signed in themselves needs both to change their password.
      expect(passwordParameters, path).not.equals(undefined)
      expect(newPasswordSalt, path).a('string')
      // Their key gets all the rest of it, and neither of these.
      expect(await answered(key, method, path, body), path).deep.equals(rest)
    }
  })

  it('finds the people its owner may, with people read', async function () {
    const search = `/users?forGroupKind=team&forGroupId=${f.teamA}&q=mike`
    const guarded = '/users?guardedBy=me'
    for (const [person, path] of [
      [101, search],
      [104, search],
      [106, guarded]
    ] as const) {
      const key = await keyFor(person, ['people:read'])
      const signedIn = await f.h.request('GET', path, undefined, person)
      const withKey = await f.h.request('GET', path, undefined, key)
      expect(withKey.status, `${person} ${path}`).equals(signedIn.status)
      expect(await withKey.json(), `${person} ${path}`).deep.equals(
        await signedIn.json()
      )
      expect(signedIn.status, `${person} ${path}`).equals(
        person === 104 ? 403 : 200
      )
      await refusal('GET', path, await keyFor(person, ['team:write']))
    }
  })

  it('claims a venue and renames its field with venue write', async function () {
    await f.h.db
      .insertInto('venues')
      .values({
        id: 'ven_ceiling',
        google_place_id: 'place-ceiling',
        name: 'Example Park',
        latitude: 40.03,
        longitude: -75.2,
        timezone: 'America/New_York'
      })
      .execute()
    const reader = await keyFor(101, ['venue:read'])
    const claim = { leagueId: f.leagueA }
    expect(await status('GET', '/venues/ven_ceiling', reader)).equals(200)
    await refusal('POST', '/venues/ven_ceiling/claims', reader, claim)
    const writer = await keyFor(101, ['venue:write'])
    const claimed = await f.h.request(
      'POST',
      '/venues/ven_ceiling/claims',
      claim,
      writer
    )
    expect(claimed.status, await claimed.clone().text()).equals(201)
    interface Venue {
      claims: Array<{ leagueName: string }>
      fields: Array<{ id: string; name: string }>
    }
    const venue = (await claimed.json()) as Venue
    expect(venue.claims.map(each => each.leagueName)).deep.equals([
      'Demo League A'
    ])
    // Its Main field keeps its name while the claim is pending; one added
    // beside it does not.
    const adding = { name: 'Field 2', sizes: ['50/70'] }
    await refusal('POST', '/venues/ven_ceiling/fields', reader, adding)
    const added = await f.h.request(
      'POST',
      '/venues/ven_ceiling/fields',
      adding,
      writer
    )
    expect(added.status, await added.clone().text()).equals(201)
    const second = ((await added.json()) as Venue).fields.find(
      each => each.name === 'Field 2'
    )
    const field = `/venues/ven_ceiling/fields/${second?.id ?? ''}`
    await refusal('PUT', field, reader, { name: 'North field' })
    const renamed = await f.h.request(
      'PUT',
      field,
      { name: 'North field' },
      writer
    )
    expect(renamed.status, await renamed.clone().text()).equals(200)
    const after = (await (
      await f.h.request('GET', '/venues/ven_ceiling', undefined, reader)
    ).json()) as Venue
    expect(after.fields.map(each => each.name)).includes('North field')
    expect(after.fields.map(each => each.name)).not.includes('Field 2')
  })

  it('flags a division’s team as exhibition with division write', async function () {
    const path = `/divisions/${f.divisionA}/memberships/${f.teamA}`
    await refusal('PUT', path, await keyFor(101, ['division:read']), {
      exhibition: true
    })
    const writer = await keyFor(101, ['division:write'])
    const flagged = await f.h.request('PUT', path, { exhibition: true }, writer)
    expect(flagged.status, await flagged.clone().text()).equals(200)
    const row = await f.h.db
      .selectFrom('division_team_flags')
      .select('exhibition')
      .where('division_id', '=', f.divisionA)
      .where('team_id', '=', f.teamA)
      .executeTakeFirstOrThrow()
    expect(row.exhibition).equals(true)
  })

  it('reads a recording with video read, and deletes it only with write', async function () {
    const video = f.games[1].videoId
    const reader = await keyFor(101, ['video:read'])
    expect(await status('GET', `/videos/${video}/highlights`, reader)).equals(
      200
    )
    expect(await status('GET', '/live', reader)).equals(200)
    expect(
      await status('GET', `/players/${userIdOfGumbo(201)}/highlights`, reader)
    ).equals(200)
    await refusal('DELETE', `/videos/${video}`, reader)
    const writer = await keyFor(101, ['video:write'])
    expect(await status('DELETE', `/videos/${video}`, writer)).within(200, 204)
    expect(await status('GET', `/videos/${video}/highlights`, reader)).equals(
      404
    )
  })

  it('adds, changes and removes a sponsor row with sponsor write', async function () {
    const league = `/leagues/${f.leagueA}/sponsors`
    const reader = await keyFor(101, ['sponsor:read'])
    expect(await status('GET', league, reader)).equals(200)
    const writer = await keyFor(101, ['sponsor:write'])
    const upload = async (
      purpose: string,
      bytes: Uint8Array,
      token: string
    ): Promise<Response> =>
      await fetch(`${f.h.origin}/api/v1${league}/media?purpose=${purpose}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/octet-stream'
        },
        body: new Uint8Array(bytes)
      })
    expect((await upload('rowLogo', pngBytes(128, 128), reader)).status).equals(
      403
    )
    const kept = async (
      purpose: string,
      bytes: Uint8Array
    ): Promise<string> => {
      const answer = await upload(purpose, bytes, writer)
      expect(answer.status, await answer.clone().text()).equals(201)
      return ((await answer.json()) as { mediaId: string }).mediaId
    }
    const row = {
      logoMediaId: await kept('rowLogo', pngBytes(128, 128)),
      backgroundMediaId: await kept('rowBackground', jpegBytes(1200, 200)),
      title: 'Harbor Hardware',
      message: 'Ten percent off for league families.',
      url: 'https://harbor.example.test/league',
      textColor: 'white',
      startsAt: new Date(Date.now() + 7 * 24 * 3_600_000).toISOString()
    }
    await refusal('POST', `${league}/rows`, reader, row)
    const placements = async (
      answer: Response
    ): Promise<Array<{ id: string; title: string }>> => {
      expect(answer.status, await answer.clone().text()).within(200, 201)
      return (
        (await answer.json()) as {
          placements: Array<{ id: string; title: string }>
        }
      ).placements
    }
    const [placed] = await placements(
      await f.h.request('POST', `${league}/rows`, row, writer)
    )
    expect(placed.title).equals('Harbor Hardware')
    const path = `/sponsors/rows/${placed.id}`
    await refusal('PATCH', path, reader, { title: 'Harbor Tools' })
    const [changed] = await placements(
      await f.h.request('PATCH', path, { title: 'Harbor Tools' }, writer)
    )
    expect(changed.title).equals('Harbor Tools')
    await refusal('DELETE', path, reader)
    expect(await status('DELETE', path, writer)).within(200, 204)
    expect(
      await placements(await f.h.request('GET', league, undefined, reader))
    ).deep.equals([])
  })

  it('follows and unfollows a team with social write', async function () {
    const following = async (token: string): Promise<string[]> =>
      (
        await f.h.db
          .selectFrom('follows')
          .select('group_id')
          .where('user_id', '=', userIdOfGumbo(101))
          .execute()
          .then(async rows => {
            expect(await status('GET', '/me/team-follows', token)).equals(200)
            return rows
          })
      ).map(row => row.group_id)
    const reader = await keyFor(101, ['social:read'])
    const writer = await keyFor(101, ['social:write'])
    const path = `/teams/${f.rookies}/follow`
    expect(await status('GET', '/me/notifications', reader)).equals(200)
    await refusal('PUT', path, reader)
    expect(await status('PUT', path, writer)).equals(200)
    expect(await following(reader)).includes(f.rookies)
    await refusal('DELETE', path, reader)
    expect(await status('DELETE', path, writer)).equals(200)
    expect(await following(reader)).not.includes(f.rookies)
  })

  it('refuses a key with every permission what no key may do', async function () {
    const all = API_KEY_AREAS.map(area => `${area}:write` as const)
    const key = await keyFor(101, all)
    for (const [method, path] of [
      ['GET', '/auth/me'],
      ['GET', '/oauth/approvals/oap_1'],
      ['GET', '/join/CODE1'],
      ['DELETE', '/me/account'],
      ['PUT', '/me/account/password'],
      ['PUT', '/me/account/age'],
      ['POST', '/me/api-keys'],
      ['PUT', `/people/${userIdOfGumbo(201)}/age`],
      ['PUT', `/manage/league/${f.leagueA}/safesport`],
      ['POST', `/teams/${f.teamA}/players/${userIdOfGumbo(201)}/guardians`],
      ['GET', '/chat/conversations'],
      ['POST', '/chat/conversations/cnv_1/messages'],
      ['GET', '/admin/chat/reports'],
      ['GET', '/node/logins'],
      ['GET', '/node/sessions'],
      ['GET', '/node/settings'],
      ['POST', '/analytics/events'],
      ['GET', '/push/web-key'],
      ['GET', '/me/push-registrations'],
      ['GET', '/me/builds'],
      ['GET', '/device-event-control/key'],
      ['POST', '/director/events'],
      ['POST', '/me/tess/messages']
    ])
      await refusal(method, path, key, method === 'GET' ? undefined : {})
    // And it reads no more than its owner does.
    const coach = await keyFor(104, all)
    for (const path of [
      `/teams/${f.rookies}/stats`,
      `/manage/team/${f.rookies}`,
      `/leagues/${f.leagueA}/sponsors`
    ]) {
      const signedIn = await f.h.request('GET', path, undefined, 104)
      const withKey = await f.h.request('GET', path, undefined, coach)
      expect(signedIn.status, path).within(403, 404)
      expect(withKey.status, path).equals(signedIn.status)
      expect(await withKey.text(), path).equals(await signedIn.text())
    }
  })

  describe('a key on a 1.x address', function () {
    const expectUpdate = async (path: string, key: string): Promise<void> => {
      const answer = await f.h.request('GET', path, undefined, key)
      expect(answer.status, path).equals(503)
      expect(await answer.json()).deep.include({
        code: 'unavailable',
        details: { reason: 'updateRequired' }
      })
    }

    it('answers updateRequired to a division:read key on GET /seasons/:id', async function () {
      const key = await keyFor(101, ['division:read'])
      await expectUpdate(`/seasons/${f.divisionA}`, key)
    })

    it('answers updateRequired to a division:read key on GET /seasons/:id/standings', async function () {
      // Standings are a game events read: no family the key holds lists them.
      const key = await keyFor(101, ['division:read'])
      await expectUpdate(`/seasons/${f.divisionA}/standings`, key)
    })

    it('answers updateRequired on GET /seasons/:id/standings to a key that may read the 2.0 standings', async function () {
      const key = await keyFor(101, ['division:read', 'gameEvents:read'])
      await expectUpdate(`/seasons/${f.divisionA}/standings`, key)
    })

    it('keeps 403 on a path of an area it does not hold, such as /me/notifications', async function () {
      const key = await keyFor(101, ['division:read'])
      await refusal('GET', '/me/notifications', key)
    })

    it('keeps 403 on /divisions/:id/standings without gameEvents', async function () {
      const key = await keyFor(101, ['division:read'])
      await refusal('GET', `/divisions/${f.divisionA}/standings`, key)
    })

    it('passes /divisions/:id', async function () {
      const key = await keyFor(101, ['division:read'])
      expect(await status('GET', `/divisions/${f.divisionA}`, key)).equals(200)
    })

    it('lets a league:read key read a league’s seasons, the 2.0 GET /seasons?league=', async function () {
      const key = await keyFor(101, ['league:read'])
      const answer = await f.h.request(
        'GET',
        `/seasons?league=${f.leagueA}`,
        undefined,
        key
      )
      expect(answer.status).equals(200)
      // Its divisions report to it with no season.
      expect(
        ((await answer.json()) as { seasons: unknown[] }).seasons
      ).deep.equals([])
    })

    it('gives a division:read key the league’s divisions, and a league:read key none', async function () {
      // Every division it holds, Add existing division's list: a filter on
      // the divisions, in their family.
      const path = `/divisions?view=public&league=${f.leagueA}`
      const key = await keyFor(101, ['division:read'])
      const divisions = await f.h.request('GET', path, undefined, key)
      expect(divisions.status).equals(200)
      expect(
        ((await divisions.json()) as Array<{ leagueId: string }>).every(
          division => division.leagueId === f.leagueA
        )
      ).equals(true)
      await refusal('GET', path, await keyFor(101, ['league:read']))
    })

    it('refuses a division:read key the 2.0 season list and create as a key, not as an update', async function () {
      const key = await keyFor(101, ['division:read'])
      await refusal('GET', `/seasons?league=${f.leagueA}`, key)
      await refusal('POST', '/seasons', key, {
        leagueId: f.leagueA,
        name: 'Demo Season',
        startsOn: '2027-03-01',
        endsOn: '2027-05-31',
        timezone: 'UTC'
      })
      // Written for 1.x, a list naming no league is told to update.
      await expectUpdate('/seasons', key)
    })

    it('passes /divisions/:id/standings with gameEvents:read', async function () {
      const key = await keyFor(101, ['division:read', 'gameEvents:read'])
      expect(
        await status('GET', `/divisions/${f.divisionA}/standings`, key)
      ).equals(200)
    })
  })

  it('lets any read through to GraphQL, and only a read', async function () {
    const reader = await keyFor(101, ['umpire:read'])
    const query = await f.h.request(
      'POST',
      '/graphql',
      { query: '{ __typename }' },
      reader
    )
    // GraphQL is not mounted here: past the ceiling, nothing answers.
    expect(query.status).equals(404)
  })

  it('lets the time ignore the key', async function () {
    const key = await keyFor(101, ['team:read'])
    expect(await status('GET', '/time', key)).equals(200)
  })

  it('leaves a machine token to its own refusals', async function () {
    expect(await status('GET', '/me/account', machineToken)).equals(403)
    expect(await status('GET', `/teams/${f.teamA}/games`, machineToken)).equals(
      200
    )
  })

  it('refuses GET /teams/:teamId/rules to a key without the schedule family (403), and serves it to schedule:read (200)', async function () {
    // Ichiro, Demo Hawks' coach: Babe Ruth's account makes most of this
    // file's keys, and an account holds at most MAX_API_KEYS.
    const teamOnly = await keyFor(104, ['team:read'])
    await refusal('GET', `/teams/${f.teamA}/rules`, teamOnly)
    const reader = await keyFor(104, ['schedule:read'])
    expect(await status('GET', `/teams/${f.teamA}/rules`, reader)).equals(200)
    // The person, signed in, reads it too.
    expect(await status('GET', `/teams/${f.teamA}/rules`, 104)).equals(200)
  })
})

/**
 * A stream key's whole life with an API key. The larger fixture serves with
 * live streaming switched off, so this has a server of its own.
 */
describe('the API key ceiling on a live stream', function () {
  this.timeout(120000)

  let h: AccountHarness
  before(async function () {
    h = await accountHarness(undefined, undefined, undefined, (app, { db }) => {
      app.use('/api/v1', apiKeyRoutes(db, { sessionSecret: 'ceiling-test' }))
      app.use(
        '/api/v1',
        liveRoutes(db, {
          live: {
            enabled: true,
            bindHost: '127.0.0.1',
            port: 1936,
            app: 'live',
            segmentSeconds: 4,
            freeDiskFloorGb: 1
          },
          sessionSecret: 'k'.repeat(32),
          host: 'live.example.test',
          space: {
            endpoint: '',
            region: '',
            bucket: '',
            accessKeyId: '',
            secretAccessKey: '',
            pathStyle: false
          },
          mediaRoot: tmpdir(),
          uploadsDir: tmpdir()
        })
      )
    })
    await h.db
      .updateTable('memberships')
      .set({ role: 'manager' })
      .where('team_id', '=', 'tem_account')
      .execute()
    await h.db
      .insertInto('teams')
      .values({ id: 'tem_visitors', name: 'Demo Visitors' })
      .execute()
    await h.db
      .insertInto('games')
      .values({
        id: 'gam_live',
        home_team_id: 'tem_account',
        away_team_id: 'tem_visitors',
        start_at: new Date()
      })
      .execute()
  })
  after(async function () {
    await h?.close()
  })

  it('makes, lists, reveals, rotates, revokes and ends a stream key with live write', async function () {
    const keyFor = async (permission: ApiKeyPermission): Promise<string> =>
      asApiKey(
        await (
          await h.request('POST', '/me/api-keys', {
            name: permission,
            permissions: [permission]
          })
        ).json()
      ).secret ?? ''
    const reader = await keyFor('live:read')
    const writer = await keyFor('live:write')
    const streams = '/games/gam_live/live-streams'
    const refused = async (method: string, path: string): Promise<void> => {
      expect(
        (await h.request(method, path, {}, reader)).status,
        `${method} with read`
      ).equals(403)
    }
    const answer = async (
      method: string,
      path: string
    ): Promise<{ id: string; url?: string }> => {
      const response = await h.request(method, path, {}, writer)
      expect(response.status, `${method} ${path}`).within(200, 201)
      return (await response.json()) as { id: string; url?: string }
    }
    await refused('POST', streams)
    const made = await answer('POST', streams)
    // Compared, never printed: the address holds the stream key.
    expect(made.url?.startsWith('rtmp://live.example.test:')).equals(true)

    const listed = await h.request('GET', streams, undefined, reader)
    expect(listed.status).equals(200)
    const { mine } = (await listed.json()) as {
      mine: Array<{ id: string; url?: string }>
    }
    expect(mine.map(each => each.id)).deep.equals([made.id])
    expect(mine[0].url).equals(undefined)

    const one = `${streams}/${made.id}`
    await refused('POST', `${one}/reveal`)
    expect((await answer('POST', `${one}/reveal`)).url === made.url).equals(
      true
    )
    await refused('POST', `${one}/rotate`)
    const rotated = await answer('POST', `${one}/rotate`)
    expect(rotated.url != null && rotated.url !== made.url).equals(true)

    for (const last of ['revoke', 'end']) {
      const stream = await answer('POST', streams)
      const path = `${streams}/${stream.id}/${last}`
      await refused('POST', path)
      expect((await h.request('POST', path, {}, writer)).status, last).within(
        200,
        204
      )
    }
  })
})
