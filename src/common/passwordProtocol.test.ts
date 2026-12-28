import { expect } from 'chai'
import { describe, it } from 'mocha'

import { withoutEngineNormalize } from '../test/engineNormalize'
import {
  testPasswordCosts,
  testPasswordParameters
} from '../test/passwordFixtures'
import { asAccountPasswordBody } from './accountSettings'
import {
  asArgonParameters,
  asClientHash,
  asLegacyClientHashes,
  asNewPasswordParameters,
  asPasswordUpdate,
  bytesHex,
  checkNewPassword,
  clientHashesOf,
  clientParameters,
  hashedPasswordBytes,
  hexBytes,
  legacyClientHashesOf,
  legacyPasswordBytes,
  legacyPasswordForms,
  newPasswordRequirements,
  passwordBytes,
  type PasswordKdf,
  rejectRawPassword,
  samePassword
} from './passwordProtocol'
import { PASSWORD_VECTORS } from './passwordVectors'

describe('Argon2 password protocol', () => {
  it('preserves UTF-8 bytes including supplementary and malformed characters', () => {
    for (const value of [
      'ascii',
      'é',
      '漢字',
      '😀',
      '\ud800',
      '\udfff',
      'a\ud800z'
    ])
      expect(bytesHex(passwordBytes(value))).equals(
        Buffer.from(value).toString('hex')
      )
    expect(hexBytes('')).length(0)
    expect(bytesHex(hexBytes('00aaff'))).equals('00aaff')
  })
  it('validates complete bounded parameters before allocating work', () => {
    expect(
      clientParameters(testPasswordParameters.salt, testPasswordCosts)
    ).deep.equals(testPasswordParameters)
    expect(clientParameters(testPasswordParameters.salt).memoryKiB).equals(
      32768
    )
    for (const patch of [
      { algorithm: 'argon2i' },
      { version: 16 },
      { hashLength: 64 },
      { memoryKiB: 19455 },
      { memoryKiB: 65537 },
      { memoryKiB: 19457 },
      { memoryKiB: Infinity },
      { parallelism: 0 },
      { parallelism: 5 },
      { parallelism: 1.1 },
      { iterations: 1 },
      { iterations: 1025 },
      { iterations: 2.1 },
      { salt: '00' },
      { salt: 'AB'.repeat(16) }
    ])
      expect(() =>
        asArgonParameters({ ...testPasswordParameters, ...patch })
      ).throws()
    for (const value of [undefined, null, 1, 'text'])
      expect(() => asArgonParameters(value)).throws()
    expect(
      asArgonParameters({ ...testPasswordParameters, iterations: 4096 }, true)
        .iterations
    ).equals(4096)
    expect(() =>
      asArgonParameters({ ...testPasswordParameters, iterations: 4097 }, true)
    ).throws()
    expect(() => asClientHash('x'.repeat(64))).throws()
    expect(asClientHash('ab'.repeat(32))).length(64)
  })
  it('enforces the new-write floor while preserving readable old credentials', () => {
    const old = {
      ...testPasswordParameters,
      memoryKiB: 65536,
      iterations: 16,
      parallelism: 1
    }
    expect(asArgonParameters(old)).deep.equals(old)
    expect(() => asNewPasswordParameters(old)).throws()
    for (const patch of [
      { memoryKiB: 19456 },
      { iterations: 5 },
      { parallelism: 2 }
    ])
      expect(() =>
        asNewPasswordParameters({ ...testPasswordParameters, ...patch })
      ).throws()
    expect(asNewPasswordParameters(testPasswordParameters)).deep.equals(
      testPasswordParameters
    )
  })
  it('requires eight Unicode characters and composition unless length exceeds sixteen', () => {
    for (const password of [
      'Abcdef1',
      'abcdefgh',
      'ABCDEFG1',
      'abcdefg1',
      'Abcdefgh',
      'a'.repeat(16),
      '😀'.repeat(7)
    ])
      expect(newPasswordRequirements(password).valid, password).equals(false)
    for (const password of [
      'Abcdefg1',
      'a'.repeat(17),
      'a'.repeat(1024),
      'Éé١abcde',
      '😀'.repeat(17)
    ]) {
      expect(newPasswordRequirements(password).valid, password).equals(true)
      expect(() => {
        checkNewPassword(password)
      }).not.throws()
    }
    expect(newPasswordRequirements('😀'.repeat(8)).length).equals(true)
    expect(newPasswordRequirements('😀'.repeat(8)).long).equals(false)
    expect(newPasswordRequirements('Éé١abcde')).includes({
      uppercase: true,
      lowercase: true,
      number: true
    })
    // A password is its NFC form, however it was typed: an accent typed as
    // two code points counts once.
    const composed = 'cafeteriamenupl\u00e9'
    const decomposed = 'cafeteriamenuple\u0301'
    expect(newPasswordRequirements(composed).long).equals(false)
    expect(newPasswordRequirements(decomposed).long).equals(false)
    expect(newPasswordRequirements(decomposed).valid).equals(
      newPasswordRequirements(composed).valid
    )
    expect(newPasswordRequirements('é'.repeat(512)).valid).equals(true)
    expect(newPasswordRequirements('é'.repeat(513)).tooLong).equals(true)
    expect(newPasswordRequirements('a'.repeat(1025)).valid).equals(false)
  })
  it('rejects raw password wire fields and enforces local password policy', () => {
    for (const raw of [{ password: 'raw' }, { currentPassword: 'raw' }])
      expect(() =>
        asPasswordUpdate({
          ...raw,
          clientHash: 'ab'.repeat(32),
          clientParameters: testPasswordParameters
        })
      ).throws()
    for (const raw of [null, undefined, 'string', {}])
      expect(() => {
        rejectRawPassword(raw)
      }).not.throws()
    expect(
      asPasswordUpdate({
        clientHash: 'ab'.repeat(32),
        clientParameters: testPasswordParameters,
        reset: { requestId: 'id', code: 'code' }
      }).reset?.requestId
    ).equals('id')
    for (const password of ['short', 'a'.repeat(1025), '😀'.repeat(257)])
      expect(() => {
        checkNewPassword(password)
      }).throws()
    expect(() => {
      checkNewPassword('é'.repeat(100))
    }).not.throws()
  })

  it("encodes each fixed password vector to its canonical and legacy bytes without the engine's normalize", async () => {
    await withoutEngineNormalize(() => {
      for (const { id, password, ...vector } of PASSWORD_VECTORS) {
        for (const [asGiven, bytes] of [
          [false, vector.canonicalBytes],
          [true, vector.legacyBytes]
        ] as const)
          expect(bytesHex(hashedPasswordBytes(password, asGiven)), id).equals(
            bytes
          )
        expect(bytesHex(passwordBytes(password)), id).equals(
          vector.canonicalBytes
        )
        expect(bytesHex(legacyPasswordBytes(password)), id).equals(
          vector.legacyBytes
        )
        // Every form of it is the same password, with the same rules.
        for (const form of legacyPasswordForms(password)) {
          expect(samePassword(form, password), id).equals(true)
          expect(newPasswordRequirements(form), id).deep.equals(
            newPasswordRequirements(password)
          )
        }
        expect(samePassword(`${password}x`, password), id).equals(false)
      }
    })
  })

  it('refuses over 1024 bytes in the form it hashes', () => {
    // U+0958 is 3 bytes as given and 6 in NFC.
    const grows = '\u0958'.repeat(171)
    expect(hashedPasswordBytes(grows, true)).length(513)
    expect(() => hashedPasswordBytes(grows, false)).throws(
      'Password is too long'
    )
    expect(hashedPasswordBytes('a'.repeat(1024), false)).length(1024)
    for (const asGiven of [false, true])
      expect(() => hashedPasswordBytes('a'.repeat(1025), asGiven)).throws(
        'Password is too long'
      )
  })

  it('counts a titlecase Greek capital as uppercase, typed as U+1FBC or as U+0391 U+0345', () => {
    for (const capital of ['\u1fbc', '\u0391\u0345']) {
      const requirements = newPasswordRequirements(`${capital}bcdefg1`)
      expect(requirements.uppercase).equals(true)
      expect(requirements.valid).equals(true)
    }
  })

  it('lists the forms other than NFC a legacy record can hold', () => {
    expect(legacyPasswordForms('abcdefghijklmnopq')).deep.equals([])
    expect(legacyPasswordForms('Emoji 9 \u{1F600}')).deep.equals([])
    expect(legacyPasswordForms('Accent 9 \u00e9')).deep.equals([
      'Accent 9 e\u0301'
    ])
    expect(legacyPasswordForms('Accent 9 e\u0301')).deep.equals([
      'Accent 9 e\u0301'
    ])
    // Neither NFC nor NFD: an é of each kind.
    expect(legacyPasswordForms('e\u0301 \u00e9')).deep.equals([
      'e\u0301 e\u0301',
      'e\u0301 \u00e9'
    ])
  })

  it('derives a legacy client hash per form, from its code points as given', async () => {
    const calls: Array<[string, boolean]> = []
    const hashes = await legacyClientHashesOf(
      async (password, _parameters, options) => {
        calls.push([password, options?.asGiven === true])
        return String(calls.length).repeat(64)
      },
      'e\u0301 \u00e9',
      testPasswordParameters
    )
    expect(calls).deep.equals([
      ['e\u0301 e\u0301', true],
      ['e\u0301 \u00e9', true]
    ])
    expect(hashes).deep.equals(['1'.repeat(64), '2'.repeat(64)])
    expect(
      await legacyClientHashesOf(
        async () => {
          throw new Error('an ASCII password has no legacy form')
        },
        'abcdefghijklmnopq',
        testPasswordParameters
      )
    ).deep.equals([])
  })

  it('skips a legacy form over the byte limit, throws any other failure, and derives none for a marked record', async () => {
    // Only a form over the byte limit is left out: any other failure (a
    // worker that died, memory) is the caller's to see, not a wrong password.
    let failed = false
    await legacyClientHashesOf(
      async () => {
        throw new Error('Password hashing failed')
      },
      'e\u0301 \u00e9',
      testPasswordParameters
    ).catch((error: unknown) => {
      failed = String(error).includes('hashing failed')
    })
    expect(failed).equals(true)
    const long = '\u00e9'.repeat(400) + 'e\u0301'
    const seen: string[] = []
    expect(
      await legacyClientHashesOf(
        async password => {
          seen.push(password)
          return '5'.repeat(64)
        },
        long,
        testPasswordParameters
      )
    ).deep.equals(['5'.repeat(64)])
    // As typed it is 803 bytes; its decomposed form, 1203, is never derived.
    expect(seen).deep.equals([long])
    let derived = 0
    expect(
      await legacyClientHashesOf(
        async () => {
          derived++
          return '4'.repeat(64)
        },
        'e\u0301 \u00e9',
        { ...testPasswordParameters, normalized: true }
      )
    ).deep.equals([])
    expect(derived).equals(0)
  })

  it('signs in with the forms that fit when only the NFC form is over the byte limit', async () => {
    // U+0958 is a composition exclusion: 3 bytes as typed, 6 in NFC.
    const typed = '\u0958'.repeat(200)
    const calls: Array<[string, boolean]> = []
    const derive: PasswordKdf = async (password, _parameters, options) => {
      calls.push([password, options?.asGiven === true])
      return '6'.repeat(64)
    }
    expect(
      await clientHashesOf(derive, typed, testPasswordParameters)
    ).deep.equals({
      clientHash: '6'.repeat(64),
      legacyClientHashes: [],
      // Not the NFC form's hash: the record stays as it is.
      normalized: false
    })
    expect(calls).deep.equals([[typed, true]])
    // A record marked canonical holds an NFC hash this password cannot have.
    let refused = ''
    await clientHashesOf(derive, typed, {
      ...testPasswordParameters,
      normalized: true
    }).catch((error: unknown) => {
      refused = String(error)
    })
    expect(refused).includes('too long')
    // An ordinary password says it hashed the NFC form.
    expect(
      (await clientHashesOf(derive, 'abcdefgh', testPasswordParameters))
        .normalized
    ).equals(true)
  })

  it('accepts at most two distinct legacy client hashes', () => {
    const a = 'a'.repeat(64)
    const b = 'b'.repeat(64)
    expect(asLegacyClientHashes([])).deep.equals([])
    expect(asLegacyClientHashes([a, b])).deep.equals([a, b])
    expect(() => asLegacyClientHashes([a, b, 'c'.repeat(64)])).throws(
      'At most 2'
    )
    // Too many is said first, before any hash is read.
    const four = [a, b, 'c'.repeat(64), 'zz']
    expect(() => asLegacyClientHashes(four)).throws('At most 2')
    expect(() =>
      asAccountPasswordBody({
        clientHash: a,
        clientParameters: testPasswordParameters,
        currentClientHash: b,
        currentLegacyClientHashes: four
      })
    ).throws('At most 2')
    expect(() => asLegacyClientHashes([a, a])).throws('distinct')
    expect(() => asLegacyClientHashes(a)).throws('list')
    expect(() => asLegacyClientHashes(['zz'])).throws('hex')
    // The element at fault is named.
    expect(() => asLegacyClientHashes([a, 'zz'])).throws('[1]')
  })

  it('keeps a canonical mark on parameters and drops anything else there', () => {
    expect(
      asArgonParameters({ ...testPasswordParameters, normalized: true })
    ).deep.equals({ ...testPasswordParameters, normalized: true })
    for (const normalized of [false, 'yes', 1, null])
      expect(
        asArgonParameters({ ...testPasswordParameters, normalized })
      ).deep.equals(testPasswordParameters)
  })
})
