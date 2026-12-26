import { runInNewContext } from 'node:vm'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { WebSession } from '../../core/spec'
import { oneWayProblem, turnBack, watchTop } from './oneWay'

describe('a view that moves one way', function () {
  it('names one that turns back on its way, either way', function () {
    expect(oneWayProblem([55, 54.2, 52, 50.8, 53.9, 56.2, 57])).equals(
      'on its way from 55.0 to 57.0 px it went 4.2 px up and 6.2 px down'
    )
    expect(oneWayProblem([55, 58, 55])).contains('3.0 px up')
    expect(oneWayProblem([])).equals('it was never drawn')
  })

  it('passes one that goes up, or down, or stays, by whole pixels or not', function () {
    expect(oneWayProblem([55, 54, 51.2, 50, 49])).equals(undefined)
    expect(oneWayProblem([57, 58.4, 57.6, 60, 63])).equals(undefined)
    expect(oneWayProblem([57, 57])).equals(undefined)
  })

  it('reads its top, afresh from where another tab is pressed midway', async function () {
    let now = 0
    let top = 55
    const pressed: string[] = []
    const frames: Array<() => void> = []
    const window: Record<string, unknown> = {}
    const globals = {
      window,
      performance: { now: () => now },
      requestAnimationFrame: (run: () => void) => frames.push(run),
      document: {
        querySelector: (css: string) => ({
          getBoundingClientRect: () => ({ top }),
          click: () => pressed.push(css)
        })
      }
    }
    const page = {
      evaluate: async (script: string) =>
        await (runInNewContext(script, globals) as Promise<unknown>)
    } as unknown as WebSession['page']
    const frame = (): void => {
      for (const run of frames.splice(0)) run()
    }
    const read = await watchTop(page, '#tabs')
    const turned = turnBack(page, 'Defense', 'Lineup', '#tabs')
    for (const at of [0, 45, 90]) {
      now = at
      top -= 1
      frame()
    }
    expect(await turned).equals(52)
    top = 54
    frame()
    expect(await read()).deep.equals([52, 54])
    expect(pressed.map(css => /label="(\w+)"/.exec(css)![1])).deep.equals([
      'Defense',
      'Lineup'
    ])
  })
})
