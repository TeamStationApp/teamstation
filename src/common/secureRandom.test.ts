import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { refusingSource, withSecureSource } from '../test/secureSource'
import { call as nodeCall } from './chatCrypto/core'
import {
  secureRandomBytes,
  SecureRandomUnavailable,
  secureUuid
} from './secureRandom'
import type { SecureRandom } from './secureRandomSource'

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/** What `run` throws, with why. */
function refused(run: () => unknown): { message: string; why: string } {
  try {
    run()
  } catch (error: unknown) {
    expect(error).instanceOf(SecureRandomUnavailable)
    const { message, cause } = error as Error
    return { message, why: (cause as Error).message }
  }
  throw new Error('Nothing was thrown')
}

describe('secure random bytes, from Web Crypto', () => {
  it('gives as many as asked, over what one call to the browser fills', () => {
    for (const length of [0, 1, 7, 16, 65536, 65537, 65536 * 2 + 5])
      expect(secureRandomBytes(length)).length(length)
    expect(new Set(secureRandomBytes(65536 * 2 + 5)).size).equals(256)
  })

  it('asks for at most 65536 bytes a call, and fills them all', async () => {
    const asked: number[] = []
    const bytes = await withSecureSource(
      piece => {
        asked.push(piece.length)
        return piece.fill(asked.length)
      },
      () => secureRandomBytes(65536 + 3)
    )
    expect(asked).deep.equals([65536, 3])
    expect([bytes[0], bytes[65535], ...bytes.slice(65536)]).deep.equals([
      1, 1, 2, 2, 2
    ])
  })

  it('never gives the same bytes or id twice', () => {
    const drawn = new Set<string>()
    for (let i = 0; i < 20_000; i++) {
      drawn.add(secureRandomBytes(16).join())
      drawn.add(secureUuid())
    }
    expect(drawn.size).equals(40_000)
  })

  it('makes version 4 UUIDs, their marks set over the bytes given', async () => {
    for (let i = 0; i < 200; i++) expect(secureUuid()).matches(UUID)
    for (const [byte, uuid] of [
      [0x00, '00000000-0000-4000-8000-000000000000'],
      [0xff, 'ffffffff-ffff-4fff-bfff-ffffffffffff']
    ] as const)
      expect(
        await withSecureSource(piece => piece.fill(byte), secureUuid)
      ).equals(uuid)
  })

  it('asks the browser at each call, not once as it loads', async () => {
    expect(
      await withSecureSource(
        piece => piece.fill(9),
        () => secureRandomBytes(2)
      )
    ).deep.equals(Uint8Array.of(9, 9))
  })

  it('refuses a length that is none', () => {
    for (const length of [-1, 1.5, NaN, Infinity])
      expect(() => secureRandomBytes(length)).throws(RangeError)
  })

  it('throws, naming the problem, with no generator, one that fails, or a short answer', async () => {
    for (const [fill, why] of [
      [undefined, 'There is no crypto.getRandomValues'],
      [refusingSource, 'The generator is not ready'],
      [(piece: Uint8Array) => piece.subarray(1), 'Asked for 16 bytes, given 15']
    ] as const)
      for (const draw of [() => secureRandomBytes(16), secureUuid]) {
        const told = await withSecureSource(fill, () => refused(draw))
        expect(told.why).equals(why)
        expect(told.message).includes('could not make a secure random number')
      }
  })
})

/**
 * `secureRandom.native.ts` as a phone loads it, over the chat crypto core's
 * call replaced in the module cache.
 */
describe('secure random bytes on a phone, from the chat crypto core', () => {
  const core = require.resolve('./chatCrypto/core')
  const loaded = ['./chatCrypto/random', './secureRandom.native'].map(name =>
    require.resolve(name)
  )
  const held = require.cache[core]
  const forget = (): void => {
    for (const name of loaded) Reflect.deleteProperty(require.cache, name)
  }
  function phone(call: unknown): SecureRandom {
    forget()
    require.cache[core] = {
      id: core,
      filename: core,
      loaded: true,
      exports: { __esModule: true, call }
    } as unknown as NodeJS.Module
    return require('./secureRandom.native') as SecureRandom
  }
  afterEach(() => {
    forget()
    require.cache[core] = held
  })

  it('gives the core’s own bytes, asked at each call and not as it loads', async () => {
    const calls: unknown[] = []
    const given: Uint8Array[] = []
    const native = phone((op: 'randomBytes', args: Uint8Array[]) => {
      calls.push([op, [...args[0]]])
      const answer = nodeCall(op, args)
      given.push(answer[0])
      return answer
    })
    expect(calls).deep.equals([])
    // No Web Crypto, as on Hermes.
    const bytes = await withSecureSource(undefined, () =>
      native.secureRandomBytes(7)
    )
    expect(calls).deep.equals([['randomBytes', [0, 0, 0, 0, 0, 0, 0, 7]]])
    expect(bytes).deep.equals(given[0]).and.length(7)
    expect(await withSecureSource(undefined, native.secureUuid)).matches(UUID)
  })

  it('throws, naming the problem, with no core or a short answer', async () => {
    for (const [call, why] of [
      [
        () => {
          throw new Error('Chat crypto is not available: noNativeModule')
        },
        'Chat crypto is not available: noNativeModule'
      ],
      [() => [new Uint8Array(15)], 'Asked for 16 bytes, given 15'],
      [() => [], 'Asked for 16 bytes, given none']
    ] as const) {
      const native = phone(call)
      for (const draw of [
        () => native.secureRandomBytes(16),
        native.secureUuid
      ])
        expect(await withSecureSource(undefined, () => refused(draw))).property(
          'why',
          why
        )
    }
  })
})
