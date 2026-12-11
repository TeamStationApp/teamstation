import { expect } from 'chai'
import { describe, it } from 'mocha'

import { tapPoint, tapResized } from './tapPoint'

describe('tapPoint', function () {
  it('is the point form the device driver acts on, in whole pixels', function () {
    expect(tapPoint({ x: 12, y: 340 })).deep.equals({ point: '12,340' })
    expect(tapPoint({ x: 12.4, y: 339.5 })).deep.equals({ point: '12,340' })
  })
})

describe('tapResized', function () {
  const sizes = {
    opened: { width: 402, height: 874 },
    page: { width: 1280, height: 720 }
  }
  /** A tap that Mason refuses in the point form and takes as `{ x, y }`. */
  function bounded(sent: unknown[]) {
    return async (target: unknown): Promise<string> => {
      sent.push(target)
      if (typeof target === 'object' && target !== null && 'point' in target)
        throw new Error(
          'tapOnPoint: x coordinate 640 out of screen bounds (0-402)'
        )
      return 'tapped'
    }
  }
  const outcome = async (work: Promise<unknown>): Promise<unknown> =>
    await work.then(
      () => null,
      (thrown: unknown) => thrown
    )

  it("sends the point and answers the tap's own answer", async function () {
    const sent: unknown[] = []
    expect(
      await tapResized({ x: 120.4, y: 300 }, sizes, async target => {
        sent.push(target)
        return 'tapped'
      })
    ).equals('tapped')
    expect(sent).deep.equals([{ point: '120,300' }])
  })

  it('taps again as x and y a refused point on the page but past the opening window', async function () {
    const sent: unknown[] = []
    expect(await tapResized({ x: 640.4, y: 700 }, sizes, bounded(sent))).equals(
      'tapped'
    )
    expect(sent).deep.equals([{ point: '640,700' }, { x: 640, y: 700 }])
  })

  it('fails a refused point off the page itself', async function () {
    const sent: unknown[] = []
    const error = await outcome(
      tapResized({ x: 1300, y: 700 }, sizes, bounded(sent))
    )
    expect(String(error)).match(/out of screen bounds/)
    expect(sent).lengthOf(1)
  })

  it('fails a refused point inside the opening window', async function () {
    const sent: unknown[] = []
    const error = await outcome(
      tapResized({ x: 200, y: 300 }, sizes, bounded(sent))
    )
    expect(String(error)).match(/out of screen bounds/)
    expect(sent).lengthOf(1)
  })

  it('reads the page size only on a refusal, and needs no opening size', async function () {
    const sent: unknown[] = []
    let reads = 0
    const page = async (): Promise<{ width: number; height: number }> => {
      reads++
      return { width: 1280, height: 720 }
    }
    expect(
      await tapResized({ x: 120, y: 300 }, { page }, async target => {
        sent.push(target)
        return 'tapped'
      })
    ).equals('tapped')
    expect(reads).equals(0)
    expect(
      await tapResized({ x: 640, y: 700 }, { page }, bounded(sent))
    ).equals('tapped')
    expect(reads).equals(1)
    expect(sent.slice(1)).deep.equals([
      { point: '640,700' },
      { x: 640, y: 700 }
    ])
  })

  it('passes any other error through', async function () {
    const error = await outcome(
      tapResized({ x: 640, y: 700 }, sizes, async () => {
        throw new Error('element not found')
      })
    )
    expect(String(error)).match(/element not found/)
  })
})
