import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import { redraw, settle, unmount } from '../../test/gameFormDom'
import { onSteadyClock } from '../../test/steadyClock'
import { ChangingText } from './ChangingText'
import { ENTER_MS, STALL_MS } from './stateMotion'

/** What is drawn, and the words fading out over it, if any. */
const shown = (): { text: string; old: string | null } => {
  const old = document.querySelector('[aria-hidden="true"]')
  const all = document.body.textContent ?? ''
  const leaving = old?.textContent ?? null
  return {
    text: leaving == null ? all : all.slice(leaving.length),
    old: leaving
  }
}
const draw = async (text: string, scope = 'a'): Promise<void> => {
  await redraw(<ChangingText text={text} scope={scope} />)
}

describe('a table’s text that changes', function () {
  onSteadyClock({ holdTimeouts: true })
  afterEach(unmount)

  it('fades from the old words to the new, then rests as a plain text', async function () {
    await draw('3.5')
    expect(shown()).deep.equals({ text: '3.5', old: null })
    await draw('4')
    expect(shown()).deep.equals({ text: '4', old: '3.5' })
    // Changed again before that ends: from what was last read.
    await draw('4.5')
    expect(shown()).deep.equals({ text: '4.5', old: '4' })
    await settle(ENTER_MS + STALL_MS + 50)
    expect(shown()).deep.equals({ text: '4.5', old: null })
    // Drawn again with the same words, nothing moves.
    await draw('4.5')
    expect(shown().old).equals(null)
  })

  it('changes at once with the table as a whole, and fades again after that', async function () {
    await draw('3.5')
    await draw('4')
    await draw('Ted', 'b')
    expect(shown()).deep.equals({ text: 'Ted', old: null })
    await draw('Frank', 'b')
    expect(shown()).deep.equals({ text: 'Frank', old: 'Ted' })
  })

  it('eases its height from the old words’ to the new ones’, once both are measured', async function () {
    await draw('Hawks, Majors and Minors')
    await draw('Hawks')
    const old = document.querySelector<HTMLElement>('[aria-hidden="true"]')!
    const box = old.parentElement!
    const layOut = async (at: Element, height: number): Promise<void> => {
      const view = at as Element & {
        __reactLayoutHandler?: (event: unknown) => void
      }
      await act(async () => {
        view.__reactLayoutHandler!({ nativeEvent: { layout: { height } } })
      })
    }
    await layOut(old, 40)
    // The old words hold it until the new ones have a height to go to.
    expect(box.style.height).equals('')
    await layOut(old.nextElementSibling!, 20)
    // The old words lay out again in the lower box: that starts nothing anew.
    await layOut(old, 20)
    const heights: number[] = []
    for (let tries = 0; tries < 100 && heights.at(-1) !== 20; ++tries) {
      if (box.style.height !== '') heights.push(parseFloat(box.style.height))
      await settle(10)
    }
    expect(heights[0], 'from the old height').within(30, 40)
    expect(
      heights.some(height => height > 20 && height < 40),
      `on the way (${heights.join(', ')})`
    ).equals(true)
    expect(heights, 'only ever shorter').deep.equals(
      [...heights].sort((a, b) => b - a)
    )
    expect(heights.at(-1), 'to the new height').equals(20)
    await settle(ENTER_MS + STALL_MS + 50)
    expect(shown()).deep.equals({ text: 'Hawks', old: null })
  })
})
