// TeamStation's app links (appLinks.json beside this file), as the app-links block a
// pool stack's serverConfig.json gets: the servers it knows and the apps it signs in.
import { readFileSync } from 'node:fs'

export const DATA_FILE = new URL('./appLinks.json', import.meta.url)

export function loadAppLinks(file = DATA_FILE) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

/**
 * A SHA-256 certificate fingerprint as Digital Asset Links write it: 32
 * uppercase hex pairs joined by `:`. Takes that form, or Mason's 64 hex
 * characters in either case.
 */
export function toFingerprint(value) {
  const hex = String(value).replace(/:/g, '').toUpperCase()
  if (!/^[0-9A-F]{64}$/.test(hex))
    throw new Error('A fingerprint is 32 bytes of hex')
  return hex.match(/../g).join(':')
}

/** `https://host` exactly, or `http://` for a loopback or LAN address. */
export function asOrigin(value) {
  const url = new URL(value)
  if (url.origin !== value) throw new Error(`${value} is not an origin`)
  return value
}

/** App registrations are also credential destinations: development hosts belong only to development issuers. */
export function appLinksBlock(data, issuer = data.productionOrigin) {
  asOrigin(issuer)
  const development = data.seatOrigins.includes(issuer)
  return {
    knownServers: [data.productionOrigin, ...data.seatOrigins].map(asOrigin),
    apps: data.apps
      .filter(
        app =>
          app.origin != null &&
          (development || !data.seatOrigins.includes(app.origin))
      )
      .map(app => {
        const out = { origin: asOrigin(app.origin) }
        if (app.tvLogin === true) out.tvLogin = true
        if (app.apple != null)
          out.apple = {
            appIds: app.apple.bundleIds.map(id => `${data.appleTeamId}.${id}`)
          }
        if (app.android != null) {
          out.android = {
            packageName: app.android.packageName,
            sha256CertFingerprints:
              app.android.sha256CertFingerprints.map(toFingerprint)
          }
        }
        return out
      })
  }
}
