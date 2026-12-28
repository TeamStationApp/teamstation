import { expect } from 'chai'
import { sql } from 'kysely'
import { afterEach, beforeEach, describe, it } from 'mocha'

import {
  defaultNodeSettings,
  defaultSponsorSettings,
  type NodeSettings,
  type SponsorSettings
} from '../common/nodeSettings'
import { userIdOfGumbo } from '../common/userId'
import { type GroupFixture, groupFixture } from '../test/groupFixtures'
import { SESSION_COOKIE } from './auth/tokens'
import {
  distributionSettings,
  forgetScoreboardSettings,
  INGEST_HOST_SETTING,
  JEV_KEY_SETTING,
  jevKey,
  liveIngestSettings,
  replayPitchSec,
  replaySettings,
  scoreboardOverlayFor,
  scoreboardSettings,
  speedHoldMs,
  SPONSOR_SAMPLE_SETTING,
  sponsorOverlay,
  sponsorSettings,
  streamHost
} from './nodeSettings'
import { forgetSettings, highlightSettings } from './settings'

describe('node settings', function () {
  this.timeout(60000)
  let f: GroupFixture
  beforeEach(async () => {
    f = await groupFixture()
    forgetScoreboardSettings()
    forgetSettings()
  })
  afterEach(async () => {
    forgetScoreboardSettings()
    forgetSettings()
    await f?.h.close()
  })

  const changed: NodeSettings = {
    radar: { pitchWindowSec: 4, inPlayWindowSec: 20 },
    replay: { pitchSec: 7 },
    scoreboard: {
      overlayStartDate: '2026-11-15',
      single: { x: 0.1, y: 0.2, height: 0.25 },
      landscape: { x: 0.02, y: 0.03, height: 0.2 },
      tvLandscape: { x: 0.03, y: 0.04, height: 0.1 },
      portraitHeight: 0.3,
      speedHoldSec: 3
    },
    highlights: {
      lagSec: 6,
      leadSec: 20,
      leadSecByEventType: { strikeout: 8, walk: 4 },
      mergeWithinSec: 2,
      tailSec: 9,
      shareDays: 30
    },
    distribution: {
      betaBuildsUrl: 'https://builds.example.test',
      appStoreUrl: 'https://apps.example.test/app',
      iosAppStoreUrl: 'https://apps.apple.com/us/app/test/id00123/?src=🏟️#store'
    },
    jev: { configured: false },
    sponsors: defaultSponsorSettings,
    live: { ingestHost: 'ingest.example.test' }
  }

  /** Placements off the defaults in every group, and an uploaded sample. */
  const placed: SponsorSettings = {
    logo: {
      single: { side: 0.1, top: 0.05, maxWidth: 0.25, maxHeight: 0.25 },
      grid: { side: 0.02, top: 0.03, maxWidth: 0.2, maxHeight: 0.15 },
      tv: { side: 0.04, top: 0.06, maxWidth: 0.3, maxHeight: 0.2 },
      portrait: { side: 0, top: 0, maxWidth: 0.5, maxHeight: 0.35 }
    },
    reel: {
      ...defaultSponsorSettings.reel,
      landscape1: { maxWidth: 0.25, maxHeight: 1 / 3 },
      portrait4: { maxWidth: 0.9, maxHeight: 0.4 }
    },
    sampleKey: 'sponsors/sample/2026-11-25-smd_abc.mp4'
  }

  it('lets only a node administrator read and set them, all at once, and records who', async () => {
    expect(
      (await f.h.request('GET', '/node/settings', undefined, null)).status
    ).equals(401)
    expect(
      (await f.h.request('GET', '/node/settings', undefined, 101)).status
    ).equals(403)
    expect(
      (await f.h.request('PUT', '/node/settings', changed, 101)).status
    ).equals(403)

    const first = await f.h.request('GET', '/node/settings', undefined, 105)
    expect(first.status).equals(200)
    expect(await first.json()).deep.equals(defaultNodeSettings)

    const bad = await f.h.request(
      'PUT',
      '/node/settings',
      {
        ...changed,
        scoreboard: { ...changed.scoreboard, single: { x: 2, y: 0, height: 1 } }
      },
      105
    )
    expect(bad.status).equals(400)
    expect(JSON.stringify(await bad.json())).contains(
      'scoreboard.single.x must be a number from 0 to under 1'
    )

    const set = await f.h.request('PUT', '/node/settings', changed, 105)
    expect(set.status).equals(200)
    expect(await set.json()).deep.equals(changed)
    const read = await f.h.request('GET', '/node/settings', undefined, 105)
    expect(await read.json()).deep.equals(changed)

    // What the rest of the server reads moves with it at once.
    expect(await highlightSettings(f.h.db)).deep.equals(changed.highlights)
    expect(await speedHoldMs(f.h.db)).equals(3000)
    // The replay's delay too, which needs nobody signed in.
    expect(await replayPitchSec(f.h.db)).equals(7)

    const rows = await f.h.db
      .selectFrom('system_settings')
      .select(['key', 'updated_by'])
      .where('key', 'in', [
        'replay.pitchSec',
        'radar.pitchWindowSec',
        'radar.inPlayWindowSec',
        'scoreboard.overlayStartDate',
        'scoreboard.single',
        'scoreboard.landscape',
        'scoreboard.portraitHeight',
        'scoreboard.speedHoldSec',
        'highlights.lagSec',
        'highlights.leadSec',
        'highlights.leadSecByEventType',
        'highlights.mergeWithinSec',
        'highlights.tailSec',
        'highlights.shareDays'
      ])
      .execute()
    expect(rows).has.length(14)
    expect(new Set(rows.map(row => row.updated_by))).deep.equals(
      new Set([userIdOfGumbo(105)])
    )
  })

  it('preserves TV placement on legacy saves and refreshes another worker’s TV placement immediately', async () => {
    expect(
      (await f.h.request('PUT', '/node/settings', changed, 105)).status
    ).equals(200)
    const { tvLandscape: tv, ...legacy } = changed.scoreboard
    expect(
      (
        await f.h.request(
          'PUT',
          '/node/settings',
          { ...changed, scoreboard: legacy },
          105
        )
      ).status
    ).equals(200)
    expect(
      (await scoreboardOverlayFor(f.h.db, '2027-01-01')).tvLandscape
    ).deep.equals(tv)
    const next = { x: 0.15, y: 0.12, height: 0.3 }
    await f.h.db
      .updateTable('system_settings')
      .set({ value: JSON.stringify(next) })
      .where('key', '=', 'scoreboard.tvLandscape')
      .execute()
    const overlay = await scoreboardOverlayFor(f.h.db, '2027-01-01')
    expect(overlay.tvLandscape).deep.equals(next)
    expect(overlay.landscape).deep.equals(changed.scoreboard.landscape)
    expect((await scoreboardOverlayFor(f.h.db, '2020-01-01')).show).equals(
      false
    )
    await f.h.db
      .updateTable('system_settings')
      .set({ value: JSON.stringify({ height: -1 }) })
      .where('key', '=', 'scoreboard.tvLandscape')
      .execute()
    expect(
      (await scoreboardOverlayFor(f.h.db, '2027-01-01')).tvLandscape
    ).deep.equals(defaultNodeSettings.scoreboard.tvLandscape)
  })

  it('keeps the node’s tail and its links’ days when an app that sends neither saves', async () => {
    // The node's own, saved by an app that knows the setting.
    expect(
      (await f.h.request('PUT', '/node/settings', changed, 105)).status
    ).equals(200)
    const { tailSec: _tail, shareDays: _days, ...older } = changed.highlights
    const set = await f.h.request(
      'PUT',
      '/node/settings',
      { ...changed, highlights: older },
      105
    )
    expect(set.status).equals(200)
    expect((await set.json()).highlights).deep.equals(changed.highlights)
    expect(await highlightSettings(f.h.db, true)).deep.equals(
      changed.highlights
    )
  })

  it('rejects invalid radar windows and defaults malformed stored windows independently', async () => {
    for (const key of ['pitchWindowSec', 'inPlayWindowSec'])
      for (const value of [0, -1, 601, '3', null]) {
        const response = await f.h.request(
          'PUT',
          '/node/settings',
          { ...changed, radar: { ...changed.radar, [key]: value } },
          105
        )
        expect(response.status).equals(400)
      }
    await f.h.db
      .insertInto('system_settings')
      .values([
        { key: 'radar.pitchWindowSec', value: JSON.stringify(-1) },
        { key: 'radar.inPlayWindowSec', value: JSON.stringify(12) },
        { key: 'radar.unknown', value: JSON.stringify(8) }
      ])
      .execute()
    const response = await f.h.request('GET', '/node/settings', undefined, 105)
    expect((await response.json()).radar).deep.equals({
      pitchWindowSec: 3,
      inPlayWindowSec: 12
    })
  })

  it('reads the replay delay as 5 with no row or a bad one, keeps it for a body without it, and caches', async () => {
    const now = Date.now()
    expect(await replaySettings(f.h.db, now)).deep.equals({ pitchSec: 5 })
    expect(await replayPitchSec(f.h.db)).equals(5)
    await f.h.db
      .insertInto('system_settings')
      .values({ key: 'replay.pitchSec', value: JSON.stringify(2.5) })
      .execute()
    expect(await replaySettings(f.h.db, now + 31000)).deep.equals({
      pitchSec: 5
    })
    await f.h.db
      .updateTable('system_settings')
      .set({ value: JSON.stringify(9) })
      .where('key', '=', 'replay.pitchSec')
      .execute()
    // Cached for 30 s, then read again.
    expect((await replaySettings(f.h.db, now + 32000)).pitchSec).equals(5)
    expect((await replaySettings(f.h.db, now + 62000)).pitchSec).equals(9)
    // A body from an older screen, with no replay, keeps the stored delay.
    const { replay: _replay, ...older } = changed
    const set = await f.h.request('PUT', '/node/settings', older, 105)
    expect(set.status).equals(200)
    expect((await set.json()).replay).deep.equals({ pitchSec: 9 })
    expect(await replayPitchSec(f.h.db)).equals(9)
    const row = await f.h.db
      .selectFrom('system_settings')
      .select('value')
      .where('key', '=', 'replay.pitchSec')
      .executeTakeFirstOrThrow()
    expect(row.value).equals(9)
  })

  it('stores both about-screen URLs and keeps them when an older save omits them', async () => {
    expect(
      (await f.h.request('PUT', '/node/settings', changed, 105)).status
    ).equals(200)
    expect(await distributionSettings(f.h.db, Date.now(), true)).deep.equals(
      changed.distribution
    )
    const { distribution: _links, ...older } = changed
    const set = await f.h.request('PUT', '/node/settings', older, 105)
    expect(set.status).equals(200)
    expect((await set.json()).distribution).deep.equals(changed.distribution)
    const cleared = {
      ...changed,
      distribution: { betaBuildsUrl: '', appStoreUrl: 'http://insecure' }
    }
    const bad = await f.h.request('PUT', '/node/settings', cleared, 105)
    expect(bad.status).equals(400)
    expect(JSON.stringify(await bad.json())).contains(
      'distribution.appStoreUrl must be an HTTPS URL'
    )
    expect(await distributionSettings(f.h.db, Date.now(), true)).deep.equals(
      changed.distribution
    )
  })

  it('U1 stores the ingest host for this deployment, keeps it when a save omits it, and reads it through a 30 s cache a write forgets', async () => {
    // The test server's deployment host, which its live routes name.
    const own = 'localhost'
    const now = Date.now()
    // No row: the deployment's own host.
    expect(await liveIngestSettings(f.h.db, own, now)).deep.equals({
      ingestHost: ''
    })
    expect(await streamHost(f.h.db, own)).equals(own)

    const set = await f.h.request(
      'PUT',
      '/node/settings',
      { ...changed, live: { ingestHost: ' Ingest.Example.TEST ' } },
      105
    )
    expect(set.status).equals(200)
    expect((await set.json()).live).deep.equals({
      ingestHost: 'ingest.example.test'
    })
    // The write forgot this worker's cache, so the next read has it.
    expect(await streamHost(f.h.db, own)).equals('ingest.example.test')
    const row = await f.h.db
      .selectFrom('system_settings')
      .select(['value', 'updated_by'])
      .where('key', '=', INGEST_HOST_SETTING)
      .executeTakeFirstOrThrow()
    // Stored with the deployment it was set on.
    expect(row.value).deep.equals({ host: 'ingest.example.test', for: own })
    expect(row.updated_by).equals(userIdOfGumbo(105))

    // A save without `live`, as the settings card sends, keeps it.
    const { live: _live, ...card } = changed
    const kept = await f.h.request('PUT', '/node/settings', card, 105)
    expect(kept.status).equals(200)
    expect((await kept.json()).live).deep.equals({
      ingestHost: 'ingest.example.test'
    })

    // Another worker's write reaches this one within 30 s, with no restart.
    const later = now + 1000
    expect(await liveIngestSettings(f.h.db, own, later, true)).deep.equals({
      ingestHost: 'ingest.example.test'
    })
    await f.h.db
      .updateTable('system_settings')
      .set({
        value: JSON.stringify({ host: 'other.example.test', for: own })
      })
      .where('key', '=', INGEST_HOST_SETTING)
      .execute()
    expect(
      (await liveIngestSettings(f.h.db, own, later + 29000)).ingestHost
    ).equals('ingest.example.test')
    expect(
      (await liveIngestSettings(f.h.db, own, later + 31000)).ingestHost
    ).equals('other.example.test')

    // A row copied from another deployment's database names nothing here:
    // a seat or develop restored from production keeps its own host.
    await f.h.db
      .updateTable('system_settings')
      .set({
        value: JSON.stringify({
          host: 'ingest.example.test',
          for: 'production.example.test'
        })
      })
      .where('key', '=', INGEST_HOST_SETTING)
      .execute()
    expect(await liveIngestSettings(f.h.db, own, Date.now(), true)).deep.equals(
      { ingestHost: '' }
    )
    expect(await streamHost(f.h.db, own)).equals(own)
    const read = await f.h.request('GET', '/node/settings', undefined, 105)
    expect((await read.json()).live).deep.equals({ ingestHost: '' })

    // Empty puts the deployment's own host back.
    const cleared = await f.h.request(
      'PUT',
      '/node/settings',
      { ...changed, live: { ingestHost: '' } },
      105
    )
    expect(cleared.status).equals(200)
    expect(await streamHost(f.h.db, own)).equals(own)

    // A malformed row, or one with no deployment, reads as no host.
    for (const bad of [
      { host: 'rtmp://x.example.test:1936', for: own },
      { host: 42, for: own },
      { host: 'ingest.example.test' },
      'ingest.example.test',
      42
    ]) {
      await f.h.db
        .updateTable('system_settings')
        .set({ value: JSON.stringify(bad) })
        .where('key', '=', INGEST_HOST_SETTING)
        .execute()
      expect(
        await liveIngestSettings(f.h.db, own, Date.now(), true)
      ).deep.equals({ ingestHost: '' })
    }

    // The save refuses a URL, a port, a path or a misspelt field, and
    // changes nothing.
    for (const live of [
      { ingestHost: 'rtmp://ingest.example.test' },
      { ingestHost: 'ingest.example.test:1936' },
      { ingestHost: 'ingest.example.test/live' },
      {},
      { host: 'ingest.example.test' }
    ]) {
      const refused = await f.h.request(
        'PUT',
        '/node/settings',
        { ...changed, live },
        105
      )
      expect(refused.status).equals(400)
      expect(JSON.stringify(await refused.json())).matches(
        /live\.(ingestHost must be a host name|host is not a setting)/
      )
    }
    // Only a node administrator sets it.
    expect(
      (
        await f.h.request(
          'PUT',
          '/node/settings',
          { ...changed, live: { ingestHost: 'evil.example.test' } },
          101
        )
      ).status
    ).equals(403)
  })

  it('returns one fresh public ID across settings writes, omissions and malformed storage', async () => {
    const check = async (appId: string | null): Promise<void> => {
      const response = await f.h.request(
        'GET',
        '/node/ios-app-banner',
        undefined,
        null
      )
      expect(response.status).equals(200)
      expect(response.headers.get('cache-control')).equals('no-store')
      expect(await response.json()).deep.equals({ appId })
      const css = await fetch(f.h.origin + '/api/v1/node/ios-app-banner', {
        headers: { accept: 'text/css,*/*;q=0.1' }
      })
      expect(css.headers.get('content-type')).matches(/^text\/css/)
      expect(css.headers.get('vary')).contains('Accept')
      expect(css.headers.get('cache-control')).equals('no-store')
      expect(await css.text()).equals(
        appId == null ? '' : `:root{--teamstation-ios-app-id:${appId}}`
      )
    }
    const save = async (body: unknown): Promise<Response> =>
      await f.h.request('PUT', '/node/settings', body, 105)
    await check(null)
    expect((await save(changed)).status).equals(200)
    await check('00123')
    await f.h.db.transaction().execute(async trx => {
      await sql`lock table auth_sessions in access exclusive mode`.execute(trx)
      const response = await fetch(f.h.origin + '/api/v1/node/ios-app-banner', {
        headers: { cookie: `${SESSION_COOKIE}=${f.h.tokens.get(105)!}` },
        signal: AbortSignal.timeout(3000)
      })
      expect(response.status).equals(200)
      expect(await response.json()).deep.equals({ appId: '00123' })
    })
    await f.h.db.transaction().execute(async trx => {
      await sql`lock table system_settings in access exclusive mode`.execute(
        trx
      )
      const busy = await f.h.request(
        'GET',
        '/node/ios-app-banner',
        undefined,
        null
      )
      expect(busy.status).equals(503)
      expect(busy.headers.get('cache-control')).equals('no-store')
      const waiters = sql`select pid from pg_locks
        where relation = 'system_settings'::regclass and not granted
          and database = (select oid from pg_database where datname = current_database())`
      const until = Date.now() + 1500
      let result = await waiters.execute(trx)
      while (result.rows.length > 0 && Date.now() < until) {
        await new Promise(resolve => setTimeout(resolve, 25))
        result = await waiters.execute(trx)
      }
      expect(result.rows).deep.equals([])
    })
    await check('00123')
    const { iosAppStoreUrl, ...legacy } = changed.distribution
    expect(
      (await save({ ...changed, distribution: { iosAppStoreUrl: '' } })).status
    ).equals(400)
    expect(await distributionSettings(f.h.db, Date.now(), true)).deep.equals(
      changed.distribution
    )
    for (const distribution of [legacy, undefined]) {
      expect((await save({ ...changed, distribution })).status).equals(200)
      await check('00123')
    }
    for (const invalid of [null, iosAppStoreUrl + '\uD800']) {
      const bad = await save({
        ...changed,
        distribution: { ...legacy, iosAppStoreUrl: invalid }
      })
      expect(bad.status).equals(400)
      expect(JSON.stringify(await bad.json())).contains('iOS App Store link')
    }
    await check('00123')
    const row = await f.h.db
      .selectFrom('system_settings')
      .select(['value', 'updated_by'])
      .where('key', '=', 'distribution.iosAppStoreUrl')
      .executeTakeFirstOrThrow()
    expect(row).deep.equals({
      value: iosAppStoreUrl,
      updated_by: userIdOfGumbo(105)
    })
    const current = await (
      await f.h.request('GET', '/node/settings', undefined, 105)
    ).json()
    current.scoreboard.tvLandscape = { x: 0.2, y: 0.3, height: 0.5 }
    expect((await save(current)).status).equals(200)
    expect(
      await (await f.h.request('GET', '/node/settings', undefined, 105)).json()
    ).deep.equals(current)
    expect(
      (
        await save({
          ...changed,
          distribution: { ...legacy, iosAppStoreUrl: '' }
        })
      ).status
    ).equals(200)
    await check(null)
    await f.h.db
      .updateTable('system_settings')
      .set({
        value: JSON.stringify(
          'https://apps.apple.com/us/developer/example/id999'
        )
      })
      .where('key', '=', 'distribution.iosAppStoreUrl')
      .execute()
    await check(null)
    expect(
      (await distributionSettings(f.h.db, Date.now(), true)).iosAppStoreUrl
    ).equals('')
  })

  it('falls back to the default for each value a row holds badly, and caches', async () => {
    await f.h.db
      .insertInto('system_settings')
      .values([
        { key: 'scoreboard.overlayStartDate', value: JSON.stringify('soon') },
        {
          key: 'scoreboard.single',
          value: JSON.stringify({ x: 0.3, y: 0.4, height: 0.5 })
        },
        { key: 'scoreboard.landscape', value: JSON.stringify({ x: 9 }) },
        { key: 'scoreboard.portraitHeight', value: JSON.stringify(0.4) },
        { key: 'scoreboard.speedHoldSec', value: JSON.stringify(-1) }
      ])
      .execute()
    const now = Date.now()
    expect(await scoreboardSettings(f.h.db, now)).deep.equals({
      ...defaultNodeSettings.scoreboard,
      single: { x: 0.3, y: 0.4, height: 0.5 },
      portraitHeight: 0.4
    })
    await f.h.db
      .updateTable('system_settings')
      .set({ value: JSON.stringify(0.6) })
      .where('key', '=', 'scoreboard.portraitHeight')
      .execute()
    expect(
      (await scoreboardSettings(f.h.db, now + 1000)).portraitHeight
    ).equals(0.4)
    expect(
      (await scoreboardSettings(f.h.db, now + 31000)).portraitHeight
    ).equals(0.6)
  })

  it('reads highlight values the screen would refuse as their defaults, so the screen still opens', async () => {
    // Migrations seed these rows: each is set to what the screen refuses.
    const rows: Array<[string, unknown]> = [
      ['highlights.lagSec', -3],
      ['highlights.leadSec', 900],
      ['highlights.mergeWithinSec', 4],
      ['highlights.leadSecByEventType', { Strikeout: 10 }],
      ['highlights.tailSec', 'five'],
      ['highlights.shareDays', 0]
    ]
    for (const [key, value] of rows)
      await f.h.db
        .insertInto('system_settings')
        .values({ key, value: JSON.stringify(value) })
        .onConflict(oc =>
          oc.column('key').doUpdateSet({ value: JSON.stringify(value) })
        )
        .execute()
    const read = await f.h.request('GET', '/node/settings', undefined, 105)
    expect(read.status).equals(200)
    expect(await read.json()).deep.include({
      highlights: {
        ...defaultNodeSettings.highlights,
        mergeWithinSec: 4
      }
    })
  })

  it('reads past this worker’s cache for the administration screen and the hub', async () => {
    const first = await f.h.request('GET', '/node/settings', undefined, 105)
    expect(first.status).equals(200)
    expect(await speedHoldMs(f.h.db)).equals(5000)
    // Another worker took a save: this one's caches were not told.
    const rows: Array<[string, unknown]> = [
      ['scoreboard.speedHoldSec', 7],
      ['highlights.lagSec', 9]
    ]
    for (const [key, value] of rows)
      await f.h.db
        .insertInto('system_settings')
        .values({ key, value: JSON.stringify(value) })
        .onConflict(oc =>
          oc.column('key').doUpdateSet({ value: JSON.stringify(value) })
        )
        .execute()
    const read = (await (
      await f.h.request('GET', '/node/settings', undefined, 105)
    ).json()) as NodeSettings
    expect(read.scoreboard.speedHoldSec).equals(7)
    expect(read.highlights.lagSec).equals(9)
    expect(await speedHoldMs(f.h.db)).equals(7000)
  })

  it('sets, replaces and clears the Jev key, which no answer ever carries', async () => {
    const first = 'ts-test-key-first'
    const second = 'ts-test-key-second'
    expect(await jevKey(f.h.db)).equals(null)

    const set = await f.h.request(
      'PUT',
      '/node/jev-key',
      { apiKey: `  ${first} ` },
      105
    )
    expect(set.status).equals(200)
    const setText = await set.text()
    expect(JSON.parse(setText)).deep.equals({ configured: true })
    expect(setText).not.contains(first)
    // Read on every call: no cache to forget.
    expect(await jevKey(f.h.db)).equals(first)
    const read = await f.h.request('GET', '/node/settings', undefined, 105)
    const readText = await read.text()
    expect((JSON.parse(readText) as NodeSettings).jev).deep.equals({
      configured: true
    })
    expect(readText).not.contains(first)

    const replace = await f.h.request(
      'PUT',
      '/node/jev-key',
      { apiKey: second },
      105
    )
    expect(replace.status).equals(200)
    expect(await jevKey(f.h.db)).equals(second)
    const row = await f.h.db
      .selectFrom('system_settings')
      .select(['updated_by'])
      .where('key', '=', JEV_KEY_SETTING)
      .executeTakeFirstOrThrow()
    expect(row.updated_by).equals(userIdOfGumbo(105))

    // A settings save neither sets nor clears it, whatever it says.
    const saved = await f.h.request(
      'PUT',
      '/node/settings',
      { ...changed, jev: { configured: false } },
      105
    )
    expect(saved.status).equals(200)
    const savedText = await saved.text()
    expect((JSON.parse(savedText) as NodeSettings).jev).deep.equals({
      configured: true
    })
    expect(savedText).not.contains(second)
    expect(await jevKey(f.h.db)).equals(second)

    for (const apiKey of ['', '   ', 'two words', 'x'.repeat(513), 42]) {
      const bad = await f.h.request('PUT', '/node/jev-key', { apiKey }, 105)
      expect(bad.status, String(apiKey)).equals(400)
    }
    expect(await jevKey(f.h.db)).equals(second)

    const cleared = await f.h.request('DELETE', '/node/jev-key', undefined, 105)
    expect(cleared.status).equals(200)
    expect(await cleared.json()).deep.equals({ configured: false })
    expect(await jevKey(f.h.db)).equals(null)
    expect(
      (
        (await (
          await f.h.request('GET', '/node/settings', undefined, 105)
        ).json()) as NodeSettings
      ).jev
    ).deep.equals({ configured: false })
    // Clearing again is no error.
    expect(
      (await f.h.request('DELETE', '/node/jev-key', undefined, 105)).status
    ).equals(200)
  })

  it('reads a stored key that is not a string as no key', async () => {
    await f.h.db
      .insertInto('system_settings')
      .values({ key: JEV_KEY_SETTING, value: JSON.stringify(7) })
      .execute()
    expect(await jevKey(f.h.db)).equals(null)
    await f.h.db
      .updateTable('system_settings')
      .set({ value: JSON.stringify('') })
      .where('key', '=', JEV_KEY_SETTING)
      .execute()
    expect(await jevKey(f.h.db)).equals(null)
  })

  describe('U40 sponsor placements and the sample video', function () {
    it('stores every placement, keeps the uploaded sample, reads them back, and serves them to players at once', async () => {
      // The sample, as its upload stores it.
      await f.h.db
        .insertInto('system_settings')
        .values({
          key: SPONSOR_SAMPLE_SETTING,
          value: JSON.stringify(placed.sampleKey)
        })
        .execute()
      const { sampleKey: _key, ...overlay } = placed
      const saved = await f.h.request(
        'PUT',
        '/node/settings',
        { ...changed, sponsors: overlay },
        105
      )
      expect(saved.status, await saved.clone().text()).equals(200)
      expect(((await saved.json()) as NodeSettings).sponsors).deep.equals(
        placed
      )
      const read = (await (
        await f.h.request('GET', '/node/settings', undefined, 105)
      ).json()) as NodeSettings
      expect(read.sponsors).deep.equals(placed)
      expect(await sponsorOverlay(f.h.db)).deep.equals(overlay)
      const rows = await f.h.db
        .selectFrom('system_settings')
        .select(['key', 'updated_by'])
        .where('key', 'like', 'sponsors.%')
        .where('key', '!=', SPONSOR_SAMPLE_SETTING)
        .execute()
      // Four logos and seven reels.
      expect(rows).has.length(11)
      expect(new Set(rows.map(row => row.updated_by))).deep.equals(
        new Set([userIdOfGumbo(105)])
      )
      // A save holding a key read before another upload leaves the upload's.
      expect(
        (
          await f.h.request(
            'PUT',
            '/node/settings',
            {
              ...changed,
              sponsors: {
                ...overlay,
                sampleKey: 'sponsors/sample/2026-11-24-smd_old.mp4'
              }
            },
            105
          )
        ).status
      ).equals(200)
      expect(
        (await sponsorSettings(f.h.db, Date.now(), true)).sampleKey
      ).equals(placed.sampleKey)
      // A save from an app before sponsors keeps what is stored.
      const { sponsors: _sponsors, ...older } = changed
      expect(
        (await f.h.request('PUT', '/node/settings', older, 105)).status
      ).equals(200)
      expect(await sponsorSettings(f.h.db, Date.now(), true)).deep.equals(
        placed
      )
      // Reset to defaults then Save puts the defaults, and the default clip,
      // back.
      const reset = await f.h.request('PUT', '/node/settings', changed, 105)
      expect(((await reset.json()) as NodeSettings).sponsors).deep.equals(
        defaultSponsorSettings
      )
    })

    it('falls back to the default for each sponsor value a row holds badly, and caches', async () => {
      await f.h.db
        .insertInto('system_settings')
        .values([
          {
            key: 'sponsors.logo.single',
            value: JSON.stringify(placed.logo.single)
          },
          {
            key: 'sponsors.logo.grid',
            value: JSON.stringify({ side: 1.2, top: 0 })
          },
          { key: 'sponsors.logo.tv', value: JSON.stringify('left') },
          {
            key: 'sponsors.reel.landscape1',
            value: JSON.stringify(placed.reel.landscape1)
          },
          {
            key: 'sponsors.reel.portrait3',
            value: JSON.stringify({ maxWidth: -0.5, maxHeight: 0.2 })
          },
          {
            key: SPONSOR_SAMPLE_SETTING,
            value: JSON.stringify('../elsewhere.mp4')
          }
        ])
        .execute()
      const now = Date.now()
      expect(await sponsorSettings(f.h.db, now)).deep.equals({
        ...defaultSponsorSettings,
        logo: { ...defaultSponsorSettings.logo, single: placed.logo.single },
        reel: {
          ...defaultSponsorSettings.reel,
          landscape1: placed.reel.landscape1
        },
        sampleKey: null
      })
      await f.h.db
        .updateTable('system_settings')
        .set({ value: JSON.stringify(placed.logo.grid) })
        .where('key', '=', 'sponsors.logo.grid')
        .execute()
      expect((await sponsorSettings(f.h.db, now + 1000)).logo.grid).deep.equals(
        defaultSponsorSettings.logo.grid
      )
      expect(
        (await sponsorSettings(f.h.db, now + 31000)).logo.grid
      ).deep.equals(placed.logo.grid)
      // What players are given reads past the cache, so a save another
      // worker took moves the next game opened at once.
      await f.h.db
        .updateTable('system_settings')
        .set({ value: JSON.stringify(placed.logo.tv) })
        .where('key', '=', 'sponsors.logo.grid')
        .execute()
      expect((await sponsorOverlay(f.h.db)).logo.grid).deep.equals(
        placed.logo.tv
      )
    })

    it('refuses a margin of 1.2, a negative width, a sample key outside the samples, and anybody but a node administrator', async () => {
      const refused = async (
        sponsors: unknown,
        sentence: string
      ): Promise<void> => {
        const response = await f.h.request(
          'PUT',
          '/node/settings',
          { ...changed, sponsors },
          105
        )
        expect(response.status).equals(400)
        expect(JSON.stringify(await response.json())).contains(sentence)
      }
      await refused(
        {
          ...placed,
          logo: { ...placed.logo, grid: { ...placed.logo.grid, side: 1.2 } }
        },
        'grid side must be a number from 0 to under 1'
      )
      await refused(
        {
          ...placed,
          reel: {
            ...placed.reel,
            landscape2: { maxWidth: -0.1, maxHeight: 0.2 }
          }
        },
        'landscape2 maxWidth must be a number above 0, up to 1'
      )
      await refused(
        { ...placed, sampleKey: 'sponsors/lea_x/smd_y.mp4' },
        'sponsors.sampleKey must be a sample video object'
      )
      expect(
        (
          await f.h.request(
            'PUT',
            '/node/settings',
            { ...changed, sponsors: placed },
            101
          )
        ).status
      ).equals(403)
      expect(await sponsorSettings(f.h.db, Date.now(), true)).deep.equals(
        defaultSponsorSettings
      )
    })
  })
})
