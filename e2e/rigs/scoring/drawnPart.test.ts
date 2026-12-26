import { runInNewContext } from 'node:vm'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { WebSession } from '../../core/spec'
import { flashProblem, slowTimers, watchDrawnPart } from './drawnPart'

const page = (globals: Record<string, unknown>): WebSession['page'] =>
  ({
    evaluate: async (script: string) => runInNewContext(script, globals)
  }) as unknown as WebSession['page']

describe('the drawn part of a view', function () {
  it('names a part shown whole for some frames, or cut for some', function () {
    expect(flashProblem([44, 40, 33, 28, 24, 48, 48, 24, 24])).equals(
      '24.0 px of it were drawn, then 48.0 px for 2 frames, then 24.0 px again'
    )
    expect(flashProblem([48, 48, 24, 48])).contains('for 1 frames')
  })

  it('passes one that eases, either way, or is cut once', function () {
    expect(flashProblem([44, 40, 36, 32, 29, 26, 24, 24])).equals(undefined)
    expect(flashProblem([24, 26, 29, 32, 36, 40, 44])).equals(undefined)
    expect(flashProblem([48, 24, 24])).equals(undefined)
    expect(flashProblem([])).equals(undefined)
  })

  it('leaves out what the boxes around the view cut', async function () {
    const box = (top: number, bottom: number, overflowY: string): object => ({
      overflowY,
      getBoundingClientRect: () => ({ top, bottom })
    })
    const body = {}
    const outer = { ...box(0, 28, 'hidden'), parentElement: body }
    const inner = { ...box(0, 10, 'visible'), parentElement: outer }
    const view = { ...box(4, 52, 'visible'), parentElement: inner }
    const frames: Array<() => void> = []
    const window: Record<string, unknown> = {}
    const read = await watchDrawnPart(
      page({
        window,
        document: { body, querySelector: () => view },
        innerHeight: 400,
        getComputedStyle: (one: object) => one,
        requestAnimationFrame: (run: () => void) => frames.push(run)
      }),
      '#view'
    )
    frames.shift()!()
    window.document = undefined
    expect(window.__drawnPart).deep.equals([24, 24])
    expect(await read()).deep.equals([24, 24])
    frames.shift()!()
    expect(frames, 'watched no more').has.length(0)
  })

  it('slows the page’s timers once', async function () {
    const asked: number[] = []
    const window: Record<string, unknown> = {
      setTimeout: (_run: () => void, ms: number) => asked.push(ms)
    }
    await slowTimers(page({ window }), 3)
    await slowTimers(page({ window }), 3)
    ;(window.setTimeout as (run: () => void, ms?: number) => void)(
      () => undefined,
      260
    )
    ;(window.setTimeout as (run: () => void, ms?: number) => void)(
      () => undefined
    )
    expect(asked).deep.equals([780, 0])
  })
})
