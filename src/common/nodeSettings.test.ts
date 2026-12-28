import { expect } from 'chai'
import { describe, it } from 'mocha'

import { installedNativeUrl } from '../test/installedNativeUrl'
import {
  appStoreProduct,
  asIngestHost,
  asNodeSettings,
  asNodeSettingsUpdate,
  asScoreboardOverlay,
  asSponsorSettings,
  defaultNodeSettings,
  defaultSponsorSettings,
  type NodeSettings,
  sampleUploadedOn,
  utcStartOf
} from './nodeSettings'

describe('node settings', function () {
  const with_ = (change: (settings: NodeSettings) => void): unknown => {
    const settings = structuredClone(defaultNodeSettings)
    change(settings)
    return settings
  }
  const refused = (settings: unknown): string => {
    try {
      asNodeSettings(settings)
    } catch (error) {
      return (error as Error).message
    }
    throw new Error('accepted')
  }

  it('defaults the board to 1%, 1% and 15% (0.01, 0.01, 0.15), a 5 s hold and 2026-10-01', function () {
    expect(asNodeSettings(defaultNodeSettings)).deep.equals({
      radar: { pitchWindowSec: 3, inPlayWindowSec: 15 },
      replay: { pitchSec: 5 },
      scoreboard: {
        overlayStartDate: '2026-10-01',
        single: { x: 0.01, y: 0.01, height: 0.15 },
        landscape: { x: 0.01, y: 0.01, height: 0.15 },
        tvLandscape: { x: 0.01, y: 0.01, height: 0.15 },
        portraitHeight: 0.15,
        speedHoldSec: 5
      },
      highlights: {
        lagSec: 8,
        leadSec: 30,
        leadSecByEventType: { strikeout: 10 },
        mergeWithinSec: 5,
        tailSec: 5,
        shareDays: 7
      },
      distribution: { betaBuildsUrl: '', appStoreUrl: '', iosAppStoreUrl: '' },
      jev: { configured: false },
      sponsors: defaultSponsorSettings,
      live: { ingestHost: '' }
    })
  })

  describe('U39 sponsor settings', function () {
    it('places every logo 5% in from the top and side within 25%, every reel within a third, and plays the default clip', function () {
      const logo = { side: 0.05, top: 0.05, maxWidth: 0.25, maxHeight: 0.25 }
      const reel = { maxWidth: 1 / 3, maxHeight: 1 / 3 }
      expect(defaultSponsorSettings).deep.equals({
        logo: { single: logo, grid: logo, tv: logo, portrait: logo },
        reel: {
          portrait12: reel,
          portrait3: reel,
          portrait4: reel,
          landscape1: reel,
          landscape2: reel,
          landscape3: reel,
          landscape4: reel
        },
        sampleKey: null
      })
    })

    it('defaults sponsors for a server from before them, and leaves them out of an older app’s save', function () {
      const { sponsors: _sponsors, ...older } = defaultNodeSettings
      expect(asNodeSettings(older).sponsors).deep.equals(defaultSponsorSettings)
      expect(asNodeSettingsUpdate(older)).not.has.property('sponsors')
      const placed = with_(settings => {
        settings.sponsors.logo.grid.side = 0.1
        settings.sponsors.reel.landscape1.maxWidth = 0.25
        settings.sponsors.sampleKey = 'sponsors/sample/2026-11-25-smd_a-b_C.mp4'
      })
      expect(asNodeSettings(placed)).deep.equals(placed)
      // A save's sample key is dropped: the sample is the upload's. Only
      // null, for the default clip, is kept.
      const { sampleKey: _key, ...overlay } = (placed as NodeSettings).sponsors
      expect(asNodeSettingsUpdate(placed).sponsors).deep.equals(overlay)
      expect(
        asNodeSettingsUpdate({
          ...(placed as NodeSettings),
          sponsors: overlay
        }).sponsors
      ).deep.equals(overlay)
      expect(
        asNodeSettingsUpdate({
          ...(placed as NodeSettings),
          sponsors: { ...overlay, sampleKey: null }
        }).sponsors
      ).deep.equals({ ...overlay, sampleKey: null })
    })

    it('refuses a margin of 1.2, a negative width, a missing placement and a sample key outside the samples', function () {
      expect(
        refused(
          with_(settings => {
            settings.sponsors.logo.single.side = 1.2
          })
        )
      ).equals('single side must be a number from 0 to under 1')
      expect(
        refused(
          with_(settings => {
            settings.sponsors.logo.tv.maxWidth = -0.1
          })
        )
      ).equals('tv maxWidth must be a number above 0, up to 1')
      expect(
        refused(
          with_(settings => {
            settings.sponsors.reel.portrait3.maxHeight = -0.5
          })
        )
      ).equals('portrait3 maxHeight must be a number above 0, up to 1')
      const { landscape4: _gone, ...fewer } = defaultSponsorSettings.reel
      expect(() =>
        asSponsorSettings({ ...defaultSponsorSettings, reel: fewer })
      ).throws('the landscape4 reel must be an object')
      for (const sampleKey of [
        'sponsors/lea_a/smd_b.mp4',
        'sponsors/sample/../secret.mp4',
        'sponsors/sample/clip.mov',
        7
      ])
        expect(() =>
          asSponsorSettings({ ...defaultSponsorSettings, sampleKey })
        ).throws('sponsors.sampleKey must be a sample video object')
      expect(
        asSponsorSettings({
          logo: defaultSponsorSettings.logo,
          reel: defaultSponsorSettings.reel
        }).sampleKey
      ).equals(null)
    })

    it('reads an uploaded sample’s day from its key, and none from the default', function () {
      expect(sampleUploadedOn('sponsors/sample/2026-11-25-smd_abc.mp4')).equals(
        '2026-11-25'
      )
      expect(sampleUploadedOn('sponsors/sample/default.mp4')).equals(null)
      expect(sampleUploadedOn(null)).equals(null)
    })
  })

  it('reads the saved full settings document with the native URL implementation', () => {
    const url = 'HTTPS://APPS.APPLE.COM/us/app/test/id00123/?ref=1#store'
    const saved = asNodeSettingsUpdate({
      ...defaultNodeSettings,
      distribution: { ...defaultNodeSettings.distribution, iosAppStoreUrl: url }
    })
    const webUrl = globalThis.URL
    try {
      globalThis.URL = installedNativeUrl()
      expect(asNodeSettings(saved).distribution.iosAppStoreUrl).equals(url)
      expect(appStoreProduct(url)?.appId).equals('00123')
    } finally {
      globalThis.URL = webUrl
    }
  })

  it('keeps the full product link and extracts only the final literal path ID', () => {
    const id = '000123456789012345678901'
    const base = 'https://apps.apple.com:443/us/app/teamstation/id' + id
    for (const suffix of [
      '',
      '/',
      '?id=999',
      '#id333',
      '/?id=02#id44',
      '?name=⚾🏟️'
    ]) {
      const url = base + suffix
      expect(appStoreProduct('  ' + url + ' ')).deep.equals({ appId: id, url })
      expect(
        asNodeSettingsUpdate({
          ...defaultNodeSettings,
          distribution: {
            ...defaultNodeSettings.distribution,
            iosAppStoreUrl: url
          }
        }).distribution?.iosAppStoreUrl
      ).equals(url)
    }
    for (const port of ['0443', '00000443']) {
      const url = `https://apps.apple.com:${port}/app/id123`
      expect(appStoreProduct(url)).deep.equals({ appId: '123', url })
    }
    const legacy = {
      ...defaultNodeSettings,
      distribution: { appStoreUrl: '', betaBuildsUrl: '' }
    }
    expect(asNodeSettings(legacy).distribution.iosAppStoreUrl).equals('')
    expect(asNodeSettingsUpdate(legacy).distribution).not.have.property(
      'iosAppStoreUrl'
    )
    expect(
      asNodeSettingsUpdate({ ...legacy, distribution: undefined })
    ).not.have.property('distribution')
    for (const blank of ['', '   '])
      expect(
        asNodeSettingsUpdate({
          ...legacy,
          distribution: {
            ...defaultNodeSettings.distribution,
            iosAppStoreUrl: blank
          }
        }).distribution?.iosAppStoreUrl
      ).equals('')
    for (const value of [
      null,
      123,
      {},
      'apps.apple.com/app/id123',
      'https:apps.apple.com/id1',
      'http://apps.apple.com/app/id1',
      'https://u@apps.apple.com/app/id1',
      'https://@apps.apple.com/app/id1',
      'https://apps.apple.com.example.test/id1',
      'https://apps.apple.com:444/app/id1',
      'https://apps.apple.com:000444/app/id1',
      'https://apps.apple.com/app/name?id=123',
      'https://apps.apple.com/us/developer/example/id123',
      'https://apps.apple.com/story/id123',
      'https://apps.apple.com/id123',
      base + '/more',
      base + 'x',
      base + '?x=%z',
      base + '?x=a\u0085b',
      base + '?x=a\u009fb',
      base + '?x=\uD800',
      base + '#\uDFFF',
      'https://apps.apple.com/a\\b/id1',
      'https://apps.apple.com/a%2Fb/id1',
      'https://apps.apple.com/a\nb/id1',
      'https://apps.apple.com/app/%2E%2e/id1',
      'https://apps.apple.com/%69d1'
    ]) {
      expect(appStoreProduct(value)).equals(undefined)
      expect(() =>
        asNodeSettingsUpdate({
          ...legacy,
          distribution: {
            ...defaultNodeSettings.distribution,
            iosAppStoreUrl: value
          }
        })
      ).to.throw(/iOS App Store link.*https:\/\/apps.apple.com/)
    }
  })

  it('U2 takes a plain host name or empty as the ingest host, and refuses a scheme, port, path or space', function () {
    for (const [given, stored] of [
      ['ingest-1.example.test', 'ingest-1.example.test'],
      [' Ingest-1.Example.TEST ', 'ingest-1.example.test'],
      ['localhost', 'localhost'],
      ['203.0.113.7', '203.0.113.7'],
      ['', ''],
      ['   ', ''],
      [null, ''],
      [undefined, '']
    ] as const)
      expect(asIngestHost(given)).equals(stored)
    for (const given of [
      'rtmp://ingest-1.example.test',
      'ingest-1.example.test:1936',
      'ingest-1.example.test/live',
      'ingest 1.example.test',
      '-ingest.example.test',
      'ingest..example.test',
      'ingest.example.test.',
      `${'a'.repeat(64)}.example.test`,
      `${'a.'.repeat(127)}a`,
      42
    ])
      expect(() => asIngestHost(given)).throws(
        TypeError,
        'live.ingestHost must be a host name'
      )
    // A save carries it when given, and leaves it out when not.
    expect(
      asNodeSettingsUpdate({
        ...defaultNodeSettings,
        live: { ingestHost: 'App1.Example.Test' }
      }).live
    ).deep.equals({ ingestHost: 'app1.example.test' })
    const { live: _live, ...older } = defaultNodeSettings
    expect(asNodeSettingsUpdate(older)).not.have.property('live')
    // A server from before the setting serves its own host.
    expect(asNodeSettings(older).live).deep.equals({ ingestHost: '' })
    expect(refused({ ...defaultNodeSettings, live: 'x' })).equals(
      'live must be an object'
    )
    // A save's `live` is exactly `{ ingestHost }`, so a slip cannot clear it.
    const refusedSave = (settings: unknown): string => {
      try {
        asNodeSettingsUpdate(settings)
      } catch (error) {
        return (error as Error).message
      }
      throw new Error('accepted')
    }
    expect(refusedSave({ ...defaultNodeSettings, live: {} })).equals(
      'live.ingestHost must be a host name, or empty for this deployment’s own'
    )
    expect(
      refusedSave({ ...defaultNodeSettings, live: { ingestHost: 7 } })
    ).equals(
      'live.ingestHost must be a host name, or empty for this deployment’s own'
    )
    expect(
      refusedSave({
        ...defaultNodeSettings,
        live: { host: 'ingest.example.test' }
      })
    ).equals('live.host is not a setting')
    expect(
      asNodeSettingsUpdate({ ...defaultNodeSettings, live: { ingestHost: '' } })
        .live
    ).deep.equals({ ingestHost: '' })
    // A read from a later server ignores fields it adds beside the host.
    expect(
      asNodeSettings({
        ...defaultNodeSettings,
        live: { ingestHost: 'Ingest.Example.Test', port: 1936 }
      }).live
    ).deep.equals({ ingestHost: 'ingest.example.test' })
    expect(
      asNodeSettings({ ...defaultNodeSettings, live: { port: 1936 } }).live
    ).deep.equals({ ingestHost: '' })
  })

  it('says whether a Jev key is set, and nothing from a server before Jev', function () {
    const { jev: _jev, ...older } = defaultNodeSettings
    expect(asNodeSettings(older).jev).deep.equals({ configured: false })
    expect(
      asNodeSettings({ ...defaultNodeSettings, jev: { configured: true } }).jev
    ).deep.equals({ configured: true })
    expect(
      refused({ ...defaultNodeSettings, jev: { configured: 'yes' } })
    ).equals('jev.configured must be true or false')
    expect(refused({ ...defaultNodeSettings, jev: [] })).equals(
      'jev must be an object'
    )
    // A save carries no Jev setting: the key has its own routes.
    expect(
      asNodeSettingsUpdate({
        ...defaultNodeSettings,
        jev: { configured: true }
      })
    ).not.have.property('jev')
  })

  it('stops a highlight 0 to 600 s past the play, 5 by default', function () {
    for (const value of [0, 5, 600])
      expect(
        asNodeSettings(with_(s => (s.highlights.tailSec = value))).highlights
          .tailSec
      ).equals(value)
    for (const value of [-1, 601, Number.NaN, '5'])
      expect(
        refused(
          with_(s => {
            ;(s.highlights as { tailSec: unknown }).tailSec = value
          })
        )
      ).equals('highlights.tailSec must be from 0 to 600 seconds')
    // A document saved by an app from before the setting.
    const { tailSec: _tail, ...older } = defaultNodeSettings.highlights
    expect(
      asNodeSettings({ ...defaultNodeSettings, highlights: older }).highlights
        .tailSec
    ).equals(5)
  })

  it('keeps a shared highlight’s link 1 to 365 whole days, 7 by default', function () {
    for (const value of [1, 7, 365])
      expect(
        asNodeSettings(with_(s => (s.highlights.shareDays = value))).highlights
          .shareDays
      ).equals(value)
    for (const value of [0, -1, 366, 1.5, Number.NaN, '7', false])
      expect(
        refused(
          with_(s => {
            ;(s.highlights as { shareDays: unknown }).shareDays = value
          })
        ),
        String(value)
      ).equals(
        'highlights.shareDays must be a whole number of days from 1 to 365'
      )
    // A document saved by an app from before the setting.
    const { shareDays: _days, ...older } = defaultNodeSettings.highlights
    expect(
      asNodeSettings({ ...defaultNodeSettings, highlights: older }).highlights
        .shareDays
    ).equals(7)
  })

  it('refuses each value out of range, naming it', function () {
    for (const key of ['pitchWindowSec', 'inPlayWindowSec'] as const)
      for (const value of [0, -1, Infinity, NaN, 601])
        expect(
          refused(
            with_(s => {
              s.radar[key] = value
            })
          )
        ).contains(`radar.${key}`)
    const { radar: _radar, ...legacy } = defaultNodeSettings
    expect(asNodeSettings(legacy).radar).deep.equals(defaultNodeSettings.radar)
    // A replay delay of whole seconds, 1 to 600; a body without it gets 5.
    for (const value of [0, -1, Infinity, NaN, 601, 2.5, '7'])
      expect(
        refused(
          with_(s => {
            s.replay.pitchSec = value as number
          })
        )
      ).contains('replay.pitchSec')
    expect(
      refused(
        with_(s => {
          s.replay.pitchSec = 2.5
        })
      )
    ).equals('replay.pitchSec must be a whole number of seconds from 1 to 600')
    const { replay: _replay, ...older } = defaultNodeSettings
    expect(asNodeSettings(older).replay).deep.equals({ pitchSec: 5 })
    expect(
      asNodeSettings({ ...defaultNodeSettings, replay: { pitchSec: 7 } }).replay
    ).deep.equals({ pitchSec: 7 })
    const { distribution: _links, ...withoutLinks } = defaultNodeSettings
    expect(asNodeSettings(withoutLinks).distribution).deep.equals({
      betaBuildsUrl: '',
      appStoreUrl: '',
      iosAppStoreUrl: ''
    })
    expect(
      asNodeSettings({
        ...defaultNodeSettings,
        distribution: {
          betaBuildsUrl: ' https://builds.example.test/mason ',
          appStoreUrl: ''
        }
      }).distribution
    ).deep.equals({
      betaBuildsUrl: 'https://builds.example.test/mason',
      appStoreUrl: '',
      iosAppStoreUrl: ''
    })
    expect(
      refused(
        with_(s => {
          s.distribution.appStoreUrl = 'http://apps.example.test'
        })
      )
    ).equals('distribution.appStoreUrl must be an HTTPS URL')
    expect(refused(with_(s => (s.scoreboard.single.x = 1)))).equals(
      'scoreboard.single.x must be a number from 0 to under 1'
    )
    expect(refused(with_(s => (s.scoreboard.landscape.y = -0.1)))).equals(
      'scoreboard.landscape.y must be a number from 0 to under 1'
    )
    expect(refused(with_(s => (s.scoreboard.single.height = 0)))).equals(
      'scoreboard.single.height must be a number above 0, up to 1'
    )
    expect(refused(with_(s => (s.scoreboard.portraitHeight = 1.5)))).equals(
      'scoreboard.portraitHeight must be a number above 0, up to 1'
    )
    expect(refused(with_(s => (s.scoreboard.speedHoldSec = 0)))).equals(
      'scoreboard.speedHoldSec must be above 0, up to 600 seconds'
    )
    expect(refused(with_(s => (s.scoreboard.speedHoldSec = 601)))).equals(
      'scoreboard.speedHoldSec must be from 0 to 600 seconds'
    )
    expect(
      refused(with_(s => (s.scoreboard.overlayStartDate = '2026-02-30')))
    ).equals('scoreboard.overlayStartDate must be a date, YYYY-MM-DD')
    expect(
      refused(with_(s => (s.scoreboard.overlayStartDate = '10/01/2026')))
    ).equals('scoreboard.overlayStartDate must be a date, YYYY-MM-DD')
    expect(refused(with_(s => (s.highlights.lagSec = Number.NaN)))).equals(
      'highlights.lagSec must be from 0 to 600 seconds'
    )
    expect(
      refused(with_(s => (s.highlights.leadSecByEventType = { 'Home Run': 3 })))
    ).equals('highlights.leadSecByEventType: Home Run is not a play type')
    expect(refused({ scoreboard: {} })).equals('highlights must be an object')
    expect(refused([])).equals('the settings must be an object')
  })

  it('reads what a player is told about one game', function () {
    const overlay = {
      show: true,
      single: { x: 0.1, y: 0.2, height: 0.3 },
      landscape: { x: 0, y: 0, height: 1 },
      portraitHeight: 0.15
    }
    expect(asScoreboardOverlay(overlay)).deep.equals({
      ...overlay,
      tvLandscape: defaultNodeSettings.scoreboard.tvLandscape
    })
    expect(() => asScoreboardOverlay({ ...overlay, show: 'yes' })).throws(
      'The overlay needs show'
    )
  })

  it('defaults old TV reads while preserving omitted TV writes and rejecting invalid placements', () => {
    const { tvLandscape: _tv, ...scoreboard } = defaultNodeSettings.scoreboard
    const legacy = { ...defaultNodeSettings, scoreboard }
    expect(asNodeSettings(legacy).scoreboard.tvLandscape).deep.equals(_tv)
    expect(asNodeSettingsUpdate(legacy).scoreboard).not.has.property(
      'tvLandscape'
    )
    const value = { x: 0.12, y: 0.08, height: 0.25 }
    expect(
      asNodeSettingsUpdate({
        ...legacy,
        scoreboard: { ...scoreboard, tvLandscape: value }
      }).scoreboard.tvLandscape
    ).deep.equals(value)
    for (const invalid of [
      null,
      { ...value, x: 1 },
      { ...value, y: -1 },
      { ...value, height: 0 }
    ])
      expect(() =>
        asNodeSettingsUpdate({
          ...legacy,
          scoreboard: { ...scoreboard, tvLandscape: invalid }
        })
      ).throws('scoreboard.tvLandscape')
  })

  it('starts a date at 00:00 UTC, whatever zone a game is in', function () {
    expect(utcStartOf('2026-10-01')).equals(Date.UTC(2026, 9, 1))
  })
})
