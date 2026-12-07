import { expect } from 'chai'
import { describe, it } from 'mocha'

import { bytesHex } from '../../common/passwordProtocol'
import {
  PASSWORD_VECTORS,
  VECTOR_PARAMETERS
} from '../../common/passwordVectors'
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
  it('runs the actual WASM worker entry and returns sanitized errors', async () => {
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

  it('hands the native Argon2 module exactly the bytes of each fixed vector', async () => {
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
