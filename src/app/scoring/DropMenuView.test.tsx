import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from 'react-native'

import { Modal } from '../components/Modal'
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

/** Ends the browser's fade of every modal drawn, as its animation would. */
function endModalFades(): void {
  for (const modal of document.querySelectorAll('[aria-modal="true"]'))
    for (
      let node = modal.parentElement;
      node != null;
      node = node.parentElement
    )
      for (const name of ['animationend', 'webkitAnimationEnd'])
        node.dispatchEvent(new window.Event(name, { bubbles: true }))
}

describe('the phone drop menu’s modal', function () {
  it('is hidden the moment a row is picked, so the screen and a sheet the pick opens are not held back, and fades out drawn as it stood', async function () {
    const presence = createModalPresence(100)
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
        <>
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
          <Modal visible={chosen.length > 0} transparent animationType="none">
            <Text>Sheet the pick opened</Text>
          </Modal>
        </>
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

    expect(getComputedStyle(panel()!).pointerEvents).equals('auto')

    await act(async () => {
      menu?.select('Double')
    })
    expect(chosen).deep.equals(['Double'])
    // Nothing of the menu is left to take a tap, not even for a frame, and
    // the sheet the pick opens shows at once, beside the menu's fade.
    expect(menu?.open).equals(false)
    expect(dismiss()).equals(null)
    expect(getComputedStyle(panel()!).pointerEvents).equals('none')
    expect(panel()?.closest('[aria-hidden="true"]')).not.equals(null)
    expect(document.body.textContent).contains('Sheet the pick opened')
    // The panels stay drawn, as they stood, while the modal fades out, and
    // go once it has: the modal counts only the sheet then.
    expect(panel()).not.equals(null)
    expect(panel()?.textContent).contains('Double')
    await act(async () => {
      endModalFades()
      await new Promise(resolve => setTimeout(resolve, 800))
    })
    expect(panel()).equals(null)
    expect(presence.open()).equals(1)

    // Opened again, it comes back.
    await act(async () => {
      menu?.toggle()
    })
    expect(panel()).not.equals(null)
    expect(getComputedStyle(panel()!).pointerEvents).equals('auto')
    expect(presence.open()).equals(2)
  })
})
