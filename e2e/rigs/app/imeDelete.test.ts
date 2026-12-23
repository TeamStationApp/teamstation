import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { Node } from '../coach/coachApp'
import { imeDeleteKey, pressBackspace } from './imeDelete'

const KEYBOARD = { x: 0, y: 1314, width: 1080, height: 1026 }
const DELETE = { x: 932, y: 1898, width: 125, height: 116 }

/**
 * A Samsung phone's tree with the keyboard up, cut down from a recorded run:
 * the app's field above honeyboard's layout, whose delete key is an unnamed
 * group labelled "Backspace" under the keyboard's touch layer.
 */
function samsungTree(
  deleteKey: Node = { text: 'Backspace', bounds: DELETE }
): Node {
  return {
    type: 'FrameLayout',
    children: [
      {
        id: 'Search field',
        bounds: { x: 40, y: 200, width: 1000, height: 120 }
      },
      {
        id: 'com.samsung.android.honeyboard:id/remote_view',
        text: 'Off, Samsung voice input',
        bounds: { x: 0, y: 2196, width: 118, height: 144 }
      },
      {
        id: 'com.samsung.android.honeyboard:id/layout_honeyboard',
        bounds: KEYBOARD,
        children: [
          {
            id: 'com.samsung.android.honeyboard:id/keyboard_touch_layer',
            bounds: { x: 0, y: 1446, width: 1080, height: 750 },
            children: [{ type: 'ViewGroup', ...deleteKey }]
          }
        ]
      }
    ]
  }
}

/** A device that records each command and answers `tree` for its hierarchy. */
function device(tree: unknown): {
  m: Parameters<typeof pressBackspace>[0]
  steps: unknown[]
} {
  const steps: unknown[] = []
  return {
    steps,
    m: {
      hierarchy: async () => {
        steps.push(['hierarchy'])
        return tree
      },
      tapOn: async selector => steps.push(['tapOn', selector]),
      pressKey: async key => steps.push(['pressKey', key])
    }
  }
}

describe('imeDelete', function () {
  it('finds the centre of Samsung’s delete key inside its keyboard', function () {
    expect(imeDeleteKey(samsungTree())).deep.equals({ x: 995, y: 1956 })
  })

  it('reads the key’s accessibility text before its text', function () {
    const key = { accessibilityText: 'Delete', text: 'x', bounds: DELETE }
    expect(imeDeleteKey(samsungTree(key))).deep.equals({ x: 995, y: 1956 })
  })

  it('finds no key without an input method, so an app’s Delete is never it', function () {
    const tree: Node = {
      children: [
        { id: 'Search field', bounds: { x: 0, y: 0, width: 10, height: 10 } },
        { text: 'Delete', bounds: DELETE }
      ]
    }
    expect(imeDeleteKey(tree)).equals(undefined)
    expect(imeDeleteKey(undefined)).equals(undefined)
  })

  it('skips a delete label outside the keyboard or without bounds', function () {
    const tree = samsungTree({ text: 'Del' })
    tree.children!.push({
      text: 'Delete',
      bounds: { x: 0, y: 400, width: 100, height: 80 }
    })
    expect(imeDeleteKey(tree)).equals(undefined)
  })

  it('finds no key when the keyboard draws none', function () {
    expect(imeDeleteKey(samsungTree({ text: 'Enter', bounds: DELETE }))).equals(
      undefined
    )
  })

  it('taps the input method’s key by point on Android', async function () {
    const { m, steps } = device(samsungTree())
    expect(await pressBackspace(m, 'android')).equals('ime-key')
    expect(steps).deep.equals([['hierarchy'], ['tapOn', { point: '995,1956' }]])
  })

  it('presses the key event on Android when no input method key shows', async function () {
    const { m, steps } = device({ children: [] })
    expect(await pressBackspace(m, 'android')).equals('key-event')
    expect(steps).deep.equals([['hierarchy'], ['pressKey', 'Backspace']])
  })

  it('presses the key event on iOS without reading the hierarchy', async function () {
    const { m, steps } = device(samsungTree())
    expect(await pressBackspace(m, 'ios')).equals('key-event')
    expect(steps).deep.equals([['pressKey', 'Backspace']])
  })
})
