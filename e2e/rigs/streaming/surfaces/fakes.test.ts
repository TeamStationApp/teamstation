import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'
import { PNG } from 'pngjs'

import type { MaestroDevice } from '../../../core/maestro'
import { HEIGHT, renderFrame, WIDTH } from '../syntheticFrames'
import type { Image, Rect } from './regions'

/**
 * Stand-ins the surface tests share: a maestro-d device that records every call and
 * answers from a table, and PNG screenshots drawn to order.
 */

export type Call = [string, unknown]

export function fakeDevice(
  answers: Record<string, unknown | ((arg: unknown) => unknown)> = {}
): {
  device: MaestroDevice
  calls: Call[]
} {
  const calls: Call[] = []
  const device: MaestroDevice = new Proxy<MaestroDevice>(Object.create(null), {
    get(_target, name: string) {
      return async (arg: unknown) => {
        calls.push([name, arg])
        const answer = answers[name]
        if (typeof answer === 'function')
          return (answer as (arg: unknown) => unknown)(arg)
        return answer ?? { status: 'passed' }
      }
    }
  })
  return { device, calls }
}

/**
 * A fake device as an async function hands it back: the device's proxy answers
 * every name, `then` too, so an `await` would take it for a promise.
 */
export function awaitable<T extends object>(device: T): T {
  return new Proxy(device, {
    get: (target, name) =>
      name === 'then'
        ? undefined
        : (target as Record<string | symbol, unknown>)[name]
  })
}

/** A grey screenshot; `bright` regions (in pixels) drawn white. */
export function png(
  width: number,
  height: number,
  bright: Rect[] = []
): Uint8Array {
  const image = new PNG({ width, height })
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const lit = bright.some(
        r => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height
      )
      const at = (y * width + x) * 4
      image.data[at] = lit ? 255 : 60
      image.data[at + 1] = lit ? 255 : 60
      image.data[at + 2] = lit ? 255 : 60
      image.data[at + 3] = 255
    }
  }
  return PNG.sync.write(image)
}

/** One camera's tile in a drawn picture of the TV: frame `index` of its fixture (a frame of a flash is white). */
export interface DrawnTile {
  box: Rect
  index: number
}

const frames = new Map<number, Buffer>()
function frameOf(index: number): Buffer {
  const held =
    frames.get(index) ?? renderFrame({ index, startEpochMs: 0, label: 'SYNTH' })
  frames.set(index, held)
  return held
}

/**
 * The TV's screen as its capture card gives it: black, with each tile's
 * frame scaled into its box, all of it dimmed to `dim` as tvOS does while
 * Mason drives it, and `covers` (a banner) over it in grey.
 */
export function tvScreen(
  tiles: DrawnTile[],
  options: {
    width?: number
    height?: number
    dim?: number
    covers?: Rect[]
  } = {}
): Image {
  const { width = 1920, height = 1080, dim = 1, covers = [] } = options
  const data = new Uint8Array(width * height * 4)
  for (let at = 3; at < data.length; at += 4) data[at] = 255
  for (const { box, index } of tiles) {
    const frame = frameOf(index)
    const sx = WIDTH / box.width
    const sy = HEIGHT / box.height
    for (let y = 0; y < box.height; y++) {
      for (let x = 0; x < box.width; x++) {
        const to = ((box.y + y) * width + box.x + x) * 4
        for (let c = 0; c < 3; c++) {
          let sum = 0
          for (const dy of [0.25, 0.75]) {
            for (const dx of [0.25, 0.75]) {
              const fx = Math.floor((x + dx) * sx)
              const fy = Math.floor((y + dy) * sy)
              sum += frame[(fy * WIDTH + fx) * 3 + c]
            }
          }
          data[to + c] = Math.round((sum / 4) * dim)
        }
      }
    }
  }
  for (const r of covers) {
    for (let y = r.y; y < r.y + r.height; y++) {
      for (let x = r.x; x < r.x + r.width; x++)
        data.set([70, 70, 72, 255], (y * width + x) * 4)
    }
  }
  return { width, height, data }
}

/** A drawn picture as a PNG. */
export function encoded({ width, height, data }: Image): Uint8Array {
  const image = new PNG({ width, height })
  image.data.set(data)
  return PNG.sync.write(image)
}

export function fixture(name: string): string {
  return readFileSync(join(__dirname, '..', 'fixtures', name), 'utf8')
}

export function jsonFixture(name: string): unknown {
  return JSON.parse(fixture(name))
}

export const noSleep = async (): Promise<void> => {}

describe('the surface fakes', function () {
  it('record calls and answer from their table', async function () {
    const { device, calls } = fakeDevice({
      state: { foregroundApp: 'x' },
      hierarchy: () => ({})
    })
    expect(await device.state()).deep.equals({ foregroundApp: 'x' })
    expect(await device.tapOn({ text: 'A' })).deep.equals({ status: 'passed' })
    expect(calls.map(call => call[0])).deep.equals(['state', 'tapOn'])
    expect(PNG.sync.read(Buffer.from(png(4, 2))).width).equals(4)
  })
})
