import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { motionSettled } from '../../test/motionTesting'
import { ThemeProvider } from '../theme/ThemeContext'
import { RadioMark } from './RadioMark'

let root: Root | undefined
let host: HTMLElement
async function draw(on: boolean, eased?: boolean): Promise<void> {
  if (root == null) {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <RadioMark on={on} eased={eased} />
      </ThemeProvider>
    )
  })
}
const ring = (): HTMLElement => host.firstElementChild as HTMLElement
const colour = (): string => getComputedStyle(ring()).borderTopColor

describe('a radio mark', () => {
  afterEach(async () => {
    await act(async () => root?.unmount())
    root = undefined
    document.body.replaceChildren()
  })

  it('changes at once without `eased`, a ring and a dot that comes and goes', async () => {
    await draw(false)
    const off = colour()
    expect(ring().children).length(0)
    await draw(true)
    expect(ring().children).length(1)
    expect(colour()).not.equals(off)
    await draw(false)
    expect(ring().children).length(0)
    expect(colour()).equals(off)
  })

  it('eases with it, to the colours it has without', async () => {
    await draw(false)
    const off = colour()
    await draw(true)
    const on = colour()
    await act(async () => {
      root!.unmount()
    })
    root = undefined
    await draw(false, true)
    const dot = (): HTMLElement => ring().firstElementChild as HTMLElement
    const mark = ring()
    expect(getComputedStyle(dot()).opacity).equals('0')
    await draw(true, true)
    await motionSettled()
    expect(ring()).equals(mark)
    expect(getComputedStyle(dot()).opacity).equals('1')
    expect(plain(colour())).equals(plain(on))
    await draw(false, true)
    await motionSettled()
    expect(getComputedStyle(dot()).opacity).equals('0')
    expect(plain(colour())).equals(plain(off))
  })
})

/** One colour's numbers, however it is written. */
const plain = (colour: string): string =>
  (colour.match(/[\d.]+/g) ?? []).slice(0, 3).join(' ')
