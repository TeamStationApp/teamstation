import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { WebSession } from '../../core/spec'
import { type ThumbFrame, thumbProblem, watchThumb } from './selectorThumb'

const way = (...offs: number[]): ThumbFrame[] => [
  { tab: 'Lineup', off: 0, misfit: 0 },
  ...offs.map(off => ({ tab: 'Defense', off, misfit: 0.02 }))
]

describe('the roster selector’s thumb', function () {
  it('passes one that slides to its tab, or stands there at once with Reduce Motion', function () {
    const slid = way(-80, -65, -48, -30, -14, -3, 0)
    expect(thumbProblem(slid, 'Defense', true)).equals(undefined)
    expect(thumbProblem(way(-80, 0), 'Defense', false)).equals(undefined)
    expect(thumbProblem(way(0, 0), 'Defense', false)).equals(undefined)
  })

  it('names a jump, a slide that never was, a wrong end and a wrong size', function () {
    const jumped = way(-80, -79.7, -80, 0)
    expect(thumbProblem(jumped, 'Defense', true)).equals(
      'the thumb went 80.0 of its 80.0 px to Defense in one frame'
    )
    expect(thumbProblem(way(0, 0), 'Defense', true)).contains(
      'as it was chosen'
    )
    for (const slides of [true, false])
      expect(thumbProblem(way(-80, -70), 'Defense', slides)).contains(
        'ends -70.0 px from Defense'
      )
    expect(thumbProblem(way(), 'Defense', true)).contains('never chosen')
    const wide = [...way(-80), { tab: 'Defense', off: 0, misfit: 19.7 }]
    expect(thumbProblem(wide, 'Defense', true)).contains('19.7 px off its tab')
  })

  it('reads the page’s frames until it is ended', async function () {
    const scripts: string[] = []
    const frames = way(-80, 0)
    const page = {
      evaluate: async (script: string) => {
        scripts.push(script)
        return scripts.length === 2 ? frames : undefined
      }
    } as unknown as WebSession['page']
    const end = await watchThumb(page)
    expect(scripts).length(1)
    expect(await end()).equals(frames)
    for (const script of scripts) expect(script).not.match(/\?\.|\?\?/)
  })
})
