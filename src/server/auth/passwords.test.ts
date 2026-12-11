import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  hexBytes,
  normalizedParameters,
  passwordBytes
} from '../../common/passwordProtocol'
import {
  PASSWORD_VECTORS,
  VECTOR_PARAMETERS
} from '../../common/passwordVectors'
import {
  testPasswordKdf,
  testPasswordParameters
} from '../../test/passwordFixtures'
import {
  canonicalUpgrade,
  clientHashDigest,
  createPasswordRecord,
  credentialKey,
  decoyParameters,
  hashPassword,
  MarkedShare,
  type MarkedShareStore,
  matchingClientHash,
  nativeArgon,
  passwordCandidates,
  passwordDecoy,
  PasswordHasher,
  passwordMatches,
  readPasswordRecord,
  sameCredential,
  withNormalizedMark
} from './passwords'

describe('native server Argon2id', function () {
  this.timeout(30000)
  it('matches actual WASM bytes for Unicode and distinct adjustable parameters', async () => {
    for (const p of [
      testPasswordParameters,
      { ...testPasswordParameters, parallelism: 2, iterations: 3 }
    ]) {
      const password = 'Argon2 parity: é😀'
      expect(await nativeArgon(passwordBytes(password), p)).equals(
        await testPasswordKdf(password, p)
      )
    }
  })
  it('stores both independent parameter sets with only the final hash and verifies them', async () => {
    const proof = await testPasswordKdf(
      'invented password',
      testPasswordParameters
    )
    const stored = await createPasswordRecord(proof, testPasswordParameters)
    const record = readPasswordRecord(stored)!
    expect(record.client).deep.equals(testPasswordParameters)
    expect(record.server.iterations).equals(24)
    expect(record.server.salt).not.equals(record.client.salt)
    expect(stored).not.includes(proof)
    expect(stored).not.includes('invented password')
    expect(await passwordMatches(proof, stored)).equals(true)
    expect(await passwordMatches('ab'.repeat(32), stored)).equals(false)
    for (const value of [
      null,
      '',
      '$2b$11$not-an-argon-record',
      '{}',
      'null',
      JSON.stringify({ ...record, schema: 2 }),
      JSON.stringify({ ...record, hash: 'invalid' }),
      JSON.stringify({
        ...record,
        server: { ...record.server, iterations: 7 }
      }),
      JSON.stringify({
        ...record,
        server: { ...record.server, salt: record.client.salt }
      })
    ]) {
      expect(readPasswordRecord(value)).equals(null)
      expect(await passwordMatches(proof, value)).equals(false)
    }
    const seeded = await hashPassword('local synthetic seed password')
    const seedRecord = readPasswordRecord(seeded)!
    expect(
      await passwordMatches(
        await testPasswordKdf(
          'local synthetic seed password',
          seedRecord.client
        ),
        seeded
      )
    ).equals(true)
  })
  it('bounds native work and releases capacity even after failure', async () => {
    let release!: () => void
    const hasher = new PasswordHasher(async () => {
      await new Promise<void>(resolve => {
        release = resolve
      })
      return 'ab'.repeat(32)
    })
    const pending = hasher.run(new Uint8Array(), testPasswordParameters)
    try {
      await hasher.run(new Uint8Array(), testPasswordParameters)
      expect.fail('unbounded')
    } catch (error) {
      expect(String(error)).includes('busy')
    }
    release()
    await pending
    let fails = true
    const retry = new PasswordHasher(async () => {
      if (fails) throw new Error('native failure')
      return 'ab'.repeat(32)
    })
    try {
      await retry.run(new Uint8Array(), testPasswordParameters)
      expect.fail('failed')
    } catch (error) {
      expect(String(error)).includes('native failure')
    }
    fails = false
    expect(await retry.run(new Uint8Array(), testPasswordParameters)).length(64)
  })
  it('uses stable private decoy salts across requests and varies by normalized address', () => {
    expect(decoyParameters('a@example.com', 'fixture')).deep.equals(
      decoyParameters('a@example.com', 'fixture')
    )
    expect(decoyParameters('b@example.com', 'fixture').salt).not.equals(
      decoyParameters('a@example.com', 'fixture').salt
    )
  })
  it('reserves capacity for another account while bounding total native work', async () => {
    const releases: Array<() => void> = []
    const hasher = new PasswordHasher(async () => {
      await new Promise<void>(resolve => {
        releases.push(resolve)
      })
      return 'ab'.repeat(32)
    })
    const first = hasher.run(
      new Uint8Array(),
      testPasswordParameters,
      'account:1'
    )
    try {
      await hasher.run(
        new Uint8Array(),
        { ...testPasswordParameters, salt: 'ff'.repeat(16) },
        'account:1'
      )
      expect.fail('same account occupied another slot')
    } catch (error) {
      expect(String(error)).includes('busy')
    }
    const second = hasher.run(
      new Uint8Array(),
      testPasswordParameters,
      'account:2'
    )
    expect(releases).length(2)
    try {
      await hasher.run(new Uint8Array(), testPasswordParameters, 'account:3')
      expect.fail('exceeded total capacity')
    } catch (error) {
      expect(String(error)).includes('busy')
    }
    releases[1]()
    await second
    const third = hasher.run(
      new Uint8Array(),
      testPasswordParameters,
      'account:3'
    )
    expect(releases).length(3)
    releases[2]()
    await third
    releases[0]()
    await first
  })

  it("derives each fixed vector's client hashes from its bytes", async () => {
    // Argon2 runs once per distinct byte string: where the legacy bytes are
    // the canonical ones, the vector's two hashes must be one hash.
    const derived = new Map<string, string>()
    const derive = async (bytes: string): Promise<string> => {
      const known = derived.get(bytes)
      if (known != null) return known
      const hash = await nativeArgon(hexBytes(bytes), VECTOR_PARAMETERS)
      derived.set(bytes, hash)
      return hash
    }
    for (const vector of PASSWORD_VECTORS) {
      expect(await derive(vector.canonicalBytes), vector.id).equals(
        vector.canonicalHash
      )
      if (vector.legacyBytes === vector.canonicalBytes)
        expect(vector.legacyHash, vector.id).equals(vector.canonicalHash)
      else
        expect(await derive(vector.legacyBytes), vector.id).equals(
          vector.legacyHash
        )
    }
    expect(derived.size).equals(
      new Set(PASSWORD_VECTORS.flatMap(v => [v.legacyBytes, v.canonicalBytes]))
        .size
    )
  })

  it('verifies candidates until one matches, and every one against a decoy when there is no record', async () => {
    const canonical = 'a1'.repeat(32)
    // A readable record whose digest only `canonical` reaches under the fake
    // digest below: counting calls needs no Argon2.
    const record = JSON.stringify({
      schema: 1,
      client: testPasswordParameters,
      server: {
        ...testPasswordParameters,
        iterations: testPasswordParameters.iterations * 4,
        salt: 'ee'.repeat(16)
      },
      hash: '0d'.repeat(32)
    })
    expect(readPasswordRecord(record)).not.equals(null)
    const counted = async (
      candidates: string[],
      stored: string | null
    ): Promise<[number, number]> => {
      let calls = 0
      const { found } = await matchingClientHash(
        candidates,
        stored,
        undefined,
        async (hash, against) => {
          calls++
          return hash === canonical ? against.hash : 'ff'.repeat(32)
        }
      )
      return [found, calls]
    }
    const other = 'b2'.repeat(32)
    const third = 'c3'.repeat(32)
    // A match ends the work: the answer already tells whoever asked.
    expect(await counted([canonical, other, third], record)).deep.equals([0, 1])
    expect(await counted([other, canonical, third], record)).deep.equals([1, 2])
    expect(await counted([other, third, 'd4'.repeat(32)], record)).deep.equals([
      -1, 3
    ])
    // Unknown account or no password: the same work, never a match.
    expect(await counted([canonical, other, third], null)).deep.equals([-1, 3])
    expect(await counted([canonical], 'not a record')).deep.equals([-1, 1])
  })

  it('matches each fixed vector by its canonical or legacy hash', async () => {
    for (const vector of PASSWORD_VECTORS.filter(
      v => v.canonicalHash !== v.legacyHash
    )) {
      const legacyRecord = await createPasswordRecord(
        vector.legacyHash,
        VECTOR_PARAMETERS
      )
      expect(
        await matchingClientHash(
          [vector.canonicalHash, vector.legacyHash],
          legacyRecord
        ),
        vector.id
      ).deep.includes({ found: 1 })
      const canonicalRecord = await createPasswordRecord(
        vector.canonicalHash,
        VECTOR_PARAMETERS
      )
      expect(
        await matchingClientHash(
          [vector.canonicalHash, vector.legacyHash],
          canonicalRecord
        ),
        vector.id
      ).deep.includes({ found: 0 })
    }
  })

  it("keeps a record's own costs only when asked to", async () => {
    const low = { ...VECTOR_PARAMETERS, iterations: 2 }
    const kept = readPasswordRecord(
      await createPasswordRecord('e5'.repeat(32), low, { keepCosts: true })
    )
    expect(kept!.client).deep.equals(low)
    let refused = false
    await createPasswordRecord('e5'.repeat(32), low).catch(() => {
      refused = true
    })
    expect(refused).equals(true)
  })

  it('marks a decoy as often as real records are marked, the same way for each address', async () => {
    const addresses = Array.from({ length: 200 }, (_, i) => `n${i}@example.com`)
    const marked = (fraction: number): string[] =>
      addresses.filter(
        email => decoyParameters(email, 'secret', fraction).normalized === true
      )
    expect(marked(0)).deep.equals([])
    expect(marked(1)).deep.equals(addresses)
    const half = marked(0.5)
    expect(half.length).within(60, 140)
    // An address marked at a fraction stays marked as the fraction grows.
    for (const email of half)
      expect(decoyParameters(email, 'secret', 0.75).normalized).equals(true)
    expect(marked(0.5)).deep.equals(half)
    expect(decoyParameters('n1@example.com', 'secret')).not.has.property(
      'normalized'
    )
  })

  it('builds the decoy record without the hasher, once, readable at the default costs', () => {
    const record = passwordDecoy()
    expect(passwordDecoy()).equals(record)
    expect(readPasswordRecord(JSON.stringify(record))).deep.equals(record)
    expect(record.client).deep.includes({
      memoryKiB: 32768,
      iterations: 6,
      parallelism: 4
    })
    expect(record.client).not.has.property('normalized')
  })

  it('verifies an unknown address against the one decoy record, which needs no hasher run of its own', async () => {
    const against: unknown[] = []
    expect(
      await matchingClientHash(
        ['a1'.repeat(32), 'b2'.repeat(32)],
        null,
        'unknown:x',
        async (_hash, record) => {
          against.push(record)
          return 'ff'.repeat(32)
        }
      )
    ).deep.equals({ found: -1 })
    expect(against).deep.equals([passwordDecoy(), passwordDecoy()])
  })

  it("answers the canonical candidate's digest under the record's own server parameters", async () => {
    const legacy = 'b2'.repeat(32)
    const stored = await createPasswordRecord(legacy, testPasswordParameters)
    const record = readPasswordRecord(stored)!
    const canonical = 'a1'.repeat(32)
    const answer = await matchingClientHash([canonical, legacy], stored)
    expect(answer).deep.equals({
      found: 1,
      canonicalDigest: await clientHashDigest(canonical, record)
    })
    // Upgraded with that digest, the record verifies the canonical hash and
    // keeps its server parameters, so no Argon2 ran to make it.
    const upgraded = canonicalUpgrade(stored, 1, answer.canonicalDigest!)!
    const after = readPasswordRecord(upgraded)!
    expect(after.server).deep.equals(record.server)
    expect(after.client).deep.equals({ ...record.client, normalized: true })
    expect(await passwordMatches(canonical, upgraded)).equals(true)
    expect(await passwordMatches(legacy, upgraded)).equals(false)
    // A canonical match adds the mark alone; a marked record is left alone.
    expect(canonicalUpgrade(stored, 0, 'ff'.repeat(32))).equals(
      withNormalizedMark(stored)
    )
    expect(canonicalUpgrade(upgraded, 1, 'ff'.repeat(32))).equals(undefined)
    // The upgrade keeps the credential (its server salt), so another worker
    // that made it, a reset code and a password change in flight all still
    // see the same password; a newly set password is a new credential, even
    // from the same client hash.
    expect(sameCredential(upgraded, stored)).equals(true)
    const replaced = await createPasswordRecord(
      canonical,
      normalizedParameters(testPasswordParameters)
    )
    expect(sameCredential(replaced, upgraded)).equals(false)
    expect(
      sameCredential(
        await createPasswordRecord(canonical, testPasswordParameters),
        await createPasswordRecord(canonical, testPasswordParameters)
      )
    ).equals(false)
  })

  it('keeps the normalized mark out of server parameters', async () => {
    const record = readPasswordRecord(
      await createPasswordRecord(
        'a1'.repeat(32),
        normalizedParameters(testPasswordParameters)
      )
    )!
    expect(record.client.normalized).equals(true)
    expect(record.server).not.has.property('normalized')
    expect(passwordDecoy().server).not.has.property('normalized')
  })

  it('offers legacy candidates only for a record not yet marked, at most two', () => {
    const h = 'a1'.repeat(32)
    const l1 = 'b2'.repeat(32)
    const l2 = 'c3'.repeat(32)
    expect(passwordCandidates(h, [l1, l2], true)).deep.equals([h])
    expect(passwordCandidates(h, [l1, l2], false)).deep.equals([h, l1, l2])
    expect(passwordCandidates(h, [h, l1], false)).deep.equals([h, l1])
    expect(passwordCandidates(h, [], false)).deep.equals([h])
  })

  it('adds the normalized mark alone, keeping the credential', async () => {
    const stored = await createPasswordRecord(
      'e5'.repeat(32),
      testPasswordParameters
    )
    const marked = withNormalizedMark(stored)
    const before = readPasswordRecord(stored)!
    const after = readPasswordRecord(marked)!
    expect(after.client).deep.equals({ ...before.client, normalized: true })
    expect(after.server).deep.equals(before.server)
    expect(after.hash).equals(before.hash)
    expect(await passwordMatches('e5'.repeat(32), marked)).equals(true)
    expect(sameCredential(stored, marked)).equals(true)
    const replaced = await createPasswordRecord(
      'e5'.repeat(32),
      testPasswordParameters
    )
    expect(sameCredential(stored, replaced)).equals(false)
    expect(credentialKey(marked)).equals(credentialKey(stored))
    expect(credentialKey(stored)).not.includes(before.client.salt)
    expect(sameCredential(null, null)).equals(true)
    expect(sameCredential('', '')).equals(true)
    expect(sameCredential(stored, null)).equals(false)
    expect(sameCredential('legacy', 'other legacy')).equals(false)
  })

  it('answers the one kept marked share from every worker, raised by background counts and never lowered', async () => {
    // One store, as the database is, for two workers.
    let kept = 0
    let reads = 0
    let counts: number[] = []
    const store: MarkedShareStore = {
      count: async () => {
        const next = counts.shift()
        if (next == null) throw new Error('statement timeout')
        return next
      },
      read: async () => {
        reads++
        return kept
      },
      raise: async share => {
        kept = Math.max(kept, share)
      }
    }
    let clock = 0
    const first = new MarkedShare(store, () => clock)
    const second = new MarkedShare(store, () => clock)
    counts = [0.3]
    // The answer never waits on the count it starts.
    expect(await first.current()).equals(0)
    await first.counted()
    // Unfloored, and the other worker answers it at once, before any count
    // of its own has finished.
    counts = [0.1]
    expect(await second.current()).equals(0.3)
    expect(await first.current()).equals(0.3)
    await second.counted()
    // Its lower count did not lower the kept share.
    expect(await second.current()).equals(0.3)
    expect(await first.current()).equals(0.3)
    // Every answer reads the kept value.
    expect(reads).equals(5)
    // Counted again after the window; a failed count keeps the share.
    clock = 10 * 60_000
    counts = [0.9]
    await first.current()
    await first.counted()
    expect(await second.current()).equals(0.9)
    await second.counted()
    expect(await second.current()).equals(0.9)
    // A failed read is the caller's to see, for every address alike.
    let failed = false
    await new MarkedShare({
      ...store,
      read: async () => {
        throw new Error('connection lost')
      }
    })
      .current()
      .catch(() => {
        failed = true
      })
    expect(failed).equals(true)
  })

  it('marks development seeds canonical', async () => {
    expect(
      readPasswordRecord(await hashPassword('invented passphrase'))!.client
        .normalized
    ).equals(true)
  })
})
