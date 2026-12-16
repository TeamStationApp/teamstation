import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'

import { loadSettings } from '../../e2e/core/settings'
import {
  countModelUsage,
  modelApiKey,
  NO_MODEL_KEY,
  readModelUsage,
  usageOf
} from './modelKey'

describe('modelKey', function () {
  let dir: string

  beforeEach(function () {
    dir = mkdtempSync(join(tmpdir(), 'model-key-'))
  })

  afterEach(function () {
    rmSync(dir, { recursive: true, force: true })
  })

  it('reads the anthropic key from the runner’s handover', function () {
    const handover = join(dir, 'handover.json')
    writeFileSync(handover, JSON.stringify({ secrets: { anthropic: 'sk-x' } }))
    expect(modelApiKey(loadSettings(handover))).equals('sk-x')
  })

  it('throws without the handed secret, so a suite fails instead of skipping', function () {
    expect(() => modelApiKey({})).throws(NO_MODEL_KEY)
    expect(() => modelApiKey({ secrets: { anthropic: '' } })).throws(
      NO_MODEL_KEY
    )
    expect(() => modelApiKey(loadSettings(join(dir, 'absent.json')))).throws(
      NO_MODEL_KEY
    )
  })

  it('reads an answer’s usage, cached input counted as input', function () {
    expect(
      usageOf({
        usage: {
          input_tokens: 10,
          cache_creation_input_tokens: 5,
          cache_read_input_tokens: 100,
          output_tokens: 7
        }
      })
    ).deep.equals({ input: 115, output: 7 })
    expect(usageOf({ usage: { output_tokens: 2 } })).deep.equals({
      input: 0,
      output: 2
    })
    expect(usageOf({})).equals(null)
    expect(usageOf(null)).equals(null)
  })

  it('sums each answer’s usage into the usage file through a wrapped fetch', async function () {
    const file = join(dir, 'usage.json')
    const bodies = [
      JSON.stringify({ usage: { input_tokens: 3, output_tokens: 4 } }),
      'not json',
      JSON.stringify({ content: [] }),
      JSON.stringify({ usage: { input_tokens: 10, output_tokens: 1 } })
    ]
    const target = {
      fetch: (async () => new Response(bodies.shift())) as typeof fetch
    }
    countModelUsage(file, target)
    countModelUsage(file, target) // wrapped once only
    for (let i = 0; i < 4; i++) {
      const response = await target.fetch(
        'https://api.anthropic.com/v1/messages'
      )
      await response.text() // the caller still reads the body
    }
    expect(readModelUsage(file)).deep.equals({ input: 13, output: 5 })
  })

  it('wraps nothing without a usage file, and reads a missing or broken file as zero', function () {
    const original = (async () => new Response('{}')) as typeof fetch
    const target = { fetch: original }
    countModelUsage(undefined, target)
    countModelUsage('', target)
    expect(target.fetch).equals(original)
    expect(readModelUsage(join(dir, 'none.json'))).deep.equals({
      input: 0,
      output: 0
    })
    const broken = join(dir, 'broken.json')
    writeFileSync(broken, '{')
    expect(readModelUsage(broken)).deep.equals({ input: 0, output: 0 })
    writeFileSync(broken, JSON.stringify({ input: 'x' }))
    expect(readModelUsage(broken)).deep.equals({ input: 0, output: 0 })
    expect(readFileSync(broken, 'utf8')).equals('{"input":"x"}')
  })
})
