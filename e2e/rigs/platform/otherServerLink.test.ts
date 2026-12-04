import { expect } from 'chai'
import { describe, it } from 'mocha'

import { type SceneDevice, TYPED, typeOnSignInScreen } from './otherServerLink'

/**
 * A device whose field shows `TYPED` only to the final, shorter look: each
 * three-second look misses it, as when the field settles late.
 */
function lateField(): { m: SceneDevice; typed: () => number } {
  let keystrokes = 0
  const m: SceneDevice = {
    launchApp: async () => undefined,
    stopApp: async () => undefined,
    openLink: async () => undefined,
    tapOn: async () => undefined,
    inputText: async () => {
      keystrokes++
      // Guards the test, not the rig: a fourth attempt is the bug.
      if (keystrokes > 3 * TYPED.length)
        throw new Error('typed the address a fourth time')
    },
    pressKey: async () => undefined,
    assertVisible: async options => {
      if (options.timeout !== 1000) throw new Error('not visible yet')
    },
    extendedWaitUntil: async () => undefined,
    setOrientation: async () => undefined,
    hierarchy: async () => ({ children: [{ type: 'Keyboard' }] })
  }
  return { m, typed: () => keystrokes }
}

describe('typing on the sign-in screen', function () {
  it('stops after the third attempt when its last look finds the address', async function () {
    const { m, typed } = lateField()
    await typeOnSignInScreen(m, 'app.example')
    expect(typed()).equals(3 * TYPED.length)
  })

  it('fails on the third attempt when the address never shows', async function () {
    const { m, typed } = lateField()
    m.assertVisible = async () => {
      throw new Error('not visible')
    }
    let failure: unknown
    await typeOnSignInScreen(m, 'app.example').catch((error: unknown) => {
      failure = error
    })
    expect(String(failure)).includes('not visible')
    expect(typed()).equals(3 * TYPED.length)
  })
})
