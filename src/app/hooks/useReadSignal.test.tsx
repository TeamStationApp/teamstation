import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { useEffect } from 'react'

import { redraw, unmount } from '../../test/gameFormDom'
import { useReadSignal } from './useReadSignal'

describe('the signal of a list’s reads', () => {
  afterEach(async () => {
    await unmount()
  })

  it('is one for a key, aborted before the next key reads and once the screen is gone', async () => {
    const seen: AbortSignal[] = []
    const states: boolean[] = []
    function Reads({ of }: { of: string }): null {
      const signal = useReadSignal(of)
      useEffect(() => {
        if (seen.length > 0) states.push(seen[seen.length - 1].aborted)
        seen.push(signal())
        expect(signal() === seen[seen.length - 1]).equals(true)
      }, [of, signal])
      return null
    }
    await redraw(<Reads of="a" />)
    await redraw(<Reads of="a" />)
    expect(seen).has.length(1)
    await redraw(<Reads of="b" />)
    expect(states).deep.equals([true])
    expect(seen.map(one => one.aborted)).deep.equals([true, false])
    await unmount()
    expect(seen.map(one => one.aborted)).deep.equals([true, true])
  })
})
