import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'

import {
  asDivisionGame,
  asPage,
  type RosterCandidate,
  TeamStationClient
} from '../../common/api'
import type { HttpError } from '../../common/errors'
import type { SessionLog } from '../../common/scoring/session'
import { userIdOfGumbo } from '../../common/userId'
import { nodeSqliteExecutor } from '../../test/nodeSqliteExecutor'
import { pageOf } from '../../test/pageOf'
import { softballGame } from '../../test/softballRules'
import { gameFixture } from '../scoring/isUnscoredGame.test'
import { cacheFileName, type DocumentStore, openCacheStore } from './cacheStore'
import {
  CachingClient,
  expiredSignature,
  unsignedBody,
  untilAborted
} from './cachingClient'
import {
  CANDIDATES_KEPT,
  candidatesKey,
  candidatesQueryOf,
  candidatesTeamOf,
  documentKeyOf,
  fallbackKeyOf,
  foundWords,
  GAMES_ALL,
  GAMES_PAST,
  GAMES_UPCOMING_PAGE,
  GAMES_VIDEOS_PAGE,
  isProviderOutage,
  keepsPointThrough,
  networkOnly,
  rosterKey
} from './documentKeys'
import type { OutboxOptions } from './outbox'
import {
  divisionScope,
  groupScope,
  ME_SCOPE,
  scheduleReadOf,
  scheduleWindow,
  storedSchedule,
  teamScope
} from './scheduleReads'

/** A game as the server sent it, unread: the rows' own bodies. */
const asRawGame = (raw: unknown): { id: string } => raw as { id: string }

/** A GET through the client's protected request, its answer unread. */
async function rawRead(client: CachingClient, path: string): Promise<unknown> {
  return await (
    client as unknown as {
      request: (m: string, p: string, c: typeof asRawGame) => Promise<unknown>
    }
  ).request('GET', path, asRawGame)
}

const team = (id: string, name: string): Record<string, unknown> => ({
  id,
  name,
  shortName: null,
  logoPath: null,
  logoUrl: null,
  record: null,
  kind: 'full',
  divisionCategory: 'inSeason'
})

const rosterEntry = (gumbo: number, fullName?: string): unknown => ({
  userId: userIdOfGumbo(gumbo),
  shortName: 'Mookie B',
  jersey: '50',
  positions: [],
  isPlayer: true,
  role: 'player',
  section: 'player',
  staffRoles: [],
  inheritedFrom: null,
  ...(fullName == null
    ? {}
    : {
        nameDetails: {
          firstName: 'Mookie',
          lastName: 'Betts',
          displayName: fullName
        }
      })
})

const upcomingGame = (id: string, home: string, away: string): unknown => ({
  id,
  homeTeamId: home,
  awayTeamId: away,
  homeTeamName: 'Hawks',
  awayTeamName: 'Owls',
  homeTeamExternal: false,
  awayTeamExternal: away === 'tem_external',
  divisionId: null,
  startAt: '2026-10-22T18:00:00Z',
  venue: null,
  status: 'scheduled',
  homeScore: null,
  awayScore: null,
  ingestStatus: 'none',
  videoCount: 0
})

interface Answer {
  status?: number
  body: unknown
  /** The revision header a server sent before reads took none. */
  olderRevision?: string
}

/**
 * The server, answering each path from `routes`. `offline` makes every
 * request fail to leave the device, as `fetch` does with no signal.
 */
function server(routes: Record<string, Answer | undefined>): {
  fetch: typeof fetch
  calls: string[]
  offline: boolean
  inFlight: number
  most: number
  gate?: Promise<void>
} {
  const state = {
    calls: [] as string[],
    offline: false,
    inFlight: 0,
    most: 0,
    gate: undefined as Promise<void> | undefined,
    fetch: (async (url: unknown) => {
      const path = String(url).replace('http://x/api/v1', '')
      state.calls.push(path)
      if (state.offline) throw new TypeError('Load failed')
      state.inFlight++
      state.most = Math.max(state.most, state.inFlight)
      try {
        await Promise.resolve()
        if (state.gate != null) await state.gate
        const answer = routes[path] ?? {
          status: 404,
          body: { error: 'notFound', message: 'Not found' }
        }
        return new Response(JSON.stringify(answer.body), {
          status: answer.status ?? 200,
          headers:
            answer.olderRevision == null
              ? {}
              : { 'x-teamstation-revision': answer.olderRevision }
        })
      } finally {
        state.inFlight--
      }
    }) as unknown as typeof fetch
  }
  return state
}

describe('CachingClient', function () {
  let dir: string
  let opened: string[]
  let stores: Map<string, ReturnType<typeof nodeSqliteExecutor>>

  beforeEach(function () {
    dir = mkdtempSync(join(tmpdir(), 'teamstation-client-'))
    opened = []
    stores = new Map()
  })
  afterEach(function () {
    rmSync(dir, { recursive: true, force: true })
  })

  const openCache = async (
    userId: string,
    apiBaseUrl: string
  ): Promise<DocumentStore> => {
    opened.push(userId)
    const executor = nodeSqliteExecutor(
      join(
        dir,
        cacheFileName(
          userId,
          new URL(apiBaseUrl, 'https://app.example.test').href
        )
      )
    )
    stores.set(userId, executor)
    return await openCacheStore(executor)
  }

  const clientOf = (fetch: typeof globalThis.fetch): CachingClient =>
    new CachingClient({ baseUrl: 'http://x/api/v1', fetch, openCache })

  it('reviews a registration online and purges legacy Tess conversations on an offline revisit', async function () {
    const date = '2012-02-29'
    const change = {
      id: 'registration',
      status: 'pending',
      method: 'PUT',
      path: '/leagues/demo/player-registrations/player',
      summary: 'Review player registration',
      body: { birthDate: date },
      details: [{ label: 'Birth date', value: date }]
    }
    const conversation = {
      available: true,
      contextTokens: 40,
      messages: [
        {
          id: '1',
          role: 'assistant',
          createdAt: '2026-01-01T00:00:00Z',
          text: 'Review the submitted date ' + date,
          attachments: [],
          changes: [change]
        }
      ]
    }
    const ordinary = { requests: 5 }
    const net = server({
      '/me/tess': { body: conversation },
      '/me/tess/usage': { body: ordinary }
    })
    const client = clientOf(net.fetch)
    client.openFor('usr_1')
    expect((await client.tess()).messages[0].changes[0].details).to.deep.equal(
      change.details
    )
    expect(await client.cached('/me/tess', raw => raw)).to.equal(undefined)
    await rawRead(client, '/me/tess/usage')
    const legacy = stores.get('usr_1')!.db
    for (const key of [
      '/me/tess',
      '/Me/Tess/',
      '/me/tess?since=1',
      '/ME/Tess/?older=2'
    ]) {
      expect(documentKeyOf(key)).to.equal(undefined)
      legacy
        .prepare(
          'INSERT INTO documents (key,body,server_body,revision) VALUES (?,?,?,?)'
        )
        .run(
          key,
          JSON.stringify(conversation),
          JSON.stringify(conversation),
          'old'
        )
    }
    // As an older client left its file: the purge has never run on it.
    legacy.exec('PRAGMA user_version = 0')
    legacy.close()
    net.offline = true
    const cold = clientOf(net.fetch)
    cold.openFor('usr_1')
    let error: unknown
    try {
      await cold.tess()
    } catch (err) {
      error = err
    }
    expect(error).to.be.instanceOf(Error)
    expect(await rawRead(cold, '/me/tess/usage')).to.deep.equal(ordinary)
    expect(
      stores
        .get('usr_1')!
        .db.prepare(
          'SELECT key FROM documents WHERE body LIKE ? OR server_body LIKE ?'
        )
        .all('%' + date + '%', '%' + date + '%')
    ).to.deep.equal([])
  })

  it('keeps the people each search for a team found, newest first and each once, for Add Existing Player (U43)', async function () {
    const person = (name: string, cursor: string): unknown => ({
      userId: `usr_${name}`,
      gumboId: null,
      externalIds: [],
      shortName: `${name} B`,
      shortParts: { first: name, last: 'B' },
      avatarUrl: null,
      bats: null,
      throws: null,
      teams: [],
      tier: 'mine',
      cursor
    })
    const net = server({
      '/users?forTeam=tem_hawks&limit=30': {
        body: [person('Mookie', 'c1'), person('Mike', 'c2')]
      },
      '/users?forTeam=tem_hawks&q=aar&limit=30': {
        body: [person('Aaron', 'c3'), person('Mike', 'c4')]
      },
      '/users?forTeam=tem_owls&limit=30': { body: [] }
    })
    const client = clientOf(net.fetch)
    client.openFor('usr_1')
    await client.rosterCandidates({ teamId: 'tem_hawks', limit: 30 })
    await client.rosterCandidates({ teamId: 'tem_hawks', q: 'aar', limit: 30 })
    await client.rosterCandidates({ teamId: 'tem_owls', limit: 30 })
    const kept = await client.cached(
      candidatesKey('tem_hawks'),
      raw => raw as Array<{ userId: string; cursor?: string }>
    )
    // An older server's cursors are not kept: the search has no pages.
    expect(kept?.map(row => [row.userId, row.cursor])).deep.equals([
      ['usr_Aaron', undefined],
      ['usr_Mike', undefined],
      ['usr_Mookie', undefined]
    ])
    expect(await client.cached(candidatesKey('tem_owls'), raw => raw)).equals(
      undefined
    )
    expect(candidatesTeamOf('/users?forTeam=t%201&q=x')).equals('t 1')
    expect(candidatesTeamOf('/users?guardedBy=me')).equals(undefined)
    expect(candidatesTeamOf('/teams/t1/roster')).equals(undefined)
    expect(candidatesQueryOf('/users?forTeam=t1&q=Jor%20%20Q')).equals('Jor  Q')
    expect(candidatesQueryOf('/users?forTeam=t1')).equals('')
    expect(candidatesQueryOf('/teams/t1/roster')).equals('')
    expect(foundWords('Jor  Q', ['jor', 'q'])).deep.equals(['jor', 'q'])
    expect(foundWords('John Smith', ['smith'])).deep.equals(['smith'])
    expect(foundWords('José smith-jones', ['jose', 'smith'])).deep.equals([
      'josé'
    ])
    expect(foundWords('john', [])).deep.equals([])
  })

  it('keeps what the search socket found for a team as an answer of the route is kept, with its words', async function () {
    const row = (name: string): RosterCandidate => ({
      userId: `usr_${name}`,
      gumboId: null,
      externalIds: [],
      shortName: `${name} B`,
      shortParts: { first: name, last: 'B' },
      avatarUrl: null,
      bats: null,
      throws: null,
      teams: [],
      affiliations: '',
      tier: 'mine'
    })
    const client = clientOf(server({}).fetch)
    // Signed out, there is no file to keep them in.
    const found = (
      name: string,
      matched?: string[]
    ): ReturnType<typeof row> & { matched?: string[] } =>
      matched == null ? row(name) : { ...row(name), matched }
    await client.keepRosterCandidates('tem_hawks', [found('Mookie', ['moo'])])
    client.openFor('usr_1')
    await client.keepRosterCandidates('tem_hawks', [found('Mookie', ['moo'])])
    // Each row keeps the words that found it, none for one they did not.
    await client.keepRosterCandidates('tem_hawks', [
      found('Aaron', ['b']),
      found('Mookie', ['b']),
      found('Freddie')
    ])
    const kept = await client.cached(
      candidatesKey('tem_hawks'),
      raw => raw as Array<{ userId: string; matched?: string[] }>
    )
    expect(kept?.map(entry => [entry.userId, entry.matched])).deep.equals([
      ['usr_Aaron', ['b']],
      ['usr_Mookie', ['moo', 'b']],
      ['usr_Freddie', undefined]
    ])
    // The web's client keeps none.
    await new TeamStationClient({
      baseUrl: '/api/v1',
      fetch: server({}).fetch
    }).keepRosterCandidates('tem_hawks', [found('Mookie', ['moo'])])
  })

  interface Kept {
    userId: string
    matched?: string[]
  }
  it('keeps a typed search’s people beside the list with nothing typed, each with the words that found him, under the cap', async function () {
    const person = (first: string, last: string): Record<string, unknown> => ({
      userId: `usr_${first}`,
      gumboId: null,
      externalIds: [],
      // The short name shows only the last name's initial.
      shortName: `${first} ${last.slice(0, 1)}`,
      shortParts: { first, last: last.slice(0, 1) },
      avatarUrl: null,
      bats: null,
      throws: null,
      teams: [],
      tier: 'league'
    })
    // The list with nothing typed is full, and Jordan is not on it.
    const nearest = Array.from({ length: 30 }, (_, i) =>
      person(`Near${i}`, 'Birch')
    )
    // Each row says which folded words found him.
    const net = server({
      '/users?forTeam=tem_falcons&forGame=gam_1&limit=30': { body: nearest },
      '/users?forTeam=tem_falcons&forGame=gam_1&q=Quill&limit=30': {
        body: [{ ...person('Jordan', 'Quillfeather'), matched: ['quill'] }]
      },
      '/users?forTeam=tem_falcons&forGame=gam_1&q=jor+q&limit=30': {
        body: [{ ...person('Jordan', 'Quillfeather'), matched: ['jor', 'q'] }]
      }
    })
    const client = clientOf(net.fetch)
    client.openFor('usr_1')
    const ask = { teamId: 'tem_falcons', gameId: 'gam_1', limit: 30 }
    await client.rosterCandidates(ask)
    await client.rosterCandidates({ ...ask, q: 'Quill' })
    const keptNow = async (): Promise<Kept[] | undefined> =>
      await client.cached(candidatesKey('tem_falcons'), raw => raw as Kept[])
    let kept = await keptNow()
    expect(kept).has.length(31)
    expect(kept?.[0]).deep.include({
      userId: 'usr_Jordan',
      matched: ['quill']
    })
    expect(kept?.[1]).not.has.property('matched')
    // Found again by other words: he keeps both searches' words, once.
    await client.rosterCandidates({ ...ask, q: 'jor q' })
    kept = await keptNow()
    expect(kept?.[0]).deep.include({
      userId: 'usr_Jordan',
      matched: ['quill', 'jor', 'q']
    })
    expect(kept).has.length(31)
    // Found by the list with nothing typed, he keeps them: it adds none.
    await client.rosterCandidates(ask)
    kept = await keptNow()
    expect(kept?.find(row => row.userId === 'usr_Jordan')?.matched).deep.equals(
      ['quill', 'jor', 'q']
    )
    // Offline, the phone's file still holds him for the sheet to filter.
    net.offline = true
    await client.rosterCandidates({ ...ask, q: 'Quill' }).catch(() => [])
    kept = await keptNow()
    expect(kept?.map(row => row.userId)).includes('usr_Jordan')
  })

  it('keeps with each person a typed search found only the words that found him, as the route says', async function () {
    const person = (first: string, last: string): Record<string, unknown> => ({
      userId: `usr_${first}`,
      gumboId: null,
      externalIds: [],
      shortName: `${first} ${last.slice(0, 1)}`,
      shortParts: { first, last: last.slice(0, 1) },
      avatarUrl: null,
      bats: null,
      throws: null,
      teams: [],
      tier: 'league'
    })
    // As a route from before every typed word had to find a person
    // answered: Jane is kept by "smith" alone.
    const net = server({
      '/users?forTeam=tem_falcons&q=john+smith&limit=30': {
        body: [
          { ...person('John', 'Smithson'), matched: ['john', 'smith'] },
          { ...person('Jane', 'Smith'), matched: ['smith'] },
          // An older server says nothing: no words are kept for him.
          person('Jake', 'Smith')
        ]
      }
    })
    const client = clientOf(net.fetch)
    client.openFor('usr_1')
    const answered = await client.rosterCandidates({
      teamId: 'tem_falcons',
      q: 'john smith',
      limit: 30
    })
    expect(answered.map(row => row.matched)).deep.equals([
      ['john', 'smith'],
      ['smith'],
      undefined
    ])
    const kept = await client.cached(
      candidatesKey('tem_falcons'),
      raw => raw as Kept[]
    )
    expect(kept?.map(row => [row.userId, row.matched])).deep.equals([
      ['usr_John', ['john', 'smith']],
      ['usr_Jane', ['smith']],
      ['usr_Jake', undefined]
    ])
  })

  it('keeps no more than the cap of found people, the newest answer’s first', async function () {
    const person = (n: number): Record<string, unknown> => ({
      userId: `usr_${n}`,
      gumboId: null,
      externalIds: [],
      shortName: `P${n} B`,
      shortParts: { first: `P${n}`, last: 'B' },
      avatarUrl: null,
      bats: null,
      throws: null,
      teams: [],
      tier: 'other',
      cursor: `c${n}`
    })
    const routes: Record<string, Answer> = {}
    const pages = Math.ceil(CANDIDATES_KEPT / 100) + 1
    for (let p = 0; p < pages; p++)
      routes[`/users?forTeam=tem_falcons&q=p${p}&limit=100`] = {
        body: Array.from({ length: 100 }, (_, i) => ({
          ...person(p * 100 + i),
          matched: [`p${p}`]
        }))
      }
    const client = clientOf(server(routes).fetch)
    client.openFor('usr_1')
    for (let p = 0; p < pages; p++)
      await client.rosterCandidates({
        teamId: 'tem_falcons',
        q: `p${p}`,
        limit: 100
      })
    const kept = await client.cached(
      candidatesKey('tem_falcons'),
      raw => raw as Array<{ userId: string; matched?: string[] }>
    )
    expect(kept).has.length(CANDIDATES_KEPT)
    expect(kept?.[0]).deep.include({
      userId: `usr_${(pages - 1) * 100}`,
      matched: [`p${pages - 1}`]
    })
    // The oldest answer's people are the ones that went.
    expect(kept?.map(row => row.userId)).not.includes('usr_0')
  })

  it('answers a GET that fails to leave the device from the store, the first time (Cache hit)', async function () {
    const net = server({
      '/teams': { body: [team('tem_hawks', 'Hawks')], olderRevision: '7' }
    })
    const online = clientOf(net.fetch)
    online.openFor('usr_1')
    expect((await online.teams()).map(row => row.name)).deep.equals(['Hawks'])
    const stored = stores
      .get('usr_1')!
      .db.prepare("SELECT revision FROM documents WHERE key = 'home.teams'")
      .get()
    // Whatever an older server said: nothing reads the column.
    expect(stored).property('revision', '0')

    // A new process: nothing has failed in it yet.
    stores.get('usr_1')!.db.close()
    net.offline = true
    const cold = clientOf(net.fetch)
    cold.openFor('usr_1')
    expect((await cold.teams()).map(row => row.name)).deep.equals(['Hawks'])
    expect(cold.offline).equals(true)
    expect(
      (await cold.cached('home.teams', raw => raw as unknown[]))?.length
    ).equals(1)
  })

  it('answers a stored-first read from the phone before its held request settles, and tells the game once when the answer differs', async function () {
    const roles = (team: string): Answer => ({
      body: { teams: { [team]: ['scorekeeper'] }, guardianOf: [] }
    })
    const routes: Record<string, Answer | undefined> = {
      '/me/roles': roles('tem_a')
    }
    const net = server(routes)
    const client = clientOf(net.fetch)
    client.openFor('usr_1')
    // Nothing stored yet: a stored-first read goes to the server.
    await client.myRoles({ storedFirst: true })
    expect(net.calls).deep.equals(['/me/roles'])
    let release: () => void = () => undefined
    net.gate = new Promise<void>(resolve => {
      release = resolve
    })
    const told: string[] = []
    const stop = client.onStoredChanged('g1', change =>
      told.push(`g1:${change}`)
    )
    const other = client.onStoredChanged('g2', change =>
      told.push(`g2:${change}`)
    )
    // Another device gave this person another team since.
    routes['/me/roles'] = roles('tem_c')
    const shown = await client.myRoles({ storedFirst: true })
    expect(shown.teams).deep.equals({ tem_a: ['scorekeeper'] })
    expect(net.calls).deep.equals(['/me/roles', '/me/roles'])
    expect(told).deep.equals([])
    release()
    net.gate = undefined
    for (let i = 0; i < 20 && told.length < 2; i++)
      await new Promise(resolve => setTimeout(resolve, 2))
    // A person's roles are no one game's: every open game hears it, once,
    // as a change to the details it opened on.
    expect(told.sort()).deep.equals(['g1:details', 'g2:details'])
    expect((await client.myRoles({ storedFirst: true })).teams).deep.equals({
      tem_c: ['scorekeeper']
    })
    await new Promise(resolve => setTimeout(resolve, 10))
    // The same answer again changes nothing.
    expect(told).length(2)
    other()
    // A read without the option is the server's, with a row stored.
    routes['/me/roles'] = roles('tem_d')
    expect((await client.myRoles()).teams).deep.equals({
      tem_d: ['scorekeeper']
    })
    stop()
  })

  it('stops waiting for work that takes no signal once the signal aborts (2.harness-review.1)', async function () {
    expect(await untilAborted(Promise.resolve(1), undefined)).equals(1)
    const controller = new AbortController()
    expect(await untilAborted(Promise.resolve(2), controller.signal)).equals(2)
    const never = new Promise<number>(() => undefined)
    const waiting = untilAborted(never, controller.signal)
    controller.abort()
    expect(
      await waiting.then(
        () => 'answered',
        (error: unknown) => (error as Error).name
      )
    ).equals('AbortError')
    expect(
      await untilAborted(never, controller.signal).then(
        () => 'answered',
        (error: unknown) => (error as Error).name
      )
    ).equals('AbortError')
  })

  it('aborts with a DOMException where the runtime has one, and with an Error named AbortError on a phone, which has none', async function () {
    const never = new Promise<number>(() => undefined)
    const caught = async (signal: AbortSignal): Promise<unknown> =>
      await untilAborted(never, signal).then(
        () => undefined,
        (error: unknown) => error
      )
    const before = new AbortController()
    before.abort()
    const browser = await caught(before.signal)
    expect(browser).instanceOf(DOMException)
    expect(browser).property('name', 'AbortError')
    const held = Object.getOwnPropertyDescriptor(globalThis, 'DOMException')
    Reflect.deleteProperty(globalThis, 'DOMException')
    try {
      // Aborted already, and aborted while waiting.
      const phone = [await caught(before.signal)]
      const during = new AbortController()
      const waiting = caught(during.signal)
      during.abort()
      phone.push(await waiting)
      for (const error of phone) {
        expect(error).instanceOf(Error)
        expect(error).property('name', 'AbortError')
        expect(error).property('message', 'Aborted')
      }
    } finally {
      if (held != null) Object.defineProperty(globalThis, 'DOMException', held)
    }
    expect(globalThis.DOMException).not.equals(undefined)
  })

  it('tells the first listener of a change that came back before anyone listened (3.harness-review.1)', async function () {
    const roles = (team: string): Answer => ({
      body: { teams: { [team]: ['scorekeeper'] }, guardianOf: [] }
    })
    const routes: Record<string, Answer | undefined> = {
      '/me/roles': roles('tem_a'),
      '/games/g1/events': { body: { plays: [], currentPlay: null } }
    }
    const net = server(routes)
    const client = clientOf(net.fetch)
    client.openFor('usr_1')
    await client.myRoles()
    await client.gameEvents('g1')
    // The screen opens on the stored copies; their refreshes land before
    // it subscribes.
    routes['/me/roles'] = roles('tem_b')
    routes['/games/g1/events'] = {
      body: { plays: [], currentPlay: null, playsDigest: 'P2' }
    }
    await client.myRoles({ storedFirst: true })
    await client.gameEvents('g1', { storedFirst: true })
    await new Promise(resolve => setTimeout(resolve, 20))
    const told: string[] = []
    const stop = client.onStoredChanged('g1', change => told.push(change))
    await new Promise(resolve => setTimeout(resolve, 0))
    // Once, as the stronger of the two: the details read again too.
    expect(told).deep.equals(['details'])
    stop()
    client.onStoredChanged('g1', change => told.push(`again:${change}`))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(told).deep.equals(['details'])
  })

  it('tells no game when a stored-first read differs only by a picture’s new signature', async function () {
    const signed = (date: string, signature: string): string =>
      `https://media.example/images/user/a-192.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Date=${date}&X-Amz-Expires=3600&X-Amz-Signature=${signature}`
    const events = (url: string, digest?: string): Answer => ({
      body: {
        plays: [],
        currentPlay: null,
        avatarUrl: url,
        ...(digest == null ? {} : { playsDigest: digest })
      }
    })
    const routes: Record<string, Answer | undefined> = {
      '/games/g1/events': events(signed('20991112T000000Z', 'aa'))
    }
    const net = server(routes)
    const client = clientOf(net.fetch)
    client.openFor('usr_1')
    await client.gameEvents('g1')
    const told: string[] = []
    client.onStoredChanged('g1', change => told.push(change))
    routes['/games/g1/events'] = events(signed('20991112T000001Z', 'bb'))
    await client.gameEvents('g1', { storedFirst: true })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(told).deep.equals([])
    // Anything else that changed is still told.
    routes['/games/g1/events'] = events(signed('20991112T000002Z', 'cc'), 'P2')
    await client.gameEvents('g1', { storedFirst: true })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(told).deep.equals(['game'])
    // A copy whose signature has expired draws no picture: one signed again
    // is told, however alike (2.harness-review.2).
    routes['/games/g1/events'] = events(signed('20200101T000000Z', 'ee'), 'P2')
    await client.gameEvents('g1')
    routes['/games/g1/events'] = events(signed('20991112T000004Z', 'ff'), 'P2')
    await client.gameEvents('g1', { storedFirst: true })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(told).deep.equals(['game', 'game'])
    expect(
      expiredSignature(signed('20200101T000000Z', 'gg'), Date.now())
    ).equals(true)
    expect(
      expiredSignature(signed('20991112T000000Z', 'gg'), Date.now())
    ).equals(false)
    expect(expiredSignature('https://x/a.png?X-Amz-Signature=1', 0)).equals(
      false
    )
    expect(
      unsignedBody(`{"a":"${signed('20261112T000003Z', 'dd')}","b":"x?y=1"}`)
    ).equals('{"a":"https://media.example/images/user/a-192.png","b":"x?y=1"}')
    // Text around a signed URL in free text stays (2.harness-review.6).
    expect(
      unsignedBody(`{"note":"Who? ${signed('20261112T000003Z', 'dd')} then"}`)
    ).equals('{"note":"Who? https://media.example/images/user/a-192.png then"}')
  })

  it('tells only the game a stored-first read of it changed, and none for tag choices or a read that fails', async function () {
    const routes: Record<string, Answer | undefined> = {
      '/games/g1/events': { body: { plays: [], currentPlay: null } },
      '/tags': { body: { recent: ['a'], popular: [] } }
    }
    const net = server(routes)
    const client = clientOf(net.fetch)
    client.openFor('usr_1')
    await client.gameEvents('g1')
    await client.tagChoices()
    const told: string[] = []
    client.onStoredChanged('g1', change => told.push(`g1:${change}`))
    client.onStoredChanged('g2', change => told.push(`g2:${change}`))
    routes['/games/g1/events'] = {
      body: { plays: [], currentPlay: null, playsDigest: 'P2' }
    }
    routes['/tags'] = { body: { recent: ['b'], popular: [] } }
    expect(
      (await client.gameEvents('g1', { storedFirst: true })).playsDigest
    ).equals(undefined)
    expect((await client.tagChoices({ storedFirst: true })).recent).deep.equals(
      ['a']
    )
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(told).deep.equals(['g1:game'])
    // With no signal the phone keeps showing what it has, and says nothing.
    net.offline = true
    expect(
      (await client.gameEvents('g1', { storedFirst: true })).playsDigest
    ).equals('P2')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(told).deep.equals(['g1:game'])
    // The web stores nothing: its subscription never tells.
    const web = new TeamStationClient({ baseUrl: 'http://x/api/v1' })
    const stop = web.onStoredChanged('g1', () => told.push('web'))
    stop()
  })

  it('throws the offline error for a document never stored (Cache miss)', async function () {
    const net = server({})
    net.offline = true
    const client = clientOf(net.fetch)
    client.openFor('usr_1')
    let failure: unknown
    try {
      await client.game('g404')
    } catch (error) {
      failure = error
    }
    expect(failure).property('code', 'offline')
    expect(await client.cached('game.g404', raw => raw)).equals(undefined)
  })

  it('keeps a division’s games apart from the person’s whole list (Division query)', async function () {
    const all = [upcomingGame('g1', 'tem_hawks', 'tem_owls')]
    const net = server({
      '/events?division=sea_1': { body: [] },
      '/events': { body: all }
    })
    const client = clientOf(net.fetch)
    client.openFor('usr_1')
    await client.divisionGames('sea_1')
    await client.games({ when: 'all' })
    expect(await client.cached('games.all', raw => raw)).equals(undefined)
    net.offline = true
    expect(await client.divisionGames('sea_1')).deep.equals([])
    expect(await client.games({})).length(1)
    // A division never read has no list to answer.
    let failure: unknown
    try {
      await client.divisionGames('sea_2')
    } catch (error) {
      failure = error
    }
    expect(failure).property('code', 'offline')
  })

  it('answers a pending document as stored, even when the server answered (Pending document)', async function () {
    const net = server({
      '/games/g1/lineups': {
        body: { away: 'server', home: 'server', digest: 'd9' }
      }
    })
    const client = clientOf(net.fetch)
    client.openFor('usr_1')
    await client.cached('none', raw => raw)
    const db = stores.get('usr_1')!.db
    db.prepare(
      "INSERT INTO documents (key, body, revision, server_digest, pending) VALUES ('lineups.g1', ?, '4', 'd4', 1)"
    ).run(JSON.stringify({ mine: true }))
    const raw = (body: unknown): unknown => body
    // Through the protected request, as a cleaner-free read.
    const read = async (): Promise<unknown> =>
      await (
        client as unknown as {
          request: (m: string, p: string, c: typeof raw) => Promise<unknown>
        }
      ).request('GET', '/games/g1/lineups', raw)
    expect(await read()).deep.equals({ mine: true })
    expect(net.calls).includes('/games/g1/lineups')
    expect(
      db
        .prepare(
          "SELECT body, revision FROM documents WHERE key = 'lineups.g1'"
        )
        .get()
    ).deep.include({ body: '{"mine":true}' })
    // A refusal from the server is not an answer to show over it either.
    const refusing = server({
      '/games/g1/lineups': {
        status: 500,
        body: { error: 'internal', message: 'x' }
      }
    })
    const again = new CachingClient({
      baseUrl: 'http://x/api/v1',
      fetch: refusing.fetch,
      openCache: async () => await openCacheStore(stores.get('usr_1')!)
    })
    again.openFor('usr_1')
    expect(
      await (
        again as unknown as {
          request: (m: string, p: string, c: typeof raw) => Promise<unknown>
        }
      ).request('GET', '/games/g1/lineups', raw)
    ).deep.equals({ mine: true })
  })

  it('drops a stored document the server says is gone or not this person’s, and keeps a pending one', async function () {
    const routes: Record<string, Answer | undefined> = {
      '/teams': { body: [team('tem_hawks', 'Hawks')] },
      '/games/g1/lineups': {
        body: { away: 'server', home: 'server', digest: 'd9' }
      }
    }
    const net = server(routes)
    const client = clientOf(net.fetch)
    client.openFor('usr_1')
    await client.teams()
    expect(await client.cached('home.teams', raw => raw)).not.equals(undefined)
    const db = stores.get('usr_1')!.db
    db.prepare(
      "INSERT INTO documents (key, body, revision, server_digest, pending) VALUES ('lineups.g1', ?, '4', 'd4', 1)"
    ).run(JSON.stringify({ mine: true }))
    for (const [status, code] of [
      [404, 'notFound'],
      [403, 'forbidden']
    ] as const) {
      routes['/teams'] = { status, body: { code, message: 'Gone' } }
      routes['/games/g1/lineups'] = { status, body: { code, message: 'Gone' } }
      let thrown: unknown
      await client.teams().catch((error: unknown) => {
        thrown = error
      })
      expect(thrown, String(status)).property('code', code)
      expect(await client.cached('home.teams', raw => raw)).equals(undefined)
      // A queued write still holds its document, and it answers.
      expect(
        await client.cached('lineups.g1', raw => raw),
        String(status)
      ).deep.equals({ mine: true })
      await client.teams().catch(() => undefined)
    }
    // A server error is not the record gone: it stays.
    routes['/teams'] = { body: [team('tem_hawks', 'Hawks')] }
    await client.teams()
    routes['/teams'] = { status: 500, body: { code: 'internal', message: 'x' } }
    await client.teams().catch(() => undefined)
    expect(await client.cached('home.teams', raw => raw)).not.equals(undefined)
  })

  it('stores the server digest of lineups and plays', async function () {
    const net = server({
      '/games/g1/lineups': {
        body: {
          away: { teamId: 'tem_owls', teamName: 'Owls', lineups: [] },
          home: { teamId: 'tem_hawks', teamName: 'Hawks', lineups: [] },
          digest: 'dl1'
        }
      },
      '/games/g1/events': {
        body: {
          plays: [],
          currentPlay: null,
          lineupsDigest: 'dl1',
          playsDigest: 'p1'
        }
      }
    })
    const client = clientOf(net.fetch)
    client.openFor('usr_1')
    await client.gameEvents('g1')
    try {
      await client.gameLineups('g1')
    } catch {
      // The lineups' shape is the server's; the digest is what is checked.
    }
    const db = stores.get('usr_1')!.db
    const digests = db
      .prepare('SELECT key, server_digest FROM documents ORDER BY key')
      .all()
      .map(row => ({ ...row }))
    expect(digests).deep.include({ key: 'events.g1', server_digest: 'dl1' })
  })

  it('answers an offlineFirst read from the phone at once once no signal is known, asks the server behind it, and leaves every other read network-first (Offline answers at once)', async function () {
    const net = server({
      '/games/g1': { body: { ...gameFixture, id: 'g1' } },
      '/teams/tem_hawks/roster': { body: [rosterEntry(101)] },
      '/teams/tem_jays/roster': { body: [rosterEntry(303)] },
      '/teams/tem_eagles/roster': { body: [rosterEntry(404)] },
      // The games listed: the Owls are a placeholder opponent.
      '/events?paged=1&when=upcoming': {
        body: pageOf(
          [
            upcomingGame('g1', 'tem_hawks', 'tem_owls'),
            upcomingGame('g2', 'tem_hawks', 'tem_jays')
          ].map(game => ({
            ...(game as object),
            awayTeamExternal: (game as { id: string }).id === 'g1'
          }))
        )
      }
    })
    const client = clientOf(net.fetch)
    client.openFor('usr_1')
    await client.game('g1')
    await client.roster('tem_hawks')
    // A schedule read keeps the placeholder sides it lists, under a key of
    // their own: gone the list, they are still known.
    await client.gamesPage({ when: 'upcoming' })
    stores.get('usr_1')!.db.prepare('DELETE FROM schedule_pages').run()
    stores.get('usr_1')!.db.prepare('DELETE FROM schedule_games').run()
    // With signal, the option changes nothing: the server answers first.
    net.calls.length = 0
    await client.game('g1', { offlineFirst: true })
    expect(net.calls).deep.equals(['/games/g1'])
    // A request that cannot leave: the phone knows it has no signal.
    net.offline = true
    await client.myRoles().catch(() => undefined)
    expect(client.offline).equals(true)
    // The link answers nothing at all, as a dropped one does.
    net.offline = false
    let release = (): void => undefined
    net.gate = new Promise<void>(resolve => {
      release = resolve
    })
    const soon = async <T>(read: Promise<T>): Promise<T | 'waited'> =>
      await Promise.race([
        read,
        new Promise<'waited'>(resolve =>
          setTimeout(() => {
            resolve('waited')
          }, 100)
        )
      ])
    net.calls.length = 0
    const game = await soon(client.game('g1', { offlineFirst: true }))
    expect(game === 'waited' ? game : game.id).equals('g1')
    // A whole-name roster never stored answers with the plain one.
    const full = await soon(
      client.roster('tem_hawks', { includeFullNames: true, offlineFirst: true })
    )
    expect(full === 'waited' ? full : full.map(row => row.userId)).deep.equals([
      userIdOfGumbo(101)
    ])
    expect(net.calls, 'the server is still asked').includes('/games/g1')
    // A placeholder opponent's roster, which the phone never has: no
    // signal is the answer at once, and the server is still asked.
    const never = await soon(
      client.roster('tem_owls', { offlineFirst: true }).then(
        () => 'answered',
        (error: unknown) => (error as { code?: string }).code
      )
    )
    expect(never).equals('offline')
    expect(net.calls).includes('/teams/tem_owls/roster')
    // Any other read never stored asks the server, as any read: on a link
    // that works, a stale "no signal" never stands in for its answer.
    const eagles = client.roster('tem_eagles', { offlineFirst: true })
    expect(await soon(eagles.catch(() => 'failed'))).equals('waited')
    expect(
      await soon(
        client.game('g8', { offlineFirst: true }).catch(() => 'failed')
      )
    ).equals('waited')
    // Without the option, a stored read still waits for the network.
    expect(await soon(client.game('g1').catch(() => 'failed'))).equals('waited')
    release()
    // A real opponent's roster comes back with its players.
    expect((await eagles).map(row => row.userId)).deep.equals([
      userIdOfGumbo(404)
    ])
    for (let tries = 0; client.offline && tries < 100; tries++)
      await new Promise(resolve => setTimeout(resolve, 5))
    expect(client.offline, 'the answer behind it brings the phone back').equals(
      false
    )
  })

  it('never sends a stored copy’s read again twice at once, however the signal flaps (3.harness-review.3, 4.harness-review.1)', async function () {
    const net = server({ '/games/g1': { body: { ...gameFixture, id: 'g1' } } })
    const client = clientOf(net.fetch)
    client.openFor('usr_1')
    await client.game('g1')
    const unheard = client.onStoredChanged('g1', () => undefined)
    // No signal known: the copy answers, and its read behind it fails.
    net.offline = true
    await client.myRoles().catch(() => undefined)
    await client.game('g1', { offlineFirst: true })
    for (let tries = 0; tries < 20; tries++)
      await new Promise(resolve => setTimeout(resolve, 2))
    // Back, and the read again is held on a link that answers nothing.
    net.offline = false
    net.gate = new Promise<void>(() => undefined)
    net.calls.length = 0
    client.offline = false
    await new Promise(resolve => setTimeout(resolve, 20))
    // The signal flaps while that read is out.
    for (let flap = 0; flap < 3; flap++) {
      client.offline = true
      client.offline = false
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    expect(net.calls.filter(path => path === '/games/g1')).deep.equals([
      '/games/g1'
    ])
    unheard()
  })

  it('knows a placeholder opponent seen only on a schedule page, so its roster answers at once with no signal (1.harness-review.10)', async function () {
    const past = {
      ...(upcomingGame('p1', 'tem_hawks', 'tem_ghost') as object),
      awayTeamExternal: true
    }
    const net = server({
      '/events?paged=1&when=past': { body: pageOf([past]) }
    })
    const client = clientOf(net.fetch)
    client.openFor('usr_1')
    await client.gamesPage({ when: 'past' })
    // The placeholders are kept behind the page's answer, not before it.
    await new Promise(resolve => setTimeout(resolve, 20))
    // No signal known, and the link answers nothing.
    net.offline = true
    await client.myRoles().catch(() => undefined)
    expect(client.offline).equals(true)
    net.offline = false
    net.gate = new Promise<void>(() => undefined)
    const answer = await Promise.race([
      client.roster('tem_ghost', { offlineFirst: true }).then(
        () => 'answered',
        (error: unknown) => (error as { code?: string }).code
      ),
      new Promise<string>(resolve =>
        setTimeout(() => {
          resolve('waited')
        }, 100)
      )
    ])
    expect(answer).equals('offline')
  })

  it('answers each list’s stored first page offline, and fails a later page never stored as offline (First page)', async function () {
    const games = [upcomingGame('g1', 'tem_hawks', 'tem_owls')]
    const lists: Array<[string, Parameters<CachingClient['gamesPage']>[0]]> = [
      ['/events?paged=1&when=upcoming', { when: 'upcoming' }],
      ['/events?paged=1&when=past', { when: 'past' }],
      ['/events?paged=1', {}],
      ['/events?paged=1&hasVideo=1', { hasVideo: true }]
    ]
    const net = server(
      Object.fromEntries(lists.map(([path]) => [path, { body: pageOf(games) }]))
    )
    const client = clientOf(net.fetch)
    client.openFor('usr_1')
    for (const [, query] of lists) await client.gamesPage(query)
    net.offline = true
    for (const [, query] of lists)
      expect((await client.gamesPage(query)).items).length(1)
    // A first page never stored is no games, and no error.
    expect(
      await client.gamesPage({ when: 'upcoming', order: 'asc' })
    ).deep.equals({
      items: [],
      nextCursor: null,
      prevCursor: null,
      anchorId: null,
      counts: null
    })
    // A later page never stored is the offline error: the list's Could not
    // load more, and its Retry.
    let failed: unknown
    try {
      await client.gamesPage({ when: 'past', cursor: 'next:50' })
    } catch (error) {
      failed = error
    }
    expect(failed).property('code', 'offline')
  })

  it('opens the file only for a known user, keeps it, and deletes it on sign-out', async function () {
    const net = server({ '/teams': { body: [] } })
    const client = clientOf(net.fetch)
    expect(client.cacheUser).equals(undefined)
    await client.teams()
    expect(opened, 'no file before a user id').deep.equals([])
    client.openFor('usr_1')
    client.openFor('usr_1')
    await client.teams()
    expect(opened).deep.equals(['usr_1'])
    client.openFor('usr_2')
    await client.teams()
    expect(opened).deep.equals(['usr_1', 'usr_2'])
    expect(client.cacheUser).equals('usr_2')
    await client.signedOut()
    expect(client.cacheUser).equals(undefined)
    const { existsSync } = await import('node:fs')
    expect(existsSync(join(dir, cacheFileName('usr_2', 'http://x')))).equals(
      false
    )
    expect(existsSync(join(dir, cacheFileName('usr_1', 'http://x')))).equals(
      true
    )
    await client.discard('usr_1')
    expect(existsSync(join(dir, cacheFileName('usr_1', 'http://x')))).equals(
      false
    )
    client.openFor('usr_3')
    await client.discard('usr_3')
    expect(client.cacheUser).equals(undefined)
  })

  it('misses, and answers from the server, when the file will not open or write', async function () {
    const net = server({ '/teams': { body: [team('tem_hawks', 'Hawks')] } })
    const deleted: string[] = []
    const broken = new CachingClient({
      baseUrl: 'http://x/api/v1',
      fetch: net.fetch,
      openCache: async () => {
        throw new Error('disk full')
      },
      deleteCache: async userId => {
        deleted.push(userId)
        throw new Error('cleanup refused')
      }
    })
    broken.openFor('usr_1')
    expect(await broken.teams()).length(1)
    expect(await broken.cached('home.teams', raw => raw)).equals(undefined)
    await broken.discard('usr_9')
    await broken.signedOut()
    expect(deleted).deep.equals(['usr_9', 'usr_1'])

    const failing: DocumentStore = {
      read: async () => {
        throw new Error('locked')
      },
      atomically: async () => {
        throw new Error('locked')
      },
      store: async () => {
        throw new Error('locked')
      },
      storeServer: async () => {
        throw new Error('locked')
      },
      close: async () => {
        throw new Error('locked')
      },
      destroy: async () => {
        throw new Error('locked')
      }
    }
    const lockedDeleted: string[] = []
    const locked = new CachingClient({
      baseUrl: 'http://x/api/v1',
      fetch: net.fetch,
      openCache: async () => failing,
      deleteCache: async userId => {
        lockedDeleted.push(userId)
      }
    })
    locked.openFor('usr_1')
    expect(await locked.teams()).length(1)
    locked.openFor('usr_2')
    expect(await locked.teams()).length(1)
    net.offline = true
    let failure: unknown
    try {
      await locked.teams()
    } catch (error) {
      failure = error
    }
    expect(failure).property('code', 'offline')
    await locked.signedOut()
    await locked.discard('usr_3')
    expect(lockedDeleted).deep.equals(['usr_2', 'usr_3'])
  })

  it('throws the offline error for a stored body this version cannot read', async function () {
    const net = server({ '/teams': { body: [{ not: 'a team' }] } })
    const client = clientOf(net.fetch)
    client.openFor('usr_1')
    await client.teams().catch(() => undefined)
    stores
      .get('usr_1')!
      .db.prepare(
        "INSERT INTO documents (key, body, revision) VALUES ('home.teams', '[{\"not\":1}]', '1')"
      )
      .run()
    expect(
      await client.cached('home.teams', raw => {
        if (!Array.isArray(raw) || raw.length !== 2) throw new TypeError('bad')
        return raw
      })
    ).equals(undefined)
    net.offline = true
    let failure: unknown
    try {
      await client.teams()
    } catch (error) {
      failure = error
    }
    expect(failure).property('code', 'offline')
  })

  it('keeps the account’s age band, and answers it offline', async function () {
    const age = {
      band: 'adult',
      birthYear: null,
      birthMonth: null,
      isAdult: true,
      ageSource: 'self',
      ageSetAt: '2027-04-12T12:00:00.000Z'
    }
    const net = server({
      '/me/account/age': { body: age }
    })
    const client = clientOf(net.fetch)
    client.openFor('usr_1')
    expect(await client.myAge()).deep.equals(age)
    net.offline = true
    expect(await client.myAge()).deep.equals(age)
  })

  it('answers a pending document the server sent back unreadable as the server answer', async function () {
    const net = server({ '/me/roles': { body: { teams: {} } } })
    const client = clientOf(net.fetch)
    client.openFor('usr_1')
    await client.cached('none', raw => raw)
    stores
      .get('usr_1')!
      .db.prepare(
        "INSERT INTO documents (key, body, revision, pending) VALUES ('me.roles', '\"no\"', '1', 1)"
      )
      .run()
    expect(await client.myRoles()).deep.include({ teams: {} })
  })

  it('keeps an unmapped read under its path, and leaves an empty answer as it was', async function () {
    const net = server({
      '/me/groups?role=admin': { body: [] },
      '/teams': { body: '' }
    })
    const client = clientOf(net.fetch)
    client.openFor('usr_1')
    expect(await client.ownGroups('admin')).deep.equals([])
    expect(await client.cached('home.groups', raw => raw)).equals(undefined)
    expect(
      await client.cached('/me/groups?role=admin', raw => raw)
    ).deep.equals([])
  })

  it('answers an event’s map outage as it is, and keeps the point (or none) stored before it for a read with no signal (2.harness-review.1)', async function () {
    const tileUrl = 'https://tiles.example.test/{z}/{x}/{y}.png'
    const resolvedFrom = '1 Demo Way, Demo City'
    const point = { latitude: 40.5, longitude: -73.5, tileUrl, resolvedFrom }
    const outage = {
      latitude: null,
      longitude: null,
      mapUnavailable: true,
      tileUrl,
      resolvedFrom
    }
    const routes: Record<string, Answer> = {
      '/events/evt_mapped/location': { body: point },
      '/events/evt_unmapped/location': { body: outage }
    }
    const net = server(routes)
    const client = clientOf(net.fetch)
    client.openFor('usr_1')
    expect(await client.eventLocation('evt_mapped')).deep.equals(point)
    routes['/events/evt_mapped/location'] = { body: outage }
    // Online, the outage is the answer: the Info tab shows no map.
    expect(await client.eventLocation('evt_mapped')).deep.equals(outage)
    expect(await client.eventLocation('evt_unmapped')).deep.equals(outage)
    expect(
      await client.cached('/events/evt_mapped/location', raw => raw)
    ).deep.equals(point)
    expect(
      await client.cached('/events/evt_unmapped/location', raw => raw)
    ).equals(undefined)

    net.offline = true
    expect(await client.eventLocation('evt_mapped')).deep.equals(point)
    const failure = await client
      .eventLocation('evt_unmapped')
      .catch((error: unknown) => error)
    expect(failure).property('code', 'offline')
  })
  it('forgets an event’s stored point when the map outage names other text, so a read with no signal shows no old place (3.harness-review.1)', async function () {
    const tileUrl = 'https://tiles.example.test/{z}/{x}/{y}.png'
    const before = '1 Demo Way, Demo City'
    const after = '2 Demo Way, Demo City'
    const point = (resolvedFrom?: string): Record<string, unknown> => ({
      latitude: 40.5,
      longitude: -73.5,
      tileUrl,
      ...(resolvedFrom == null ? {} : { resolvedFrom })
    })
    const outage = {
      latitude: null,
      longitude: null,
      mapUnavailable: true,
      tileUrl,
      resolvedFrom: after
    }
    const routes: Record<string, Answer> = {
      // Stored for the address before the event moved.
      '/events/evt_moved/location': { body: point(before) },
      // Stored by an older server, which names no text.
      '/events/evt_unnamed/location': { body: point() }
    }
    const net = server(routes)
    const client = clientOf(net.fetch)
    client.openFor('usr_1')
    for (const id of ['evt_moved', 'evt_unnamed'])
      await client.eventLocation(id)
    expect(
      await client.cached('/events/evt_moved/location', raw => raw)
    ).deep.equals(point(before))
    routes['/events/evt_moved/location'] = { body: outage }
    routes['/events/evt_unnamed/location'] = { body: outage }
    // Online, the outage is still the answer: the Info tab shows no map.
    for (const id of ['evt_moved', 'evt_unnamed'])
      expect(await client.eventLocation(id)).deep.equals(outage)
    for (const id of ['evt_moved', 'evt_unnamed'])
      expect(await client.cached(`/events/${id}/location`, raw => raw)).equals(
        undefined
      )

    net.offline = true
    for (const id of ['evt_moved', 'evt_unnamed']) {
      const failure = await client
        .eventLocation(id)
        .catch((error: unknown) => error)
      expect(failure).property('code', 'offline')
    }
  })
  describe('reopening a finished game', function () {
    const confirmed = {
      effect: 'undo' as const,
      playsDigest: 'a'.repeat(64),
      generation: 1
    }
    const answer = { status: 'inProgress', generation: 1, reopened: true }
    const PATHS = ['/games/g1', '/games/g1/events', '/games/g1/lineups']
    const routes = (state: string): Record<string, Answer | undefined> =>
      Object.fromEntries(PATHS.map(path => [path, { body: { path, state } }]))
    const stored = async (client: CachingClient): Promise<unknown[]> =>
      await Promise.all(
        ['game.g1', 'events.g1', 'lineups.g1'].map(
          async key =>
            (await client.cached(key, raw => raw as { state: string }))?.state
        )
      )
    /** A client that read the game when it was final. */
    const opened = async (
      answers: Record<string, Answer | undefined>
    ): Promise<{ client: CachingClient; net: ReturnType<typeof server> }> => {
      const net = server(answers)
      const client = clientOf(net.fetch)
      client.openFor('usr_1')
      for (const path of PATHS) await rawRead(client, path)
      expect(await stored(client)).deep.equals(['final', 'final', 'final'])
      net.calls.length = 0
      return { client, net }
    }
    const refusal = async (client: CachingClient): Promise<HttpError> => {
      try {
        await client.reopenGame('g1', confirmed, 'key-1')
      } catch (error: unknown) {
        return error as HttpError
      }
      throw new Error('The reopen was sent')
    }

    it('holds the reopened game, plays and lineups before it answers', async function () {
      const answers = routes('final')
      const { client } = await opened(answers)
      Object.assign(answers, routes('reopened'), {
        '/games/g1/reopen': { body: answer }
      })
      expect(await client.reopenGame('g1', confirmed, 'key-1')).deep.equals(
        answer
      )
      expect(await stored(client)).deep.equals([
        'reopened',
        'reopened',
        'reopened'
      ])
    })

    it('drops a copy it could not read again', async function () {
      const answers = routes('final')
      const { client } = await opened(answers)
      Object.assign(answers, routes('reopened'), {
        '/games/g1/reopen': { body: answer },
        '/games/g1/events': {
          status: 503,
          body: { code: 'unavailable', message: 'Try later' }
        }
      })
      expect(await client.reopenGame('g1', confirmed, 'key-1')).deep.equals(
        answer
      )
      expect(await stored(client)).deep.equals([
        'reopened',
        undefined,
        'reopened'
      ])
    })

    it('keeps its copies when the server refuses', async function () {
      const { client } = await opened({
        ...routes('final'),
        '/games/g1/reopen': {
          status: 409,
          body: { code: 'conflict', message: 'Changed' }
        }
      })
      expect((await refusal(client)).message).equals('Changed')
      expect(await stored(client)).deep.equals(['final', 'final', 'final'])
    })

    it('sends nothing with no signal, and queues nothing', async function () {
      const { client, net } = await opened(routes('final'))
      client.offline = true
      expect((await refusal(client)).code).equals('offline')
      expect(net.calls).deep.equals([])
      expect((await client.outboxSummary()).count).equals(0)
    })

    it('waits for the game’s own unsent writes, and for no other game’s', async function () {
      const answers: Record<string, Answer | undefined> = {
        ...routes('final'),
        '/games/g1/reopen': { body: answer },
        // A server that cannot take the queue's writes yet.
        ...Object.fromEntries(
          ['g1', 'g2'].map(id => [
            `/games/${id}/held`,
            { status: 503, body: { code: 'unavailable', message: 'Later' } }
          ])
        )
      }
      const { client, net } = await opened(answers)
      const queue = await openCacheStore(stores.get('usr_1')!)
      const hold = async (gameId: string): Promise<void> => {
        await queue.atomically(async tx => {
          await tx.enqueue({
            id: `row_${gameId}`,
            idempotencyKey: `key_${gameId}`,
            chain: `game:${gameId}`,
            method: 'POST',
            path: `/games/${gameId}/held`,
            body: '{}',
            dependsOn: [],
            gameId
          })
        })
      }
      await hold('g2')
      expect(
        (await client.reopenGame('g1', confirmed, 'key-1')).reopened
      ).equals(true)
      net.calls.length = 0
      await hold('g1')
      const refused = await refusal(client)
      expect(refused.code).equals('conflict')
      expect(refused.message).equals(
        'Changes on this device are still being sent. Try again in a moment.'
      )
      // Refused, or behind one that was: they stay until they are settled.
      for (const state of ['dead', 'parked']) {
        stores
          .get('usr_1')!
          .db.prepare('UPDATE outbox SET state = ? WHERE chain = ?')
          .run(state, 'game:g1')
        expect((await refusal(client)).message).equals(
          "The server stopped changes made on this device. Settle them on the game's page first."
        )
      }
      expect(net.calls).not.includes('/games/g1/reopen')
    })

    it('passes the call on for a client that keeps nothing', async function () {
      const net = server({ '/games/g1/reopen': { body: answer } })
      const client = clientOf(net.fetch)
      expect(await client.reopenGame('g1', confirmed)).deep.equals(answer)
      expect(net.calls).deep.equals(['/games/g1/reopen'])
    })
  })

  describe('the schedule set', function () {
    const game = (
      id: string,
      startAt: string | null,
      fields: Record<string, unknown> = {}
    ): Record<string, unknown> => ({
      ...(upcomingGame(id, 'tem_hawks', 'tem_owls') as Record<string, unknown>),
      startAt,
      ...fields
    })
    const ids = (page: { items: unknown[] }): string[] =>
      page.items.map(item => (item as { id: string }).id)
    const offline = (error: unknown): unknown => error
    const pages = (userId = 'usr_1'): Array<Record<string, unknown>> =>
      stores
        .get(userId)!
        .db.prepare(
          'SELECT scope, "window", cursor FROM schedule_pages ORDER BY scope, "window", cursor'
        )
        .all()
        .map(row => ({ ...row }))

    it('recognizes each schedule read, and leaves Home’s recent game and a lookup to the documents', function () {
      expect(scheduleReadOf('/events?paged=1&when=upcoming')).deep.equals({
        scope: 'me',
        window: 'upcoming',
        cursor: 'first',
        shape: 'DivisionGame',
        paged: true,
        cursorOnly: false
      })
      expect(scheduleReadOf('/events')).deep.include({
        scope: 'me',
        window: 'all',
        cursor: 'list',
        paged: false
      })
      expect(
        scheduleReadOf('/events?division=sea_1&paged=1&hasVideo=1&order=desc')
      ).deep.include({ scope: 'division:sea_1', window: 'all+videos+desc' })
      expect(
        scheduleReadOf('/teams/tem_1/games?paged=1&cursor=next%3A2')
      ).deep.include({
        scope: 'team:tem_1',
        cursor: 'next:2',
        shape: 'GameSummary',
        cursorOnly: true
      })
      // A public page is the group's, though it is a team's path.
      expect(
        scheduleReadOf('/teams/tem_1/games?public=1&paged=1')
      ).deep.include({ scope: 'group:tem_1', shape: 'PublicGame' })
      expect(
        scheduleReadOf('/divisions/sea_1/games?public=1&paged=1&when=past')
      ).deep.include({ scope: 'group:sea_1', window: 'past' })
      for (const path of [
        '/events?played=1&limit=1',
        '/events?externalId=x',
        '/events?when=recent',
        '/events?order=sideways',
        '/events?paged=1&hasVideo=true',
        '/events?division=a&division=b',
        '/events?division=',
        '/divisions/sea_1/games',
        '/teams/%E0%A4%A/games',
        '/teams/t/roster'
      ])
        expect(scheduleReadOf(path), path).equals(undefined)
      expect(scheduleWindow({ when: 'past', order: 'desc' })).equals(
        'past+desc'
      )
      expect(groupScope('x')).equals('group:x')
    })

    it('keeps each window of a division apart, and offline Past paints only past games', async function () {
      const past = [game('p1', '2026-01-01T18:00:00Z')]
      const upcoming = [game('u1', '2026-12-01T18:00:00Z')]
      const net = server({
        '/events?division=sea_1&paged=1&when=past&order=desc': {
          body: pageOf(past)
        },
        '/events?division=sea_1&paged=1&when=upcoming&order=asc': {
          body: pageOf(upcoming)
        }
      })
      const client = clientOf(net.fetch)
      client.openFor('usr_1')
      await client.divisionGamesPage('sea_1', { when: 'past', order: 'desc' })
      await client.divisionGamesPage('sea_1', {
        when: 'upcoming',
        order: 'asc'
      })
      net.offline = true
      expect(
        ids(
          await client.divisionGamesPage('sea_1', {
            when: 'past',
            order: 'desc'
          })
        )
      ).deep.equals(['p1'])
      expect(
        ids(
          await client.scheduleGames(
            divisionScope('sea_1'),
            'past+desc',
            asDivisionGame
          )
        )
      ).deep.equals(['p1'])
      // A division's game is not the person's Upcoming.
      expect(
        ids(await client.scheduleGames(ME_SCOPE, 'upcoming', asDivisionGame))
      ).deep.equals([])
    })

    it('answers a stored later page offline for its cursor, with its counts, cursors and anchor', async function () {
      const rows = [1, 2, 3, 4, 5].map(n =>
        game(`g${n}`, `2026-10-0${n}T18:00:00Z`)
      )
      const counts = {
        total: 5,
        upcoming: 5,
        withVideo: 0,
        videos: 0,
        newestDivisionId: null
      }
      const first = pageOf(rows, { limit: 2 }, { counts, anchorId: 'g1' })
      const second = pageOf(rows, { cursor: 'next:2', limit: 2 })
      const net = server({
        '/events?paged=1&when=upcoming&limit=2': { body: first },
        '/events?paged=1&when=upcoming&cursor=next%3A2&limit=2': {
          body: second
        }
      })
      const client = clientOf(net.fetch)
      client.openFor('usr_1')
      await client.gamesPage({ when: 'upcoming', limit: 2 })
      await client.gamesPage({ when: 'upcoming', cursor: 'next:2', limit: 2 })
      net.offline = true
      const later = await client.gamesPage({
        when: 'upcoming',
        cursor: 'next:2',
        limit: 2
      })
      expect(later).deep.equals(asPage(asDivisionGame)(second))
      const opened = await client.gamesPage({ when: 'upcoming', limit: 2 })
      expect(ids(opened)).deep.equals(['g1', 'g2', 'g3', 'g4'])
      expect(opened.counts).deep.equals(counts)
      expect(opened.anchorId).equals('g1')
      expect(opened.nextCursor).equals('next:4')
      expect(opened.prevCursor).equals(null)
    })

    it('joins a team’s cursor-only later page to its first page, back and forth, and paints it offline after it', async function () {
      const rows = [1, 2, 3, 4, 5, 6].map(n =>
        game(`g${n}`, `2026-10-0${n}T18:00:00Z`)
      )
      const first = pageOf(rows, { limit: 2 }, { anchorIndex: 2 })
      expect(ids(first)).deep.equals(['g2', 'g3', 'g4'])
      const routes: Record<string, Answer | undefined> = {
        '/teams/tem_hawks/games?paged=1&order=asc&around=next': { body: first },
        '/teams/tem_hawks/games?paged=1&cursor=next%3A4': {
          body: pageOf(rows, { cursor: 'next:4', limit: 2 })
        },
        '/teams/tem_hawks/games?paged=1&cursor=prev%3A1': {
          body: pageOf(rows, { cursor: 'prev:1', limit: 2 })
        }
      }
      const net = server(routes)
      const client = clientOf(net.fetch)
      client.openFor('usr_1')
      await client.teamGamesPage('tem_hawks', { around: 'next', order: 'asc' })
      await client.teamGamesPage('tem_hawks', { cursor: 'next:4' })
      await client.teamGamesPage('tem_hawks', { cursor: 'prev:1' })
      expect(pages().filter(row => row.scope === 'team:tem_hawks')).deep.equals(
        [
          {
            scope: 'team:tem_hawks',
            window: 'all+asc+around=next',
            cursor: 'first'
          },
          {
            scope: 'team:tem_hawks',
            window: 'all+asc+around=next',
            cursor: 'next:4'
          },
          {
            scope: 'team:tem_hawks',
            window: 'all+asc+around=next',
            cursor: 'prev:1'
          }
        ]
      )
      net.offline = true
      const painted = await client.scheduleGames(
        teamScope('tem_hawks'),
        'all+asc+around=next',
        asRawGame
      )
      expect(ids(painted)).deep.equals(['g1', 'g2', 'g3', 'g4', 'g5', 'g6'])
      expect(painted.nextCursor).equals(null)
      expect(
        ids(await client.teamGamesPage('tem_hawks', { cursor: 'next:4' }))
      ).deep.equals(['g5', 'g6'])
      // The person's Upcoming is not the team's.
      expect(
        ids(
          await client.scheduleGames(
            teamScope('tem_hawks'),
            'upcoming',
            asRawGame
          )
        )
      ).deep.equals([])
    })

    it('keeps a first page opened on the next game apart from one opened at the start, and one of another limit', async function () {
      const rows = [1, 2, 3, 4, 5, 6].map(n =>
        game(`g${n}`, `2026-10-0${n}T18:00:00Z`)
      )
      const net = server({
        '/teams/tem_hawks/games?paged=1&order=asc&around=next': {
          body: pageOf(rows, { limit: 2 }, { anchorIndex: 4 })
        },
        '/teams/tem_hawks/games?paged=1&order=asc': {
          body: pageOf(rows, { limit: 2 })
        },
        '/teams/tem_hawks/games?paged=1&order=asc&limit=4': {
          body: pageOf(rows, { limit: 4 })
        }
      })
      const client = clientOf(net.fetch)
      client.openFor('usr_1')
      const around = await client.teamGamesPage('tem_hawks', {
        around: 'next',
        order: 'asc'
      })
      const start = await client.teamGamesPage('tem_hawks', { order: 'asc' })
      const four = await client.teamGamesPage('tem_hawks', {
        order: 'asc',
        limit: 4
      })
      expect(ids(around)).not.deep.equals(ids(start))
      expect(ids(four)).not.deep.equals(ids(start))
      net.offline = true
      expect(
        ids(
          await client.teamGamesPage('tem_hawks', {
            around: 'next',
            order: 'asc'
          })
        )
      ).deep.equals(ids(around))
      expect(
        ids(await client.teamGamesPage('tem_hawks', { order: 'asc' }))
      ).deep.equals(ids(start))
      expect(
        ids(await client.teamGamesPage('tem_hawks', { order: 'asc', limit: 4 }))
      ).deep.equals(ids(four))
      expect(
        ids(
          (await storedSchedule(
            client,
            teamScope('tem_hawks'),
            { around: 'next', order: 'asc' },
            asRawGame
          ))!
        )
      ).deep.equals(ids(around))
    })

    it('keeps one row per game and shape: a team’s summary never replaces the person’s game', async function () {
      const net = server({
        '/events?paged=1&when=upcoming': {
          body: pageOf([game('g1', '2026-10-01T18:00:00Z')])
        },
        '/teams/tem_hawks/games?paged=1': {
          body: pageOf([{ id: 'g1', note: 'summary' }])
        },
        '/teams/tem_hawks/games?public=1&paged=1': {
          body: pageOf([{ id: 'g1', note: 'public' }])
        }
      })
      const client = clientOf(net.fetch)
      client.openFor('usr_1')
      await client.gamesPage({ when: 'upcoming' })
      await rawRead(client, '/teams/tem_hawks/games?paged=1')
      await rawRead(client, '/teams/tem_hawks/games?public=1&paged=1')
      const rows = stores
        .get('usr_1')!
        .db.prepare('SELECT shape, game_id FROM schedule_games ORDER BY shape')
        .all()
        .map(row => ({ ...row }))
      expect(rows).deep.equals([
        { shape: 'DivisionGame', game_id: 'g1' },
        { shape: 'GameSummary', game_id: 'g1' },
        { shape: 'PublicGame', game_id: 'g1' }
      ])
      const upcoming = await client.scheduleGames(
        ME_SCOPE,
        'upcoming',
        asRawGame
      )
      expect(upcoming.items[0]).not.property('note')
      expect(
        (await client.scheduleGames(groupScope('tem_hawks'), 'all', asRawGame))
          .items[0]
      ).property('note', 'public')
    })

    it('paints All, never read, from what Upcoming and Past stored, a game with no start last, and Videos from the games with one', async function () {
      const net = server({
        '/events?paged=1&when=upcoming': {
          body: pageOf([
            game('u1', '2026-12-01T18:00:00Z'),
            game('tbd', null),
            game('u2', '2026-12-05T18:00:00Z')
          ])
        },
        '/events?paged=1&when=past': {
          body: pageOf([
            game('p1', '2026-01-01T18:00:00Z', { videoCount: 2 }),
            game('p2', '2026-02-01T18:00:00Z')
          ])
        }
      })
      const client = clientOf(net.fetch)
      client.openFor('usr_1')
      expect(
        ids(await client.scheduleGames(ME_SCOPE, 'all', asDivisionGame))
      ).deep.equals([])
      await client.gamesPage({ when: 'upcoming' })
      await client.gamesPage({ when: 'past' })
      expect(
        ids(await client.scheduleGames(ME_SCOPE, 'all', asDivisionGame))
      ).deep.equals(['u2', 'u1', 'p2', 'p1', 'tbd'])
      net.offline = true
      expect(ids(await client.gamesPage({}))).deep.equals([
        'u2',
        'u1',
        'p2',
        'p1',
        'tbd'
      ])
      expect(ids(await client.gamesPage({ hasVideo: true }))).deep.equals([
        'p1'
      ])
      // A scope with nothing stored paints nothing.
      expect(
        ids(
          await client.scheduleGames(
            divisionScope('sea_9'),
            'all',
            asDivisionGame
          )
        )
      ).deep.equals([])
    })

    it('replaces a page with its next answer: a dropped game leaves, a changed score is the row, and nothing else is read', async function () {
      const ten = Array.from({ length: 10 }, (_, n) =>
        game(`g${n}`, `2026-10-${String(n + 10)}T18:00:00Z`)
      )
      const routes: Record<string, Answer | undefined> = {
        '/events?paged=1&when=upcoming': { body: pageOf(ten) },
        '/events?paged=1': { body: pageOf(ten) },
        '/events?paged=1&when=past': { body: pageOf([]) }
      }
      const net = server(routes)
      const client = clientOf(net.fetch)
      client.openFor('usr_1')
      await client.gamesPage({ when: 'upcoming' })
      expect(net.calls).deep.equals(['/events?paged=1&when=upcoming'])
      // All, entered with those ten stored, paints them and still reads.
      expect(
        ids(await client.scheduleGames(ME_SCOPE, 'all', asDivisionGame))
      ).length(10)
      const scored = [
        { ...ten[0], homeScore: 3, awayScore: 1, status: 'final' },
        ...ten.slice(2)
      ]
      routes['/events?paged=1'] = { body: pageOf(scored) }
      await client.gamesPage({})
      expect(net.calls.at(-1)).equals('/events?paged=1')
      const all = await client.scheduleGames(ME_SCOPE, 'all', asDivisionGame)
      expect(ids(all)).not.includes('g1')
      expect(all.items[0]).deep.include({ homeScore: 3, status: 'final' })
      // The same row: Upcoming's page shows the new score too.
      expect(
        (await client.scheduleGames(ME_SCOPE, 'upcoming', asDivisionGame))
          .items[0]
      ).deep.include({ homeScore: 3 })
      await client.gamesPage({ when: 'past' })
      expect(net.calls.at(-1)).equals('/events?paged=1&when=past')
      expect(
        stores
          .get('usr_1')!
          .db.prepare(
            "SELECT COUNT(*) AS n FROM schedule_games WHERE game_id = 'g0'"
          )
          .get()
      ).property('n', 1)
    })

    it('answers a team opened offline, and a team never opened has no games', async function () {
      const net = server({
        '/teams/tem_hawks/games?paged=1&order=asc&around=next': {
          body: pageOf([{ id: 'g1' }])
        }
      })
      const client = clientOf(net.fetch)
      client.openFor('usr_1')
      const read = async (teamId: string): Promise<unknown> =>
        await rawRead(
          client,
          `/teams/${teamId}/games?paged=1&order=asc&around=next`
        )
      await read('tem_hawks')
      net.offline = true
      expect(await read('tem_hawks')).deep.include({ items: [{ id: 'g1' }] })
      expect(await read('tem_owls')).deep.include({ items: [] })
      expect(
        stores
          .get('usr_1')!
          .db.prepare(
            "SELECT COUNT(*) AS n FROM schedule_pages WHERE scope = 'team:tem_owls'"
          )
          .get()
      ).property('n', 0)
    })

    it('answers a whole list a server error refused with that error, not the store', async function () {
      const net = server({ '/events?when=past': { body: [game('p1', null)] } })
      const client = clientOf(net.fetch)
      client.openFor('usr_1')
      await client.games({ when: 'past' })
      const failing = server({
        '/events?when=past': {
          status: 500,
          body: { code: 'internal', message: 'x' }
        }
      })
      const other = new CachingClient({
        baseUrl: 'http://x/api/v1',
        fetch: failing.fetch,
        openCache: async () => await openCacheStore(stores.get('usr_1')!)
      })
      other.openFor('usr_1')
      let failure: unknown
      await other.games({ when: 'past' }).catch((error: unknown) => {
        failure = offline(error)
      })
      expect(failure).property('code', 'internal')
      net.offline = true
      expect(await client.games({ when: 'past' })).length(1)
    })

    it('upgrades the schedule lists an older build stored, once, and leaves the documents', async function () {
      const executor = nodeSqliteExecutor(join(dir, 'legacy.sqlite'))
      const legacy = await openCacheStore(executor)
      await legacy.store(GAMES_UPCOMING_PAGE, {
        body: JSON.stringify(
          pageOf([game('u1', '2026-12-01T18:00:00Z')], {}, { anchorId: 'u1' })
        ),
        revision: '0',
        serverDigest: null
      })
      await legacy.store(GAMES_VIDEOS_PAGE, {
        body: JSON.stringify(
          pageOf([game('p1', '2026-01-01T18:00:00Z', { videoCount: 1 })])
        ),
        revision: '0',
        serverDigest: null
      })
      await legacy.store(GAMES_PAST, {
        body: JSON.stringify([game('p1', '2026-01-01T18:00:00Z')]),
        revision: '0',
        serverDigest: null
      })
      await legacy.store(GAMES_ALL, {
        body: '"not a list"',
        revision: '0',
        serverDigest: null
      })
      // The tables did not exist when those were stored.
      executor.db.exec('DROP TABLE schedule_games; DROP TABLE schedule_pages')
      const net = server({})
      net.offline = true
      const client = new CachingClient({
        baseUrl: 'http://x/api/v1',
        fetch: net.fetch,
        openCache: async () => await openCacheStore(executor)
      })
      client.openFor('usr_1')
      const upcoming = await client.gamesPage({ when: 'upcoming' })
      expect(ids(upcoming)).deep.equals(['u1'])
      expect(upcoming.anchorId).equals('u1')
      expect(ids(await client.gamesPage({ hasVideo: true }))).deep.equals([
        'p1'
      ])
      expect(ids({ items: await client.games({ when: 'past' }) })).deep.equals([
        'p1'
      ])
      expect(await client.cached(GAMES_UPCOMING_PAGE, raw => raw)).not.equals(
        undefined
      )
      // Once: what the older build left is not read into the set again.
      await legacy.store(GAMES_UPCOMING_PAGE, {
        body: JSON.stringify(pageOf([game('u9', null)])),
        revision: '0',
        serverDigest: null
      })
      await openCacheStore(executor)
      expect(ids(await client.gamesPage({ when: 'upcoming' }))).deep.equals([
        'u1'
      ])
    })
  })

  describe('screen reads', function () {
    const read = rawRead

    it('answers Home, a team, a division, a league, a game and its plays offline once their screens read them', async function () {
      const home = { teams: [], divisions: [], leagues: [] }
      const routes: Record<string, Answer | undefined> = {
        '/me/home': { body: home },
        '/teams/tem_hawks': { body: { id: 'tem_hawks' } },
        '/divisions/sea_1/teams': { body: [] },
        '/leagues/lea_1': { body: { id: 'lea_1' } },
        '/games/g1/events': {
          body: { plays: [], lineupsDigest: 'l1', playsDigest: 'p1' }
        }
      }
      const net = server(routes)
      const client = clientOf(net.fetch)
      client.openFor('usr_1')
      await client.home()
      for (const path of Object.keys(routes).slice(1)) await read(client, path)
      const keys = (
        stores
          .get('usr_1')!
          .db.prepare('SELECT key FROM documents ORDER BY key')
          .all() as Array<{ key: string }>
      ).map(row => row.key)
      // A mapped read keeps its short key; the rest are their paths.
      expect(keys).deep.equals([
        '/divisions/sea_1/teams',
        '/leagues/lea_1',
        '/teams/tem_hawks',
        'events.g1',
        'home.lists'
      ])
      net.offline = true
      expect(await client.home()).deep.include({ teams: [] })
      for (const path of Object.keys(routes).slice(1))
        expect(await read(client, path), path).deep.equals(routes[path]!.body)
    })

    it('stores no stream, playback, clock, session or chat sync read, and keeps the chat list', async function () {
      const paths = [
        '/games/g1/live-streams',
        '/games/g1/stream-access',
        '/chat/devices',
        '/chat/conversations/c1/log?after=2',
        '/live',
        '/videos/v1/playback',
        '/time',
        '/auth/me'
      ]
      const net = server({
        ...Object.fromEntries(paths.map(path => [path, { body: { a: 1 } }])),
        '/chat/conversations': { body: [] }
      })
      const client = clientOf(net.fetch)
      client.openFor('usr_1')
      for (const path of paths) await read(client, path)
      await read(client, '/chat/conversations')
      const keys = (
        stores
          .get('usr_1')!
          .db.prepare('SELECT key FROM documents')
          .all() as Array<{ key: string }>
      ).map(row => row.key)
      expect(keys).deep.equals(['/chat/conversations'])
      net.offline = true
      for (const path of paths) {
        let failure: unknown
        await read(client, path).catch((error: unknown) => {
          failure = error
        })
        expect(failure, path).property('code', 'offline')
      }
    })

    it('reads roles from the network while a row is stored', async function () {
      const routes: Record<string, Answer | undefined> = {
        '/me/roles': { body: { teams: {} } }
      }
      const net = server(routes)
      const client = clientOf(net.fetch)
      client.openFor('usr_1')
      await client.myRoles()
      // A group was created: the next read is the server's.
      routes['/me/roles'] = { body: { teams: { tem_new: ['admin'] } } }
      expect(await client.myRoles()).deep.include({
        teams: { tem_new: ['admin'] }
      })
    })

    it('reads the server for the outbox while a queued write holds the row, and records its body beside the phone’s, keeping the digest the write is built on', async function () {
      const routes: Record<string, Answer | undefined> = {
        '/games/g1/lineups': {
          body: { away: 'server', home: 'server', digest: 'd9' }
        },
        '/games/g2/lineups': {
          body: { away: 'server', home: 'server', digest: 'd2' }
        },
        '/games/g3/lineups': {
          status: 404,
          body: { code: 'notFound', message: 'Gone' }
        },
        '/time': { body: { now: 1 } }
      }
      const net = server(routes)
      const client = clientOf(net.fetch)
      client.openFor('usr_1')
      await client.cached('none', raw => raw)
      const db = stores.get('usr_1')!.db
      db.prepare(
        "INSERT INTO documents (key, body, revision, server_digest, pending) VALUES ('lineups.g1', ?, '0', 'd4', 1)"
      ).run(JSON.stringify({ mine: true }))
      db.prepare(
        "INSERT INTO documents (key, body, revision, server_digest, pending) VALUES ('lineups.g3', '{}', '0', null, 0)"
      ).run()
      expect(await client.serverRead('/games/g1/lineups')).deep.include({
        digest: 'd9'
      })
      expect(net.calls).deep.equals(['/games/g1/lineups'])
      expect(
        db
          .prepare(
            "SELECT body, server_digest, server_body, pending FROM documents WHERE key = 'lineups.g1'"
          )
          .get()
      ).deep.include({
        body: '{"mine":true}',
        // The digest the queued write is built on stays (3.harness-review.3).
        server_digest: 'd4',
        server_body: JSON.stringify(routes['/games/g1/lineups']!.body),
        pending: 1
      })
      // With no queued write, the server's body is the row.
      await client.serverRead('/games/g2/lineups')
      expect(await client.cached('lineups.g2', raw => raw)).deep.include({
        digest: 'd2'
      })
      // Gone on the server: the phone's copy goes too.
      let failure: unknown
      await client.serverRead('/games/g3/lineups').catch((error: unknown) => {
        failure = error
      })
      expect(failure).property('code', 'notFound')
      expect(await client.cached('lineups.g3', raw => raw)).equals(undefined)
      // A read the phone never keeps is only the server's answer.
      expect(await client.serverRead('/time')).deep.equals({ now: 1 })
      await client.signedOut()
      expect(await client.serverRead('/time')).deep.equals({ now: 1 })
    })

    it('still paints Home on a phone that only has the stored home lists', async function () {
      const net = server({
        '/me/home': {
          body: {
            teams: [
              { ...team('tem_hawks', 'Hawks'), direct: true, source: 'member' }
            ],
            divisions: [],
            leagues: []
          }
        }
      })
      const client = clientOf(net.fetch)
      client.openFor('usr_1')
      await client.home()
      stores.get('usr_1')!.db.close()
      net.offline = true
      const cold = clientOf(net.fetch)
      cold.openFor('usr_1')
      expect(
        (await cold.cached('home.lists', raw => raw as { teams: unknown[] }))
          ?.teams
      ).length(1)
      expect(
        (await cold.scheduleGames(ME_SCOPE, 'upcoming', asDivisionGame)).items
      ).deep.equals([])
    })
  })

  it('answers a team’s brief read offline from its whole one, and forgets both when it is gone', async function () {
    const WHOLE = '/teams/tem_1'
    const BRIEF = `${WHOLE}?view=brief`
    const whole = { group: { id: 'tem_1' }, games: ['g'] }
    const routes: Record<string, Answer> = { [WHOLE]: { body: whole } }
    const net = server(routes)
    const client = clientOf(net.fetch)
    client.openFor('usr_1')
    const stored = async (key: string): Promise<unknown> =>
      await client.cached(key, raw => raw)
    await rawRead(client, WHOLE)
    net.offline = true
    expect(await rawRead(client, BRIEF)).deep.equals(whole)
    net.offline = false
    const brief = { group: { id: 'tem_1' } }
    routes[BRIEF] = { body: brief }
    await rawRead(client, BRIEF)
    expect(await stored(BRIEF)).deep.equals(brief)
    expect(await stored(WHOLE)).deep.equals(whole)
    for (const gone of [BRIEF, WHOLE]) {
      routes[WHOLE] = { body: whole }
      routes[BRIEF] = { body: brief }
      await rawRead(client, WHOLE)
      await rawRead(client, BRIEF)
      routes[gone] = {
        status: 404,
        body: { code: 'notFound', message: 'Gone' }
      }
      await rawRead(client, gone).catch(() => undefined)
      expect(await stored(WHOLE), gone).equals(undefined)
      expect(await stored(BRIEF), gone).equals(undefined)
    }
  })

  describe('one stored copy of a division', function () {
    const WHOLE = '/divisions/sea_1'
    const BRIEF = `${WHOLE}?view=brief`
    const brief = (
      name: string,
      canSeePeople = true
    ): Record<string, unknown> => ({
      group: { id: 'sea_1', name },
      parents: [],
      canSeePeople
    })
    const whole = (
      name: string,
      canViewPrivate = true
    ): Record<string, unknown> => ({
      ...brief(name, canViewPrivate),
      games: ['g'],
      canViewPrivate
    })
    const stored = async (
      client: CachingClient,
      key: string
    ): Promise<unknown> => await client.cached(key, raw => raw)
    const settle = async (): Promise<void> => {
      await new Promise(resolve => setTimeout(resolve, 20))
    }

    it('reads the whole one once for a member’s page, then keeps it with each brief answer', async function () {
      const routes = {
        [BRIEF]: { body: brief('12U') },
        [WHOLE]: { body: whole('12U') }
      }
      const net = server(routes)
      const client = clientOf(net.fetch)
      client.openFor('usr_1')
      // The two reads of one opening ask for it once between them.
      await Promise.all([rawRead(client, BRIEF), rawRead(client, BRIEF)])
      await settle()
      expect(net.calls.filter(path => path === WHOLE)).lengthOf(1)
      expect(await stored(client, WHOLE)).deep.equals(whole('12U'))
      routes[BRIEF].body = brief('12U Gold')
      expect(await rawRead(client, BRIEF)).deep.equals(brief('12U Gold'))
      await settle()
      expect(net.calls.filter(path => path === WHOLE)).lengthOf(1)
      // Its newest name, and the rest as it was: one copy.
      expect(await stored(client, WHOLE)).deep.equals(whole('12U Gold'))
      expect(await stored(client, BRIEF)).equals(undefined)
      net.offline = true
      expect(await rawRead(client, WHOLE)).deep.equals(whole('12U Gold'))
    })

    it('answers a brief read offline from the whole one, newer than a brief one it had', async function () {
      const routes: Record<string, Answer> = {
        [BRIEF]: { body: brief('12U') },
        [WHOLE]: { status: 500, body: { error: 'internal' } }
      }
      const net = server(routes)
      const client = clientOf(net.fetch)
      client.openFor('usr_1')
      // The whole one did not come: the brief one is what the phone has.
      await rawRead(client, BRIEF)
      await settle()
      expect(await stored(client, BRIEF)).deep.equals(brief('12U'))
      routes[WHOLE] = { body: whole('12U Gold') }
      await rawRead(client, WHOLE)
      net.offline = true
      const calls = net.calls.length
      expect(await rawRead(client, BRIEF)).deep.equals(whole('12U Gold'))
      await settle()
      // An answer from the phone's own copy asks for nothing more.
      expect(net.calls.length).equals(calls + 1)
    })

    it('reads again a whole one from before this person belonged to it', async function () {
      const routes = {
        [BRIEF]: { body: brief('12U') },
        [WHOLE]: { body: whole('12U', false) }
      }
      const net = server(routes)
      const client = clientOf(net.fetch)
      client.openFor('usr_1')
      await rawRead(client, WHOLE)
      routes[WHOLE].body = whole('12U')
      await rawRead(client, BRIEF)
      await settle()
      expect(await stored(client, WHOLE)).deep.equals(whole('12U'))
    })

    it('reads again a whole one from before this person left it', async function () {
      const routes = {
        [BRIEF]: { body: brief('12U', false) },
        [WHOLE]: { body: { ...whole('12U'), canManage: true } }
      }
      const net = server(routes)
      const client = clientOf(net.fetch)
      client.openFor('usr_1')
      await rawRead(client, WHOLE)
      const now = { ...whole('12U', false), canManage: false }
      routes[WHOLE].body = now
      await rawRead(client, BRIEF)
      await settle()
      expect(await stored(client, WHOLE)).deep.equals(now)
      // The two agree again: a brief answer is written in, with no read.
      routes[BRIEF].body = brief('12U Gold', false)
      const calls = net.calls.length
      await rawRead(client, BRIEF)
      await settle()
      expect(net.calls.length).equals(calls + 1)
      expect(await stored(client, WHOLE)).deep.equals({
        ...now,
        ...brief('12U Gold', false)
      })
    })

    it('keeps no copy that says a person who left belongs, though the whole read fails', async function () {
      const routes: Record<string, Answer> = {
        [BRIEF]: { body: brief('12U', false) },
        [WHOLE]: { body: { ...whole('12U'), canManage: true } }
      }
      const net = server(routes)
      const client = clientOf(net.fetch)
      client.openFor('usr_1')
      await rawRead(client, WHOLE)
      routes[WHOLE] = { status: 500, body: { error: 'internal' } }
      await rawRead(client, BRIEF)
      await settle()
      expect(net.calls.filter(path => path === WHOLE)).lengthOf(2)
      expect(await stored(client, WHOLE)).equals(undefined)
      net.offline = true
      expect(await rawRead(client, BRIEF)).deep.equals(brief('12U', false))
    })

    for (const [name, second] of [
      ['reads it again', { body: whole('12U', false) }],
      [
        'keeps the brief one when that read fails',
        { status: 500, body: { error: 'internal' } }
      ]
    ] as Array<[string, Answer]>)
      it(`keeps no whole one answered before this person left and landed after: ${name}`, async function () {
        const routes: Record<string, Answer> = {
          [BRIEF]: { body: brief('12U') },
          [WHOLE]: { body: { ...whole('12U'), canManage: true } }
        }
        const net = server(routes)
        let release = (): void => undefined
        const held = new Promise<void>(resolve => {
          release = resolve
        })
        let first = true
        const client = clientOf((async (url: string, init?: RequestInit) => {
          const answer = await net.fetch(url, init)
          if (first && String(url).endsWith(WHOLE)) {
            first = false
            await held
          }
          return answer
        }) as typeof fetch)
        client.openFor('usr_1')
        await rawRead(client, BRIEF)
        await settle()
        // Answered as a member; he is removed while it is on its way.
        routes[BRIEF] = { body: brief('12U', false) }
        routes[WHOLE] = second
        await rawRead(client, BRIEF)
        await settle()
        expect(net.calls.filter(path => path === WHOLE)).lengthOf(1)
        release()
        await settle()
        expect(net.calls.filter(path => path === WHOLE)).lengthOf(2)
        const left = second.status == null
        expect(await stored(client, WHOLE)).deep.equals(
          left ? whole('12U', false) : undefined
        )
        net.offline = true
        expect(await rawRead(client, BRIEF)).deep.equals(
          left ? whole('12U', false) : brief('12U', false)
        )
      })

    it('reads the whole one for a second person while the first one’s is still out', async function () {
      const net = server({
        [BRIEF]: { body: brief('12U') },
        [WHOLE]: { body: whole('12U') }
      })
      let release = (): void => undefined
      const held = new Promise<void>(resolve => {
        release = resolve
      })
      let first = true
      const client = clientOf((async (url: string, init?: RequestInit) => {
        const answer = await net.fetch(url, init)
        if (first && String(url).endsWith(WHOLE)) {
          first = false
          await held
        }
        return answer
      }) as typeof fetch)
      client.openFor('usr_1')
      await rawRead(client, BRIEF)
      await settle()
      client.openFor('usr_2')
      await rawRead(client, BRIEF)
      await settle()
      expect(net.calls.filter(path => path === WHOLE)).lengthOf(2)
      expect(await stored(client, WHOLE)).deep.equals(whole('12U'))
      release()
      await settle()
    })

    it('forgets both once the server says the division is gone', async function () {
      const routes: Record<string, Answer | undefined> = {
        [WHOLE]: { body: whole('12U') }
      }
      const client = clientOf(server(routes).fetch)
      client.openFor('usr_1')
      await rawRead(client, WHOLE)
      const refused = await rawRead(client, BRIEF).catch(
        (error: unknown) => error
      )
      expect(refused).instanceOf(Error)
      expect(await stored(client, WHOLE)).equals(undefined)
      // The other way round: the brief one came, and the whole one is gone.
      routes[BRIEF] = { body: brief('12U') }
      routes[WHOLE] = undefined
      await rawRead(client, BRIEF)
      await settle()
      expect(await stored(client, BRIEF)).equals(undefined)
    })
  })

  describe('the outbox’s rebuild of a queued save', function () {
    const log: SessionLog = {
      actions: [{ type: 'pitch', call: 'B' }],
      times: [null]
    }
    /** The client's queue option, as the outbox calls it. */
    const rebuildOf = (
      client: CachingClient
    ): NonNullable<OutboxOptions['rebuildEvents']> =>
      (client as unknown as { outbox: { options: OutboxOptions } }).outbox
        .options.rebuildEvents!

    async function served(
      detail: Record<string, unknown>
    ): Promise<CachingClient> {
      const roster = (first: number): unknown[] =>
        Array.from({ length: 9 }, (_, i) => ({
          ...(rosterEntry(first + i) as object),
          gumboId: first + i
        }))
      const net = server({
        '/games/g1': { body: detail },
        '/teams/away/roster': { body: roster(101) },
        '/teams/home/roster': { body: roster(201) },
        '/teams/away/default-lineup': {
          body: { lineup: null, fromGameId: null, setAt: null }
        },
        '/teams/home/default-lineup': {
          body: { lineup: null, fromGameId: null, setAt: null }
        },
        '/games/g1/events': { body: { plays: [], currentPlay: null } }
      })
      const client = clientOf(net.fetch)
      client.openFor('usr_1')
      // The phone's copies the rebuild reads, as the scoring screen left them.
      for (const path of [
        '/games/g1',
        '/teams/away/roster',
        '/teams/home/roster'
      ])
        await rawRead(client, path)
      return client
    }

    it('folds with the rules it is given, else the phone’s copy’s, and posts none when neither has any', async function () {
      const iprideC = softballGame({ homeRunLimit: 1 })
      const iprideA = softballGame({ homeRunLimit: 5 })
      const ruled = await served({ ...gameFixture, rules: iprideC })
      const given = await rebuildOf(ruled)('g1', log, undefined, iprideA)
      expect(given?.rules).deep.equals(iprideA)
      expect(given?.currentPlay?.playEvents).length(1)
      expect((await rebuildOf(ruled)('g1', log, undefined))?.rules).deep.equals(
        iprideC
      )
      const bare = await served({ ...gameFixture })
      const unruled = await rebuildOf(bare)('g1', log, undefined)
      expect(unruled).not.equals(null)
      expect(unruled).not.to.have.property('rules')
    })
  })
})

describe('document keys', function () {
  it('names exactly the GETs the phone keeps', function () {
    expect(documentKeyOf('/me/home')).equals('home.lists')
    expect(documentKeyOf('/me/account/age')).equals('me.age')
    expect(documentKeyOf('/teams')).equals('home.teams')
    expect(documentKeyOf('/users?guardedBy=me')).equals('home.guarded')
    expect(documentKeyOf('/events?played=1&limit=1')).equals('home.recent')
    // Any other GET is its path; the schedule reads are routed before this.
    expect(documentKeyOf('/events?externalId=x')).equals('/events?externalId=x')
    expect(documentKeyOf('/teams/t')).equals('/teams/t')
    expect(documentKeyOf('/teams/tem%2F1/roster')).equals(rosterKey('tem/1'))
    expect(documentKeyOf('/teams/t/roster?includeFullNames=true')).equals(
      'roster.full.t'
    )
    expect(documentKeyOf('/teams/t/default-lineup')).equals('defaultLineup.t')
    expect(documentKeyOf('/games/g')).equals('game.g')
    expect(documentKeyOf('/games/g/events')).equals('events.g')
    expect(documentKeyOf('/games/%E0%A4%A/lineups')).equals(undefined)
    expect(documentKeyOf('/games/g/dj')).equals('/games/g/dj')
    for (const path of [
      '/auth/me',
      '/health',
      '/time',
      '/live',
      '/me/builds',
      '/me/api-keys',
      '/me/api-keys?areas=account,venue',
      '/users?poolLeague=league&poolRole=player&registrationFirstName=Rod&registrationLastName=Carew',
      '/USERS/?registration%4castName=Carew',
      '/leagues/league/player-registrations/player',
      '/leagues/league/player-registrations/player/',
      '/LEAGUES/league/PLAYER-REGISTRATIONS/player/?view=private',
      // Children on no team, some with their ratings.
      '/seasons/s/players',
      '/seasons/s/players?limit=100&forDraft=d',
      '/users?forSeason=s&q=Aaron',
      '/users?q=Aaron&poolLeague=league&poolRole=player',
      '/leagues/league/assessments/a',
      '/leagues/league/assessments/a/results?assessor=me',
      '/leagues/league/assessments/a/people?role=player',
      '/leagues/league/drafts/d',
      '/leagues/league/drafts/d?since=token',
      '/leagues/league/drafts/d/choices?kind=player',
      '/videos/v1/playback',
      '/videos/v1/wall-timeline?from=1',
      '/games/g/scoreboard-timeline',
      '/games/g/live-streams',
      '/games/g/stream-access',
      '/chat/devices',
      '/chat/me/keys',
      '/chat/conversations/c1/log?after=4',
      '/chat/conversations/c1/epochs?after=1',
      // One-shot answers, and a place search's billing session.
      '/oauth/approvals/h1',
      '/oauth/approve/u1/details',
      '/join/CODE1',
      '/join/CODE1/email-code',
      '/locations?query=fen&session=s1',
      '/locations/p1?session=s1',
      // A coaching plan's column, read only while its inning lasts.
      '/games/g/plans/t/innings/3'
    ]) {
      expect(networkOnly(path), path).equals(true)
      expect(documentKeyOf(path), path).equals(undefined)
    }
    expect(documentKeyOf('/chat/conversations')).equals('/chat/conversations')
    expect(documentKeyOf('/chat/conversations/c1/messages?after=3')).equals(
      '/chat/conversations/c1/messages?after=3'
    )
    // Neither a season nor its lists of assessments and drafts name a player.
    for (const path of [
      '/seasons/s',
      '/seasons?league=league&limit=20&offset=0',
      '/leagues/league/assessments?season=s',
      '/leagues/league/drafts?season=s'
    ])
      expect(documentKeyOf(path), path).equals(path)
    // The whole plan is answered only to a team's coaches, and kept.
    expect(networkOnly('/games/g/plans')).equals(false)
    expect(fallbackKeyOf('roster.full.t')).equals('roster.t')
    expect(fallbackKeyOf('roster.t')).equals(undefined)
    expect(fallbackKeyOf('/divisions/d?view=brief')).equals('/divisions/d')
    expect(fallbackKeyOf('/teams/t?view=brief')).equals('/teams/t')
    for (const key of [
      '/divisions/d',
      '/teams/t',
      '/teams/t/games?view=brief',
      '/leagues/l?view=brief',
      '/divisions/d/teams?view=brief'
    ])
      expect(fallbackKeyOf(key), key).equals(undefined)
  })
  it('tells only an event location’s mapUnavailable answer as a map outage', function () {
    const outage = { latitude: null, longitude: null, mapUnavailable: true }
    expect(isProviderOutage('/events/e1/location', outage)).equals(true)
    expect(
      isProviderOutage('/events/e1/location', {
        ...outage,
        mapUnavailable: false
      })
    ).equals(false)
    expect(
      isProviderOutage('/events/e1/location', { latitude: 1, longitude: 2 })
    ).equals(false)
    expect(isProviderOutage('/events/e1/location', null)).equals(false)
    expect(isProviderOutage('/events/e1/location', 'mapUnavailable')).equals(
      false
    )
    expect(isProviderOutage('/events/e1/info', outage)).equals(false)
    expect(isProviderOutage('/events/e1/location?x=1', outage)).equals(false)
  })
  it('keeps a stored event point through an outage only for the text both were resolved from (3.harness-review.1)', function () {
    const outage = { mapUnavailable: true, resolvedFrom: 'Harbor Field' }
    const stored = (body: unknown): string => JSON.stringify(body)
    expect(
      keepsPointThrough(
        stored({ latitude: 1, resolvedFrom: 'Harbor Field' }),
        outage
      )
    ).equals(true)
    expect(
      keepsPointThrough(
        stored({ latitude: 1, resolvedFrom: 'Bay Field' }),
        outage
      )
    ).equals(false)
    expect(keepsPointThrough(stored({ latitude: 1 }), outage)).equals(false)
    expect(
      keepsPointThrough(stored({ latitude: 1 }), { mapUnavailable: true })
    ).equals(false)
    expect(keepsPointThrough(stored(null), outage)).equals(false)
    expect(
      keepsPointThrough(stored({ resolvedFrom: 'Harbor Field' }), null)
    ).equals(false)
    expect(keepsPointThrough('not json', outage)).equals(false)
  })
})

describe('the web client', function () {
  it('has no cached documents', async function () {
    const client = new TeamStationClient({ baseUrl: '/api/v1' })
    expect(await client.cached('home.teams', raw => raw)).equals(undefined)
    // The web stores no schedule: an empty page, which no screen paints.
    expect(
      await client.scheduleGames('me', 'upcoming', raw => raw)
    ).deep.equals({
      items: [],
      nextCursor: null,
      prevCursor: null,
      anchorId: null,
      counts: null
    })
  })
})
