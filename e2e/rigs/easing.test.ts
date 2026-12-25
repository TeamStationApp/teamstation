import { expect } from 'chai'

import type { Box, MotionSamples } from '../core/motion'
import { easingOf, easingProblems } from './easing'

/** One element's samples, a box a frame; undefined where it is not on the page. */
function samples(label: string, boxes: Array<Box | undefined>): MotionSamples {
  return {
    viewport: { width: 400, height: 800 },
    tracks: { a: { label, text: true } },
    frames: boxes.map((box, index) => ({
      t: index * 16,
      dt: 16,
      ...(box === undefined ? {} : { boxes: { a: box } })
    }))
  }
}

const at = (y: number, opacity = 1): Box => [0, y, 100, 40, opacity, 1]

describe('e2e easing', function () {
  it('passes a part that fades or slides through frames, in or out', function () {
    const fade = [0.2, 0.5, 0.8, 1].map(opacity => at(10, opacity))
    expect(
      easingProblems(samples('Card', [undefined, ...fade]), [
        { name: 'Card', how: 'in' }
      ])
    ).deep.equals([])
    expect(
      easingProblems(samples('Card', [...fade.reverse(), undefined]), [
        { name: /^Car/, how: 'out' }
      ])
    ).deep.equals([])
  })
  it('names a part that snaps in, and one that never came', function () {
    const seen = samples('Card', [undefined, at(10), at(10)])
    expect(
      easingProblems(seen, [
        { name: 'Card', how: 'in' },
        { name: 'Row', how: 'in' },
        { name: 'Card', how: 'out' }
      ])
    ).deep.equals([
      'Card came in in 0 frames between',
      'Row never came in',
      'Card never left'
    ])
  })
  it('measures a move and how far it goes past its place', function () {
    const moved = [100, 60, 30, 10].map(y => at(y))
    expect(
      easingOf(samples('Row', moved), { name: 'Row', how: 'moves' })
    ).deep.equals({ between: 2, past: 0, moved: 90 })
    const bounced = [100, 40, -5, 10].map(y => at(y))
    expect(
      easingProblems(samples('Row', bounced), [{ name: 'Row', how: 'moves' }])
    ).deep.equals(['Row went 15 px past its place'])
  })
  it('takes one that stays for a move, and never one that comes or leaves', function () {
    const coming = samples('Row', [undefined, at(90), at(50), at(10)])
    expect(easingOf(coming, { name: 'Row', how: 'moves' })).equals(undefined)
    const still = samples('Row', [at(10), at(10), at(10)])
    expect(easingProblems(still, [{ name: 'Row', how: 'moves' }])).deep.equals([
      'Row moved in 0 frames between'
    ])
  })
  it('holds a part that is to stay to its place', function () {
    const stays = [{ name: 'Row', how: 'stays' as const }]
    const still = samples('Row', [at(10), at(10), at(10)])
    expect(easingProblems(still, stays)).deep.equals([])
    // There and back again counts, though it ends where it began.
    const twice = samples('Row', [at(10), at(40), at(10)])
    expect(easingProblems(twice, stays)).deep.equals([
      'Row moved 30 px and was to stay'
    ])
  })
  it('judges a part by its own text as well as its name', function () {
    const s = samples('Row', [undefined, at(30, 0.3), at(20, 0.6), at(10)])
    s.tracks.a.content = 'No players match'
    expect(
      easingProblems(s, [{ name: 'No players match', how: 'in' }])
    ).deep.equals([])
  })
  it('follows a part whose words change on the way, while they still match', function () {
    const s = samples('No teams match "ab"', [at(10), undefined, undefined])
    s.tracks.b = { label: 'No teams match "a"', text: true, swapOf: 'a' }
    s.frames[1].boxes = { b: at(10, 0.6) }
    s.frames[2].boxes = { b: at(10, 0.2) }
    s.frames.push({ t: 48 })
    expect(easingProblems(s, [{ name: /^No teams/, how: 'out' }])).deep.equals(
      []
    )
  })
})
