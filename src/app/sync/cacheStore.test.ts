import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'

import { userIdOfGumbo } from '../../common/userId'
import { nodeSqliteExecutor } from '../../test/nodeSqliteExecutor'
import {
  cacheFileName,
  type CacheTransaction,
  madeByUserId,
  madeIdsOf,
  NO_PLAYERS_MADE,
  openCacheStore,
  QUERY_DOCUMENTS_KEPT,
  type SchedulePageMeta
} from './cacheStore'

describe('the phone document cache', function () {
  let dir: string
  beforeEach(function () {
    dir = mkdtempSync(join(tmpdir(), 'teamstation-cache-'))
  })
  afterEach(function () {
    rmSync(dir, { recursive: true, force: true })
  })

  it('names a bounded file for the exact user and API origin', function () {
    const name = cacheFileName('usr_42', 'https://api.example.test/api/v1')
    expect(name).matches(/^teamstation-v2-[a-f0-9]{64}-[a-f0-9]{64}\.sqlite$/)
    expect(cacheFileName('usr_42', 'https://API.example.test:443/')).equals(
      name
    )
    expect(cacheFileName('usr_42', 'https://other.example.test')).not.equals(
      name
    )
    expect(cacheFileName('usr_43', 'https://api.example.test')).not.equals(name)
    expect(cacheFileName('a/b c', 'https://api.example.test')).not.equals(
      cacheFileName('a_b_c', 'https://api.example.test')
    )
  })

  it('purges legacy Tess conversations on the first open only, never scanning the documents again', async function () {
    const path = join(dir, 'purge.sqlite')
    const first = nodeSqliteExecutor(path)
    await (await openCacheStore(first)).close()
    // An older client's file: a stored conversation, and no purge recorded.
    const legacy = nodeSqliteExecutor(path)
    const insert = legacy.db.prepare(
      'INSERT INTO documents (key,body,server_body,revision) VALUES (?,?,?,?)'
    )
    for (const key of ['/me/tess', '/ME/Tess/?older=2', '/me/tessera'])
      insert.run(key, '{}', '{}', 'old')
    legacy.db.exec('PRAGMA user_version = 0')
    await legacy.close()
    const keys = (executor: ReturnType<typeof nodeSqliteExecutor>): unknown =>
      executor.db
        .prepare('SELECT key FROM documents ORDER BY key')
        .all()
        .map(row => row.key)
    const upgraded = nodeSqliteExecutor(path)
    await (await openCacheStore(upgraded)).close()
    const reread = nodeSqliteExecutor(path)
    expect(keys(reread)).deep.equals(['/me/tessera'])
    // Written after the purge, as a stale page would: left for the reader's own
    // network-only rule, since a later open runs no scan of the documents.
    reread.db
      .prepare(
        'INSERT INTO documents (key,body,server_body,revision) VALUES (?,?,?,?)'
      )
      .run('/me/tess', '{}', '{}', 'late')
    await reread.close()
    const seen: string[] = []
    const watched = nodeSqliteExecutor(path)
    const store = await openCacheStore({
      ...watched,
      transaction: async work =>
        await watched.transaction(
          async tx =>
            await work({
              execute: async (sql, params) => {
                seen.push(sql)
                return await tx.execute(sql, params)
              }
            })
        )
    })
    await store.close()
    expect(seen.some(sql => sql.includes('DELETE FROM documents'))).equals(
      false
    )
    const after = nodeSqliteExecutor(path)
    expect(keys(after)).deep.equals(['/me/tess', '/me/tessera'])
    await after.close()
  })

  it('stores an answer with its revision and digest, and replaces it with the next', async function () {
    const store = await openCacheStore(
      nodeSqliteExecutor(join(dir, 'one.sqlite'))
    )
    expect(await store.read('home.teams')).equals(undefined)
    const first = { body: '[1]', revision: '3', serverDigest: null }
    expect(await store.store('home.teams', first)).deep.equals({
      ...first,
      pending: false,
      serverBody: '[1]'
    })
    await store.store('home.teams', {
      body: '[2]',
      revision: '4',
      serverDigest: 'd1'
    })
    expect(await store.read('home.teams')).deep.equals({
      body: '[2]',
      revision: '4',
      serverDigest: 'd1',
      pending: false,
      serverBody: '[2]'
    })
    await store.close()
  })

  it('keeps only the newest documents of one path with a query, never a pending one or a short key', async function () {
    let clock = 1000
    const executor = nodeSqliteExecutor(join(dir, 'bounded.sqlite'))
    const store = await openCacheStore(executor, { now: () => clock })
    const doc = { body: '[]', revision: '0', serverDigest: null }
    await store.store('/users?q=pending', doc)
    executor.db.exec(
      "UPDATE documents SET pending = 1 WHERE key = '/users?q=pending'"
    )
    await store.store('home.teams', doc)
    await store.store('/teams/t1', doc)
    // A different path's queries are counted on their own.
    await store.store('/users_x?q=other', doc)
    const words = Array.from(
      { length: QUERY_DOCUMENTS_KEPT + 5 },
      (_, n) => `/users?q=${'a'.repeat(n + 1)}`
    )
    for (const key of words) {
      clock += 1
      await store.store(key, doc)
    }
    // Stored again: the oldest word is now the newest.
    clock += 1
    await store.storeServer(words[0], doc)
    const kept = executor.db
      .prepare("SELECT key FROM documents WHERE key LIKE '/users?%'")
      .all()
      .map(row => String(row.key))
      .sort()
    expect(kept).deep.equals(
      [words[0], ...words.slice(6), '/users?q=pending'].sort()
    )
    expect(kept).length(QUERY_DOCUMENTS_KEPT + 1)
    for (const key of ['home.teams', '/teams/t1', '/users_x?q=other'])
      expect(await store.read(key), key).not.equals(undefined)
    await store.close()
  })

  it('keeps a pending document over a server answer', async function () {
    const executor = nodeSqliteExecutor(join(dir, 'pending.sqlite'))
    const store = await openCacheStore(executor)
    await store.store('lineups.g1', {
      body: '{"mine":true}',
      revision: '5',
      serverDigest: 'local-1'
    })
    executor.db.exec(
      "UPDATE documents SET pending = 1 WHERE key = 'lineups.g1'"
    )
    const kept = await store.store('lineups.g1', {
      body: '{"server":true}',
      revision: '6',
      serverDigest: 'd2'
    })
    expect(kept).deep.equals({
      body: '{"mine":true}',
      revision: '5',
      serverDigest: 'local-1',
      pending: true,
      serverBody: '{"mine":true}'
    })
    // The server's own answer is recorded beside the pending body; the
    // digest the phone's writes are built on stays (3.harness-review.3).
    expect(
      await store.storeServer('lineups.g1', {
        body: '{"server":true}',
        revision: '6',
        serverDigest: 'd2'
      })
    ).deep.equals({
      body: '{"mine":true}',
      revision: '5',
      serverDigest: 'local-1',
      pending: true,
      serverBody: '{"server":true}'
    })
    // A local write leaves the server's body as it was.
    await store.atomically(async tx => {
      await tx.write('lineups.g1', {
        body: '{"mine":2}',
        revision: '5',
        serverDigest: 'd2',
        pending: true
      })
    })
    expect(await store.read('lineups.g1')).deep.include({
      body: '{"mine":2}',
      serverBody: '{"server":true}'
    })
    // With no queued write, the server's answer is the body.
    executor.db.exec(
      "UPDATE documents SET pending = 0 WHERE key = 'lineups.g1'"
    )
    expect(
      await store.storeServer('lineups.g1', {
        body: '{"server":3}',
        revision: '7',
        serverDigest: 'd3'
      })
    ).deep.include({ body: '{"server":3}', serverDigest: 'd3', pending: false })
    expect(
      await store.storeServer('game.g1', {
        body: '{}',
        revision: '0',
        serverDigest: null
      })
    ).deep.include({ body: '{}', serverBody: '{}' })
    await store.close()
  })

  it('adds the server body column and the schedule tables to a file made before them, and keeps a schedule page with its cursors', async function () {
    const executor = nodeSqliteExecutor(join(dir, 'before.sqlite'))
    executor.db.exec(`CREATE TABLE documents (
      key text PRIMARY KEY, body text NOT NULL, revision text NOT NULL,
      server_digest text, pending integer NOT NULL DEFAULT 0)`)
    executor.db.exec(
      "INSERT INTO documents VALUES ('lineups.g1', '{}', '0', 'd1', 1)"
    )
    const store = await openCacheStore(executor)
    expect(await store.read('lineups.g1')).deep.include({ serverBody: null })
    await store.storeServer('lineups.g1', {
      body: '{"s":1}',
      revision: '0',
      serverDigest: 'd2'
    })
    expect(await store.read('lineups.g1')).deep.include({
      body: '{}',
      serverDigest: 'd1',
      serverBody: '{"s":1}'
    })
    const page = {
      scope: 'team:t1',
      window: 'all+asc',
      cursor: 'first',
      gameIds: ['g1', 'g2'],
      meta: { nextCursor: 'n1', prevCursor: 'p1', anchorId: 'g1', counts: null }
    }
    await store.atomically(async tx => {
      await tx.writeSchedule('GameSummary', page, [
        { id: 'g1', body: '{"id":"g1"}' },
        { id: 'g2', body: '{"id":"g2"}' }
      ])
      await tx.writeSchedule('GameSummary', { ...page, gameIds: ['g2'] }, [
        { id: 'g2', body: '{"id":"g2","v":2}' }
      ])
    })
    const read = await store.atomically(async tx => ({
      pages: await tx.schedulePages('team:t1', ['all+asc']),
      none: await tx.schedulePages('team:t1', []),
      rows: await tx.scheduleRows('GameSummary', ['g2', 'g1', 'g2', 'g9']),
      next: await tx.scheduleWindowOf('team:t1', 'n1'),
      prev: await tx.scheduleWindowOf('team:t1', 'p1'),
      other: await tx.scheduleWindowOf('team:t2', 'n1')
    }))
    expect(read.pages).deep.equals([{ ...page, gameIds: ['g2'] }])
    expect(read.none).deep.equals([])
    // No stored page names g1 any more: it went with the page's new read.
    expect(read.rows).deep.equals([{ id: 'g2', body: '{"id":"g2","v":2}' }])
    expect([read.next, read.prev, read.other]).deep.equals([
      'all+asc',
      'all+asc',
      undefined
    ])
    // Another window whose page ends on the same game issues the same
    // cursor: the read's own window is chosen when it is one of them.
    await store.atomically(async tx => {
      await tx.writeSchedule(
        'GameSummary',
        { ...page, window: 'past+desc', gameIds: ['g2'] },
        [{ id: 'g2', body: '{"id":"g2","v":2}' }]
      )
    })
    const both = await store.atomically(async tx => ({
      all: await tx.scheduleWindowOf('team:t1', 'n1', 'all+asc'),
      past: await tx.scheduleWindowOf('team:t1', 'n1', 'past+desc'),
      neither: await tx.scheduleWindowOf('team:t1', 'n1', 'upcoming')
    }))
    expect(both).deep.equals({
      all: 'all+asc',
      past: 'past+desc',
      neither: 'all+asc'
    })
    await store.close()
    // Opened again, the columns and tables are there already.
    await (
      await openCacheStore(nodeSqliteExecutor(join(dir, 'before.sqlite')))
    ).close()
  })

  it('keeps only the schedule pages a first page or whole list reaches, and the games they name', async function () {
    const store = await openCacheStore(
      nodeSqliteExecutor(join(dir, 'bounded.sqlite'))
    )
    const meta = (
      nextCursor: string | null,
      prevCursor: string | null = null
    ): SchedulePageMeta => ({
      nextCursor,
      prevCursor,
      anchorId: null,
      counts: null
    })
    const write = async (
      window: string,
      cursor: string,
      ids: string[],
      next: string | null,
      prev: string | null = null
    ): Promise<void> => {
      await store.atomically(async tx => {
        await tx.writeSchedule(
          'DivisionGame',
          { scope: 'me', window, cursor, gameIds: ids, meta: meta(next, prev) },
          ids.map(id => ({ id, body: JSON.stringify({ id }) }))
        )
      })
    }
    const cursors = async (window: string): Promise<string[]> =>
      (
        await store.atomically(
          async tx => await tx.schedulePages('me', [window])
        )
      )
        .map(page => page.cursor)
        .sort()
    const rows = async (ids: string[]): Promise<string[]> =>
      (
        await store.atomically(
          async tx => await tx.scheduleRows('DivisionGame', ids)
        )
      ).map(row => row.id)
    // Monday: the first page, and the two it leads to.
    await write('upcoming', 'first', ['g1', 'g2'], 'c2')
    await write('upcoming', 'c2', ['g3'], 'c3')
    await write('upcoming', 'c3', ['g4'], null)
    // Another window keeps its own.
    await write('past', 'list', ['g0'], null)
    expect(await cursors('upcoming')).deep.equals(['c2', 'c3', 'first'])
    // Tuesday the first page moved on: its old chain goes, and the games
    // only that chain named.
    await write('upcoming', 'first', ['g2', 'g3'], 'd2')
    expect(await cursors('upcoming')).deep.equals(['first'])
    expect(await cursors('past')).deep.equals(['list'])
    expect(await rows(['g0', 'g1', 'g2', 'g3', 'g4'])).deep.equals([
      'g0',
      'g2',
      'g3'
    ])
    // A page read by its cursor stays as the newest written, and is reached
    // once the first page leads to it.
    await write('upcoming', 'd2', ['g5'], null, 'first')
    expect(await cursors('upcoming')).deep.equals(['d2', 'first'])
    // More games than one statement names are read in the order asked.
    const many = Array.from({ length: 1201 }, (_, i) => `m${i}`)
    await write('past', 'list', many, null)
    expect(await rows([...many].reverse())).deep.equals([...many].reverse())
    expect(await rows(['g0', 'm0'])).deep.equals(['m0'])
    await store.close()
  })

  it('names no game for a schedule page it cannot read, and keeps the games the others name (1.harness-review.5)', async function () {
    const executor = nodeSqliteExecutor(join(dir, 'unreadable.sqlite'))
    const store = await openCacheStore(executor)
    const page = (
      window: string,
      ids: string[]
    ): Parameters<CacheTransaction['writeSchedule']>[1] => ({
      scope: 'me',
      window,
      cursor: 'list',
      gameIds: ids,
      meta: { nextCursor: null, prevCursor: null, anchorId: null, counts: null }
    })
    await store.atomically(async tx => {
      await tx.writeSchedule('DivisionGame', page('past', ['g1', 'g2']), [
        { id: 'g1', body: '{}' },
        { id: 'g2', body: '{}' }
      ])
    })
    // An older build's page: its ids not a list, then not JSON at all.
    for (const ids of ['{"g2":true}', 'not json']) {
      executor.db
        .prepare(
          `UPDATE schedule_pages SET game_ids = ? WHERE "window" = 'past'`
        )
        .run(ids)
      await store.atomically(async tx => {
        await tx.writeSchedule('DivisionGame', page('upcoming', ['g3']), [
          { id: 'g3', body: '{}' }
        ])
      })
      const kept = await store.atomically(
        async tx => await tx.scheduleRows('DivisionGame', ['g1', 'g2', 'g3'])
      )
      expect(kept.map(row => row.id)).deep.equals(['g3'])
    }
    // A null among a page's ids names nothing, and stops no pruning.
    executor.db
      .prepare(`UPDATE schedule_pages SET game_ids = ? WHERE "window" = 'past'`)
      .run('["g1",null]')
    await store.atomically(async tx => {
      await tx.writeSchedule('DivisionGame', page('upcoming', ['g4']), [
        { id: 'g1', body: '{}' },
        { id: 'g4', body: '{}' }
      ])
    })
    await store.atomically(async tx => {
      await tx.writeSchedule('DivisionGame', page('upcoming', ['g5']), [
        { id: 'g5', body: '{}' }
      ])
    })
    expect(
      (
        await store.atomically(
          async tx =>
            await tx.scheduleRows('DivisionGame', ['g1', 'g3', 'g4', 'g5'])
        )
      ).map(row => row.id)
    ).deep.equals(['g1', 'g5'])
    await store.close()
  })

  it('reads the schedule list documents an older build kept into the set once', async function () {
    const executor = nodeSqliteExecutor(join(dir, 'legacy.sqlite'))
    executor.db.exec(`CREATE TABLE documents (
      key text PRIMARY KEY, body text NOT NULL, revision text NOT NULL,
      server_digest text, pending integer NOT NULL DEFAULT 0)`)
    const insert = executor.db.prepare(
      "INSERT INTO documents (key, body, revision) VALUES (?, ?, '0')"
    )
    const game = (id: string): Record<string, unknown> => ({ id })
    insert.run('games.upcoming', JSON.stringify([game('u1')]))
    insert.run(
      'games.past.page',
      JSON.stringify({
        items: [game('p1'), game('p2')],
        nextCursor: 'n',
        prevCursor: null,
        anchorId: null,
        counts: { total: 2 }
      })
    )
    insert.run('games.videos.page', JSON.stringify({ items: [game('p2')] }))
    insert.run('games.all', '{broken')
    insert.run('games.all.page', JSON.stringify({ items: [{ noId: 1 }] }))
    const store = await openCacheStore(executor)
    const pages = (): unknown =>
      executor.db
        .prepare(
          'SELECT scope, "window", cursor, game_ids, page_meta FROM schedule_pages ORDER BY "window", cursor'
        )
        .all()
        .map(row => ({ ...row }))
    expect(pages()).deep.equals([
      {
        scope: 'me',
        window: 'all+videos',
        cursor: 'first',
        game_ids: '["p2"]',
        page_meta:
          '{"nextCursor":null,"prevCursor":null,"anchorId":null,"counts":null}'
      },
      {
        scope: 'me',
        window: 'past',
        cursor: 'first',
        game_ids: '["p1","p2"]',
        page_meta:
          '{"nextCursor":"n","prevCursor":null,"anchorId":null,"counts":{"total":2}}'
      },
      {
        scope: 'me',
        window: 'upcoming',
        cursor: 'list',
        game_ids: '["u1"]',
        page_meta:
          '{"nextCursor":null,"prevCursor":null,"anchorId":null,"counts":null}'
      }
    ])
    expect(
      executor.db
        .prepare(
          "SELECT COUNT(*) AS n FROM schedule_games WHERE shape = 'DivisionGame'"
        )
        .get()
    ).property('n', 3)
    // The documents stay, and a second open reads them into nothing.
    expect(await store.read('games.upcoming')).not.equals(undefined)
    executor.db.exec('DELETE FROM schedule_pages WHERE "window" = \'past\'')
    await store.close()
    const again = nodeSqliteExecutor(join(dir, 'legacy.sqlite'))
    await (await openCacheStore(again)).close()
    const left = nodeSqliteExecutor(join(dir, 'legacy.sqlite'))
    expect(
      left.db.prepare('SELECT COUNT(*) AS n FROM schedule_pages').get()
    ).property('n', 2)
    left.db.close()
  })

  it('runs one transaction at a time, and goes on after one that failed', async function () {
    const executor = nodeSqliteExecutor(join(dir, 'serial.sqlite'))
    const store = await openCacheStore(executor)
    const writes = Array.from({ length: 8 }, async (_, index) => {
      await store.store(`game.g${index}`, {
        body: String(index),
        revision: '1',
        serverDigest: null
      })
    })
    await Promise.all(writes)
    executor.db.exec('DROP TABLE documents')
    let failure: unknown
    try {
      await store.read('game.g1')
    } catch (error) {
      failure = error
    }
    expect(failure).instanceOf(Error)
    executor.db.exec(
      'CREATE TABLE documents (key text PRIMARY KEY, body text NOT NULL, revision text NOT NULL, server_digest text, pending integer NOT NULL DEFAULT 0, server_body text)'
    )
    expect(await store.read('game.g1')).equals(undefined)
    await store.close()
    // Closing twice is closing once.
    await store.close()
  })

  it('returns an inflight outbox row whose lease ran out to pending on open, its send counted (Lease)', async function () {
    const path = join(dir, 'lease.sqlite')
    const first = nodeSqliteExecutor(path)
    await (await openCacheStore(first)).close()
    const db = nodeSqliteExecutor(path)
    const insert = db.db.prepare(
      `INSERT INTO outbox (id, idempotency_key, seq, chain, method, path, body,
         depends_on, state, attempts, lease_until, game_id)
       VALUES (?, ?, ?, 'game:g1', 'POST', '/games/g1/events', '{}', '[]', ?, 0, ?, 'g1')`
    )
    insert.run('expired', 'k1', 1, 'inflight', 1_000)
    insert.run('leased', 'k2', 2, 'inflight', 9_000)
    insert.run('unleased', 'k3', 3, 'inflight', null)
    insert.run('parked', 'k4', 4, 'parked', null)
    const store = await openCacheStore(db, { now: () => 5_000 })
    const states = db.db
      .prepare(
        'SELECT id, state, lease_until, attempts FROM outbox ORDER BY seq'
      )
      .all()
      .map(row => ({ ...row }))
    expect(states).deep.equals([
      { id: 'expired', state: 'pending', lease_until: null, attempts: 1 },
      { id: 'leased', state: 'inflight', lease_until: 9_000, attempts: 0 },
      { id: 'unleased', state: 'pending', lease_until: null, attempts: 1 },
      { id: 'parked', state: 'parked', lease_until: null, attempts: 0 }
    ])
    // Opened once more, no send is counted again.
    await openCacheStore(db, { now: () => 5_000 })
    expect(
      db.db
        .prepare('SELECT attempts FROM outbox ORDER BY seq')
        .all()
        .map(row => row.attempts)
    ).deep.equals([1, 0, 1, 0])
    const players = db.db
      .prepare("SELECT name FROM sqlite_master WHERE name = 'local_players'")
      .all()
    expect(players).length(1)
    await store.close()
  })

  it('deletes the database file on sign-out (Sign-out)', async function () {
    const path = join(dir, cacheFileName('usr_7', 'https://api.example.test'))
    const store = await openCacheStore(nodeSqliteExecutor(path))
    await store.store('home.teams', {
      body: '[]',
      revision: '1',
      serverDigest: null
    })
    expect(existsSync(path)).equals(true)
    await store.destroy()
    expect(existsSync(path)).equals(false)
  })

  it('gives a second account on the same device none of the first account’s documents', async function () {
    // The coach's answers name players in full; the next person to sign in
    // on the phone opens a file of their own, empty.
    const coach = await openCacheStore(
      nodeSqliteExecutor(
        join(dir, cacheFileName('usr_7', 'https://api.example.test'))
      )
    )
    await coach.store('events.g1', {
      body: '{"plays":[],"readerNames":{"7":"Mookie Betts"}}',
      revision: '1',
      serverDigest: 'd1'
    })
    await coach.close()
    const next = await openCacheStore(
      nodeSqliteExecutor(
        join(dir, cacheFileName('usr_8', 'https://api.example.test'))
      )
    )
    expect(await next.read('events.g1')).equals(undefined)
    const held = await next.atomically(async tx => await tx.outbox())
    expect(held).deep.equals([])
    await next.close()
    const again = await openCacheStore(
      nodeSqliteExecutor(
        join(dir, cacheFileName('usr_7', 'https://api.example.test'))
      )
    )
    expect(await again.read('events.g1')).property('serverDigest', 'd1')
    await again.close()
  })

  it('queues, updates and removes writes, and records players made on the phone', async function () {
    const store = await openCacheStore(
      nodeSqliteExecutor(join(dir, 'queue.sqlite'))
    )
    const row = {
      id: 'r1',
      idempotencyKey: 'k1',
      chain: 'game:g1',
      method: 'POST',
      path: '/games/g1/lineups',
      body: '{}',
      dependsOn: ['player-5'],
      gameId: 'g1'
    }
    const queued = await store.atomically(async tx => {
      await tx.write('lineups.g1', {
        body: '{"digest":"local-1"}',
        revision: '3',
        serverDigest: 'd0',
        pending: true
      })
      const first = await tx.enqueue(row)
      const second = await tx.enqueue({
        ...row,
        id: 'r2',
        idempotencyKey: 'k2',
        dependsOn: [],
        names: '{"12":"Juan Soto"}',
        foldVersion: 4,
        log: '{"actions":[],"times":[]}'
      })
      return [first, second]
    })
    expect(queued.map(item => item.seq)).deep.equals([1, 2])
    expect(queued[0]).deep.include({
      state: 'pending',
      attempts: 0,
      leaseUntil: null,
      message: null,
      names: null,
      background: false,
      dependsOn: ['player-5']
    })
    expect(queued[1]).deep.include({ names: '{"12":"Juan Soto"}' })
    expect(queued.map(item => item.foldVersion)).deep.equals([null, 4])
    expect(queued.map(item => item.log)).deep.equals([
      null,
      '{"actions":[],"times":[]}'
    ])
    expect(await store.read('lineups.g1')).deep.include({ pending: true })
    await store.atomically(async tx => {
      await tx.update('r1', {})
      await tx.update('r1', { state: 'dead', message: 'No', attempts: 2 })
      // A rebuild puts its plays, their names and this build's fold.
      await tx.update('r1', {
        body: '{"plays":[]}',
        names: '{}',
        foldVersion: 4
      })
      await tx.removeKey('k2')
      await tx.addLocalPlayer({
        localId: 5,
        serverId: null,
        teamId: 't1',
        body: '{}'
      })
      await tx.landPlayer(5, 905, '{"gumboId":905}')
    })
    const [left, ...rest] = await store.atomically(
      async tx => await tx.outbox()
    )
    expect(rest).deep.equals([])
    expect(left).deep.include({
      state: 'dead',
      message: 'No',
      attempts: 2,
      body: '{"plays":[]}',
      names: '{}',
      foldVersion: 4
    })
    expect(
      await store.atomically(async tx => await tx.localPlayers())
    ).deep.equals([
      { localId: 5, serverId: 905, teamId: 't1', body: '{"gumboId":905}' }
    ])
    await store.atomically(async tx => {
      await tx.remove('r1')
    })
    expect(await store.atomically(async tx => await tx.outbox())).deep.equals(
      []
    )
    await store.close()
  })

  it('adds the outbox message, names, background, fold version and log columns to a file made before them, and reads a bad dependency list as none (U36)', async function () {
    const executor = nodeSqliteExecutor(join(dir, 'older.sqlite'))
    executor.db.exec(`CREATE TABLE outbox (
      id text PRIMARY KEY, idempotency_key text NOT NULL UNIQUE,
      seq integer NOT NULL, chain text NOT NULL, method text NOT NULL,
      path text NOT NULL, body text NOT NULL, depends_on text NOT NULL,
      state text NOT NULL, attempts integer NOT NULL, lease_until integer,
      game_id text)`)
    executor.db.exec(`INSERT INTO outbox VALUES ('r1', 'k1', 1, 'team:t1',
      'POST', '/teams/t1/roster-players', '{}', '{}', 'pending', 0, NULL, NULL)`)
    const store = await openCacheStore(executor)
    const [row] = await store.atomically(async tx => await tx.outbox())
    expect(row).deep.include({
      message: null,
      names: null,
      background: false,
      dependsOn: [],
      gameId: null,
      // Queued by a build from before rows kept the fold, or a log.
      foldVersion: null,
      log: null
    })
    // A row queued in the background reads back as one.
    await store.atomically(async tx => {
      await tx.enqueue({
        id: 'r2',
        idempotencyKey: 'k2',
        chain: 'game:g1',
        method: 'PUT',
        path: '/games/g1/unroster',
        body: '{}',
        dependsOn: [],
        gameId: 'g1',
        background: true
      })
    })
    const rows = await store.atomically(async tx => await tx.outbox())
    expect(rows.map(each => each.background)).deep.equals([false, true])
    expect(rows.map(each => each.foldVersion)).deep.equals([null, null])
    await store.close()
    // Opened again, the column is there already.
    const again = await openCacheStore(
      nodeSqliteExecutor(join(dir, 'older.sqlite'))
    )
    await again.close()
  })

  describe('playersMade (U3)', function () {
    /** One the phone made, and an existing person it added, by phone ids. */
    const MADE = 5001
    const ADDED = 5002
    const bodyOf = (userId: string, gumboId: number): string =>
      JSON.stringify({ userId, gumboId })
    const add =
      (localId: number, userId = userIdOfGumbo(localId)) =>
      async (tx: CacheTransaction): Promise<void> => {
        await tx.addLocalPlayer({
          localId,
          serverId: null,
          teamId: 't1',
          body: bodyOf(userId, localId)
        })
      }

    it('names nobody until somebody is made, then him with no id of the server’s, then with both once he lands, under one card id', async function () {
      const store = await openCacheStore(
        nodeSqliteExecutor(join(dir, 'made.sqlite'))
      )
      expect(store.playersMade()).equals(NO_PLAYERS_MADE)
      const person = userIdOfGumbo(777)
      await store.atomically(add(MADE))
      await store.atomically(add(ADDED, person))
      expect([...store.playersMade()]).deep.equals([
        [MADE, { serverId: null, userId: null, cardId: userIdOfGumbo(MADE) }],
        [ADDED, { serverId: null, userId: null, cardId: person }]
      ])
      await store.atomically(async tx => {
        await tx.landPlayer(MADE, 901, bodyOf(userIdOfGumbo(901), 901))
        await tx.landPlayer(ADDED, 777, bodyOf(person, 777))
      })
      const landed = store.playersMade()
      expect([...landed]).deep.equals([
        [
          MADE,
          {
            serverId: 901,
            userId: userIdOfGumbo(901),
            cardId: userIdOfGumbo(MADE)
          }
        ],
        [ADDED, { serverId: 777, userId: person, cardId: person }]
      ])
      // Found by either gumbo id, and by the user id the phone gave.
      expect([MADE, 901, 5].map(id => madeIdsOf(landed, id))).deep.equals([
        [MADE],
        [MADE],
        []
      ])
      expect(madeIdsOf(NO_PLAYERS_MADE, MADE)).deep.equals([])
      expect(madeByUserId(landed, userIdOfGumbo(MADE))?.serverId).equals(901)
      for (const other of [userIdOfGumbo(901), person, 'usr_one'])
        expect(madeByUserId(landed, other)).equals(undefined)
      await store.close()
    })

    it('finds every phone id of a person added twice once both adds have landed, by any of their ids', async function () {
      const store = await openCacheStore(
        nodeSqliteExecutor(join(dir, 'twice.sqlite'))
      )
      const person = userIdOfGumbo(777)
      await store.atomically(async tx => {
        await add(MADE, person)(tx)
        await add(ADDED, person)(tx)
        await tx.landPlayer(ADDED, 777, bodyOf(person, 777))
      })
      const found = (): Array<readonly number[]> =>
        [MADE, ADDED, 777].map(id => madeIdsOf(store.playersMade(), id))
      expect(found(), 'one still waiting').deep.equals([
        [MADE],
        [ADDED],
        [ADDED]
      ])
      await store.atomically(async tx => {
        await tx.landPlayer(MADE, 777, bodyOf(person, 777))
      })
      for (const ids of found()) expect(ids).deep.equals([MADE, ADDED])
      await store.close()
    })

    it('has them as the store opens again, one who landed before by the id the phone gave him, and loses one given up', async function () {
      const path = join(dir, 'again.sqlite')
      const first = await openCacheStore(nodeSqliteExecutor(path))
      await first.atomically(async tx => {
        await add(MADE)(tx)
        await add(ADDED, userIdOfGumbo(777))(tx)
        await tx.landPlayer(ADDED, 777, bodyOf(userIdOfGumbo(777), 777))
      })
      await first.close()
      const store = await openCacheStore(nodeSqliteExecutor(path))
      expect([...store.playersMade()]).deep.equals([
        [MADE, { serverId: null, userId: null, cardId: userIdOfGumbo(MADE) }],
        [
          ADDED,
          {
            serverId: 777,
            userId: userIdOfGumbo(777),
            cardId: userIdOfGumbo(ADDED)
          }
        ]
      ])
      await store.atomically(async tx => {
        await tx.forgetLocalPlayer(MADE)
      })
      expect([...store.playersMade().keys()]).deep.equals([ADDED])
      await store.close()
    })

    it('reads an entry with no user id, or no entry, as one known by the id the phone gave him', async function () {
      const store = await openCacheStore(
        nodeSqliteExecutor(join(dir, 'bare.sqlite'))
      )
      await store.atomically(async tx => {
        for (const [localId, body] of [
          [MADE, '{}'],
          [ADDED, 'not JSON']
        ] as const)
          await tx.addLocalPlayer({
            localId,
            serverId: null,
            teamId: 't1',
            body
          })
      })
      expect(
        [...store.playersMade().values()].map(player => player.cardId)
      ).deep.equals([userIdOfGumbo(MADE), userIdOfGumbo(ADDED)])
      await store.close()
    })

    it('is the new map as a transaction answers, the old one when it fails, and the same one after any other', async function () {
      const store = await openCacheStore(
        nodeSqliteExecutor(join(dir, 'commit.sqlite'))
      )
      let during: unknown
      const answered = store
        .atomically(async tx => {
          await add(MADE)(tx)
          during = store.playersMade()
        })
        .then(() => store.playersMade())
      const held = await answered
      expect(during, 'nothing before it commits').equals(NO_PLAYERS_MADE)
      expect([...held.keys()]).deep.equals([MADE])
      let failure: unknown
      try {
        await store.atomically(async tx => {
          await tx.landPlayer(MADE, 901, bodyOf(userIdOfGumbo(901), 901))
          throw new Error('disk full')
        })
      } catch (error) {
        failure = error
      }
      expect(failure).property('message', 'disk full')
      expect(store.playersMade()).equals(held)
      await store.atomically(async tx => {
        await tx.write('lineups.g1', {
          body: '{}',
          revision: '1',
          serverDigest: 'd1',
          pending: true
        })
      })
      await store.atomically(async tx => {
        await tx.forgetLocalPlayer(ADDED)
      })
      expect(store.playersMade()).equals(held)
      await store.close()
    })
  })
})
