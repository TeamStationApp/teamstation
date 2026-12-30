import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BlockedError } from '../../core/result'
import { phoneAppearance, withReadings } from './appearanceFake'
import { withIosAppearance } from './tabBar'

describe('tabBar: withIosAppearance', function () {
  for (const start of ['light', 'dark'] as const)
    it(`switches and checks the appearance, then puts a ${start} phone back`, async function () {
      const phone = phoneAppearance({ scheme: start })
      const seen: string[] = []
      const readings = await withReadings(async () => {
        await withIosAppearance(phone, async set => {
          await set('dark')
          seen.push(phone.scheme)
          await set('light')
          seen.push(phone.scheme)
        })
      })
      expect(seen).deep.equals(['dark', 'light'])
      expect(phone.scheme).equals(start)
      expect(readings).deep.equals([
        `phone appearance: scheme before: ${start}`,
        'phone appearance: scheme set: dark',
        'phone appearance: scheme set: light',
        `phone appearance: scheme after: ${start}`
      ])
    })

  it('puts the phone back after a throwing run, and keeps its error', async function () {
    const phone = phoneAppearance({})
    const failure = new Error('the badge is not red')
    let error: unknown
    const readings = await withReadings(async () => {
      error = await withIosAppearance(phone, async set => {
        await set('dark')
        throw failure
      }).catch((caught: unknown) => caught)
    })
    expect(error).equals(failure)
    expect(phone.scheme).equals('light')
    expect(readings.at(-1)).equals('phone appearance: scheme after: light')
  })

  it('fails when the phone does not take the appearance', async function () {
    const phone = phoneAppearance({ ignores: true })
    const error = await withIosAppearance(phone, async set => {
      await set('dark')
    }).catch((caught: unknown) => caught)
    expect(String(error)).includes('the phone took the appearance')
  })

  it('fails when the phone is not back, and names it as the cause of a failed run', async function () {
    const stuck = async (fail: boolean): Promise<any> =>
      await withIosAppearance(
        phoneAppearance({ staysSet: true }),
        async set => {
          await set('dark')
          if (fail) throw new Error('the badge is not red')
        }
      ).catch((caught: unknown) => caught)
    expect(String(await stuck(false))).includes('back in the appearance it had')
    const both = await stuck(true)
    expect(both.message).equals('the badge is not red')
    expect(String(both.cause)).includes('back in the appearance it had')
  })

  it('blocks a phone Mason cannot read before it sets anything', async function () {
    const phone = phoneAppearance({ unsupported: true })
    const error = await withIosAppearance(phone, async () => {
      throw new Error('never reached')
    }).catch((caught: unknown) => caught)
    expect(error).instanceOf(BlockedError)
    expect(String(error)).includes('mason-gap:device-appearance')
    expect(phone.calls).deep.equals(['assertDarkMode'])
  })
})
