import type { GoogleSignInHealth } from '../../../common/api'
import type { ServerConfig } from '../../serverConfigSchema'

/** Google's own issuer. Any other is a stand-in's, for tests. */
export const GOOGLE_ISSUER = 'https://accounts.google.com'

/** What the server signs people in to Google with, and where it is offered. */
export type GoogleSignInSettings = NonNullable<ServerConfig['googleSignIn']>

/**
 * Whether an address of the issuer's may be called: `https:`, or `http:` to a
 * stand-in on this machine, so a credential never crosses a network in clear.
 */
export function isSafeIssuerAddress(address: string): boolean {
  if (!URL.canParse(address)) return false
  const url = new URL(address)
  if (url.username !== '' || url.password !== '') return false
  return (
    url.protocol === 'https:' ||
    (url.protocol === 'http:' && url.hostname === '127.0.0.1')
  )
}

/**
 * Google sign-in's settings, or undefined on a server without credentials,
 * which offers it nowhere. An issuer that is not safe to send them to is a
 * mistake in the configuration, and throws.
 */
export function googleSignInSettings(
  config: Pick<ServerConfig, 'googleSignIn'>
): GoogleSignInSettings | undefined {
  const settings = config.googleSignIn
  if (settings == null) return undefined
  if (settings.clientId.trim() === '' || settings.clientSecret.trim() === '')
    return undefined
  if (!isSafeIssuerAddress(settings.issuer))
    throw new Error(
      'googleSignIn.issuer must be an https address, or http on 127.0.0.1'
    )
  return settings
}

/**
 * What `/health` says of it. Android's own account picker needs the client's
 * id, and can ask nobody but Google: with a stand-in it is not given.
 */
export function googleSignInHealth(
  settings: GoogleSignInSettings | undefined
): GoogleSignInHealth {
  if (settings == null) return { web: false, ios: false, android: false }
  const { web, ios, android, clientId, issuer } = settings
  return {
    web,
    ios,
    android,
    ...(android && issuer === GOOGLE_ISSUER
      ? { androidClientId: clientId }
      : {})
  }
}
