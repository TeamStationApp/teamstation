import fs, { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { bulkItems, SearchStore } from './openSearchStandIn'

describe("the OpenSearch stand-in's store", function () {
  let dir: string
  let appends: number
  let restore: () => void

  beforeEach(function () {
    dir = mkdtempSync(join(tmpdir(), 'search-store-'))
    appends = 0
    const real = fs.appendFileSync
    fs.appendFileSync = (...args: Parameters<typeof real>): void => {
      appends += 1
      real(...args)
    }
    restore = () => {
      fs.appendFileSync = real
    }
  })

  afterEach(function () {
    restore()
    rmSync(dir, { recursive: true, force: true })
  })

  it('keeps a bulk of documents in one append, answering each item in order', function () {
    const store = new SearchStore(dir)
    const action = (id: string): string =>
      JSON.stringify({ index: { _index: 'logs', _id: id } })
    const text = [
      action('a'),
      JSON.stringify({ message: 'one' }),
      action('b'),
      'not json',
      action('c'),
      JSON.stringify({ message: 'three' }),
      action('a'),
      JSON.stringify({ message: 'one again' })
    ].join('\n')
    const answer = bulkItems(store, `${text}\n`)
    expect(appends).equals(1)
    expect(answer.errors).equals(true)
    expect(
      (answer.items as Array<Record<string, { _id: string; status: number }>>)
        .map(item => item.index)
        .map(item => [item._id, item.status])
    ).deep.equals([
      ['a', 201],
      ['b', 400],
      ['c', 201],
      ['a', 200]
    ])
    const kept = readFileSync(join(dir, 'store.ndjson'), 'utf8')
      .trim()
      .split('\n')
    expect(kept).length(3)
    // Read back, the store holds what the bulk left.
    const again = new SearchStore(dir)
    expect(again.indexes.get('logs')?.get('a')).deep.equals({
      message: 'one again'
    })
    expect(again.indexes.get('logs')?.has('b')).equals(false)
  })

  it('appends nothing for a bulk with no document, and one line for a single write', function () {
    const store = new SearchStore(dir)
    const answer = bulkItems(
      store,
      `${JSON.stringify({ create: { _index: 'logs' } })}\n[1]\n`
    )
    expect(appends).equals(0)
    expect(answer.errors).equals(true)
    expect(store.write({ kind: 'policy', name: 'p', value: { x: 1 } })).equals(
      false
    )
    expect(appends).equals(1)
    expect(new SearchStore(dir).policies.get('p')).deep.equals({ x: 1 })
  })
})
