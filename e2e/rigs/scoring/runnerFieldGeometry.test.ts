import { expect } from 'chai'

import { nativeRunnerGeometry } from './runnerFieldGeometry'
import type { Node } from './scorerSheets'

const view = (
  id: string,
  x: number,
  y: number,
  width: number,
  height: number
): Node => ({ id, bounds: { x, y, width, height } })
const portrait = [
  view('baseball-screen', 0, 0, 393, 852),
  view('scoring-field-holder', 0, -20, 393, 872),
  view('scoring-notice-strip', 0, 778, 393, 74),
  view('Open scoring menu', 335, 39, 48, 48)
]

describe('native runner field measurements', () => {
  it('projects the diamond and defenders inside the measured field', () => {
    const field = nativeRunnerGeometry(portrait, 'ios')
    const [home, first, second, third] = [0, 1, 2, 3].map(i => field.base(i))
    expect(first.x).greaterThan(second.x)
    expect(third.x).lessThan(second.x)
    expect(home.y).greaterThan(first.y)
    expect(second.y).lessThan(third.y)
    expect(field.fielder('CF').y).lessThan(second.y)
  })
  it('locates the two scoreboard out lamps measured on the portrait iPhone', () => {
    const phone = [
      view('baseball-screen', 0, 0, 393, 852),
      view('scoring-field-holder', 0, -24, 393, 876),
      view('scoring-notice-strip', 0, 778, 393, 74),
      view('Open scoring menu', 337, 35, 48, 48)
    ]
    const lamps = nativeRunnerGeometry(phone, 'ios').outLamps
    // The 1178×2556 runner capture places the red lamp centers at (115,557) and (152,557).
    expect(
      lamps.map(({ x, y }) => [
        Math.round((x * 1178) / 393),
        Math.round((y * 2556) / 852)
      ])
    ).deep.equals([
      [115, 557],
      [152, 557]
    ])
  })

  it('follows the field when its window moves', () => {
    const shifted = portrait.map(n => ({
      ...n,
      bounds: { ...n.bounds!, x: n.bounds!.x + 30, y: n.bounds!.y + 55 }
    }))
    const from = nativeRunnerGeometry(portrait, 'ios').base(1)
    const to = nativeRunnerGeometry(shifted, 'ios').base(1)
    expect(to.x - from.x).closeTo(30, 0.001)
    expect(to.y - from.y).closeTo(55, 0.001)
  })
  it('reports the missing measurement rather than guessing where to touch', () => {
    expect(() => nativeRunnerGeometry(portrait.slice(1), 'ios')).throws(
      'baseball-screen'
    )
    expect(() => nativeRunnerGeometry(portrait.slice(0, 3), 'ios')).throws(
      'menu'
    )
    expect(() =>
      nativeRunnerGeometry(portrait, 'ios').fielder('missing')
    ).throws('Unknown fielder')
  })
})
