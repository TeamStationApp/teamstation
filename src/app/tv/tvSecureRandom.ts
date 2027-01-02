import { NativeModules } from 'react-native'

import { secureRandomFrom } from '../../common/secureRandomSource'

/**
 * Secure random ids on the Apple TV, which has neither Web Crypto nor the
 * phones' chat module: `TVSession` hands over the system's own bytes, as a
 * list of numbers, or nothing when the system refuses.
 */
const source = secureRandomFrom(length => {
  const module = NativeModules.TVSession as
    { secureRandomBytes?: (length: number) => number[] | null } | undefined
  const given = module?.secureRandomBytes?.(length)
  return given == null ? undefined : Uint8Array.from(given)
})
export const tvUuid = source.secureUuid
