import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform, Pressable, Text } from 'react-native'

import { copyOf } from '../../test/fadingCopy'
import { FadeSlot } from './FadeSlot'
import { InPlaceFade } from './InPlaceFade'
import { Reveal } from './Reveal'
import { SlideSlot } from './SlideSlot'

describe('what is drawn while it goes, on the web', function () {
  let root: Root | undefined
  let host: HTMLDivElement
  const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
  afterEach(async () => {
    Object.defineProperty(Platform, 'OS', os)
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host?.remove()
  })
  async function render(view: React.ReactElement): Promise<void> {
    if (root == null) {
      host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
    }
    await act(async () => {
      root!.render(view)
    })
  }
  const button = (label: string): HTMLElement =>
    host.querySelector<HTMLElement>(`[aria-label="${label}"]`)!
  const press = (label: string): React.ReactElement => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => undefined}
    >
      <Text>{label}</Text>
    </Pressable>
  )
  const layOut = async (label: string): Promise<void> => {
    await act(async () => {
      for (
        let at: Element | null = button(label);
        at != null;
        at = at.parentElement
      )
        (
          at as Element & { __reactLayoutHandler?: (event: unknown) => void }
        ).__reactLayoutHandler?.({
          nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 40 } }
        })
    })
  }

  const kinds: Array<[string, (shown: boolean) => React.ReactElement]> = [
    ['Reveal', shown => <Reveal shown={shown}>{press('Leave')}</Reveal>],
    [
      'SlideSlot',
      shown => (
        <SlideSlot shown={shown} width={48}>
          {press('Leave')}
        </SlideSlot>
      )
    ],
    ['FadeSlot', shown => <FadeSlot shown={shown}>{press('Leave')}</FadeSlot>]
  ]
  for (const [name, slot] of kinds)
    it(`${name}: is inert while it goes, and within reach once called back`, async function () {
      await render(slot(true))
      await layOut('Leave')
      // Held: with Reduce Motion a Reveal is out of the page a render later.
      const leaving = button('Leave')
      expect(leaving.closest('[inert]')).equals(null)
      await render(slot(false))
      expect(leaving.closest('[inert]')).not.equals(null)
      await render(slot(true))
      expect(button('Leave').closest('[inert]')).equals(null)
    })

  it('InPlaceFade: the old copy is inert, and the new one is not', async function () {
    const view = (id: string): React.ReactElement => (
      <InPlaceFade id={id}>{press(id)}</InPlaceFade>
    )
    await render(view('Follow'))
    await render(view('Following'))
    expect(copyOf(button('Follow')).view.hasAttribute('inert')).equals(true)
    expect(copyOf(button('Following')).view.hasAttribute('inert')).equals(false)
  })

  it('sets nothing on the phones', async function () {
    const view = (shown: boolean): React.ReactElement => (
      <FadeSlot shown={shown}>{press('Clear')}</FadeSlot>
    )
    await render(view(true))
    Object.defineProperty(Platform, 'OS', { ...os, value: 'ios' })
    await render(view(false))
    expect(button('Clear').closest('[inert]')).equals(null)
  })
})
