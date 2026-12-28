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
import { passwordMatches, withNormalizedMark } from '../../test/passwordRecords'
import {
  canonicalUpgrade,
  clientHashDigest,
  createPasswordRecord,
  credentialKey,
  DECOY_ITERATIONS,
  decoyParameters,
  decoyRecord,
  hashPassword,
  matchingClientHash,
  MAX_UNKNOWN_WAITS,
  nativeArgon,
  passwordCandidates,
  PasswordHasher,
  type PasswordRecord,
  readPasswordRecord,
  sameCredential,
  unknownHashDigest
} from './passwords'

/** A record whose digest is `hash`, for checks with a made-up digest. */
const recordHolding = (hash: string, normalized = false): PasswordRecord => ({
  schema: 1,
  client: normalized
    ? normalizedParameters(testPasswordParameters)
    : testPasswordParameters,
  server: {
    ...testPasswordParameters,
    iterations: testPasswordParameters.iterations * 4,
    salt: 'ee'.repeat(16)
  },
  hash
})

/** A hasher whose clock, hashes and waits move only when a test says. */
function heldHasher(mostWaits?: number): {
  hasher: PasswordHasher
  clock: { ms: number }
  hashes: Array<{ end: () => void; fail: () => void }>
  waits: Array<{ ms: number; end: () => void }>
  /** Starts a check of an unknown address, which hashes 24 iterations. */
  unknown: (address: string) => Promise<string | undefined>
  /** Starts an account's check, of 6 iterations. */
  account: (id: string) => Promise<string>
} {
  const clock = { ms: 0 }
  const hashes: Array<{ end: () => void; fail: () => void }> = []
  const waits: Array<{ ms: number; end: () => void }> = []
  const hasher = new PasswordHasher(
    async () =>
      await new Promise<string>((resolve, reject) => {
        hashes.push({
          end: () => {
            resolve('ab'.repeat(32))
          },
          fail: () => {
            reject(new Error('native failure'))
          }
        })
      }),
    {
      now: () => clock.ms,
      sleep: async ms => {
        await new Promise<void>(resolve => {
          waits.push({ ms, end: resolve })
        })
      },
      ...(mostWaits == null ? {} : { mostWaits })
    }
  )
  return {
    hasher,
    clock,
    hashes,
    waits,
    unknown: async address =>
      await hasher.checkUnknown(
        new Uint8Array(),
        { ...testPasswordParameters, iterations: 24 },
        address
      ),
    account: async id =>
      await hasher.run(new Uint8Array(), testPasswordParameters, id)
  }
}
/** Lets every promise that can settle now do so. */
const settle = async (): Promise<void> => {
  await new Promise(resolve => setImmediate(resolve))
}
/** The status a check is refused with. */
const refusal = async (check: Promise<unknown>): Promise<unknown> =>
  await check.then(
    () => 'not refused',
    (error: unknown) => (error as { status?: number }).status ?? String(error)
  )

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
  it('answers an unknown address the same made-up costs each time, from 160 to 250 iterations, and other ones for another address or secret', () => {
    const answered = decoyParameters('a@example.com', 'fixture')
    expect(decoyParameters('a@example.com', 'fixture')).deep.equals(answered)
    expect(decoyParameters('b@example.com', 'fixture').salt).not.equals(
      answered.salt
    )
    expect(decoyParameters('a@example.com', 'other').salt).not.equals(
      answered.salt
    )
    const all = Array.from({ length: 2000 }, (_, i) =>
      decoyParameters(`n${i}@example.com`, 'fixture')
    )
    const iterations = all.map(p => p.iterations)
    expect(DECOY_ITERATIONS).deep.equals({ least: 160, most: 250 })
    expect(Math.min(...iterations)).at.least(160)
    expect(Math.max(...iterations)).at.most(250)
    // Both halves of the range are used, about as often.
    expect(iterations.filter(n => n < 205).length).within(800, 1200)
    for (const p of all) {
      expect(p).not.has.property('normalized')
      expect(p).includes({ memoryKiB: 32768, parallelism: 4 })
    }
    // The secret alone moves an address's count as well as its salt.
    expect(
      all.filter(
        (p, i) =>
          decoyParameters(`n${i}@example.com`, 'other').iterations !==
          p.iterations
      ).length
    ).greaterThan(1900)
  })
  it('makes an unknown address one readable record, at four times the iterations it is answered', () => {
    const record = decoyRecord('a@example.com', 'fixture')
    expect(decoyRecord('a@example.com', 'fixture')).deep.equals(record)
    expect(readPasswordRecord(JSON.stringify(record))).deep.equals(record)
    expect(record.client).deep.equals(
      decoyParameters('a@example.com', 'fixture')
    )
    expect(record.server.iterations).equals(record.client.iterations * 4)
    expect(record.server.salt).not.equals(record.client.salt)
    expect(decoyRecord('b@example.com', 'fixture').hash).not.equals(record.hash)
    expect(decoyRecord('a@example.com', 'other').hash).not.equals(record.hash)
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

  describe('unknown addresses', () => {
    /** The hasher after an account's 6 iterations took 100 ms. */
    const timed = async (
      mostWaits?: number
    ): Promise<ReturnType<typeof heldHasher>> => {
      const held = heldHasher(mostWaits)
      const first = held.account('first')
      held.clock.ms += 100
      held.hashes.shift()!.end()
      await first
      return held
    }

    it('hashes one unknown address and has a second wait the time its own costs take, with a slot left for an account', async () => {
      const { hashes, waits, unknown, account } = await timed()
      const one = unknown('a')
      const two = unknown('b')
      await settle()
      expect(hashes).length(1)
      // 24 iterations, where 6 took 100 ms.
      expect(waits.map(wait => wait.ms)).deep.equals([400])
      const signIn = account('1')
      expect(hashes).length(2)
      hashes[1].end()
      expect(await signIn).equals('ab'.repeat(32))
      waits[0].end()
      expect(await two).equals(undefined)
      hashes[0].end()
      expect(await one).equals('ab'.repeat(32))
      expect(hashes).length(2)
    })

    it('answers busy to an unknown address and an account alike while both slots are taken', async () => {
      const { hashes, waits, unknown, account } = await timed()
      const running = [unknown('a'), account('1')]
      expect(await refusal(unknown('b'))).equals(503)
      expect(await refusal(account('2'))).equals(503)
      expect(hashes).length(2)
      expect(waits).length(0)
      hashes.forEach(hash => {
        hash.end()
      })
      await Promise.all(running)
    })

    it('answers busy to the same address again, while it is hashed and while it waits', async () => {
      const { hashes, waits, unknown } = await timed()
      const one = unknown('a')
      const two = unknown('b')
      expect(await refusal(unknown('a'))).equals(503)
      expect(await refusal(unknown('b'))).equals(503)
      expect(waits).length(1)
      hashes[0].end()
      waits[0].end()
      await Promise.all([one, two])
      // Free again once each has its answer.
      const again = unknown('b')
      hashes[1].end()
      expect(await again).equals('ab'.repeat(32))
    })

    it("counts a wait from its own start when it began before the worker's first hash ended", async () => {
      const { clock, hashes, waits, unknown } = heldHasher()
      const one = unknown('a')
      clock.ms += 150
      const two = unknown('b')
      await settle()
      expect(waits).length(0)
      clock.ms += 250
      hashes[0].end()
      await one
      await settle()
      // The check took 400 ms, and this wait had already lasted 250 of them.
      expect(waits.map(wait => wait.ms)).deep.equals([150])
      waits[0].end()
      expect(await two).equals(undefined)
    })

    it('hashes a waiting address when the first hash failed, and frees the slot a failure held', async () => {
      const { hashes, waits, unknown } = heldHasher()
      const one = unknown('a')
      const two = unknown('b')
      await settle()
      expect(hashes).length(1)
      hashes[0].fail()
      expect(await refusal(one)).includes('native failure')
      await settle()
      expect(hashes).length(2)
      expect(waits).length(0)
      hashes[1].end()
      expect(await two).equals('ab'.repeat(32))
    })

    it('answers busy at once past the most waits allowed, keeps nothing of that address, and still has a slot for an account', async () => {
      const { hashes, waits, unknown, account } = await timed(3)
      const running = unknown('a')
      const waiting = ['b', 'c', 'd'].map(unknown)
      expect(waits).length(3)
      expect(await refusal(unknown('e'))).equals(503)
      expect(waits).length(3)
      const signIn = account('1')
      hashes[1].end()
      expect(await signIn).equals('ab'.repeat(32))
      waits[0].end()
      expect(await waiting[0]).equals(undefined)
      // Served as soon as one wait has ended.
      const later = unknown('e')
      expect(waits).length(4)
      waits.forEach(wait => {
        wait.end()
      })
      expect(await later).equals(undefined)
      hashes[0].end()
      await Promise.all([running, ...waiting])
    })

    it('lets 1,000 wait by default, and refuses the next', async () => {
      expect(MAX_UNKNOWN_WAITS).equals(1000)
      const { hashes, waits, unknown } = await timed()
      const running = unknown('running')
      const waiting = Array.from(
        { length: 1000 },
        async (_, i) => await unknown(`n${i}`)
      )
      expect(waits).length(1000)
      expect(await refusal(unknown('one more'))).equals(503)
      expect(waits).length(1000)
      waits.forEach(wait => {
        wait.end()
      })
      hashes[0].end()
      await Promise.all([running, ...waiting])
    })

    it('never matches a candidate that waited', async () => {
      const { hashes, waits, hasher, unknown } = await timed()
      const running = unknown('a')
      const record = decoyRecord('b@example.com', 'fixture')
      const check = matchingClientHash(['a1'.repeat(32)], record, {
        digestOf: async (hash, against) =>
          await unknownHashDigest(hash, against, 'b@example.com', hasher)
      })
      expect(waits).length(1)
      // As long as a check at the costs this address was answered.
      expect(waits[0].ms).closeTo((record.server.iterations * 100) / 6, 0.001)
      waits[0].end()
      expect(await check).equals(undefined)
      hashes[0].end()
      await running
    })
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

  it('checks candidates until one matches, and every wrong one alike for an unmarked record, a marked one and an unknown address', async () => {
    const canonical = 'a1'.repeat(32)
    const other = 'b2'.repeat(32)
    const third = 'c3'.repeat(32)
    const wrong = 'd4'.repeat(32)
    /** What was matched, and the checks and charges made, in order. */
    const counted = async (
      candidates: string[],
      record: PasswordRecord
    ): Promise<[number | undefined, string[]]> => {
      const work: string[] = []
      const match = await matchingClientHash(candidates, record, {
        // Only `canonical` reaches the record's digest.
        digestOf: async (hash, against) => {
          work.push(hash.slice(0, 2))
          return hash === canonical ? against.hash : 'ff'.repeat(32)
        },
        beforeFurther: async () => {
          work.push('charge')
        }
      })
      return [match?.found, work]
    }
    const unmarked = recordHolding('0d'.repeat(32))
    const marked = recordHolding('0d'.repeat(32), true)
    // A match ends the work: the answer already tells whoever asked.
    for (const record of [unmarked, marked])
      expect(await counted([canonical, other, third], record)).deep.equals([
        0,
        ['a1']
      ])
    expect(await counted([other, canonical, third], unmarked)).deep.equals([
      1,
      ['b2', 'charge', 'a1']
    ])
    const every = ['b2', 'charge', 'c3', 'charge', 'd4']
    for (const record of [unmarked, marked, decoyRecord('x', 'fixture')])
      expect(await counted([other, third, wrong], record)).deep.equals([
        undefined,
        every
      ])
    // A marked record holds the canonical hash: a legacy candidate is
    // checked there like any other, and never matches.
    expect(await counted([other, canonical, third], marked)).deep.equals([
      undefined,
      ['b2', 'charge', 'a1', 'charge', 'c3']
    ])
  })

  it('stops the check when a further candidate cannot be charged', async () => {
    let checks = 0
    let refused: unknown
    await matchingClientHash(
      ['a1'.repeat(32), 'b2'.repeat(32)],
      recordHolding('0d'.repeat(32)),
      {
        digestOf: async () => {
          checks++
          return 'ff'.repeat(32)
        },
        beforeFurther: async () => {
          throw new Error('over the limit')
        }
      }
    ).catch((error: unknown) => {
      refused = error
    })
    expect(String(refused)).includes('over the limit')
    expect(checks).equals(1)
  })

  it('matches each fixed vector by its canonical or legacy hash', async () => {
    for (const vector of PASSWORD_VECTORS.filter(
      v => v.canonicalHash !== v.legacyHash
    )) {
      const candidates = [vector.canonicalHash, vector.legacyHash]
      for (const [found, held] of candidates.entries()) {
        const record = readPasswordRecord(
          await createPasswordRecord(held, VECTOR_PARAMETERS)
        )!
        expect(
          await matchingClientHash(candidates, record),
          vector.id
        ).deep.includes({ found })
      }
    }
  })

  it("upgrades a record to the canonical candidate's digest, keeping its costs, salts and credential", async () => {
    const legacy = 'b2'.repeat(32)
    const canonical = 'a1'.repeat(32)
    const stored = await createPasswordRecord(legacy, testPasswordParameters)
    const record = readPasswordRecord(stored)!
    const match = await matchingClientHash([canonical, legacy], record)
    expect(match).deep.equals({
      found: 1,
      canonicalDigest: await clientHashDigest(canonical, record)
    })
    const upgraded = canonicalUpgrade(stored, match!.canonicalDigest)!
    const after = readPasswordRecord(upgraded)!
    expect(after.server).deep.equals(record.server)
    expect(after.client).deep.equals({ ...record.client, normalized: true })
    expect(await passwordMatches(canonical, upgraded)).equals(true)
    expect(await passwordMatches(legacy, upgraded)).equals(false)
    // After a canonical match the digest is the one it holds: the mark alone.
    expect(canonicalUpgrade(stored, record.hash)).equals(
      withNormalizedMark(stored)
    )
    // A marked record, and one that cannot be read, are left alone.
    for (const left of [upgraded, null, 'not a record'])
      expect(canonicalUpgrade(left, 'ff'.repeat(32))).equals(undefined)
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
  })

  it('refuses a new password below the minimum costs', async () => {
    let refused = false
    await createPasswordRecord('e5'.repeat(32), {
      ...VECTOR_PARAMETERS,
      iterations: 2
    }).catch(() => {
      refused = true
    })
    expect(refused).equals(true)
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
  })

  it('offers the canonical candidate, then each other legacy one, and the canonical one alone for a record known to be marked', () => {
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

  it('marks development seeds canonical', async () => {
    expect(
      readPasswordRecord(await hashPassword('invented passphrase'))!.client
        .normalized
    ).equals(true)
  })
})
