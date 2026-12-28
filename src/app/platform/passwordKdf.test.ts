import { expect } from 'chai'
import { describe, it } from 'mocha'

import { bytesHex } from '../../common/passwordProtocol'
import {
  PASSWORD_VECTORS,
  VECTOR_PARAMETERS
} from '../../common/passwordVectors'
import { withoutEngineNormalize } from '../../test/engineNormalize'
import { testPasswordParameters } from '../../test/passwordFixtures'
import { passwordKdf, workerPasswordKdf } from './passwordKdf'
import { nativePasswordKdf } from './passwordKdfNative'

describe('password platform adapters', () => {
  it('clears native input/output bytes and checks results', async () => {
    let seen: Uint8Array | undefined
    const output = new Uint8Array(32).fill(171)
    expect(
      await nativePasswordKdf('secret', testPasswordParameters, async p => {
        seen = p.password
        expect(p.memory).equals(32768)
        expect(p.iterations).equals(6)
        expect(p.parallelism).equals(4)
        expect(p.version).equals(19)
        return output
      })
    ).equals('ab'.repeat(32))
    expect([...seen!].every(x => x === 0)).equals(true)
    expect([...output].every(x => x === 0)).equals(true)
    for (const [password, derive] of [
      ['x', async () => new Uint8Array(1)],
      ['a'.repeat(1025), async () => output],
      ['😀'.repeat(257), async () => output],
      [
        'x',
        async () => {
          throw new Error('failed')
        }
      ]
    ] as const) {
      try {
        await nativePasswordKdf(password, testPasswordParameters, derive)
        expect.fail('accepted')
      } catch (error) {
        expect(error).instanceOf(Error)
      }
    }
  })
  it('terminates a worker after success, malformed output, errors and timeouts', async () => {
    for (const mode of [
      'success',
      'malformed',
      'error',
      'throw',
      'reported',
      'timeout'
    ]) {
      let terminated = false
      const worker = {
        onmessage: null as null | ((event: unknown) => void),
        onerror: null as null | (() => void),
        terminate() {
          terminated = true
        },
        postMessage() {
          if (mode === 'throw') throw new Error('worker failed')
          if (mode === 'timeout') return
          queueMicrotask(() => {
            if (mode === 'error') worker.onerror?.()
            else
              worker.onmessage?.({
                data:
                  mode === 'reported'
                    ? { error: true }
                    : { hash: mode === 'malformed' ? 'bad' : 'ab'.repeat(32) }
              })
          })
        }
      }
      const derive = workerPasswordKdf(() => worker as unknown as Worker, 5)
      try {
        const value = await derive('secret', testPasswordParameters)
        expect(mode).equals('success')
        expect(value).length(64)
      } catch (error) {
        expect(mode).not.equals('success')
        expect(error).instanceOf(Error)
      }
      expect(terminated).equals(true)
    }
  })
  it("runs the actual WASM worker entry without the engine's normalize, and returns sanitized errors", async () => {
    const previous = globalThis.self
    let result: unknown
    const scope = {
      onmessage: undefined as
        undefined | ((event: { data: unknown }) => Promise<void>),
      postMessage(value: unknown) {
        result = value
      }
    }
    Object.defineProperty(globalThis, 'self', {
      value: scope,
      configurable: true,
      writable: true
    })
    try {
      await import('./passwordWorker')
      await scope.onmessage!({
        data: {
          password: 'Argon2 parity: é😀',
          parameters: testPasswordParameters
        }
      })
      expect(result).deep.equals({
        hash: '2c3fd536d6c57a72de37aa167fe3cad0146a547d8a14e13e8fa98f499449044a'
      })
      await withoutEngineNormalize(async () => {
        for (const vector of PASSWORD_VECTORS) {
          await scope.onmessage!({
            data: { password: vector.password, parameters: VECTOR_PARAMETERS }
          })
          expect(result, vector.id).deep.equals({ hash: vector.canonicalHash })
          // As given, the same bytes: the same hash, with no second derive.
          if (vector.legacyBytes === vector.canonicalBytes) {
            expect(vector.legacyHash, vector.id).equals(vector.canonicalHash)
            continue
          }
          await scope.onmessage!({
            data: {
              password: vector.password,
              parameters: VECTOR_PARAMETERS,
              asGiven: true
            }
          })
          expect(result, `${vector.id} as given`).deep.equals({
            hash: vector.legacyHash
          })
        }
      })
      await scope.onmessage!({ data: { password: 'secret', parameters: null } })
      expect(result).deep.equals({ error: true })
    } finally {
      Object.defineProperty(globalThis, 'self', {
        value: previous,
        configurable: true,
        writable: true
      })
    }
  })
  it('fails locally when Workers are unavailable or inputs are oversized', async () => {
    for (const derive of [
      passwordKdf,
      workerPasswordKdf(() => {
        throw new Error('unavailable')
      })
    ])
      try {
        await derive('secret', testPasswordParameters)
        expect.fail('accepted')
      } catch (error) {
        expect(String(error)).includes('unavailable')
      }
    // The limit is on the bytes hashed: 342 three-byte characters are over
    // it, though the text is far under 1024 characters long.
    for (const long of ['x'.repeat(1025), '\u20ac'.repeat(342)])
      try {
        await passwordKdf(long, testPasswordParameters)
        expect.fail('accepted')
      } catch (error) {
        expect(String(error)).includes('too long')
      }
  })

  it('refuses 1025 bytes in the NFC form or as given, and clears them', async () => {
    const inNfc = '\u0958'.repeat(170) + 'abcde'
    const asTyped = 'x'.repeat(1025)
    const original = Uint8Array.from.bind(Uint8Array)
    const made: Uint8Array[] = []
    Object.assign(Uint8Array, {
      from: (values: number[]) => {
        const bytes = original(values)
        made.push(bytes)
        return bytes
      }
    })
    try {
      for (const [password, asGiven] of [
        [inNfc, false],
        [asTyped, true]
      ] as const)
        for (const derive of [
          passwordKdf,
          async () =>
            await nativePasswordKdf(
              password,
              testPasswordParameters,
              async () => new Uint8Array(32),
              { asGiven }
            )
        ]) {
          made.length = 0
          const refused = await derive(password, testPasswordParameters, {
            asGiven
          }).catch(String)
          expect(refused).includes('too long')
          expect(made).length(1)
          expect(made[0]).length(1025)
          expect(made[0].every(byte => byte === 0)).equals(true)
        }
    } finally {
      // `from` is inherited: the one put in front of it goes.
      Reflect.deleteProperty(Uint8Array, 'from')
    }
  })

  it("hands the native Argon2 module exactly the bytes of each fixed vector without the engine's normalize", async () => {
    await withoutEngineNormalize(async () => {
      for (const vector of PASSWORD_VECTORS) {
        for (const asGiven of [false, true]) {
          let seen = ''
          await nativePasswordKdf(
            vector.password,
            VECTOR_PARAMETERS,
            async p => {
              seen = bytesHex(p.password)
              return new Uint8Array(32)
            },
            { asGiven }
          )
          expect(seen, `${vector.id} asGiven ${String(asGiven)}`).equals(
            asGiven ? vector.legacyBytes : vector.canonicalBytes
          )
        }
      }
    })
  })

  it('passes asGiven to the worker', async () => {
    const posted: unknown[] = []
    const kdf = workerPasswordKdf(() => {
      const worker = {
        onmessage: undefined as
          undefined | ((event: { data: unknown }) => void),
        onerror: undefined as unknown,
        postMessage(message: unknown) {
          posted.push(message)
          queueMicrotask(() => {
            worker.onmessage?.({ data: { hash: 'cd'.repeat(32) } })
          })
        },
        terminate() {}
      }
      return worker as unknown as Worker
    })
    await kdf('x\u00e9', testPasswordParameters)
    await kdf('x\u00e9', testPasswordParameters, { asGiven: true })
    expect(posted.map(p => (p as { asGiven: boolean }).asGiven)).deep.equals([
      false,
      true
    ])
  })
})
