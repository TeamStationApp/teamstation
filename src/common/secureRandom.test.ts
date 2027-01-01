import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { refusingSource, withSecureSource } from '../test/secureSource'
import {
  type ChatCoreStatus,
  ChatCryptoUnavailable,
  type CoreCall
} from './chatCrypto/coreCall'
import { OP } from './chatCrypto/coreOps'
import type { NativeCoreModule } from './chatCrypto/nativeCore'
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
 * `secureRandom.native.ts` as a phone loads it, over a stand-in for the
 * app's native module (which needs React Native) in the module cache: the
 * same Rust core, behind the module's ArrayBuffer-in, ArrayBuffer-out shape.
 */
describe('secure random bytes on a phone, from the system through the native module', () => {
  const spec = require.resolve('../app/chat/NativeChatCrypto')
  const phoneRandom = require.resolve('./secureRandom.native')
  const phoneCore = require.resolve('./chatCrypto/core.native')
  const forget = (): void => {
    for (const name of [spec, phoneRandom, phoneCore])
      Reflect.deleteProperty(require.cache, name)
  }
  afterEach(forget)

  /** What the app loads over `module`; null is a build without it. */
  function phone(module: NativeCoreModule | null): {
    random: SecureRandom
    /** Chat's core, loaded and self tested when first asked for. */
    chat: () => { call: CoreCall; chatCoreStatus: () => ChatCoreStatus }
  } {
    forget()
    require.cache[spec] = {
      id: spec,
      filename: spec,
      loaded: true,
      exports: { __esModule: true, default: module }
    } as unknown as NodeJS.Module
    return {
      random: require('./secureRandom.native') as SecureRandom,
      chat: () => require('./chatCrypto/core.native')
    }
  }

  /** The Rust core as the phones' module, and the ops it was asked for. */
  function rust(): { module: NativeCoreModule; asked: number[] } {
    const { addonPath } = require('./chatCrypto/core') as {
      addonPath: () => string
    }
    const raw = require(addonPath()) as {
      call: (op: number, input: Uint8Array) => Uint8Array
    }
    const asked: number[] = []
    return {
      asked,
      module: {
        call: (op, input) => {
          asked.push(op)
          const out = raw.call(op, new Uint8Array(input as ArrayBuffer))
          return out.buffer.slice(
            out.byteOffset,
            out.byteOffset + out.byteLength
          )
        }
      }
    }
  }

  /** A module that answers `bytes` in the core's own framing. */
  const answering = (bytes: number): NativeCoreModule => ({
    call: () =>
      Uint8Array.of(0, 0, 0, 0, bytes, ...new Uint8Array(bytes)).buffer
  })

  it('asks the module for random bytes alone, at each call and not as it loads', async () => {
    const { module, asked } = rust()
    const { random } = phone(module)
    expect(asked).deep.equals([])
    // No Web Crypto, as on Hermes.
    await withSecureSource(undefined, () => {
      const drawn = new Set<string>()
      for (let i = 0; i < 1000; i++) {
        const bytes = random.secureRandomBytes(16)
        expect(bytes).instanceOf(Uint8Array).and.length(16)
        drawn.add(bytes.join())
        const id = random.secureUuid()
        expect(id).matches(UUID)
        drawn.add(id)
      }
      expect(drawn.size).equals(2000)
    })
    expect(asked).length(2000)
    expect(new Set(asked)).deep.equals(new Set([OP.randomBytes]))
  })

  it('gives none for 0, all of the most one call may ask, and refuses more', async () => {
    const { random } = phone(rust().module)
    await withSecureSource(undefined, () => {
      for (const length of [0, 1, 7, 16, 2 ** 20])
        expect(random.secureRandomBytes(length)).length(length)
      for (const length of [2 ** 20 + 1, Number.MAX_SAFE_INTEGER])
        expect(refused(() => random.secureRandomBytes(length)).why).equals(
          'Chat crypto refused: tooLarge'
        )
      for (const length of [-1, 1.5, NaN, Infinity])
        expect(() => random.secureRandomBytes(length)).throws(RangeError)
    })
  })

  it('gives them when chat’s self test fails, and chat still refuses every call', async () => {
    const { module } = rust()
    // The digest the self test asks for comes out wrong; the rest is right.
    const { random, chat } = phone({
      call: (op, input) => {
        const answer = module.call(op, input)
        if (op === OP.sha256) new Uint8Array(answer as ArrayBuffer)[5] ^= 1
        return answer
      }
    })
    const core = chat()
    expect(core.chatCoreStatus()).deep.equals({
      ready: false,
      reason: 'selfTestFailed'
    })
    await withSecureSource(undefined, () => {
      expect(random.secureRandomBytes(16)).length(16)
      expect(random.secureUuid()).matches(UUID)
    })
    // Chat's own way to the same module stays shut, for random bytes too,
    // after they were given to others.
    for (const op of Object.keys(OP) as Array<keyof typeof OP>)
      expect(() => core.call(op, []), op)
        .throws(ChatCryptoUnavailable)
        .with.property('reason', 'selfTestFailed')
    expect(core.chatCoreStatus().ready).equals(false)
  })

  it('throws, naming the problem, with no module, one that throws or refuses, or a short answer', async () => {
    for (const [module, why] of [
      [null, 'Chat crypto is not available: noNativeModule'],
      [
        {
          call: () => {
            throw new Error('The module is gone')
          }
        },
        'The module is gone'
      ],
      [{ call: () => new ArrayBuffer(0) }, 'Chat crypto refused: malformed'],
      [answering(15), 'Asked for 16 bytes, given 15'],
      [{ call: () => new ArrayBuffer(1) }, 'Asked for 16 bytes, given none']
    ] as Array<[NativeCoreModule | null, string]>) {
      const { random } = phone(module)
      for (const draw of [
        () => random.secureRandomBytes(16),
        random.secureUuid
      ])
        expect(await withSecureSource(undefined, () => refused(draw))).property(
          'why',
          why
        )
    }
  })
})
