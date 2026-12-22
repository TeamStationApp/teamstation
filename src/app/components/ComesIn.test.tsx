import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from 'react-native'

import { preferMotion, restoreMotion } from '../../test/motionPreference'
import { ComesIn } from './ComesIn'

describe('ComesIn', function () {
  let root: Root | undefined
  let host: HTMLElement
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host?.remove()
    await restoreMotion()
  })
  async function render(comes: boolean, words: string): Promise<void> {
    if (root == null) {
      host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
    }
    await act(async () => {
      root!.render(
        <ComesIn comes={comes} testID="comes">
          <Text>{words}</Text>
        </ComesIn>
      )
    })
  }
  const view = (): HTMLElement => host.querySelector('[data-testid="comes"]')!
  const wait = async (ms: number): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  }

  for (const reduced of [false, true])
    it(`fades in though it is drawn again before its fade starts, with Reduce Motion ${reduced ? 'on' : 'off'}`, async function () {
      await preferMotion(reduced)
      await render(true, 'one')
      expect(view().style.opacity).equals('0')
      const first = view()
      await render(false, 'two')
      expect(view()).equals(first)
      expect(Number(view().style.opacity)).lessThan(0.5)
      expect(view().textContent).equals('two')
      await wait(350)
      expect(view().style.opacity).equals('1')
    })

  it('stands at once when it does not come, whatever it is told later', async function () {
    await render(false, 'one')
    expect(view().style.opacity).equals('1')
    await render(true, 'one')
    await wait(60)
    expect(view().style.opacity).equals('1')
  })
})
