import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'

import { copyOf } from '../../test/fadingCopy'
import { FRAME_MS, installFrameClock, runFrames } from '../../test/frameClock'
import { mount, preferMotion, settle, unmount } from '../../test/gameFormDom'
import { layOutEach } from '../../test/revealDom'
import { NameLine } from './NameLine'

describe('a page’s line that says whose it is', () => {
  afterEach(unmount)

  it('keeps its line while the name is read, unheard, and fades the name in', async () => {
    let read: (name: string) => void = () => undefined
    function Host(): React.ReactElement {
      const [name, setName] = useState('')
      read = setName
      return <NameLine name={name} style={{ fontSize: 15 }} />
    }
    await mount(<Host />)
    const lines = (): HTMLElement[] => [
      ...document.querySelectorAll<HTMLElement>('[dir="auto"]')
    ]
    // A space no line drops, so it is as tall as the name's.
    expect(lines().map(line => line.textContent)).deep.equals(['\u00a0'])
    expect(lines()[0].getAttribute('aria-hidden')).equals('true')
    await act(async () => {
      read('Eastside')
    })
    const named = lines().find(line => line.textContent === 'Eastside')!
    expect(named.getAttribute('aria-hidden')).equals(null)
    expect(Number(copyOf(named).view.style.opacity)).below(1)
    await settle(400)
    expect(lines().map(line => line.textContent)).deep.equals(['Eastside'])
  })

  it('eases to the height of words that need another line, and moves nothing for words that do not', async () => {
    const SHORT = 'Every team'
    const LONGER = 'Every team · published'
    const LONGEST = 'Every team · replaces 12 upcoming games · published'
    let say: (name: string) => void = () => undefined
    function Host(): React.ReactElement {
      const [name, setName] = useState(SHORT)
      say = setName
      return <NameLine name={name} style={{ fontSize: 15 }} />
    }
    const clock = installFrameClock()
    const undo = [
      preferMotion(false),
      layOutEach(({ textContent }) => (textContent!.includes('12') ? 38 : 19))
    ]
    try {
      await mount(<Host />)
      const box = document
        .querySelector('[dir="auto"]')!
        .closest<HTMLElement>('[style*="margin"]')!
      const change = async (name: string): Promise<number[]> => {
        await act(async () => {
          say(name)
        })
        const drawn: number[] = []
        for (let passed = 0; passed < 320; passed += FRAME_MS) {
          const { height } = box.style
          drawn.push(height === 'auto' ? box.offsetHeight : parseFloat(height))
          await runFrames(clock, FRAME_MS)
        }
        return drawn
      }
      expect(new Set(await change(LONGER))).deep.equals(new Set([19]))
      const heights = await change(LONGEST)
      expect(heights[0]).equals(19)
      expect(heights.at(-1)).equals(38)
      expect(heights.some(height => height > 20 && height < 37)).equals(true)
    } finally {
      for (const one of undo.reverse()) one()
      clock.restore()
    }
  })
})
