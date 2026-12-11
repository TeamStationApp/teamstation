import type { PasswordKdf } from '../../src/common/passwordProtocol'

/**
 * The client hash a Node-side test or script sends, as the app derives it:
 * the NFC form's bytes, or, with `asGiven`, the password's bytes as given
 * (the legacy forms a sign-in also offers). Loaded lazily, as the rigs load
 * the server's Argon2.
 */
export const nodePasswordKdf: PasswordKdf = async (
  password,
  parameters,
  options
) => {
  const { legacyPasswordBytes, passwordBytes } =
    await import('../../src/common/passwordProtocol')
  const { nativeArgon } = await import('../../src/server/auth/passwords')
  return await nativeArgon(
    options?.asGiven === true
      ? legacyPasswordBytes(password)
      : passwordBytes(password),
    parameters
  )
}
