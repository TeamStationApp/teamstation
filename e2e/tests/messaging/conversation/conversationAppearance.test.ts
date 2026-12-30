import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BlockedError } from '../../../core/result'
import { phoneAppearance, withReadings } from '../../../rigs/app/appearanceFake'
import { iphoneVariant } from './conversationAppearance'

const APP = 'app.example.test'
const LARGE = 'extraExtraExtraLarge'

/** An iPhone whose text size answers as Mason does. */
function iphone(
  options: Parameters<typeof phoneAppearance>[0] & { size?: object } = {}
): any {
  const phone = phoneAppearance(options)
  return Object.assign(phone, {
    setTextSize: async (asked: object) => {
      phone.calls.push('setTextSize ' + JSON.stringify(asked))
      if (options.unsupported === true)
        throw Object.assign(new Error('no'), { code: 'UNSUPPORTED' })
      return {
        data: {
          size: LARGE,
          previous: 'device',
          scope: 'app',
          appId: APP,
          ...options.size
        }
      }
    },
    resetTextSize: async () => {
      phone.calls.push('resetTextSize')
      return {
        data: {
          size: options.staysSet === true ? LARGE : 'device',
          ...(options.size != null && 'previous' in options.size
            ? { size: options.size.previous }
            : {})
        }
      }
    }
  })
}

const caught = async (run: Promise<unknown>): Promise<any> =>
  await run.then(
    () => undefined,
    (error: unknown) => error
  )

describe('conversationAppearance: iphoneVariant', function () {
  for (const [name, start] of [
    ['dark', 'light'],
    ['light', 'dark']
  ] as const)
    it(`sets ${name} and puts a ${start} phone back`, async function () {
      const phone = iphone({ scheme: start })
      const readings = await withReadings(async () => {
        const applied = await iphoneVariant(phone, APP)(name)
        expect(phone.scheme).equals(name)
        expect(applied.leftApp).equals(false)
        expect(applied.environment).deep.equals({ before: start, set: name })
        expect(await applied.restore()).deep.equals({ after: start })
      })
      expect(phone.scheme).equals(start)
      expect(readings).to.have.length(3)
    })

  it('sets the text size of an iPhone’s app, and of a whole simulator', async function () {
    for (const [size, keeps] of [
      [{}, false],
      [{ scope: 'simulator', appId: undefined, previous: 'large' }, true]
    ] as const) {
      const phone = iphone({ size })
      const readings = await withReadings(async () => {
        const applied = await iphoneVariant(phone, APP)('large-text')
        expect(applied.leftApp).equals(true)
        expect(applied.relaunchKeepsSetting).equals(keeps)
        await applied.restore()
      })
      expect(phone.calls).deep.equals([
        `setTextSize {"size":"${LARGE}","appId":"${APP}"}`,
        'resetTextSize'
      ])
      const was = keeps ? 'large' : 'device'
      expect(readings).deep.equals([
        `phone appearance: text size before: ${was}`,
        `phone appearance: text size set: ${LARGE}`,
        `phone appearance: text size after: ${was}`
      ])
    }
  })

  it('puts the text size back when Mason set another size or app', async function () {
    for (const size of [{ size: 'large' }, { appId: 'app.other.test' }]) {
      const phone = iphone({ size })
      const error = await caught(iphoneVariant(phone, APP)('large-text'))
      expect(error.message).match(/^Mason set the text size/)
      expect(phone.calls.at(-1)).equals('resetTextSize')
    }
  })

  it('puts back a text size whose set threw after it took', async function () {
    const lost = new Error('the connection was lost')
    const phone = iphone()
    const { setTextSize } = phone
    phone.setTextSize = async (asked: object) => {
      await setTextSize(asked)
      throw lost
    }
    const lines = await withReadings(async () => {
      expect(await caught(iphoneVariant(phone, APP)('large-text'))).equals(lost)
    })
    expect(phone.calls.at(-1)).equals('resetTextSize')
    expect(lines).deep.equals(['phone appearance: text size after: device'])
    // A reset that fails too leaves the phone changed, and is told.
    const stuck = new Error('the reset failed')
    phone.resetTextSize = async () => await Promise.reject(stuck)
    const told = await withReadings(async () => {
      const error = await caught(iphoneVariant(phone, APP)('large-text'))
      expect(error).equals(lost)
      expect(error.cause).equals(stuck)
    })
    expect(told).deep.equals([
      'the phone was not put back: Error: the reset failed'
    ])
  })

  it('stays Blocked when Mason refuses the text size and its reset', async function () {
    const refuse = async (): Promise<never> => {
      throw Object.assign(new Error('no'), { code: 'UNSUPPORTED' })
    }
    const phone = Object.assign(iphone(), {
      setTextSize: refuse,
      resetTextSize: refuse
    })
    expect(await caught(iphoneVariant(phone, APP)('large-text'))).instanceOf(
      BlockedError
    )
  })

  it('puts the phone back when a setting did not take', async function () {
    const phone = iphone({ ignores: true })
    const error = await caught(iphoneVariant(phone, APP)('dark'))
    expect(error).instanceOf(Error)
    expect(phone.calls).includes('resetDeviceEmulation')
  })

  it('reads a phone back after a setting that did not take', async function () {
    for (const [name, line] of [
      ['dark', 'scheme after: light'],
      ['large-text', 'text size after: device']
    ]) {
      const phone = iphone({ ignores: true, size: { appId: 'other.test' } })
      const lines = await withReadings(async () => {
        const error = await caught(iphoneVariant(phone, APP)(name))
        expect(error).instanceOf(Error)
        expect(error.cause).equals(undefined)
      })
      expect(lines.at(-1)).equals('phone appearance: ' + line)
    }
  })

  it('keeps a failed put back on the error of the setting that failed', async function () {
    const stuck = new Error('the reset failed')
    const phone = Object.assign(iphone({ ignores: true }), {
      resetDeviceEmulation: async () => await Promise.reject(stuck)
    })
    const error = await caught(iphoneVariant(phone, APP)('dark'))
    expect(error).not.equals(stuck)
    expect(error.cause).equals(stuck)
  })

  it('fails a restore that reads otherwise', async function () {
    for (const name of ['dark', 'large-text']) {
      const phone = iphone({ staysSet: true })
      const applied = await iphoneVariant(phone, APP)(name)
      expect((await caught(applied.restore())).message).includes('back')
    }
  })

  it('blocks what Mason cannot set, and throws for an unknown variant', async function () {
    const error = await caught(
      iphoneVariant(iphone({ unsupported: true }), APP)('large-text')
    )
    expect(error).instanceOf(BlockedError)
    expect(
      (await caught(iphoneVariant(iphone(), APP)('sepia'))).message
    ).equals('No iPhone setting for the variant sepia')
  })
})
