import NativeChatCrypto from '../app/chat/NativeChatCrypto'
import { ChatCryptoUnavailable, makeCall, num } from './chatCrypto/coreCall'
import { secureRandomFrom } from './secureRandomSource'

export { SecureRandomUnavailable } from './secureRandomSource'

/**
 * Secure random bytes and ids on iOS and Android, where Hermes has no Web
 * Crypto: the operating system's generator, asked through the app's native
 * module. It does not wait on chat's self test (`core.native.ts`): a core
 * that seals other bytes than the frozen ones is no core for chat, but these
 * bytes are the system's own, and scoring needs them. Nothing else may be
 * called this way. The twin of `secureRandom.ts`.
 */
const source = secureRandomFrom(length => {
  const native = NativeChatCrypto
  if (native == null) throw new ChatCryptoUnavailable('noNativeModule')
  const call = makeCall(
    (op, input) => new Uint8Array(native.call(op, input.buffer) as ArrayBuffer)
  )
  return call('randomBytes', [num(length)])[0]
})
export const secureRandomBytes = source.secureRandomBytes
export const secureUuid = source.secureUuid
