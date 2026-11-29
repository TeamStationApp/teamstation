import { expect } from 'chai'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'mocha'

import { type Deps, run } from '../cli'
import { decide, firstUndecided, loadGold, reviewItems } from './gold'
import { picturePath, startReview } from './server'

function workspace(): {
  root: string
  batches: string
  labels: string
  gold: string
} {
  const root = mkdtempSync(join(tmpdir(), 'autodirector-review-'))
  const batches = join(root, 'batches')
  const labels = join(root, 'labels')
  mkdirSync(join(batches, 'roles-0001'), { recursive: true })
  mkdirSync(join(batches, 'moments-0001'), { recursive: true })
  mkdirSync(join(batches, 'empty'), { recursive: true })
  mkdirSync(labels)
  writeFileSync(
    join(batches, 'roles-0001', 'batch.json'),
    JSON.stringify({
      batch: 'roles-0001',
      kind: 'roles',
      items: [
        { id: 'r-train', image: 'r-train.jpg', split: 'train', boxes: [] },
        {
          id: 'r-test',
          image: 'r-test.jpg',
          split: 'test',
          boxes: [
            { n: 1, cls: 'person', xyxy: [0, 0, 1, 1] },
            { n: 2, cls: 'sports ball', xyxy: [0, 0, 1, 1] }
          ]
        }
      ]
    })
  )
  writeFileSync(join(batches, 'roles-0001', 'r-test.jpg'), 'JPEGBYTES')
  writeFileSync(
    join(batches, 'moments-0001', 'batch.json'),
    JSON.stringify({
      batch: 'moments-0001',
      kind: 'moments',
      items: [
        {
          id: 'm-train',
          image: 'm-train.jpg',
          dense: false,
          angles: [{ letter: 'A', videoId: 'v1', slot: 'first' }]
        },
        {
          id: 'm-dense',
          image: 'm-dense.jpg',
          dense: true,
          angles: [
            { letter: 'A', videoId: 'v1', slot: 'first' },
            { letter: 'B', videoId: 'v2', slot: 'home' }
          ]
        },
        {
          id: 'm-unlabeled',
          image: 'm-u.jpg',
          dense: true,
          angles: [{ letter: 'A', videoId: 'v1', slot: 'first' }]
        }
      ]
    })
  )
  writeFileSync(
    join(labels, 'roles-0001.json'),
    JSON.stringify({
      labels: [
        {
          id: 'r-test',
          boxes: [
            { n: 1, label: 'pitcher' },
            { n: 2, label: 'ball' }
          ]
        }
      ]
    })
  )
  writeFileSync(
    join(labels, 'moments-0001.json'),
    JSON.stringify({
      labels: [{ id: 'm-dense', pick: 'B', rule: 'pitcherCatcher' }]
    })
  )
  return { root, batches, labels, gold: join(root, 'gold.json') }
}

describe('the gold set', function () {
  it('reviews only test role frames and dense moments, roles first, with the suggestions', function () {
    const w = workspace()
    const items = reviewItems(w.batches, w.labels)
    expect(items.map(one => one.id)).deep.equals([
      'r-test',
      'm-dense',
      'm-unlabeled'
    ])
    expect(items[0]).deep.include({
      kind: 'role',
      boxes: [
        { n: 1, cls: 'person', xyxy: [0, 0, 1, 1] },
        { n: 2, cls: 'sports ball', xyxy: [0, 0, 1, 1] }
      ],
      suggested: { 1: 'pitcher', 2: 'ball' }
    })
    expect(items[1]).deep.include({
      kind: 'cut',
      letters: ['A', 'B'],
      slots: ['first', 'home'],
      suggested: 'B',
      rule: 'pitcherCatcher'
    })
    expect(items[2]).deep.include({ suggested: 'A', rule: '' })
  })

  it('accepts only angles the moment had and boxes the frame had, and resumes at the first undecided', function () {
    const w = workspace()
    const items = reviewItems(w.batches, w.labels)
    const gold = loadGold(w.gold)
    expect(firstUndecided(items, gold)).equals(0)
    decide(items, gold, 'r-test', { 1: 'catcher', 2: 'notBall' })
    expect(gold.roles['r-test']).deep.equals({ 1: 'catcher', 2: 'notBall' })
    expect(firstUndecided(items, gold)).equals(1)
    expect(() => decide(items, gold, 'm-dense', 'C')).throws(
      'm-dense has no angle "C"'
    )
    expect(() => decide(items, gold, 'r-test', { 3: 'pitcher' })).throws(
      'r-test has no box 3'
    )
    expect(() => decide(items, gold, 'r-test', 'pitcher')).throws(
      'r-test needs a role per box'
    )
    expect(() => decide(items, gold, 'nope', 'A')).throws('no review item nope')
    decide(items, gold, 'm-dense', 'A')
    decide(items, gold, 'm-unlabeled', 'A')
    expect(firstUndecided(items, gold)).equals(3)
  })

  it('serves pictures only from inside the batches folder', function () {
    const w = workspace()
    expect(picturePath(w.batches, 'roles-0001/r-test.jpg')).equals(
      join(w.batches, 'roles-0001', 'r-test.jpg')
    )
    expect(picturePath(w.batches, '..%2Fgold.json')).equals(null)
    expect(picturePath(w.batches, '../../etc/passwd.jpg')).equals(null)
    expect(picturePath(w.batches, 'roles-0001/batch.json')).equals(null)
  })
})

describe('the review page', function () {
  const w = workspace()
  let server: Server
  let base = ''

  before(async function () {
    server = await startReview({
      batches: w.batches,
      labels: w.labels,
      gold: w.gold
    })
    const address = server.address()
    if (address == null || typeof address === 'string')
      throw new Error('no address')
    expect(address.address).equals('127.0.0.1')
    base = `http://127.0.0.1:${address.port}`
  })

  after(function () {
    server.close()
  })

  it('serves the page, the items and a picture, and refuses anything else', async function () {
    expect(await (await fetch(`${base}/`)).text()).contains(
      '<title>Gold Review</title>'
    )
    const answer = (await (await fetch(`${base}/api/items`)).json()) as {
      items: unknown[]
      start: number
    }
    expect(answer.items).has.length(3)
    expect(answer.start).equals(0)
    expect(
      await (await fetch(`${base}/pictures/roles-0001/r-test.jpg`)).text()
    ).equals('JPEGBYTES')
    expect(
      (await fetch(`${base}/pictures/roles-0001/missing.jpg`)).status
    ).equals(404)
    expect((await fetch(`${base}/pictures/..%2F..%2Fgold.json`)).status).equals(
      404
    )
    expect((await fetch(`${base}/nothing`)).status).equals(404)
  })

  it('saves each decision at once, and a restarted server resumes after it', async function () {
    const saved = await fetch(`${base}/api/decide`, {
      method: 'POST',
      body: JSON.stringify({ id: 'm-dense', value: 'A' })
    })
    expect(await saved.json()).deep.equals({ saved: 'm-dense', next: 0 })
    expect(JSON.parse(readFileSync(w.gold, 'utf8')).cuts).deep.equals({
      'm-dense': 'A'
    })
    const refused = await fetch(`${base}/api/decide`, {
      method: 'POST',
      body: JSON.stringify({ id: 'm-dense', value: 'Z' })
    })
    expect(refused.status).equals(400)
    await fetch(`${base}/api/decide`, {
      method: 'POST',
      body: JSON.stringify({ id: 'r-test', value: { 1: 'pitcher' } })
    })

    const again = await startReview({
      batches: w.batches,
      labels: w.labels,
      gold: w.gold
    })
    const address = again.address()
    const port =
      typeof address === 'object' && address != null ? address.port : 0
    const answer = (await (
      await fetch(`http://127.0.0.1:${port}/api/items`)
    ).json()) as { start: number }
    expect(answer.start).equals(2)
    again.close()
  })

  it('starts from the command line', async function () {
    const printed: unknown[] = []
    const code = await run(
      [
        'review',
        '--batches',
        w.batches,
        '--labels',
        w.labels,
        '--gold',
        w.gold,
        '--port',
        '0'
      ],
      {
        print: (line: unknown) => printed.push(line),
        review: async (options: Parameters<Deps['review']>[0]) => {
          expect(options).deep.equals({
            batches: w.batches,
            labels: w.labels,
            gold: w.gold,
            port: 0,
            host: '127.0.0.1'
          })
          return 'http://127.0.0.1:9/'
        }
      } as never
    )
    expect(code).equals(0)
    expect(printed).deep.equals([{ review: 'http://127.0.0.1:9/' }])
  })
})
