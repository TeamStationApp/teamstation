import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { all, limits, progress, settled } from './longListsPhone'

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
  })

  it('ends a read when the time for the page is up', async function () {
    limits.settleMs = 20
    expect(await failure(settled(phone(silent)))).includes(
      'the time for reading the page was up'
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

  it('writes a step with the time', function () {
    progress('typing a note')
    expect(log[0]).match(/^\d\d:\d\d:\d\dZ typing a note$/)
  })
})
