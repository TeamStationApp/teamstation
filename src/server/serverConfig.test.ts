import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  MINIMUM_GAME_SOCKET_PROTOCOL,
  MINIMUM_SAVE_PROTOCOL,
  minimumProtocolOf,
  saveProtocolOf
} from '../common/gameSocket'
import {
  loadedConfig,
  recapSettings,
  requestDatabaseUrl,
  tessSettings
} from './serverConfig'
import { asServerConfig } from './serverConfigSchema'

describe('API rate limit mode', () => {
  it('starts in observe and requires an explicitly supported mode', () => {
    expect(asServerConfig({}).apiRateLimitMode).equals('observe')
    for (const mode of ['off', 'observe', 'enforce'])
      expect(
        asServerConfig({ apiRateLimitMode: mode }).apiRateLimitMode
      ).equals(mode)
    expect(() => asServerConfig({ apiRateLimitMode: 'enabled' })).throws()
  })
})

const readOnlySource = {
  endpoint: 'https://shared.example-ts.test',
  region: 'example-region',
  bucket: 'shared',
  accessKeyId: 'READONLYEXAMPLE',
  secretAccessKey: 'EXAMPLE',
  keys: ['images/team/demo/hash-96.png', 'videos/demo/video.mp4']
}

describe('read-only source configuration', function () {
  it('retains legacy default and configured writer behavior without a source', function () {
    expect(asServerConfig({}).space.readOnlySource).equals(undefined)
    expect(asServerConfig({ space: { bucket: 'writer' } }).space.bucket).equals(
      'writer'
    )
  })
  it('keeps separate writer/source fields and validates exact object keys', function () {
    const result = asServerConfig({
      space: { bucket: 'writer', pathStyle: true, readOnlySource }
    }).space
    expect(result.bucket).equals('writer')
    expect(result.pathStyle).equals(true)
    expect(result.readOnlySource).deep.equals({
      ...readOnlySource,
      pathStyle: false
    })
    expect(
      asServerConfig({
        space: {
          readOnlySource: { ...readOnlySource, pathStyle: true, keys: [] }
        }
      }).space.readOnlySource?.pathStyle
    ).equals(true)
  })
  for (const invalid of [
    {},
    { ...readOnlySource, keys: 'all' },
    { ...readOnlySource, keys: [12] },
    { ...readOnlySource, pathStyle: 'yes' }
  ]) {
    it('rejects malformed source fields and key lists', function () {
      expect(() =>
        asServerConfig({ space: { readOnlySource: invalid } })
      ).throws()
    })
  }
})

describe('Tess configuration', function () {
  const dictation = {
    apiKey: 'xai-placeholder',
    anthropic: { apiKey: 'dictation-anthropic-placeholder' }
  }

  it('loads a configuration without a tess section, with Tess off', function () {
    const config = asServerConfig({})
    expect(config.tess).equals(undefined)
    expect(tessSettings(config)).equals(null)
    // Dictation without an Anthropic key gives Tess nothing either.
    expect(
      tessSettings(asServerConfig({ dictation: { apiKey: 'xai-placeholder' } }))
    ).equals(null)
    expect(tessSettings(asServerConfig({ tess: { apiKey: '' } }))).equals(null)
  })

  it('falls back to dictation’s Anthropic key, and leaves dictation as it was', function () {
    const config = asServerConfig({ dictation })
    expect(tessSettings(config)).deep.equals({
      apiKey: 'dictation-anthropic-placeholder',
      baseUrl: 'https://api.anthropic.com/v1'
    })
    expect(config.dictation).deep.equals({
      apiKey: 'xai-placeholder',
      baseUrl: 'https://api.x.ai/v1',
      sttUrl: 'wss://api.x.ai/v1/stt',
      sttModel: 'grok-voice-transcribe-2.0',
      model: 'grok-4.3',
      openai: undefined,
      anthropic: {
        apiKey: 'dictation-anthropic-placeholder',
        baseUrl: 'https://api.anthropic.com/v1'
      }
    })
    // A section without a key still takes its address and model.
    expect(
      tessSettings(
        asServerConfig({
          dictation,
          tess: { baseUrl: 'http://127.0.0.1:1/v1' }
        })
      )
    ).deep.equals({
      apiKey: 'dictation-anthropic-placeholder',
      baseUrl: 'http://127.0.0.1:1/v1'
    })
  })

  it('ignores a model left in the file, and says once where the setting is', function () {
    const said: string[] = []
    const load = loadedConfig(line => said.push(line))
    const tess = { apiKey: 'tess-key', model: 'claude-old' }
    // Loading reads the file through the cleaner more than once.
    for (let read = 0; read < 2; read++)
      expect(load({ tess }).tess).deep.equals(
        asServerConfig({ tess: { apiKey: 'tess-key' } }).tess
      )
    expect(load({ tess }).tess).not.have.property('model')
    expect(said).deep.equals([
      'serverConfig.json: tess.model is ignored. Tess\'s model is the "AI chatbot Anthropic model slug (Tess)" setting on Node administration.'
    ])
    const quiet = loadedConfig(line => said.push(line))
    for (const raw of [{}, { tess: { apiKey: 'tess-key' } }]) quiet(raw)
    expect(said).lengthOf(1)
  })

  it('prefers its own key, and refuses a malformed section', function () {
    expect(
      tessSettings(asServerConfig({ dictation, tess: { apiKey: 'tess-key' } }))
    ).deep.equals({
      apiKey: 'tess-key',
      baseUrl: 'https://api.anthropic.com/v1'
    })
    expect(() => asServerConfig({ tess: { apiKey: 42 } })).throws()
    expect(() => asServerConfig({ tess: 'on' })).throws()
  })
})

describe('the database addresses', function () {
  it('sends request traffic to the database when no pool is set', function () {
    const config = asServerConfig({
      databaseUrl: 'postgres://db.example.test/x'
    })
    expect(config.databasePoolUrl).equals('')
    expect(requestDatabaseUrl(config)).equals('postgres://db.example.test/x')
  })

  it('sends request traffic to the pool when one is set', function () {
    const config = asServerConfig({
      databaseUrl: 'postgres://db.example.test/x',
      databasePoolUrl: 'postgres://pool.example.test/pool'
    })
    expect(requestDatabaseUrl(config)).equals(
      'postgres://pool.example.test/pool'
    )
    expect(config.databaseUrl).equals('postgres://db.example.test/x')
  })

  it('runs background jobs unless a node says otherwise', function () {
    expect(asServerConfig({}).backgroundJobs).equals(true)
    expect(asServerConfig({ backgroundJobs: false }).backgroundJobs).equals(
      false
    )
  })

  it('holds subscribes to protocol 3 and saves of plays to 7 at least, whatever a config pins', function () {
    expect(MINIMUM_GAME_SOCKET_PROTOCOL).equals(3)
    expect(MINIMUM_SAVE_PROTOCOL).equals(7)
    expect(minimumProtocolOf(2)).equals(3)
    expect(minimumProtocolOf(undefined)).equals(3)
    expect(minimumProtocolOf(5)).equals(5)
    expect(saveProtocolOf(3)).equals(7)
    expect(saveProtocolOf(5)).equals(7)
    expect(saveProtocolOf(undefined)).equals(7)
    expect(saveProtocolOf(7)).equals(7)
    expect(saveProtocolOf(8)).equals(8)
  })

  it('refuses game and scope subscribes below protocol 3 unless set otherwise', function () {
    expect(asServerConfig({}).gameSocketMinimumProtocol).equals(3)
    expect(
      asServerConfig({ gameSocketMinimumProtocol: 2 }).gameSocketMinimumProtocol
    ).equals(2)
  })

  it('logs no pool wait unless asked', function () {
    expect(asServerConfig({}).logDatabaseWait).equals(false)
    expect(asServerConfig({ logDatabaseWait: true }).logDatabaseWait).equals(
      true
    )
  })

  it('sizes each role, with defaults for what is left out', function () {
    expect(asServerConfig({}).databasePoolSizes).deep.equals({
      worker: 10,
      primary: 3,
      statsBuilder: 3,
      ingest: 3,
      pushSender: 3
    })
    expect(
      asServerConfig({ databasePoolSizes: { worker: 4 } }).databasePoolSizes
    ).deep.equals({
      worker: 4,
      primary: 3,
      statsBuilder: 3,
      ingest: 3,
      pushSender: 3
    })
  })
})

describe('recap settings', function () {
  it('writes no recap without a key of its own', function () {
    expect(asServerConfig({}).recap).equals(undefined)
    for (const recap of [undefined, {}, { apiKey: '' }, { apiKey: ' ' }])
      expect(
        recapSettings(
          asServerConfig({
            recap,
            tess: { apiKey: 'tess-key' },
            dictation: { apiKey: 'x', anthropic: { apiKey: 'dictation-key' } }
          })
        )
      ).equals(null)
  })

  it('takes its key and address, Anthropic’s unless given', function () {
    expect(
      recapSettings(asServerConfig({ recap: { apiKey: ' recap-key ' } }))
    ).deep.equals({
      apiKey: 'recap-key',
      baseUrl: 'https://api.anthropic.com/v1'
    })
    expect(
      recapSettings(
        asServerConfig({
          recap: { apiKey: 'recap-key', baseUrl: 'http://127.0.0.1:1/v1' }
        })
      )?.baseUrl
    ).equals('http://127.0.0.1:1/v1')
    expect(() => asServerConfig({ recap: { apiKey: 42 } })).throws()
  })
})
