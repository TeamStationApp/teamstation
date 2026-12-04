import type { ArgonParameters } from './passwordProtocol'

/**
 * Fixed passwords every client and the server check their password bytes and
 * client hashes against, so a path that hashes other bytes for the same
 * password fails a test instead of an account. `legacyBytes` is the UTF-8 of
 * the code points as given; `canonicalBytes` is the UTF-8 of their NFC form.
 * The hashes are Argon2id client hashes for VECTOR_PARAMETERS (a fixed test
 * salt), computed once with Node's argon2 and kept as literals.
 */
export interface PasswordVector {
  id: string
  password: string
  /** Whether a device scenario can enter it (pasted or typed). */
  device: boolean
  note: string
  legacyBytes: string
  canonicalBytes: string
  legacyHash: string
  canonicalHash: string
}

/** The minimum new-password costs, with a fixed salt that is only ever a test's. */
export const VECTOR_PARAMETERS: ArgonParameters = {
  algorithm: 'argon2id',
  version: 19,
  memoryKiB: 32768,
  iterations: 6,
  parallelism: 4,
  hashLength: 32,
  salt: '7061737377766563746f727373616c74'
}

export const PASSWORD_VECTORS: readonly PasswordVector[] = [
  {
    id: 'ascii',
    password: 'abcdefghijklmnopq',
    device: true,
    note: 'ASCII only: every encoding agrees.',
    legacyBytes: '6162636465666768696a6b6c6d6e6f7071',
    canonicalBytes: '6162636465666768696a6b6c6d6e6f7071',
    legacyHash:
      'c0636f2d686ac245a98525461f879878e66e45ecea4edb051cd4ac2f6902fc94',
    canonicalHash:
      'c0636f2d686ac245a98525461f879878e66e45ecea4edb051cd4ac2f6902fc94'
  },
  {
    id: 'parity-nfc',
    password: 'Argon2 parity: \u00e9\u{1F600}',
    device: true,
    note: "The native-form scenario's vector, composed: \u00e9 is U+00E9.",
    legacyBytes: '4172676f6e32207061726974793a20c3a9f09f9880',
    canonicalBytes: '4172676f6e32207061726974793a20c3a9f09f9880',
    legacyHash:
      'bd1fd2f0bceeaf66a003790388ce1a1b4232732e1b61f8826213b8bcadfa2732',
    canonicalHash:
      'bd1fd2f0bceeaf66a003790388ce1a1b4232732e1b61f8826213b8bcadfa2732'
  },
  {
    id: 'parity-nfd',
    password: 'Argon2 parity: e\u0301\u{1F600}',
    device: true,
    note: 'The same password decomposed: \u00e9 is U+0065 U+0301.',
    legacyBytes: '4172676f6e32207061726974793a2065cc81f09f9880',
    canonicalBytes: '4172676f6e32207061726974793a20c3a9f09f9880',
    legacyHash:
      'a18fd353612ede00a775d358eb475a08137d2af2d44f79f7618b551d8ac853b1',
    canonicalHash:
      'bd1fd2f0bceeaf66a003790388ce1a1b4232732e1b61f8826213b8bcadfa2732'
  },
  {
    id: 'accent-nfc',
    password: 'Accent parity 9 \u00e9',
    device: true,
    note: 'An accent alone, composed.',
    legacyBytes: '416363656e7420706172697479203920c3a9',
    canonicalBytes: '416363656e7420706172697479203920c3a9',
    legacyHash:
      '5970b67d4f3c4d1a70c24442ab4af9ef3e5f9e99a3c81bbc967ca06a2cdc79b4',
    canonicalHash:
      '5970b67d4f3c4d1a70c24442ab4af9ef3e5f9e99a3c81bbc967ca06a2cdc79b4'
  },
  {
    id: 'accent-nfd',
    password: 'Accent parity 9 e\u0301',
    device: true,
    note: 'An accent alone, decomposed.',
    legacyBytes: '416363656e742070617269747920392065cc81',
    canonicalBytes: '416363656e7420706172697479203920c3a9',
    legacyHash:
      'f85a1012f38620281950f297bb8a2d38b8fe8c04ffbe3515d01284425087adf8',
    canonicalHash:
      '5970b67d4f3c4d1a70c24442ab4af9ef3e5f9e99a3c81bbc967ca06a2cdc79b4'
  },
  {
    id: 'emoji',
    password: 'Emoji parity 9 \u{1F600}',
    device: true,
    note: 'An emoji alone: one code point, four UTF-8 bytes.',
    legacyBytes: '456d6f6a6920706172697479203920f09f9880',
    canonicalBytes: '456d6f6a6920706172697479203920f09f9880',
    legacyHash:
      '5a4b785be1086042f1308ceb95a160806fdb2fb1042f34eb54366fd85cccbcff',
    canonicalHash:
      '5a4b785be1086042f1308ceb95a160806fdb2fb1042f34eb54366fd85cccbcff'
  },
  {
    id: 'lone-surrogate',
    password: 'Lone parity 9 \uD83D',
    device: false,
    note: 'A lone surrogate, which passwordBytes encodes as U+FFFD; no keyboard or clipboard can enter it.',
    legacyBytes: '4c6f6e6520706172697479203920efbfbd',
    canonicalBytes: '4c6f6e6520706172697479203920efbfbd',
    legacyHash:
      '847c4ccf904a5d6a762573c679af2d68d812dd1e995867720945e981482b543c',
    canonicalHash:
      '847c4ccf904a5d6a762573c679af2d68d812dd1e995867720945e981482b543c'
  }
]
