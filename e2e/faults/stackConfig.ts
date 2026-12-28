import { createECDH } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'

import { asAuthority, httpOrigin } from '../../src/common/primaryUrl'
import type { LivePlacesFixture } from '../fixtures/livePlaces'
import { GOOGLE_ISSUER_PATH, type GoogleClient } from './googleStandIn'
import { MAIL_PORT } from './mailCapture'
import { selfSignedCert } from './selfSignedCert'
import { MODEL_PORT, SPEECH_PATH, SPEECH_PORT } from './standIns'

/**
 * Points a stack's server at the fault server's stand-ins, in its
 * `serverConfig.json`, before the server starts:
 *
 *   node -r sucrase/register e2e/faults/stackConfig.ts serverConfig.json \
 *     --places 127.0.0.1:9300
 *
 * The runner's stack (`e2e/runner/stacks/pool.mjs`) runs it when the ref
 * ships it. Places goes to the Places stand-in on the port the stack names, and
 * Google sign-in to the issuer on the same port (`googleStandIn.ts`); Tess's model and dictation's model and
 * recogniser go to the stand-ins on their own loopback ports. The keys are
 * placeholders the stand-ins never check. Mail goes to the fault server's
 * mail capture and pushes to its push capture (`rewriteConfigFile`). Every
 * other setting is left as it was written.
 *
 * Narration is off: no stand-in speaks, and `speechSettings` would otherwise
 * take dictation's placeholder key to xAI's real text to speech, which fails
 * while `/health` says narration is on. An empty `speech.apiKey` is set, not
 * left out, since only a missing one falls back to dictation's. So a stack
 * whose dictation is later put back on xAI (the runner's `real-dictation`) must
 * write `speech` with the real key too, or its narration stays off.
 *
 * With `capture`, the stack's mail and pushes go to the fault server's
 * captures, never on to anybody: `smtp` to the mail capture on the loopback
 * (`mailCapture.ts`), from `MAIL_FROM`, its certificate checked against
 * `capture.caFile`; and `push` through the log transport to
 * `capture.pushLog` (`pushCapture.ts`), with no APNs or FCM keys, and sent
 * no further (`logOnly`): a headless browser's real push service refuses a
 * stack's pushes as gone, which would drop its registration. Web Push needs
 * no provider's account, so a complete `webPush` section is kept; a
 * stack whose config has none gets a VAPID pair of its own (`makeVapid`),
 * made on the stack and never written anywhere else, since without one no
 * browser can subscribe.
 */
export function standInConfig(
  config: Record<string, unknown>,
  places: string,
  capture: { caFile?: string; pushLog?: string } = {},
  makeVapid: () => { publicKey: string; privateKey: string } = vapidPair
): Record<string, unknown> {
  const model = `http://127.0.0.1:${MODEL_PORT}/v1`
  const dictation = (config.dictation ?? {}) as Record<string, unknown>
  const speech = (config.speech ?? {}) as Record<string, unknown>
  return {
    ...config,
    googlePlaces: { apiKey: 'stub', baseUrl: `http://${places}` },
    eventGeocoderUrl: `http://${places}/photon/api`,
    googleSignIn: {
      clientId: GOOGLE_CLIENT_ID,
      clientSecret: 'stub',
      issuer: `http://${places}${GOOGLE_ISSUER_PATH}`,
      web: true,
      ios: true,
      android: true
    },
    tess: {
      ...((config.tess ?? {}) as Record<string, unknown>),
      apiKey: 'stub',
      baseUrl: model
    },
    dictation: {
      ...dictation,
      apiKey: 'stub',
      baseUrl: model,
      sttUrl: `ws://127.0.0.1:${SPEECH_PORT}${SPEECH_PATH}`,
      anthropic: { apiKey: 'stub', baseUrl: model }
    },
    speech: { ...speech, apiKey: '' },
    ...(capture.caFile == null
      ? {}
      : {
          smtp: {
            host: '127.0.0.1',
            port: MAIL_PORT,
            secure: false,
            user: '',
            password: '',
            fromAddress: MAIL_FROM,
            fromName: 'TeamStation',
            caFile: capture.caFile
          }
        }),
    ...(capture.pushLog == null
      ? {}
      : {
          push: {
            ...withoutProviders(config.push),
            webPush: stackWebPush(config.push, makeVapid),
            logFile: capture.pushLog,
            logOnly: true
          }
        })
  }
}

/** The client the stack's server is to the Google sign-in stand-in. */
export const GOOGLE_CLIENT_ID = 'web-client.example.test'

/**
 * The client a server config makes of the stack for the Google sign-in
 * stand-in, or none: a config with no Google sign-in, no address of its own, or
 * whose issuer is not the stand-in's own on the Places listener at `places`.
 */
export function googleClientOf(
  config: unknown,
  places: string
): GoogleClient | undefined {
  const { googleSignIn, primaryUrlOverride } = (config ?? {}) as {
    googleSignIn?: Record<string, unknown>
    primaryUrlOverride?: unknown
  }
  const { clientId, clientSecret, issuer } = googleSignIn ?? {}
  if (
    typeof clientId !== 'string' ||
    typeof clientSecret !== 'string' ||
    issuer !== `http://${places}${GOOGLE_ISSUER_PATH}` ||
    typeof primaryUrlOverride !== 'string' ||
    primaryUrlOverride === ''
  )
    return undefined
  return {
    clientId,
    clientSecret,
    issuer,
    publicUrl: httpOrigin(asAuthority(primaryUrlOverride))
  }
}

/** Only return the provider mode and the explicit test fixture, never credentials. */
export function readLivePlacesProfile(file: string): {
  live: boolean
  fixture: LivePlacesFixture | null
} {
  const config = JSON.parse(readFileSync(file, 'utf8'))
  const places = config.googlePlaces
  const live =
    typeof places?.apiKey === 'string' &&
    places.apiKey.trim() !== '' &&
    places.apiKey.trim() !== 'stub' &&
    (places.baseUrl === undefined ||
      places.baseUrl === 'https://places.googleapis.com')
  const fixtureFile = join(dirname(file), 'e2eLivePlaces.json')
  if (!live || !existsSync(fixtureFile)) return { live, fixture: null }
  const { address, query, bounds } =
    JSON.parse(readFileSync(fixtureFile, 'utf8')) ?? {}
  if (
    typeof address !== 'string' ||
    address.trim() === '' ||
    address.length > 500 ||
    typeof query !== 'string' ||
    query.trim().length < 2 ||
    query.length > 120 ||
    bounds == null
  )
    return { live, fixture: null }
  const { south, north, west, east } = bounds
  if (
    ![south, north, west, east].every(Number.isFinite) ||
    south < -90 ||
    north > 90 ||
    west < -180 ||
    east > 180 ||
    south >= north ||
    west >= east
  )
    return { live, fixture: null }
  return {
    live,
    fixture: { address, query, bounds: { south, north, west, east } }
  }
}

/** A loopback port nothing listens on, so every Google Places request is refused. */
export const GOOGLE_DOWN_URL = 'http://127.0.0.1:9'

export type MapProfile =
  'keyless' | 'unconfigured' | 'google-down' | 'no-google-sign-in' | 'restore'

/**
 * Temporarily changes the keys a map scenario exercises, preserving the
 * stack's original settings: `keyless` omits the Maps web key,
 * `unconfigured` both Google keys, `google-down` points Google Places at a
 * port that refuses it, as an outage would, and `no-google-sign-in` leaves
 * out the whole sign-in section, as a server with no Google registration has it.
 */
export function mapSettings(
  file: string,
  address: string
): (profile: MapProfile) => boolean {
  // Each key a profile changed: its original value, and what it left there
  // (undefined when it removed the key).
  let changed: Record<string, { original: unknown; applied: unknown }> = {}
  return profile => {
    const config = JSON.parse(readFileSync(file, 'utf8')) as Record<
      string,
      unknown
    >
    const next = { ...changed }
    if (profile === 'restore') {
      if (Object.keys(changed).length === 0) return false
      for (const [key, { original, applied }] of Object.entries(changed)) {
        if (JSON.stringify(config[key]) !== JSON.stringify(applied))
          throw new Error('The map settings changed during the scenario')
        config[key] = original
      }
    } else {
      type Places = { apiKey?: string; baseUrl?: string } | undefined
      const places = config.googlePlaces as Places
      // Checked as the stack had it, before an earlier profile took it down.
      const stood = (next.googlePlaces?.original as Places) ?? places
      if (
        profile !== 'keyless' &&
        profile !== 'no-google-sign-in' &&
        stood != null &&
        (stood.apiKey !== 'stub' || stood.baseUrl !== `http://${address}`)
      )
        throw new Error('Only the stack’s Places stand-in can be suspended')
      const values: Record<string, unknown> =
        profile === 'keyless'
          ? { googleMaps: undefined }
          : profile === 'unconfigured'
            ? { googleMaps: undefined, googlePlaces: undefined }
            : profile === 'no-google-sign-in'
              ? { googleSignIn: undefined }
              : { googlePlaces: { ...places, baseUrl: GOOGLE_DOWN_URL } }
      let any = false
      for (const [key, value] of Object.entries(values)) {
        if (
          config[key] == null ||
          JSON.stringify(config[key]) === JSON.stringify(value)
        )
          continue
        next[key] = {
          original: next[key]?.original ?? config[key],
          applied: value
        }
        // An undefined value leaves the key out of the file written.
        config[key] = value
        any = true
      }
      if (!any) return false
    }
    const written = file + '.places-' + process.pid
    try {
      writeFileSync(written, JSON.stringify(config, null, 2) + '\n', {
        flag: 'wx',
        mode: statSync(file).mode & 0o777
      })
      renameSync(written, file)
    } finally {
      rmSync(written, { force: true })
    }
    changed = profile === 'restore' ? {} : next
    return true
  }
}

/** A fresh VAPID pair on P-256, base64url, as the server's Web Push signs with. */
export function vapidPair(): { publicKey: string; privateKey: string } {
  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  return {
    publicKey: ecdh.getPublicKey('base64url'),
    privateKey: fixedLength(ecdh.getPrivateKey(), 32).toString('base64url')
  }
}

/**
 * `bytes` left-padded with zeros to `length`. `getPrivateKey` drops a P-256
 * key's leading zero bytes (about one key in 256 comes back 31 bytes long),
 * and Web Push refuses a private key that is not 32.
 */
export function fixedLength(bytes: Buffer, length: number): Buffer {
  return bytes.length >= length
    ? bytes
    : Buffer.concat([Buffer.alloc(length - bytes.length), bytes])
}

/** The config's `webPush` when complete, else a pair of the stack's own. */
function stackWebPush(
  push: unknown,
  makeVapid: () => { publicKey: string; privateKey: string }
): Record<string, unknown> {
  const given = ((push ?? {}) as Record<string, unknown>).webPush as
    Record<string, unknown> | undefined
  const whole = ['publicKey', 'privateKey', 'subject'].every(
    name => typeof given?.[name] === 'string' && given[name] !== ''
  )
  if (whole) return given!
  return { ...makeVapid(), subject: WEB_PUSH_SUBJECT }
}

/** Who a stack's mail is from: the address `ctx.mail` callers name. */
export const MAIL_FROM = 'noreply@teamstation.test'

/** Who a stack's Web Push says it is, to the push services. */
export const WEB_PUSH_SUBJECT = `mailto:${MAIL_FROM}`

/** The mail capture's certificate and key, in this folder beside the server config. */
export const MAIL_CAPTURE_DIR = '.e2eMailCapture'
export const MAIL_CERT = 'cert.pem'
export const MAIL_KEY = 'key.pem'

/** `push` without its APNs and FCM sections, whose keys would send for real. */
function withoutProviders(push: unknown): Record<string, unknown> {
  const {
    apns: _apns,
    fcm: _fcm,
    ...rest
  } = (push ?? {}) as Record<string, unknown>
  return rest
}

/** A section the server takes as set up: there, and every value in it given. */
function complete(section: unknown): boolean {
  return (
    section != null &&
    typeof section === 'object' &&
    Object.values(section).every(
      value => typeof value === 'string' && value.trim() !== ''
    )
  )
}

/**
 * The captures a server config is wired to, as `standInConfig` writes them,
 * for the fault server to start (`capturesFromConfig` in `server.ts`):
 * `mail` when `smtp` names the mail capture's loopback port and a
 * certificate whose key lies beside it, and `pushLog` when `push.logFile` is
 * set and no APNs or FCM keys would send a push on. A relative `logFile` is
 * the server's working directory's, the checkout's.
 */
export function captureOf(
  config: unknown,
  checkout: string,
  exists: (file: string) => boolean = existsSync
): { mail?: { port: number; cert: string; key: string }; pushLog?: string } {
  const { smtp, push } = (config ?? {}) as {
    smtp?: Record<string, unknown>
    push?: Record<string, unknown>
  }
  const caFile = smtp?.caFile
  const key =
    typeof caFile === 'string' && caFile !== ''
      ? join(dirname(caFile), MAIL_KEY)
      : undefined
  const mail =
    smtp?.host === '127.0.0.1' &&
    smtp.port === MAIL_PORT &&
    smtp.fromAddress === MAIL_FROM &&
    key != null &&
    exists(caFile as string) &&
    exists(key)
      ? { port: MAIL_PORT, cert: caFile as string, key }
      : undefined
  const logFile = push?.logFile
  const pushLog =
    typeof logFile === 'string' &&
    logFile !== '' &&
    !complete(push?.apns) &&
    !complete(push?.fcm)
      ? isAbsolute(logFile)
        ? logFile
        : resolve(checkout, logFile)
      : undefined
  return {
    ...(mail == null ? {} : { mail }),
    ...(pushLog == null ? {} : { pushLog })
  }
}

/**
 * Makes the mail capture's self-signed certificate for 127.0.0.1, and its
 * key, in `dir` (`selfSignedCert.ts`, in Node, with no OpenSSL to run);
 * answers the certificate's path. The server trusts it as `smtp.caFile`; the
 * capture offers it on STARTTLS. The key is its owner's and group's alone.
 */
export function makeMailCert(dir: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o750 })
  const { cert, key } = selfSignedCert()
  const certFile = join(dir, MAIL_CERT)
  writeFileSync(join(dir, MAIL_KEY), key, { mode: 0o640 })
  writeFileSync(certFile, cert, { mode: 0o644 })
  return certFile
}

/** The config file and the Places address, from the command line. */
export function parseStackConfigArgs(argv: string[]): {
  file: string
  places: string
} {
  const at = argv.indexOf('--places')
  const places = at === -1 ? undefined : argv[at + 1]
  const file = argv.find(
    (arg, index) => !arg.startsWith('--') && index !== at + 1
  )
  if (file == null || places == null || !/^[\w.-]+:\d+$/.test(places)) {
    throw new Error(
      'usage: stackConfig.ts <serverConfig.json> --places <host:port>'
    )
  }
  return { file, places }
}

/**
 * Rewrites `file` in place with the stand-ins' settings and the captures':
 * the mail capture's certificate in `MAIL_CAPTURE_DIR` beside it, and the
 * push log in `log/push.log` beside its folder, as the API's own log is on a
 * pool stack (`/srv/e2e/log/push.log` beside `/srv/e2e/app`). A certificate
 * that cannot be written leaves mail as it was, and says so: the stack then
 * names no `mail-capture`, and a scenario that needs it blocks.
 */
export function rewriteConfigFile(
  file: string,
  places: string,
  makeCert: (dir: string) => string = makeMailCert
): void {
  const config = JSON.parse(readFileSync(file, 'utf8')) as Record<
    string,
    unknown
  >
  const dir = dirname(resolve(file))
  let caFile: string | undefined
  try {
    caFile = makeCert(join(dir, MAIL_CAPTURE_DIR))
  } catch (error) {
    console.error(
      `stackConfig: no mail capture, its certificate was not made: ${String(error)}`
    )
  }
  const pushLog = resolve(dir, '..', 'log', 'push.log')
  writeFileSync(
    file,
    `${JSON.stringify(standInConfig(config, places, { ...(caFile == null ? {} : { caFile }), pushLog }), null, 2)}\n`
  )
}

if (require.main === module) {
  const { file, places } = parseStackConfigArgs(process.argv.slice(2))
  rewriteConfigFile(file, places)
}
