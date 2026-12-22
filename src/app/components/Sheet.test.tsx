import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Text } from 'react-native'

import { mount, preferMotion, unmount } from '../../test/gameFormDom'
import { endModalAnimations } from '../../test/heldSheets'
import { HeldSheet } from '../scoring/useHeldSheet'
import { createModalPresence, ModalPresenceProvider } from './modalPresence'
import { Sheet } from './Sheet'

describe('a held sheet from the bottom of the screen', function () {
  let restore: () => void
  afterEach(async function () {
    await unmount()
    restore()
  })

  for (const reduced of [false, true])
    it(`${reduced ? 'fades' : 'slides'} in and out with Reduce Motion ${reduced ? 'on' : 'off'}`, async function () {
      restore = preferMotion(reduced)
      const presence = createModalPresence(1000)
      let show: (visible: boolean) => void = () => undefined
      function Page(): React.ReactElement {
        const [visible, setVisible] = React.useState(true)
        show = setVisible
        return (
          <ModalPresenceProvider presence={presence}>
            <HeldSheet>
              {visible && (
                <Sheet
                  closeLabel="Close"
                  testID="sheet"
                  onClose={() => undefined}
                >
                  <Text>Pick one</Text>
                </Sheet>
              )}
            </HeldSheet>
          </ModalPresenceProvider>
        )
      }
      await mount(<Page />)
      const sheet = (): HTMLElement | null =>
        document.querySelector('[data-testid="sheet"]')
      /** The look of each view around the sheet, itself included. */
      const looks = (): CSSStyleDeclaration[] => {
        const found: CSSStyleDeclaration[] = []
        for (let at = sheet(); at != null; at = at.parentElement)
          found.push(getComputedStyle(at))
        return found
      }
      const slid = (): boolean =>
        looks().some(look => look.transform.includes('translateY'))
      expect(slid(), 'on its way in').equals(!reduced)
      expect(looks().some(look => look.animationName !== '')).equals(true)
      await act(async () => {
        show(false)
      })
      expect(sheet(), 'drawn as it goes').not.equals(null)
      expect(slid(), 'on its way out').equals(!reduced)
      expect(looks().some(look => look.opacity === '0')).equals(reduced)
      await act(async () => {
        endModalAnimations()
      })
      expect(sheet()).equals(null)
    })
})
