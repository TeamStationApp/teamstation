import { expect } from 'chai'
import { describe, it } from 'mocha'

import { foundTwice, type MotionFinding } from './motionFindings'

const finding = (over: Partial<MotionFinding> = {}): MotionFinding => ({
  pass: 'moving',
  label: 'create-steps',
  kind: 'pop-out',
  element: 'Continue',
  detail: 'Continue left at full opacity in one frame',
  ...over
})

describe('what a repeated motion check found', () => {
  it('keeps what was found both times, though its times and distances differ', () => {
    const first = [finding(), finding({ element: 'Cancel' })]
    const second = [finding({ detail: 'told otherwise' })]
    expect(foundTwice(first, second)).deep.equals([first[0]])
  })

  it('reads a name that carries each run’s own mark as the same name', () => {
    const first = [finding({ element: 'Demo Motion 0407ad01' })]
    expect(
      foundTwice(first, [finding({ element: 'Demo Motion 00eea899' })])
    ).deep.equals(first)
    // A word is no such mark, though every letter of it could be in one.
    expect(
      foundTwice(
        [finding({ element: 'defaced' })],
        [finding({ element: 'effaced' })]
      )
    ).deep.equals([])
  })

  it('drops what another pass, change or kind of flag was found for', () => {
    for (const over of [
      { pass: 'reduced' as const },
      { label: 'create-error' },
      { kind: 'snap' }
    ])
      expect(foundTwice([finding()], [finding(over)])).deep.equals([])
  })
})
