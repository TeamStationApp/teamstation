import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  pageAtRest,
  type PagePosition,
  type PlaysApp,
  type RestClock,
  wheel
} from './playsApp'

const AT: PagePosition = {
  y: 600,
  end: 2400,
  viewport: 852,
  spacer: 0,
  lastLineBottom: 2535.5,
  lastLine: 13
}

/** A page whose position at `ms` since the start is `at(ms)`, on a clock only sleeping moves. */
function fakePage(at: (ms: number) => PagePosition): {
  app: PlaysApp
  clock: RestClock
  elapsed: () => number
  reads: () => number
} {
  let ms = 0
  let reads = 0
  const page = {
    evaluate: async () => {
      reads++
      return { ...at(ms) }
    }
  }
  return {
    app: { web: { web: page } } as unknown as PlaysApp,
    clock: {
      now: () => ms,
      sleep: async wait => {
        ms += wait
      }
    },
    elapsed: () => ms,
    reads: () => reads
  }
}

/** What the wait threw, or undefined when it returned. */
async function failureOf(wait: Promise<unknown>): Promise<Error | undefined> {
  try {
    await wait
  } catch (error) {
    return error as Error
  }
}

describe('pageAtRest', function () {
  it('returns a page that never moves after 300 ms and four reads', async function () {
    const page = fakePage(() => AT)
    expect(await pageAtRest(page.app, page.clock)).deep.equals(AT)
    expect(page.elapsed()).equals(300)
    expect(page.reads()).equals(4)
  })

  it('holds out for the 300 ms when its sleeps end early', async function () {
    const page = fakePage(() => AT)
    const { now, sleep } = page.clock
    await pageAtRest(page.app, {
      now,
      sleep: async ms => {
        await sleep(ms / 2)
      }
    })
    expect(page.elapsed()).equals(300)
    expect(page.reads()).equals(7)
  })

  it('returns the last position of a page that moves, then stops', async function () {
    const page = fakePage(ms => ({ ...AT, y: Math.max(0, 600 - ms) }))
    expect(await pageAtRest(page.app, page.clock)).deep.equals({ ...AT, y: 0 })
    expect(page.elapsed()).equals(900)
  })

  it('does not take a 200 ms pause for the end', async function () {
    const page = fakePage(ms => ({
      ...AT,
      y: ms < 100 ? 600 : ms <= 300 ? 400 : 200
    }))
    expect((await pageAtRest(page.app, page.clock)).y).equals(200)
    expect(page.elapsed()).equals(700)
  })

  const others: Array<Partial<PagePosition>> = [
    { end: 2500 },
    { viewport: 800 },
    { spacer: 40 },
    { lastLineBottom: 2600 },
    { lastLineBottom: null },
    { lastLine: 14 }
  ]
  for (const moved of others) {
    it(`counts ${JSON.stringify(moved)} alone as moving`, async function () {
      const page = fakePage(ms => (ms < 300 ? AT : { ...AT, ...moved }))
      expect(await pageAtRest(page.app, page.clock)).deep.equals({
        ...AT,
        ...moved
      })
      expect(page.elapsed()).equals(600)
    })
  }

  it('fails at 15 s on a page that never stops, naming its first and last position', async function () {
    const page = fakePage(ms => ({ ...AT, y: ms }))
    const error = await failureOf(pageAtRest(page.app, page.clock))
    expect(error?.name).equals('AssertionError')
    expect(error?.message).includes('still moving after 15000 ms')
    expect(error?.message).includes('first {"y":0,')
    expect(error?.message).includes('last {"y":15000,')
    expect(page.elapsed()).equals(15000)
  })

  it('passes on the error of a read that throws', async function () {
    const lost = new Error('the page is gone')
    const app = {
      web: {
        web: {
          evaluate: async () => {
            throw lost
          }
        }
      }
    } as unknown as PlaysApp
    expect(await failureOf(pageAtRest(app))).equals(lost)
  })
})

describe('wheel', function () {
  for (const direction of ['up', 'down'] as const) {
    it(`scrolls ${direction} once a turn, then waits for the page alone`, async function () {
      const did: string[] = []
      const app = {
        m: {
          scroll: async (step: { direction: string }) => {
            did.push(`scroll ${step.direction}`)
          },
          waitForAnimationToEnd: async () => {
            did.push('waitForAnimationToEnd')
          }
        },
        web: {
          web: {
            evaluate: async () => {
              did.push('read')
              return { ...AT }
            }
          }
        }
      } as unknown as PlaysApp
      await wheel(app, direction, 3)
      expect(did.slice(0, 3)).deep.equals(Array(3).fill(`scroll ${direction}`))
      // Reads, at least the four a rest takes, and nothing else after them.
      expect(did.length).greaterThanOrEqual(7)
      expect(did.slice(3).every(step => step === 'read')).equals(true)
    })
  }
})
