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
  },
  {
    id: 'tibetan',
    password: 'Tibetan parity 9 \u0f40\u0f73\u0f72',
    device: true,
    note: 'A vowel sign that is itself decomposed, then never composed again.',
    legacyBytes: '5469626574616e20706172697479203920e0bd80e0bdb3e0bdb2',
    canonicalBytes:
      '5469626574616e20706172697479203920e0bd80e0bdb1e0bdb2e0bdb2',
    legacyHash:
      '9e23ec92539a345ca01d0773fbfda455c8d858bc66933f44f61188f9e7d4e24f',
    canonicalHash:
      'f097745b49f5d800b40f458ec515301bf4db5e6428222af56d9de65256928657'
  },
  {
    id: 'astral-mark',
    password: 'Astral parity 9 \u{11099}\u{110ba}',
    device: true,
    note: 'A Kaithi letter and its mark, both above U+FFFF, which compose.',
    legacyBytes: '41737472616c20706172697479203920f0918299f09182ba',
    canonicalBytes: '41737472616c20706172697479203920f091829a',
    legacyHash:
      'd5e15c0bdebcdfe2225abc88a7a8a285ba5762d9204206e2342a0561b3afd038',
    canonicalHash:
      'e1046da38b959053b431c6e343eb7f1044c5dffa63820665813f286cd778f55e'
  },
  {
    id: 'unicode16-pair',
    password: 'Tulu parity 9 \u{11382}\u{113c9}',
    device: true,
    note: 'A Tulu-Tigalari pair new in Unicode 16.0, which older tables do not compose.',
    legacyBytes: '54756c7520706172697479203920f0918e82f0918f89',
    canonicalBytes: '54756c7520706172697479203920f0918e83',
    legacyHash:
      'c3d39634bc730e5e5ed03d24a539fb7bb276a79999e24f28303cadb1adb7a88c',
    canonicalHash:
      '532fa7ac3736cfa6456cb923ee00d60e29e82afa0193b9cdf2e577e7077b3a9d'
  },
  {
    id: 'unicode18-mark',
    password: 'Newest parity 9 a\u1ade\u0323',
    device: true,
    note: 'A mark new in Unicode 18.0: older tables give it no class, so the dot below neither moves before it nor composes.',
    legacyBytes: '4e65776573742070617269747920392061e1ab9ecca3',
    canonicalBytes: '4e657765737420706172697479203920e1baa1e1ab9e',
    legacyHash:
      'b3e9fc4e7318858f2da4eb73cce06739de0c1c1753a89ad10918e9439b058186',
    canonicalHash:
      'bced925f791333b608baf019b8f2c8e82e62e0fd70df3f4d06534c1252cf3718'
  },
  {
    id: 'mark-order',
    password: 'Order parity 9 a\u0301\u0323',
    device: true,
    note: 'Two marks out of order: the dot below comes first, and composes.',
    legacyBytes: '4f726465722070617269747920392061cc81cca3',
    canonicalBytes: '4f7264657220706172697479203920e1baa1cc81',
    legacyHash:
      'd91fc1a6e7e5c155ed7eb663df5e0e2e4a69d44eea87d209be5252f80ed879b7',
    canonicalHash:
      '8bd91a6f35443e12345a307b02a154f31f539aed087231a958ef05b9d30087f1'
  },
  {
    id: 'excluded',
    password: 'Excluded parity 9 \u0958',
    device: true,
    note: 'A composition exclusion: its NFC form is two characters.',
    legacyBytes: '4578636c7564656420706172697479203920e0a598',
    canonicalBytes: '4578636c7564656420706172697479203920e0a495e0a4bc',
    legacyHash:
      '71117584ba687621c93dc489143e6df97c08d54dcae1592c6f646114bce196de',
    canonicalHash:
      'bb1dfe9bcbd32eb2a42fad59d6fe8b5a4f92529361255ebf7a8945d61b2b7fba'
  },
  {
    id: 'hangul',
    password: 'Hangul parity 9 \u1112\u1161\u11ab',
    device: true,
    note: 'Three Hangul jamo, which compose to one syllable by arithmetic.',
    legacyBytes: '48616e67756c20706172697479203920e18492e185a1e186ab',
    canonicalBytes: '48616e67756c20706172697479203920ed959c',
    legacyHash:
      '770fb16a067a20b0a08b12ce4239d3261328fcc8ad54c8fc1c6200f88799ba4b',
    canonicalHash:
      'a8f8a8c934f9cf1c847d4e84cb228f2e71a8d04a3dbfb833c0ecba7cfaac625f'
  }
]
