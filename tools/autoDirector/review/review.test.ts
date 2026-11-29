import { expect } from 'chai'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'mocha'

import { type Deps, run } from '../cli'
import {
  type CutReview,
  decide,
  firstUndecided,
  loadGold,
  pickSubset,
  type Review,
  reviewItems
} from './gold'
import { byteRange, picturePath, startReview } from './server'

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
      labels: [
        {
          id: 'm-dense',
          pick: 'B',
          rule: 'pitcherCatcher',
          state: 'set',
          confidence: 0.65
        }
      ]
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
            host: '127.0.0.1',
            subset: undefined
          })
          return 'http://127.0.0.1:9/'
        }
      } as never
    )
    expect(code).equals(0)
    expect(printed).deep.equals([{ review: 'http://127.0.0.1:9/' }])
  })

  it('serves a clip whole or by byte range', async function () {
    mkdirSync(join(w.batches, 'clips'), { recursive: true })
    writeFileSync(join(w.batches, 'clips', 'r-test.mp4'), '0123456789')
    const whole = await fetch(`${base}/pictures/clips/r-test.mp4`)
    expect(whole.status).equals(200)
    expect(whole.headers.get('content-type')).equals('video/mp4')
    expect(whole.headers.get('accept-ranges')).equals('bytes')
    const part = await fetch(`${base}/pictures/clips/r-test.mp4`, {
      headers: { range: 'bytes=2-4' }
    })
    expect(part.status).equals(206)
    expect(part.headers.get('content-range')).equals('bytes 2-4/10')
    expect(await part.text()).equals('234')
    const beyond = await fetch(`${base}/pictures/clips/r-test.mp4`, {
      headers: { range: 'bytes=20-' }
    })
    expect(beyond.status).equals(416)
  })

  it('narrows to a subset file and makes one from the command line', async function () {
    const subset = join(w.root, 'subset.json')
    const printed: unknown[] = []
    const code = await run(
      [
        'review',
        'subset',
        '--batches',
        w.batches,
        '--labels',
        w.labels,
        '--gold',
        w.gold,
        '--out',
        subset,
        '--roles',
        '1',
        '--cuts',
        '0'
      ],
      { print: (line: unknown) => printed.push(line) } as never
    )
    expect(code).equals(0)
    expect(printed).deep.equals([{ subset: { roles: 1, cuts: 1 } }])
    const narrow = await startReview({
      batches: w.batches,
      labels: w.labels,
      gold: w.gold,
      subset
    })
    const address = narrow.address()
    const port =
      typeof address === 'object' && address != null ? address.port : 0
    const answer = (await (
      await fetch(`http://127.0.0.1:${port}/api/items`)
    ).json()) as { items: Array<{ id: string }> }
    // The decided moment is kept even with no room for cuts.
    expect(answer.items.map(one => one.id)).deep.equals(['r-test', 'm-dense'])
    narrow.close()
  })
})

describe('confidence and the second opinion', function () {
  it('gives each box the lower confidence of the two passes and the second pass label, and each moment its confidence', function () {
    const w = workspace()
    mkdirSync(join(w.labels, 'second'))
    writeFileSync(
      join(w.labels, 'second', 'second-01.json'),
      JSON.stringify({
        labels: [
          {
            id: 'r-test',
            boxes: [
              { n: 1, label: 'catcher', confidence: 0.6 },
              { n: 2, label: 'ball', confidence: 0.9 }
            ]
          },
          { id: 'r-empty' }
        ]
      })
    )
    writeFileSync(join(w.labels, 'second', 'notes.txt'), 'ignored')
    writeFileSync(
      join(w.labels, 'roles-0001.json'),
      JSON.stringify({
        labels: [
          {
            id: 'r-test',
            boxes: [
              { n: 1, label: 'pitcher', confidence: 0.8 },
              { n: 2, label: 'ball', confidence: 7 }
            ]
          }
        ]
      })
    )
    const items = reviewItems(w.batches, w.labels)
    expect(items[0]).deep.include({
      second: { 1: 'catcher', 2: 'ball' },
      confidence: { 1: 0.6, 2: 0.9 }
    })
    expect(items[1]).deep.include({ state: 'set', confidence: 0.65 })
    expect(items[2]).deep.include({ state: '', confidence: null })
  })

  it('always flags the boxes an agent decided, and reviews their frames outside the subset', function () {
    const w = workspace()
    expect(reviewItems(w.batches, w.labels)[0]).deep.include({ flags: {} })
    writeFileSync(
      join(w.labels, 'flags.json'),
      JSON.stringify({ 'r-test': { 1: 'agent set notAPerson; check twice failed' } })
    )
    const items = reviewItems(w.batches, w.labels, { roles: [], cuts: ['m-dense'] })
    expect(items.map(one => one.id)).deep.equal(['r-test', 'm-dense'])
    expect(items[0]).deep.include({
      flags: { 1: 'agent set notAPerson; check twice failed' }
    })
  })

  it('picks the decided items, role frames spread evenly, every play and the quiet states shared out', function () {
    const role = (id: string): Review => ({
      kind: 'role',
      id,
      batch: 'b',
      image: `${id}.jpg`,
      boxes: [],
      suggested: {},
      second: {},
      confidence: {},
      flags: {}
    })
    const cut = (id: string, state: string): CutReview => ({
      kind: 'cut',
      id,
      batch: 'b',
      image: `${id}.jpg`,
      letters: ['A'],
      slots: ['first'],
      suggested: 'A',
      rule: '',
      state,
      confidence: null
    })
    const items: Review[] = [
      ...Array.from({ length: 10 }, (_, index) => role(`r${index}`)),
      cut('c0', 'inPlay'),
      cut('c1', 'between'),
      cut('c2', 'between'),
      cut('c3', 'between'),
      cut('c4', 'set'),
      cut('c5', 'playAtBase'),
      cut('c6', 'set'),
      cut('c7', 'dead'),
      cut('c8', 'pitch')
    ]
    const gold = { roles: { r9: { 1: 'pitcher' } }, cuts: { c2: 'A' } }
    const subset = pickSubset(items, gold, 3, 6)
    expect(subset.roles).deep.equals(['r2', 'r6', 'r9'])
    // c0, c2 (decided), c5 and c7 are kept; the two places left go to the middle of between and of set, none to pitch.
    expect(subset.cuts).deep.equals(['c0', 'c2', 'c3', 'c5', 'c6', 'c7'])
    expect(pickSubset(items, gold, 0, 2).roles).deep.equals(['r9'])
    expect(pickSubset(items, gold, 20, 20).roles).has.length(10)
  })
})

describe('byte ranges', function () {
  it('reads the range forms a video player sends', function () {
    expect(byteRange(undefined, 10)).equals(null)
    expect(byteRange('bytes=-', 10)).equals(null)
    expect(byteRange('pages=1-2', 10)).equals(null)
    expect(byteRange('bytes=0-0', 10)).deep.equals({ start: 0, end: 0 })
    expect(byteRange('bytes=4-', 10)).deep.equals({ start: 4, end: 9 })
    expect(byteRange('bytes=-3', 10)).deep.equals({ start: 7, end: 9 })
    expect(byteRange('bytes=5-99', 10)).deep.equals({ start: 5, end: 9 })
    expect(byteRange('bytes=6-2', 10)).equals('unsatisfiable')
    expect(byteRange('bytes=10-', 10)).equals('unsatisfiable')
  })
})
