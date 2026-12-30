import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { HarnessError } from '../../core/result'
import { currentRun, inRun } from '../../core/runScope'
import type { Bounds, ViewNode } from './longListsLogic'
import {
  all,
  choose,
  glance,
  limits,
  type Phone,
  placeOn,
  progress,
  readCounts,
  settled,
  settledOn
} from './longListsPhone'

type Read = (options?: { signal?: AbortSignal }) => Promise<unknown>

/** A phone whose reads answer in turn, the last for good. */
function phone(...answers: Read[]): { hierarchy: Read; reads: () => number } {
  let reads = 0
  return {
    hierarchy: async options =>
      await answers[Math.min(reads++, answers.length - 1)](options),
    reads: () => reads
  }
}

const page =
  (text: string): Read =>
  async () => ({ id: 'root', children: [{ text }] })

const refuses: Read = async () => {
  throw new Error('source timed out')
}

/** A read that is never answered, and ends with its signal as Mason's does. */
const silent: Read = async options =>
  await new Promise((resolve, reject) => {
    options!.signal!.addEventListener('abort', () => {
      reject(new Error('aborted'))
    })
  })

const failure = async (action: Promise<unknown>): Promise<string> => {
  try {
    await action
  } catch (error) {
    return (error as Error).message
  }
  return 'did not fail'
}

type Find = (
  part: { id?: string; text?: string; timeout: number },
  options: { signal: AbortSignal }
) => Promise<unknown>

const ROW = { id: 'row-1' }
const SCREEN = { x: 0, y: 0, width: 400, height: 800 }
const at = (y: number, x = 0): Bounds => ({ x, y, width: 400, height: 50 })

/** The tree of a page with the row at `bounds`, or without it, and `text`. */
const rowAt =
  (bounds: Bounds | undefined, text = 'Umpire'): Read =>
  async () => ({
    id: 'root',
    bounds: SCREEN,
    children: [{ text }, ...(bounds == null ? [] : [{ ...ROW, bounds }])]
  })

const found =
  (bounds?: Bounds): Find =>
  async () => ({ element: { bounds } })

const refused: Find = async () => {
  throw new Error('no such element')
}

/** A phone whose tree and whose one part answer in turn, each the last for good. */
function device(
  trees: Read[],
  finds: Find[],
  platform: Phone['platform'] = 'ios'
): {
  device: Phone
  reads: () => number
  asked: Array<Parameters<Find>>
  tapped: string[]
} {
  const m = phone(...trees)
  const asked: Array<Parameters<Find>> = []
  const tapped: string[] = []
  const device: Phone = {
    platform,
    android: platform === 'android',
    appId: 'app',
    m: {
      hierarchy: m.hierarchy,
      assertVisible: async (...call: Parameters<Find>) => {
        // `visible` waits with no signal, and is not a read of the page.
        if (call[1] == null) return
        asked.push(call)
        return await finds[Math.min(asked.length, finds.length) - 1](...call)
      },
      tapOnPoint: async ({ point }: { point: string }) => {
        tapped.push(point)
      }
    }
  }
  return { device, reads: m.reads, asked, tapped }
}

describe('the long lists phone reads', function () {
  const kept = { ...limits }
  const write = console.error
  let log: string[]

  beforeEach(function () {
    log = []
    console.error = (line: string) => {
      log.push(line)
    }
  })

  afterEach(function () {
    console.error = write
    Object.assign(limits, kept)
  })

  it('reads a page once where the read is answered, and says nothing of it', async function () {
    const m = phone(page('Stats'))
    expect((await all(m)).map(({ text }) => text)).includes('Stats')
    expect(m.reads()).equals(1)
    expect(log).deep.equals([])
  })

  it('tells a slow read in the log', async function () {
    limits.slowMs = 0
    await all(phone(page('Stats')))
    expect(log).length(1)
    expect(log[0]).match(
      /^\d\d:\d\d:\d\dZ hierarchy\(\) took \d+\.\d s, 2 nodes$/
    )
  })

  it('reads again after a read that fails, and tells why it failed', async function () {
    const m = phone(refuses, refuses, page('Stats'))
    expect((await all(m)).map(({ text }) => text)).includes('Stats')
    expect(m.reads()).equals(3)
    expect(log).length(2)
    expect(log[0]).includes('hierarchy() failed after')
    expect(log[0]).includes('source timed out')
  })

  it('gives a page up after eight failed reads', async function () {
    const m = phone(refuses)
    expect(await failure(all(m))).equals('source timed out')
    expect(m.reads()).equals(8)
  })

  it('names a read that is never answered, and makes no other', async function () {
    limits.readMs = 20
    const m = phone(silent)
    expect(await failure(all(m))).match(
      /^hierarchy\(\) gave no answer in \d+\.\d s$/
    )
    expect(m.reads()).equals(1)
    // The harness's own error: a run ends on it with no more reads of the phone.
    expect(await all(phone(silent)).catch((e: unknown) => e)).instanceOf(
      HarnessError
    )
    log.splice(1)
    expect(log).length(1)
    expect(log[0]).includes('hierarchy() gave no answer in')
  })

  it('ends a read when the time for the page is up', async function () {
    limits.settleMs = 20
    expect(await failure(settled(phone(silent)))).match(
      /^The screen never settled: 0 hierarchy\(\) reads .*; last: hierarchy\(\) was cut off after .*the time for reading the page was up$/
    )
  })

  it('makes no more failed reads once the time for the page is up', async function () {
    const m = phone(refuses)
    expect(await failure(all(m, Date.now()))).match(
      /hierarchy\(\) failed 1 times .*source timed out/
    )
    expect(m.reads()).equals(1)
  })

  it('settles on two reads alike', async function () {
    const m = phone(page('one'), page('two'))
    expect((await settled(m)).map(({ text }) => text)).includes('two')
    expect(m.reads()).equals(3)
  })

  it('says how many reads a page that never settles took', async function () {
    limits.settleMs = 1200
    let turn = 0
    const m = phone(async () => await page(String(turn++))())
    expect(await failure(settled(m))).match(
      /^The screen never settled: \d+ hierarchy\(\) reads in \d+\.\d s, no two in a row alike$/
    )
  })

  describe('placeOn', function () {
    it('asks for one part by id or text, longer than Mason would look', async function () {
      const { device: one, asked } = device([], [found(at(300))])
      expect(await placeOn(one.m, ROW)).deep.equals(at(300))
      await placeOn(one.m, { text: 'Umpire' })
      expect(asked.map(([part]) => part)).deep.equals([
        { id: 'row-1', timeout: 60000 },
        { text: 'Umpire', timeout: 60000 }
      ])
      expect(asked[0][1].signal).instanceOf(AbortSignal)
      expect(log).deep.equals([])
    })

    it('answers nothing for a part refused, which it tells, or with no place', async function () {
      const { device: one } = device([], [refused, found()])
      expect(await placeOn(one.m, ROW)).equals(undefined)
      expect(log[0]).match(/assertVisible\(row-1\) failed after .*no such/)
      expect(await placeOn(one.m, ROW)).equals(undefined)
    })

    it('tells a slow answer', async function () {
      limits.slowMs = 0
      await placeOn(device([], [found(at(300))]).device.m, ROW)
      expect(log[0]).match(/assertVisible\(row-1\) took \d+\.\d s$/)
    })

    it('names a call that is never answered, or cut off by the page’s time', async function () {
      const never: Find = async (_, options) => await silent(options)
      const { device: one } = device([], [never])
      expect(await failure(placeOn(one.m, ROW, Date.now() + 20))).match(
        /^assertVisible\(row-1\) was cut off after .*time for reading the page/
      )
      limits.readMs = 20
      expect(await failure(placeOn(one.m, ROW))).match(
        /^assertVisible\(row-1\) gave no answer in \d+\.\d s$/
      )
      expect(await placeOn(one.m, ROW).catch((e: unknown) => e)).instanceOf(
        HarnessError
      )
    })

    it('passes on that the hub was away, and settles nothing after it', async function () {
      for (const code of ['DAEMON_UNAVAILABLE', 'PEER_UNAVAILABLE']) {
        const away = Object.assign(new Error('no route'), { code })
        const { device: one, reads } = device(
          [rowAt(at(300))],
          [
            async () => {
              throw away
            }
          ]
        )
        expect(await settledOn(one, ROW).catch((e: unknown) => e)).equals(away)
        expect(reads()).equals(1)
      }
    })
  })

  describe('settledOn an iPhone', function () {
    const top = (nodes: ViewNode[]): number | undefined =>
      nodes.find(({ id }) => id === ROW.id)?.bounds?.y

    it('reads the page once and the part once where it stands still', async function () {
      const {
        device: one,
        reads,
        asked
      } = device([rowAt(at(300))], [found(at(301))])
      expect(top(await settledOn(one, ROW))).equals(300)
      expect([reads(), asked.length]).deep.equals([1, 1])
    })

    it('proves a tree it is given without another whole read', async function () {
      const {
        device: one,
        reads,
        asked
      } = device([rowAt(at(300))], [found(at(300))])
      const given = await all(one.m)
      expect(await settledOn(one, ROW, given)).equals(given)
      expect([reads(), asked.length]).deep.equals([1, 1])
    })

    it('reads again after a part that moved, by two points or sideways, or is refused', async function () {
      const {
        device: one,
        reads,
        asked
      } = device(
        [rowAt(at(300)), rowAt(at(302)), rowAt(at(302, 9)), rowAt(at(280))],
        [found(at(302)), found(at(302, 9)), refused, found(at(280))]
      )
      expect(top(await settledOn(one, ROW))).equals(280)
      expect([reads(), asked.length]).deep.equals([4, 4])
    })

    for (const [where, bounds] of [
      ['not in the tree', undefined],
      ['off the screen', at(900)]
    ] as const)
      it(`settles on two whole reads alike for a part ${where}, and asks for none`, async function () {
        const {
          device: one,
          reads,
          asked
        } = device([rowAt(bounds, 'Loading'), rowAt(bounds)], [refused])
        expect(top(await settledOn(one, ROW))).equals(bounds?.y)
        expect([reads(), asked.length]).deep.equals([3, 0])
      })

    it('waits for a part that comes', async function () {
      const {
        device: one,
        reads,
        asked
      } = device([rowAt(undefined), rowAt(at(300))], [found(at(300))])
      expect(top(await settledOn(one, ROW))).equals(300)
      expect([reads(), asked.length]).deep.equals([2, 1])
    })

    it('names the part and both places when the time is up', async function () {
      limits.settleMs = 60
      const { device: one } = device(
        [rowAt(at(300))],
        [
          async () => {
            await new Promise(resolve => setTimeout(resolve, 5))
            return { element: { bounds: at(340) } }
          }
        ]
      )
      expect(await failure(settledOn(one, ROW))).equals(
        'row-1 never stood still in 0.1 s: the page had it at 0,300 400x50, then it was at 0,340 400x50'
      )
    })

    it('says so when the last read is cut off by the page’s time', async function () {
      limits.settleMs = 30
      const { device: one } = device([silent], [refused])
      expect(await failure(settledOn(one, ROW))).match(
        /the page had it at nowhere, then it was at nowhere; last: hierarchy\(\) was cut off after/
      )
    })

    it('fails with a read that is never answered', async function () {
      limits.readMs = 20
      const { device: one } = device([silent], [refused])
      expect(await failure(settledOn(one, ROW))).match(
        /^hierarchy\(\) gave no answer/
      )
    })
  })

  it('reads Android’s page as settled does, and asks for no part', async function () {
    const {
      device: one,
      reads,
      asked
    } = device([rowAt(at(300)), rowAt(at(310))], [refused], 'android')
    const seen = await settledOn(one, ROW)
    expect(reads()).equals(3)
    expect(await settledOn(one, ROW, seen)).equals(seen)
    expect(reads()).equals(3)
    await glance(one)
    expect([reads(), asked.length]).deep.equals([5, 0])
  })

  it('looks at an iPhone’s page once', async function () {
    const { device: one, reads, asked } = device([rowAt(at(300))], [refused])
    await glance(one)
    expect([reads(), asked.length]).deep.equals([1, 0])
  })

  it('counts whole reads and reads of one part on each phone, failed ones too', async function () {
    await all(phone(page('another phone’s')))
    const { device: one } = device(
      [refuses, rowAt(at(300))],
      [refused, found(at(300))]
    )
    expect(readCounts(one.m)).deep.equals({ whole: 0, parts: 0 })
    await settledOn(one, ROW)
    expect(readCounts(one.m)).deep.equals({ whole: 3, parts: 2 })
  })

  describe('choose', function () {
    this.timeout(10000)
    const option =
      (bounds?: Bounds): Read =>
      async () => ({
        id: 'root',
        bounds: SCREEN,
        children: [{ text: 'Umpire' }, { text: 'Remove', bounds }]
      })
    const gone = option()
    const there = option(at(600))

    it('taps an option once that goes with the tap', async function () {
      const {
        device: one,
        tapped,
        reads
      } = device([there, gone], [found(at(600))])
      await choose(one, 'Remove')
      expect(tapped).deep.equals(['200,625'])
      expect(reads()).equals(2)
    })

    it('does not tap again from a look that caught the sheet sliding away', async function () {
      const { device: one, tapped } = device(
        [there, there, gone],
        [found(at(600)), refused]
      )
      await choose(one, 'Remove')
      expect(tapped).length(1)
    })

    it('taps an option again that stands still after a tap', async function () {
      const { device: one, tapped } = device(
        [there, there, gone],
        [found(at(600))]
      )
      await choose(one, 'Remove')
      expect(tapped).length(2)
    })

    it('fails when three taps leave the option', async function () {
      const { device: one, tapped } = device([there], [found(at(600))])
      expect(await failure(choose(one, 'Remove'))).equals(
        'Remove still shows after three taps'
      )
      expect(tapped).length(3)
    })

    it('fails, with no tap, for an option that never shows or goes before it', async function () {
      const { device: one, tapped } = device([gone], [refused])
      expect(await failure(choose(one, 'Remove'))).equals(
        'Remove went before it was tapped'
      )
      one.m.assertVisible = refused
      expect(await failure(choose(one, 'Remove'))).equals('no such element')
      expect(tapped).deep.equals([])
    })

    it('taps on Android once its page has settled', async function () {
      const {
        device: one,
        tapped,
        reads,
        asked
      } = device([there, there, gone], [refused], 'android')
      await choose(one, 'Remove')
      expect([tapped.length, reads(), asked.length]).deep.equals([1, 4, 0])
    })
  })

  it('says a page never settled when its time ends within a read, as a failed check', async function () {
    limits.settleMs = 1300
    let turn = 0
    const slow: Read = async options => {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 60)
        options!.signal!.addEventListener('abort', () => {
          clearTimeout(timer)
          reject(new Error('aborted'))
        })
      })
      if (++turn === 3) return await silent(options)
      return await page(String(turn))()
    }
    const error = await settled(phone(slow)).catch((e: unknown) => e)
    expect((error as Error).name).equals('AssertionError')
    expect((error as Error).message).match(
      /^The screen never settled: 2 hierarchy\(\) reads in .*alike; last: hierarchy\(\) was cut off/
    )
  })

  it('ends the run for a late call that is never answered, though the page’s time ended it', async function () {
    this.timeout(10000)
    limits.settleMs = 2000
    limits.stuckMs = 300
    let turn = 0
    const late: Read = async options =>
      ++turn === 3 ? await silent(options) : await page(String(turn))()
    const error = await settled(phone(late)).catch((e: unknown) => e)
    expect(error).instanceOf(HarnessError)
    expect((error as Error).message).match(
      /^hierarchy\(\) gave no answer in [\d.]+ s$/
    )

    const never: Find = async (_, options) => await silent(options)
    const { device: one } = device([rowAt(at(300))], [never])
    const part = await settledOn(one, ROW).catch((e: unknown) => e)
    expect(part).instanceOf(HarnessError)
    expect((part as Error).message).contains('gave no answer')
    expect(turn).equals(3)
  })

  it('keeps the steps of a run in a file of its own', async function () {
    const dir = join(mkdtempSync(join(tmpdir(), 'long-lists-')), 'tool-output')
    await inRun({}, async () => {
      currentRun()!.toolOutputDir = dir
      progress('one')
      progress('two')
    })
    progress('outside')
    expect(readFileSync(join(dir, 'progress.txt'), 'utf8')).match(
      /^\d\d:\d\d:\d\dZ one\n\d\d:\d\d:\d\dZ two\n$/
    )
  })

  it('writes a step with the time', function () {
    progress('typing a note')
    expect(log[0]).match(/^\d\d:\d\d:\d\dZ typing a note$/)
  })
})
