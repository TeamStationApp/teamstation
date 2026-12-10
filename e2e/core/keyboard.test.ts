import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  type KeyboardNode,
  keyboardOnScreen,
  keyboardShowing
} from './keyboard'

const app = (...children: KeyboardNode[]): KeyboardNode => ({
  type: 'Application',
  bounds: { x: 0, y: 0, width: 393, height: 852 },
  children
})

describe('keyboardOnScreen', function () {
  it('counts a keyboard drawn over the window', function () {
    expect(
      keyboardOnScreen(
        app({
          type: 'Keyboard',
          bounds: { x: 0, y: 560, width: 393, height: 292 }
        })
      )
    ).equals(true)
  })

  it("ignores iOS 27's closed keyboard parked below the window", function () {
    expect(
      keyboardOnScreen(
        app({
          type: 'Keyboard',
          bounds: { x: 0, y: 869, width: 393, height: 292 }
        })
      )
    ).equals(false)
  })

  it('counts a keyboard node without bounds, and none without a keyboard', function () {
    expect(keyboardOnScreen(app({ type: 'Keyboard' }))).equals(true)
    expect(keyboardOnScreen({ children: [{ type: 'Keyboard' }] })).equals(true)
    expect(keyboardOnScreen(app({ type: 'Button' }))).equals(false)
  })
})

describe('keyboardShowing', function () {
  const up = app({
    type: 'Keyboard',
    bounds: { x: 0, y: 560, width: 393, height: 292 }
  })
  const parked = app({
    type: 'Keyboard',
    bounds: { x: 0, y: 869, width: 393, height: 292 }
  })
  /** Android's tree, which never holds the keyboard. */
  const android = app({ type: 'EditText' })
  const says = (visible: unknown) => async () => ({ data: { visible } })

  it('trusts a keyboard the tree shows on screen', async function () {
    expect(
      await keyboardShowing({
        hierarchy: async () => up,
        keyboardVisible: says(false)
      })
    ).equals(true)
  })

  it("takes the device's own answer where the tree holds no keyboard, as Android's never does", async function () {
    for (const visible of [true, false]) {
      expect(
        await keyboardShowing({
          hierarchy: async () => android,
          keyboardVisible: says(visible)
        })
      ).equals(visible)
    }
    // The answer at the top level, as another driver gives it.
    expect(
      await keyboardShowing({
        hierarchy: async () => android,
        keyboardVisible: async () => ({ visible: false })
      })
    ).equals(false)
  })

  it("reads visible from Mason 2.1.0's Android answer, with its state, frame and bottomInset", async function () {
    const frame = { x: 0, y: 1496, width: 1080, height: 904 }
    const answers = [
      [{ visible: true, state: 'shown', frame, bottomInset: 904 }, true],
      [{ visible: false, state: 'hidden', bottomInset: 0 }, false],
      [{ visible: true, state: 'animating', frame, bottomInset: 904 }, true],
      [{ visible: false, state: 'shown', bottomInset: 0 }, false]
    ] as const
    for (const [answer, visible] of answers) {
      for (const keyboardVisible of [
        async () => ({ data: answer }),
        async () => answer
      ]) {
        expect(
          await keyboardShowing({
            hierarchy: async () => android,
            keyboardVisible
          })
        ).equals(visible)
      }
    }
  })

  it("overrules the device's yes for iOS 27's keyboard parked below the window", async function () {
    expect(
      await keyboardShowing({
        hierarchy: async () => parked,
        keyboardVisible: says(true)
      })
    ).equals(false)
    expect(await keyboardShowing({ hierarchy: async () => parked })).equals(
      false
    )
  })

  it('cannot tell without a keyboard in the tree or an answer from the device', async function () {
    expect(await keyboardShowing({ hierarchy: async () => android })).equals(
      undefined
    )
    expect(
      await keyboardShowing({
        hierarchy: async () => {
          throw new Error('no tree')
        },
        keyboardVisible: async () => {
          throw new Error('UNSUPPORTED')
        }
      })
    ).equals(undefined)
    expect(
      await keyboardShowing({
        hierarchy: async () => android,
        keyboardVisible: says('maybe')
      })
    ).equals(undefined)
    expect(await keyboardShowing({})).equals(undefined)
  })

  it('answers from the device when the tree cannot be read', async function () {
    expect(
      await keyboardShowing({
        hierarchy: async () => {
          throw new Error('no tree')
        },
        keyboardVisible: says(true)
      })
    ).equals(true)
  })
})
