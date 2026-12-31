import { randomBytes } from './chatCrypto/random'
import { secureRandomFrom } from './secureRandomSource'

export { SecureRandomUnavailable } from './secureRandomSource'

/**
 * Secure random bytes and ids on iOS and Android, where Hermes has no Web
 * Crypto: the operating system's generator, through the chat crypto core the
 * app ships. The twin of `secureRandom.ts`.
 */
const source = secureRandomFrom(randomBytes)
export const secureRandomBytes = source.secureRandomBytes
export const secureUuid = source.secureUuid
