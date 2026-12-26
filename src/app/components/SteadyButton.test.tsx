import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { motionSettled } from '../../test/motionTesting'
import { ThemeProvider } from '../theme/ThemeContext'
import { SteadyButton, type SteadyButtonProps } from './SteadyButton'

let root: Root | undefined
async function draw(props: SteadyButtonProps): Promise<void> {
  if (root == null) {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <SteadyButton {...props} />
      </ThemeProvider>
    )
  })
}
const buttons = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('[role="button"]')
]
/** The page reads no layout, so a copy's box is given its label's length. */
function measured(): () => void {
  const read = globalThis.getComputedStyle
  const put = (value: typeof read): void => {
    Object.defineProperty(globalThis, 'getComputedStyle', {
      configurable: true,
      value
    })
  }
  put(node => {
    const style = read(node)
    const labels = [...node.querySelectorAll('[role="button"]')].map(
      button => (button.textContent ?? '').length
    )
    return labels.length === 0
      ? style
      : new Proxy(style, {
          get: (from, key) =>
            key === 'width'
              ? `${Math.max(...labels) * 10}px`
              : Reflect.get(from, key)
        })
  })
  return () => {
    put(read)
  }
}

describe('a button that keeps its width', () => {
  afterEach(async () => {
    await act(async () => root?.unmount())
    root = undefined
    document.body.replaceChildren()
  })

  it('is never narrower than its widest label, and draws each word once', async () => {
    const restore = measured()
    try {
      const look = {
        labels: ['Follow', 'Following'],
        onPress: () => undefined
      }
      await draw({ ...look, label: 'Follow' })
      const [button] = buttons()
      expect(buttons()).length(1)
      expect(getComputedStyle(button).minWidth).equals('90px')
      expect(document.body.textContent).equals('Follow')
      await draw({ ...look, label: 'Following' })
      await motionSettled()
      expect(buttons()).deep.equals([button])
      expect(getComputedStyle(button).minWidth).equals('90px')
      expect(document.body.textContent).equals('Following')
    } finally {
      restore()
    }
  })

  it('takes its width from its column without labels', async () => {
    await draw({
      label: 'Save',
      place: { alignSelf: 'stretch' },
      onPress: () => undefined
    })
    const [button] = buttons()
    expect(getComputedStyle(button).minWidth).not.match(/[1-9]/)
    expect(document.body.textContent).equals('Save')
  })

  it('stays one mounted button with its focus and a spoken label while it is busy, and takes one press', async () => {
    let presses = 0
    const look = {
      label: 'Save',
      onPress: () => {
        presses++
      }
    }
    await draw(look)
    const [button] = buttons()
    button.focus()
    await act(async () => {
      button.click()
    })
    expect(presses).equals(1)
    await draw({ ...look, busy: true })
    // Its old look is still fading out, and the press is already settled.
    await act(async () => {
      button.click()
    })
    expect(presses).equals(1)
    await motionSettled()
    expect(buttons()).deep.equals([button])
    expect(button.getAttribute('aria-label')).equals('Save')
    expect(button.getAttribute('aria-busy')).equals('true')
    expect(button.querySelector('[role="progressbar"]')).not.equals(null)
    await draw(look)
    await motionSettled()
    expect(buttons()).deep.equals([button])
    expect(document.activeElement).equals(button)
    await act(async () => {
      button.click()
    })
    expect(presses).equals(2)
  })

  it('does what its newest look says when it is pressed mid-change', async () => {
    const done: string[] = []
    await draw({ label: 'Follow', onPress: () => done.push('follow') })
    await draw({ label: 'Following', onPress: () => done.push('unfollow') })
    await act(async () => {
      buttons()[0].click()
    })
    expect(done).deep.equals(['unfollow'])
  })
})
