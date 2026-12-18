import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BlockedError } from '../../core/result'
import { withIosAppearance } from './tabBar'

type Handset = Parameters<typeof withIosAppearance>[0]

/** A handset that records its appearance calls, `setDarkMode` answered by `answer`. */
function handset(answer: (enabled: boolean) => Promise<unknown>): {
  calls: string[]
  handset: Handset
} {
  const calls: string[] = []
  return {
    calls,
    handset: {
      setDarkMode: async ({ enabled }: { enabled: boolean }) => {
        calls.push(`setDarkMode ${String(enabled)}`)
        return await answer(enabled)
      },
      assertDarkMode: async () => {
        calls.push('assertDarkMode')
      },
      assertLightMode: async () => {
        calls.push('assertLightMode')
      }
    }
  }
}

describe('tabBar: withIosAppearance', function () {
  it('switches and checks the appearance, then puts the light one back', async function () {
    const h = handset(async () => undefined)
    await withIosAppearance(h.handset, async set => {
      await set('dark')
      await set('light')
    })
    expect(h.calls).deep.equals([
      'setDarkMode true',
      'assertDarkMode',
      'setDarkMode false',
      'assertLightMode',
      'setDarkMode false',
      'assertLightMode'
    ])
  })

  it('puts the light appearance back after a throwing run, and keeps its error', async function () {
    const h = handset(async () => undefined)
    const failure = new Error('the badge is not red')
    const error = await withIosAppearance(h.handset, async set => {
      await set('dark')
      throw failure
    }).catch((caught: unknown) => caught)
    expect(error).equals(failure)
    expect(h.calls.slice(-2)).deep.equals([
      'setDarkMode false',
      'assertLightMode'
    ])
  })

  it('blocks a device whose driver cannot switch the appearance as mason-gap:ios-dark-mode-device', async function () {
    const h = handset(
      async () =>
        await Promise.reject(
          Object.assign(new Error('setDarkMode is not supported via WDA'), {
            code: 'UNSUPPORTED'
          })
        )
    )
    const error = await withIosAppearance(h.handset, async set => {
      await set('dark')
    }).catch((caught: unknown) => caught)
    expect(error).instanceOf(BlockedError)
    expect((error as Error).message).equals(
      'mason-gap:ios-dark-mode-device: Error: setDarkMode is not supported via WDA'
    )
    // The restore was still asked for.
    expect(h.calls).deep.equals(['setDarkMode true', 'setDarkMode false'])
  })

  it("blocks Mason's own refusal on a physical iPhone, which carries no code", async function () {
    const refusal =
      'setDarkMode is not supported on a physical device with the wda driver — ' +
      'WebDriverAgent has no appearance endpoint; use --driver devicelab_ios for dark mode on real hardware'
    const h = handset(async () => await Promise.reject(new Error(refusal)))
    const error = await withIosAppearance(h.handset, async set => {
      await set('dark')
    }).catch((caught: unknown) => caught)
    expect(error).instanceOf(BlockedError)
    expect((error as Error).message).equals(
      `mason-gap:ios-dark-mode-device: Error: ${refusal}`
    )
  })

  it('rethrows any other setDarkMode failure', async function () {
    const failure = new Error('Operation not supported on socket')
    const h = handset(async enabled =>
      enabled ? await Promise.reject(failure) : undefined
    )
    const error = await withIosAppearance(h.handset, async set => {
      await set('dark')
    }).catch((caught: unknown) => caught)
    expect(error).equals(failure)
  })
})
