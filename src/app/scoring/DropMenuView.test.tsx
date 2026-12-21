import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from 'react-native'

import {
  createModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
import { type DropMenu, useDropMenu } from './dropMenu'
import { DropMenuView } from './DropMenuView'

let root: Root | undefined
let host: HTMLDivElement | undefined
afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  host?.remove()
  root = undefined
  host = undefined
})

describe('the phone drop menu’s modal', function () {
  it('is hidden the moment a row is picked, so the screen and a sheet the pick opens are not held back', async function () {
    const presence = createModalPresence()
    let menu: DropMenu | undefined
    const chosen: string[] = []
    function Probe(): React.ReactElement {
      menu = useDropMenu({
        disabled: false,
        childKeys: [],
        escape: false,
        onActive: () => undefined,
        canChoose: () => true,
        onChoose: key => chosen.push(key)
      })
      return (
        <DropMenuView
          menu={menu}
          label="More"
          disabled={false}
          side="left"
          width={{ share: 0.5, less: 0, most: 300 }}
          rows={[
            { key: 'Single', label: 'Single' },
            { key: 'Double', label: 'Double' }
          ]}
          submenus={{}}
          panelLabel="More plays"
          dismissLabel="Dismiss More"
          triggerStyle={{}}
        >
          <Text>More</Text>
        </DropMenuView>
      )
    }
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root?.render(
        <ModalPresenceProvider presence={presence}>
          <Probe />
        </ModalPresenceProvider>
      )
    })
    const dismiss = (): Element | null =>
      document.querySelector('[aria-label="Dismiss More"]')
    const panel = (): Element | null =>
      document.querySelector('[aria-label="More plays"]')
    expect(panel()).equals(null)
    expect(presence.open()).equals(0)

    await act(async () => {
      menu?.toggle()
    })
    expect(panel()).not.equals(null)
    expect(dismiss()).not.equals(null)
    expect(presence.open()).equals(1)

    await act(async () => {
      menu?.select('Double')
    })
    expect(chosen).deep.equals(['Double'])
    // Nothing of the menu is left over the screen to take a tap, not even
    // for a frame, and the modal no longer counts: a sheet the pick opens
    // shows at once.
    expect(menu?.open).equals(false)
    expect(panel()).equals(null)
    expect(dismiss()).equals(null)
    expect(document.querySelector('[aria-modal="true"]')).equals(null)
    expect(presence.open()).equals(0)

    // Opened again, it comes back.
    await act(async () => {
      menu?.toggle()
    })
    expect(panel()).not.equals(null)
    expect(presence.open()).equals(1)
  })
})
