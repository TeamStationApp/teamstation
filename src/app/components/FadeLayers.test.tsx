import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Text } from 'react-native'

import { mount, preferMotion, settle, unmount } from '../../test/gameFormDom'
import { onSteadyClock } from '../../test/steadyClock'
import { FadeLayers, Fades, FadingOver, KeptLayer } from './FadeLayers'
import { useEasedNumber } from './useEasedNumber'

const box = (): HTMLElement => document.querySelector('[data-testid="box"]')!
/** The layer that draws these words: the box's own child. */
const layer = (words: string): HTMLElement | undefined =>
  ([...box().children] as HTMLElement[]).find(
    each => each.textContent === words
  )
const opacity = (words: string): number =>
  Number(getComputedStyle(layer(words)!).opacity)

for (const reduced of [false, true])
  describe(`contents that fade in one place${
    reduced ? ' with Reduce Motion' : ''
  }`, function () {
    onSteadyClock()
    let restore: () => void
    beforeEach(function () {
      restore = preferMotion(reduced)
    })
    afterEach(async function () {
      await unmount()
      restore()
    })

    it('stands its first content, and fades each into the next, the old taking no taps', async function () {
      let set: (key: string | null) => void = () => undefined
      function Page(): React.ReactElement {
        const [key, setKey] = React.useState<string | null>('Lineup')
        set = setKey
        return (
          <FadeLayers testID="box" layerKey={key}>
            <Text>{key}</Text>
          </FadeLayers>
        )
      }
      await mount(<Page />)
      expect(opacity('Lineup')).equals(1)
      // What the box lies over takes the taps its content does not.
      const taps = (node: Element): string =>
        getComputedStyle(node).pointerEvents
      expect(taps(box())).equals('none')
      expect(taps(layer('Lineup')!)).equals('none')
      expect(taps(layer('Lineup')!.firstElementChild!)).equals('auto')
      await act(async () => {
        set('Defense')
      })
      expect(layer('Lineup')!.style.pointerEvents).equals('none')
      expect(layer('Lineup')!.getAttribute('aria-hidden')).equals('true')
      expect(layer('Defense')!.getAttribute('aria-hidden')).not.equals('true')
      expect(opacity('Defense')).lessThan(0.5)
      await settle(60)
      expect(opacity('Defense')).greaterThan(0).and.lessThan(1)
      expect(opacity('Lineup')).greaterThan(0).and.lessThan(1)
      await settle()
      expect(layer('Lineup')).equals(undefined)
      expect(opacity('Defense')).equals(1)
      // None at all leaves the box empty, the last drawn as it goes.
      await act(async () => {
        set(null)
      })
      expect(box().textContent).equals('Defense')
      await settle()
      expect(box().childElementCount).equals(0)
    })

    it('fades out over a view what it looked like, but not for a change made at once', async function () {
      let set: (next: { look: string; atOnce: boolean }) => void = () =>
        undefined
      function Page(): React.ReactElement {
        const [{ look, atOnce }, setLook] = React.useState({
          look: 'Judge',
          atOnce: false
        })
        set = setLook
        return (
          <div data-testid="box">
            <FadingOver layerKey={look} atOnce={atOnce}>
              <Text>{look}</Text>
            </FadingOver>
          </div>
        )
      }
      await mount(<Page />)
      expect(box().childElementCount).equals(0)
      await act(async () => {
        set({ look: 'Soto', atOnce: false })
      })
      expect(layer('Judge')!.style.pointerEvents).equals('none')
      await settle()
      expect(box().childElementCount).equals(0)
      await act(async () => {
        set({ look: 'Trout', atOnce: true })
      })
      expect(box().childElementCount).equals(0)
    })

    it('hides a kept layer once it has faded, with what it holds mounted, and drops a control', async function () {
      let set: (shown: boolean) => void = () => undefined
      function Page(): React.ReactElement {
        const [shown, setShown] = React.useState(true)
        set = setShown
        return (
          <div data-testid="box">
            <KeptLayer shown={shown}>
              <Text>kept</Text>
            </KeptLayer>
            <Fades shown={shown}>
              <Text>control</Text>
            </Fades>
          </div>
        )
      }
      await mount(<Page />)
      await act(async () => {
        set(false)
      })
      expect(layer('kept')!.style.display).equals('flex')
      expect(layer('kept')!.style.pointerEvents).equals('none')
      expect(layer('control')!.style.pointerEvents).equals('none')
      await settle()
      expect(layer('kept')!.style.display).equals('none')
      expect(layer('control')).equals(undefined)
      await act(async () => {
        set(true)
      })
      expect(layer('kept')!.style.display).equals('flex')
      expect(opacity('kept')).lessThan(0.5)
      expect(opacity('control')).lessThan(0.5)
      await settle()
      expect(opacity('kept')).equals(1)
      expect(opacity('control')).equals(1)
    })

    it('eases a number, but not with a new window', async function () {
      let set: (next: { value: number; frame: string }) => void = () =>
        undefined
      let eased = { value: 0 }
      function Page(): React.ReactElement {
        const [{ value, frame }, setNext] = React.useState({
          value: 36,
          frame: 'a'
        })
        set = setNext
        eased = useEasedNumber(value, frame)
        return <Text>{value}</Text>
      }
      await mount(<Page />)
      expect(eased.value).equals(36)
      await act(async () => {
        set({ value: 28, frame: 'a' })
      })
      await settle(50)
      if (reduced) expect(eased.value).equals(28)
      else expect(eased.value).greaterThan(28).and.lessThan(36)
      await settle()
      expect(eased.value).equals(28)
      await act(async () => {
        set({ value: 36, frame: 'b' })
      })
      await settle(0)
      expect(eased.value).equals(36)
    })
  })
