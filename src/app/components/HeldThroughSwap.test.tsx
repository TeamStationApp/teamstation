import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from 'react-native'

import { HeldThroughSwap } from './HeldThroughSwap'

let root: Root | undefined
let host: HTMLDivElement

/** What the box's own `min-height` was as each drawing was taken away. */
let heldAtUnmount: string[] = []
let box: HTMLElement | null = null

/** A drawing that notes the box's hold as React takes it away. */
class Drawing extends React.Component<{ words: string }> {
  componentWillUnmount(): void {
    heldAtUnmount.push(box?.style.minHeight ?? 'no box')
  }

  render(): React.ReactElement {
    return <Text>{this.props.words}</Text>
  }
}

async function draw(shows: string, words = shows): Promise<void> {
  await act(async () => {
    root!.render(
      <HeldThroughSwap shows={shows}>
        <Drawing key={shows} words={words} />
      </HeldThroughSwap>
    )
  })
}

describe('HeldThroughSwap', () => {
  beforeEach(async () => {
    heldAtUnmount = []
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await draw('old')
    box = host.firstElementChild as HTMLElement
    // jsdom lays nothing out: the box stands 300 tall, as the old table did.
    const rect = box.getBoundingClientRect()
    rect.height = 300
    box.getBoundingClientRect = () => rect
  })

  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host.remove()
  })

  it('stands at its height while the old drawing is taken away, so the page never lays out without either', async () => {
    await draw('new')
    expect(heldAtUnmount).deep.equals(['300px'])
    expect(host.textContent).equals('new')
  })

  it('lets go of its height once the commit is in, for a Reveal around it to ease the change', async () => {
    await draw('new')
    expect(box!.style.minHeight).equals('')
  })

  it('holds nothing when what it shows is the same', async () => {
    await draw('old', 'old again')
    expect(heldAtUnmount).deep.equals([])
    expect(box!.style.minHeight).equals('')
    expect(host.textContent).equals('old again')
  })
})
