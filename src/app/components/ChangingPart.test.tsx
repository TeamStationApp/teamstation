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
  /** Until nothing is going any more, however slow the machine. */
  const settle = async (): Promise<void> => {
    const until = Date.now() + 5000
    do
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 300))
      })
    while (going().length > 0 && Date.now() < until)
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

  it('is its children alone without a style, and nothing for nothing, until it changes', async () => {
    const bare = async (words: string | null): Promise<void> => {
      await act(async () => {
        root.render(
          <ChangingPart id={words}>
            <Text testID="words">{words}</Text>
          </ChangingPart>
        )
      })
    }
    await bare(null)
    expect(host.childElementCount).equals(0)
    await bare('live')
    expect(host.textContent).equals('live')
    await settle()
    await act(async () => {
      root.unmount()
    })
    root = createRoot(host)
    await bare('3')
    expect(box().dataset.testid).equals('words')
    await bare('4')
    expect(going()).deep.equals(['3'])
    // Faded, it is its children alone again, and can change again.
    await settle()
    expect(box().dataset.testid).equals('words')
    expect(host.textContent).equals('4')
    await bare('5')
    expect(going()).deep.equals(['4'])
  })

  it('rests only on what it shows now, though that changed as it faded', async () => {
    await show('3')
    await show('4')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 60))
    })
    await show('5')
    expect(host.querySelector('[aria-hidden="true"]')).not.equals(null)
    await settle()
    expect(host.textContent).equals('5')
    expect(box().firstElementChild!.childElementCount).equals(0)
  })

  it('stands as `atRest` while it is not changing, and fades its children', async () => {
    const figure = async (words: string): Promise<void> => {
      await act(async () => {
        root.render(
          <ChangingPart
            id={words}
            style={{ width: 40 }}
            atRest={<Text testID="rest">{words}</Text>}
          >
            <Text testID="figure">{words}</Text>
          </ChangingPart>
        )
      })
    }
    await figure('3')
    expect(box().dataset.testid).equals('rest')
    await figure('4')
    expect(host.querySelector('[data-testid="rest"]')).equals(null)
    expect(going()).deep.equals(['3'])
    expect(getComputedStyle(box()).width).equals('40px')
    await settle()
    expect(box().dataset.testid).equals('rest')
    expect(host.textContent).equals('4')
  })

  it('asks for children that are made for it only as it draws them', async () => {
    const made: string[] = []
    const figure = async (words: string): Promise<void> => {
      await act(async () => {
        root!.render(
          <ChangingPart
            id={words}
            style={{ width: 40 }}
            atRest={<Text testID="rest">{words}</Text>}
          >
            {() => {
              made.push(words)
              return <Text testID="figure">{words}</Text>
            }}
          </ChangingPart>
        )
      })
    }
    await figure('3')
    await figure('3')
    expect(made).deep.equals([])
    await figure('4')
    expect(new Set(made)).deep.equals(new Set(['3', '4']))
    expect(
      [...host.querySelectorAll('[data-testid="figure"]')].map(
        node => node.textContent
      )
    ).deep.equals(['4', '3'])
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
