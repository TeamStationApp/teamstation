import { expect } from 'chai'
import { describe, it } from 'mocha'

import { hiddenScene } from './hiddenScene'

describe('hidden scene', () => {
  it('waits beside the screen on iOS, at full opacity, as far out as the scene is wide and more', () => {
    for (const width of [402, 874]) {
      const { scene, clip } = hiddenScene('ios', width)
      // Glass made under a transparent parent is never drawn.
      expect(scene).equals(undefined)
      expect(clip).deep.equals({ transform: [{ translateX: 2 * width }] })
      expect(clip).not.property('opacity')
    }
  })

  it('is transparent on Android and keeps its layout in a browser, neither moved', () => {
    expect(hiddenScene('android', 402)).deep.equals({ scene: { opacity: 0 } })
    expect(hiddenScene('web', 402)).deep.equals({
      scene: { visibility: 'hidden' }
    })
  })
})
