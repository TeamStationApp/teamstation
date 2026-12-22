import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import type { FlagKind, MotionFlag } from '../../core/motion'
import { snapsIn } from './changeMotion'

describe('snapsIn', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'change-motion-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const flag = (
    kind: FlagKind,
    after: number,
    ...elements: string[]
  ): MotionFlag => ({
    kind,
    elements,
    frames: [after - 1, after],
    times: [],
    detail: `${kind} ${elements.join()}`
  })
  /** What is left of `flags`, in frames this many milliseconds apart. */
  const left = (gaps: number[], flags: MotionFlag[]): string[] => {
    const report = join(dir, 'report.json')
    let t = 0
    const frames = [{ t }, ...gaps.map(gap => ({ t: (t += gap) }))]
    writeFileSync(report, JSON.stringify({ samples: { frames } }))
    return snapsIn({ flags, report }).map(({ detail }) => detail)
  }
  const EVEN = [16, 16, 16]

  it('lets the next section come whole, but not the recap', () => {
    expect(
      left(EVEN, [
        flag('pop-in', 2, 'event-info'),
        flag('pop-in', 2, 'recap-article'),
        flag('snap', 2, 'pill-band')
      ])
    ).deep.equals(['pop-in recap-article'])
  })

  it('takes what leaves one layout and comes in the other for unchanged', () => {
    expect(
      left(EVEN, [
        flag('pop-in', 2, 'settings-pill-tab'),
        flag('pop-out', 2, 'settings-pill-tab'),
        flag('pop-out', 3, 'settings-pill-tab')
      ])
    ).deep.equals(['pop-out settings-pill-tab'])
  })

  it('takes a pill drawn by one layout and then the other for unchanged, one for one', () => {
    const swapped = ['glass-tab-place', 'glass-tab-pill', 'Videos'].flatMap(
      name => [flag('pop-out', 2, name), flag('pop-in', 2, name)]
    )
    expect(left(EVEN, swapped)).deep.equals([])
    // One place more that goes, a pill that comes in another frame.
    expect(
      left(EVEN, [
        ...swapped,
        flag('pop-out', 2, 'glass-tab-place'),
        flag('pop-in', 3, 'glass-tab-pill')
      ])
    ).deep.equals(['pop-out glass-tab-place', 'pop-in glass-tab-pill'])
  })

  it('lets a label go as its place closes over it, but not the place or the pill', () => {
    const label = [
      flag('pop-out', 2, 'glass-tab-label'),
      flag('pop-out', 2, 'glass-tab-face-active'),
      flag('pop-out', 2, 'Plays')
    ]
    expect(left(EVEN, label)).deep.equals([])
    for (const gone of ['glass-tab-place', 'glass-tab-pill'])
      expect(left(EVEN, [...label, flag('pop-out', 2, gone)])).deep.equals([
        'pop-out glass-tab-label',
        'pop-out glass-tab-face-active',
        'pop-out Plays',
        `pop-out ${gone}`
      ])
    // Gone in another frame, it says nothing of these.
    expect(
      left(EVEN, [...label, flag('pop-out', 3, 'glass-tab-place')])
    ).deep.equals(['pop-out glass-tab-place'])
    // One that comes, or moves, at once is a snap.
    expect(
      left(EVEN, [flag('pop-in', 2, 'Plays'), flag('snap', 2, 'Plays')])
    ).deep.equals(['pop-in Plays', 'snap Plays'])
  })

  it('lets a label be back in its colour as the pill leaves it, and only then', () => {
    const off = flag('pop-out', 2, 'glass-tab-face-active')
    expect(
      left(EVEN, [off, flag('pop-in', 2, 'glass-tab-face-idle')])
    ).deep.equals([])
    const snaps = [
      flag('pop-in', 3, 'glass-tab-face-idle'),
      flag('pop-in', 2, 'glass-tab-pill'),
      flag('pop-in', 3, 'glass-tab-face-active')
    ]
    expect(left(EVEN, [off, ...snaps])).deep.equals(
      snaps.map(({ detail }) => detail)
    )
  })

  it('judges nothing by a frame held up for as long as the motion', () => {
    const place = [flag('pop-out', 2, 'glass-tab-place')]
    expect(left([16, 39, 16], place)).deep.equals(['pop-out glass-tab-place'])
    expect(left([16, 40, 16], place)).deep.equals([])
    expect(left([40, 16, 16], place)).deep.equals([])

    const stream = [flag('snap', 2, 'plays-stream')]
    expect(left([16, 139, 16], stream)).deep.equals(['snap plays-stream'])
    expect(left([16, 140, 16], stream)).deep.equals([])

    const gone = [flag('pop-out', 2, 'plays-stream')]
    expect(left([16, 139, 16], gone)).deep.equals(['pop-out plays-stream'])
    expect(left([16, 140, 16], gone)).deep.equals([])
  })

  it('keeps every other kind of flag', () => {
    expect(left(EVEN, [flag('swap', 2, 'Saved', 'Failed')])).deep.equals([
      'swap Saved,Failed'
    ])
  })
})
