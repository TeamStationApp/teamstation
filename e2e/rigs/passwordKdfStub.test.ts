import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  clientHashesOf,
  clientParameters,
  legacyPasswordBytes,
  passwordBytes
} from '../../src/common/passwordProtocol'
import { nativeArgon } from '../../src/server/auth/passwords'
import { nodePasswordKdf } from './passwordKdfStub'

const parameters = clientParameters('000102030405060708090a0b0c0d0e0f', {
  memoryKiB: 19456,
  iterations: 2,
  parallelism: 1
})
const composed = 'Accent parity 9 é'
const decomposed = 'Accent parity 9 é'

describe('nodePasswordKdf', () => {
  it('hashes the NFC form, so the decomposed password matches the composed one', async () => {
    const hash = await nodePasswordKdf(decomposed, parameters)
    expect(hash).equals(await nativeArgon(passwordBytes(composed), parameters))
    expect(hash).equals(await nodePasswordKdf(composed, parameters))
  })

  it('hashes the bytes as given with asGiven', async () => {
    const hash = await nodePasswordKdf(decomposed, parameters, {
      asGiven: true
    })
    expect(hash).equals(
      await nativeArgon(legacyPasswordBytes(decomposed), parameters)
    )
    expect(hash).not.equals(await nodePasswordKdf(composed, parameters))
  })

  it('gives clientHashesOf the canonical hash and the as-typed legacy one', async () => {
    const hashes = await clientHashesOf(nodePasswordKdf, decomposed, parameters)
    expect(hashes.normalized).equals(true)
    expect(hashes.clientHash).equals(
      await nativeArgon(passwordBytes(composed), parameters)
    )
    expect(hashes.legacyClientHashes).includes(
      await nativeArgon(legacyPasswordBytes(decomposed), parameters)
    )
  })
})
