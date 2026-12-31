import { expect } from 'chai'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from 'react-native'

import { ChangingPart } from './ChangingPart'

describe('ChangingPart', function () {
  let root: Root
  let host: HTMLElement
  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    host.remove()
  })
  const show = async (words: string | null): Promise<void> => {
    await act(async () => {
      root.render(
        <ChangingPart id={words} style={{ width: 40 }}>
          <Text>{words}</Text>
        </ChangingPart>
      )
    })
  }
  const settle = async (): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 300))
    })
  }
  const going = (): string[] =>
    [...host.querySelectorAll('[aria-hidden="true"]')].map(
      node => node.textContent ?? ''
    )
  const box = (): HTMLElement => host.firstElementChild as HTMLElement

  it('is a view around its children and no more until what it shows changes', async () => {
    await show('3')
    expect(box().children).length(1)
    expect(box().firstElementChild!.childElementCount).equals(0)
    await show('3')
    expect(box().firstElementChild!.childElementCount).equals(0)
    expect(going()).deep.equals([])
  })

  it('fades what it first showed out over what comes, and every later one, in a box of the same style', async () => {
    await show('3')
    const { width } = getComputedStyle(box())
    await show('4')
    expect(going()).deep.equals(['3'])
    expect(host.textContent).equals('43')
    expect(getComputedStyle(box()).width).equals(width)
    // What comes is drawn from nothing.
    expect(
      Number((box().firstElementChild as HTMLElement).style.opacity)
    ).below(1)
    await settle()
    expect(host.textContent).equals('4')
    await show('5')
    expect(going()).deep.equals(['4'])
    await settle()
    expect(host.textContent).equals('5')
  })

  it('comes from nothing and goes to nothing', async () => {
    await show(null)
    expect(host.textContent).equals('')
    await show('live')
    expect(host.textContent).equals('live')
    await settle()
    await show(null)
    expect(going()).deep.equals(['live'])
    await settle()
    expect(host.textContent).equals('')
  })

  it('brings back what it first showed as it was fading out', async () => {
    await show('3')
    await show('4')
    await show('3')
    expect(going()).deep.equals(['4'])
    await settle()
    expect(host.textContent).equals('3')
  })
})
