import { asArray, asObject, asOptional, asString } from 'cleaners'

import { nfc, nfd } from './unicode/normalize'

export interface ArgonParameters {
  algorithm: 'argon2id'
  version: 19
  memoryKiB: number
  iterations: number
  parallelism: number
  hashLength: 32
  salt: string
  /**
   * The client hash was derived from the password's NFC form (`passwordBytes`),
   * as an updated client declares when it sets a password. A record without it
   * may hold a legacy hash, so a sign-in offers legacy hashes only then.
   */
  normalized?: true
}
export type ClientPasswordCosts = Pick<
  ArgonParameters,
  'memoryKiB' | 'iterations' | 'parallelism'
>
/**
 * Derives a client hash. It hashes `passwordBytes(password)`, the canonical
 * bytes; `asGiven` hashes `legacyPasswordBytes(password)` instead, for the
 * legacy forms a sign-in also offers.
 */
export type PasswordKdf = (
  password: string,
  parameters: ArgonParameters,
  options?: { asGiven?: boolean }
) => Promise<string>

/** Client policy is adjustable; saved account parameters always take precedence at login. */
export const DEFAULT_PASSWORD_COSTS: ClientPasswordCosts = {
  memoryKiB: 32768,
  iterations: 6,
  parallelism: 4
}

export const MAX_CLIENT_PASSWORD_ITERATIONS = 1024
/** The most UTF-8 bytes of a password any client hashes. */
export const MAX_PASSWORD_BYTES = 1024

export function asHex(raw: unknown, bytes: number): string {
  if (
    typeof raw !== 'string' ||
    !new RegExp(`^[0-9a-f]{${bytes * 2}}$`).test(raw)
  )
    throw new TypeError(`Expected ${bytes} bytes encoded as lowercase hex`)
  return raw
}
export const asClientHash = (raw: unknown): string => asHex(raw, 32)
const asClientHashList = asArray(asClientHash)

/** A request's legacy client hashes: at most MAX_LEGACY_CLIENT_HASHES, all distinct. */
export function asLegacyClientHashes(raw: unknown): string[] {
  if (!Array.isArray(raw))
    throw new TypeError('Expected a list of client hashes')
  // Before any element is read, so a long list costs nothing.
  if (raw.length > MAX_LEGACY_CLIENT_HASHES)
    throw new TypeError(
      `At most ${MAX_LEGACY_CLIENT_HASHES} legacy client hashes are accepted`
    )
  const hashes = asClientHashList(raw)
  if (new Set(hashes).size !== hashes.length)
    throw new TypeError('Legacy client hashes must be distinct')
  return hashes
}
export function hexBytes(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g) ?? [], value => parseInt(value, 16))
}
export function bytesHex(bytes: Uint8Array): string {
  return Array.from(bytes, value => value.toString(16).padStart(2, '0')).join(
    ''
  )
}

export function asArgonParameters(
  raw: unknown,
  server = false
): ArgonParameters {
  if (raw == null || typeof raw !== 'object')
    throw new TypeError('Missing password parameters')
  const p = raw as ArgonParameters
  if (p.algorithm !== 'argon2id' || p.version !== 19 || p.hashLength !== 32)
    throw new TypeError('Unsupported password algorithm')
  if (
    !Number.isInteger(p.parallelism) ||
    p.parallelism < 1 ||
    p.parallelism > 4 ||
    !Number.isInteger(p.memoryKiB) ||
    p.memoryKiB < 19456 ||
    p.memoryKiB > 65536 ||
    p.memoryKiB % (4 * p.parallelism) !== 0 ||
    !Number.isInteger(p.iterations) ||
    p.iterations < 2 ||
    p.iterations >
      (server
        ? MAX_CLIENT_PASSWORD_ITERATIONS * 4
        : MAX_CLIENT_PASSWORD_ITERATIONS)
  )
    throw new TypeError('Password parameters are outside the supported limits')
  return {
    algorithm: 'argon2id',
    version: 19,
    memoryKiB: p.memoryKiB,
    iterations: p.iterations,
    parallelism: p.parallelism,
    hashLength: 32,
    salt: asHex(p.salt, 16),
    ...(p.normalized === true ? { normalized: true } : {})
  }
}
/** The same parameters marked as hashing the password's NFC form. */
export function normalizedParameters(p: ArgonParameters): ArgonParameters {
  return { ...p, normalized: true }
}
/** Stronger policy for new writes; saved credentials retain their original costs. */
export function asNewPasswordParameters(raw: unknown): ArgonParameters {
  const p = asArgonParameters(raw)
  if (
    p.memoryKiB < DEFAULT_PASSWORD_COSTS.memoryKiB ||
    p.iterations < DEFAULT_PASSWORD_COSTS.iterations ||
    p.parallelism < DEFAULT_PASSWORD_COSTS.parallelism
  )
    throw new TypeError(
      'New passwords require at least 32 MiB, 6 iterations and 4 lanes'
    )
  return p
}
export function clientParameters(
  salt: string,
  costs = DEFAULT_PASSWORD_COSTS
): ArgonParameters {
  return asArgonParameters({
    ...costs,
    algorithm: 'argon2id',
    version: 19,
    hashLength: 32,
    salt
  })
}

/**
 * The bytes every client hashes for a password: the UTF-8 of its NFC form, so
 * an é typed composed on one device and decomposed on another is the same
 * password. The form comes from this repository's own tables (`nfc`), never
 * the engine's `normalize`, so it is the same on every phone and browser.
 */
export function passwordBytes(password: string): Uint8Array {
  return legacyPasswordBytes(nfc(password))
}

/** Whether two entries are one password: the same NFC form (`passwordBytes`). */
export function samePassword(a: string, b: string): boolean {
  return nfc(a) === nfc(b)
}

/** Most legacy hashes a sign-in carries: the NFD form, and the form as entered. */
export const MAX_LEGACY_CLIENT_HASHES = 2

/**
 * The forms of a password, other than its NFC form, that a record saved
 * before passwords were normalized can hold: its NFD form when that differs,
 * and the password as entered when it is neither. Empty for a password that
 * has one form (any ASCII password).
 */
export function legacyPasswordForms(password: string): string[] {
  const canonical = nfc(password)
  const forms = [nfd(password), password]
  return forms.filter(
    (form, i) => form !== canonical && forms.indexOf(form) === i
  )
}

/**
 * The client hashes of a password's legacy forms (`legacyPasswordForms`), each
 * derived from its code points as given, for a sign-in or a change of password
 * to offer beside the canonical one. None for a record marked canonical
 * (`normalized`), which holds the canonical hash. A form over
 * MAX_PASSWORD_BYTES was never hashed, so no record holds it, and it is left
 * out; any other failure is thrown. `beforeEach` runs before each derivation
 * (a caller's cancellation check).
 */
export async function legacyClientHashesOf(
  derive: PasswordKdf,
  password: string,
  parameters: ArgonParameters,
  beforeEach: () => void = () => {}
): Promise<string[]> {
  if (parameters.normalized === true) return []
  const hashes: string[] = []
  for (const form of legacyPasswordForms(password)) {
    if (legacyPasswordBytes(form).length > MAX_PASSWORD_BYTES) continue
    beforeEach()
    hashes.push(asClientHash(await derive(form, parameters, { asGiven: true })))
  }
  return hashes
}

/**
 * What a sign-in or a change of password sends for a password: its canonical
 * client hash and its legacy ones (`legacyClientHashesOf`), and whether the
 * canonical one is of the NFC form (`normalized`). When only the NFC form is
 * over MAX_PASSWORD_BYTES (NFC expands a few characters), no client could
 * have stored its hash: the forms that fit are sent as they were typed,
 * without the claim, so a record holding one matches and stays as it is.
 */
export async function clientHashesOf(
  derive: PasswordKdf,
  password: string,
  parameters: ArgonParameters,
  beforeEach: () => void = () => {}
): Promise<{
  clientHash: string
  legacyClientHashes: string[]
  normalized: boolean
}> {
  if (passwordBytes(password).length > MAX_PASSWORD_BYTES) {
    const [clientHash, ...legacyClientHashes] = await legacyClientHashesOf(
      derive,
      password,
      parameters,
      beforeEach
    )
    if (clientHash == null) throw new Error('Password is too long')
    return { clientHash, legacyClientHashes, normalized: false }
  }
  beforeEach()
  const clientHash = asClientHash(await derive(password, parameters))
  return {
    clientHash,
    legacyClientHashes: await legacyClientHashesOf(
      derive,
      password,
      parameters,
      beforeEach
    ),
    normalized: true
  }
}

/**
 * The UTF-8 of a password's code points as given, which every client hashed
 * before passwords were normalized; lone surrogates become U+FFFD.
 */
export function legacyPasswordBytes(password: string): Uint8Array {
  const bytes: number[] = []
  for (const character of password) {
    let c = character.codePointAt(0)!
    if (c >= 0xd800 && c <= 0xdfff) c = 0xfffd
    if (c < 0x80) bytes.push(c)
    else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63))
    else if (c < 0x10000)
      bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
    else
      bytes.push(
        0xf0 | (c >> 18),
        0x80 | ((c >> 12) & 63),
        0x80 | ((c >> 6) & 63),
        0x80 | (c & 63)
      )
  }
  return Uint8Array.from(bytes)
}

/**
 * The bytes a client hashes: the canonical ones (`passwordBytes`), or with
 * `asGiven` the password's code points as given (`legacyPasswordBytes`). Over
 * MAX_PASSWORD_BYTES they are cleared and "Password is too long" is thrown.
 */
export function hashedPasswordBytes(
  password: string,
  asGiven: boolean
): Uint8Array {
  const bytes = asGiven
    ? legacyPasswordBytes(password)
    : passwordBytes(password)
  if (bytes.length > MAX_PASSWORD_BYTES) {
    bytes.fill(0)
    throw new Error('Password is too long')
  }
  return bytes
}
export function newPasswordRequirements(password: string): {
  length: boolean
  uppercase: boolean
  lowercase: boolean
  number: boolean
  long: boolean
  tooLong: boolean
  valid: boolean
} {
  // Read as it is hashed, in its NFC form, however it was typed.
  const canonical = nfc(password)
  const count = Array.from(canonical).length
  const long = count > 16
  const length = count >= 8
  // A titlecase letter counts: a Greek capital with a small iota is one
  // character in NFC, and typed as two its first is uppercase.
  const uppercase = /[\p{Lu}\p{Lt}]/u.test(canonical)
  const lowercase = /\p{Ll}/u.test(canonical)
  const number = /\p{Nd}/u.test(canonical)
  const tooLong = legacyPasswordBytes(canonical).length > MAX_PASSWORD_BYTES
  return {
    length,
    uppercase,
    lowercase,
    number,
    long,
    tooLong,
    valid: length && !tooLong && (long || (uppercase && lowercase && number))
  }
}
export function checkNewPassword(password: string): void {
  const requirements = newPasswordRequirements(password)
  if (requirements.tooLong)
    throw new Error('Use at most 1024 UTF-8 bytes for your password')
  if (!requirements.valid)
    throw new Error(
      'Use at least 8 characters with uppercase, lowercase and a number, or use 17 or more characters'
    )
}
export function rejectRawPassword(raw: unknown): void {
  if (
    raw != null &&
    typeof raw === 'object' &&
    ('password' in raw || 'currentPassword' in raw)
  )
    throw new TypeError(
      'This API requires a client password hash. Update the app or use an email code'
    )
}
export const asResetAuthorization = asObject({
  requestId: asString,
  code: asString
})
export type ResetAuthorization = ReturnType<typeof asResetAuthorization>
const cleanUpdate = asObject({
  clientHash: asClientHash,
  clientParameters: asNewPasswordParameters,
  currentClientHash: asOptional(asClientHash),
  /** The hashes of the current password's other forms (`legacyPasswordForms`). */
  currentLegacyClientHashes: asOptional(asLegacyClientHashes, []),
  reset: asOptional(asResetAuthorization)
})
export function asPasswordUpdate(raw: unknown): ReturnType<typeof cleanUpdate> {
  rejectRawPassword(raw)
  return cleanUpdate(raw)
}
