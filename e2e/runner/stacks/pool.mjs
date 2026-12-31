// Throwaway TeamStation servers for end-to-end runs, one Mason test machine
// each, under one of thirty-two testing names, any number up at once:
//
//   npm run e2e-stack -- up [--ref <ref>] [--name <pool name>] [--bench-ip <address>] [--size <slug or NxGB>]
//   npm run e2e-stack -- down <id>
//   npm run e2e-stack -- status
//   npm run e2e-stack -- reap
//
// Every machine and Space comes from Mason (EdgeApp/mason docs/api.md
// §19–22), with the caller's Mason key: the runner holds no cloud token,
// writes no DNS record and moves no address. A testing name, <pool name>, is one of
// Mason's address pairs: `<pool name>.<stack domain>` (the testing team's), an A record that stays on
// a reserved IP, and that reserved IP. `up` first reaps, then claims --name,
// or else the lowest testing name whose pair Mason lists free in the one
// region and cloud account it chooses (choosePlace; with the runner setting
// `addressPairLabel`, of those carrying that lane label; no name
// is committed here), by asking Mason for the
// stack's machine with that pair (`addressPairName`): Mason assigns the
// reserved IP to the machine before its init script runs, and the assignment
// is the lock, so two runs never hold one name. A name another run took
// first (Mason answers 422) moves on to the next; with none of them free it
// blocks, and never falls into another name of the pool, which the lanes'
// slices hold. The pages stand-in's record, pages.<pool name>.<stack domain>
// (PAGES_LABEL), is a fixed record at the same reserved IP. It makes, in order, and records each
// in its ledger (<ledgers>/<id>.json, dirsOf) before Mason answers, then its id.
// The id is `e2e-stack-<label>-<stamp>` (names.mjs): the runner and `npm run
// e2e -- stack up` label it with what it is for, by default the TeamStation
// branch; this script's own `up` gives none, `e2e-stack-<stamp>`.
//
//   - the streamtest image (image.mjs STREAMTEST_IMAGE), a Mason snapshot,
//     when it is missing. A machine made from a snapshot lives in one of the
//     snapshot's regions, so each region and cloud account has its own image,
//     and the stack is made in one place with a free pair: one whose image is
//     there, else one whose image is being built, else the one with the most
//     free pairs, whose builder is asked for there. A place that turns out
//     unable to hold the stack is left for the next; with none, `up` blocks
//     as `mason-gap:machine-region`;
//   - the stack's machine, made from that image with the name's pair,
//     labelled `teamstation-e2e-stack`, the stack id and `name:<pool name>`, with a
//     TTL (STACK_TTL_MINUTES unless the caller names one), so Mason ends a
//     stack nobody took down. Its init script stops the apt timers and sets
//     its ufw: 80 and 443 from any source, SSH from Mason's relay alone, and
//     RTMP from the bench's address when --bench-ip names one. Postgres is
//     never opened: it listens on localhost, reached from off the machine
//     through a `mason ssh --forward`;
//   - the Space `<id>` and a key that reads and writes it alone, from Mason's
//     test storage, in the stack's region. The id is unique to the second, so
//     a Space name is never reused; Mason's reaper deletes it after its TTL.
//
// It deploys teamstation at --ref on the machine: a clone, `npm ci`, the
// pinned FFmpeg, the server and web build an earlier stack of the commit kept
// in the testing Space, else `npm run build` and `npm run build.web`, kept for
// the next one once the stack is up (appBuild.mjs), with this server's media
// origins in its page's policy, a serverConfig.json checked against the ref's own schema, the
// migrations, the API and the ingest, and, when the ref has
// e2e/faults/server.ts, the fault server with its Places stand-in between
// Caddy and the API, given the stack's DATABASE_URL for its seed route and
// the dev Space's bucket (E2E_MEDIA_BUCKET) for its stack-media catalogue, and
// Caddy's second site, https://pages.<name>.<stack domain>, the `pages`
// stand-in, served to the fault server: a host neither the app's own origin
// nor under teamstation.app, so the app previews a chat link to it as it
// does any external page. Beside
// the fault server, the restarter (restarter.mjs, root's unit) answers
// `POST /__e2e/restart-api` behind the fault token: it restarts the API's
// unit and answers once the API is healthy again. Each
// runs as a systemd unit, beside Postgres on 5432 over TLS for a role of the
// run's own, Valkey on the loopback, and Caddy in front. The handle's
// `services` are what the fault server names, and `dictation-model` when the
// ref's stand-ins answer dictation there (stackServices). A stack brought up
// with `real-dictation` (`services: ['real-dictation']`, with the caller's
// `speech` and `anthropic` keys) points its dictation at xAI's real
// recogniser and gives it Anthropic's key, so it offers production's default
// model (Claude) beside Grok, and reports `real-dictation` rather than
// `dictation-model`. One
// brought up with `google-maps` (with the caller's `googleMaps` key) has
// `googleMaps: { webApiKey }`, so the app draws Google's map rather than
// Leaflet's, and reports `google-maps`. A stack may be brought up with both. Each key lives
// only in that machine's serverConfig.json, and is gone with it. Three more
// need no secret: `stream-publisher` (the publisher below, and its cameras),
// `rtmp-bench` (the stack's RTMP ingest open to the bench's address,
// for a phone that publishes; see below) and `viewport-probe` (the viewport
// probe pages, staged in the stack's web build).
// Caddy's certificates for the name and its pages site are kept together,
// one archive per name, between stacks, in the testing Space
// (`stack-certificates/<name>.tgz`; certStore.mjs, which alone reads and
// writes it), so a name asks Let's Encrypt for either only when it renews.
// The archive goes to and from the machine over mason ssh's stdin and
// stdout, never through a file on this machine.
//
// Beside it, only for a stack brought up with `stream-publisher`, made while
// the stack builds, a publisher, a small Mason machine on plain Ubuntu with a
// public address (`publicIp`), labelled with the stack's labels and
// `publisher`, replays the synthetic cameras when the ref has
// e2e/publisher/replayServer.ts (or, at a commit from before the move,
// e2e/rigs/streaming/replayServer.ts): it fetches that and the rtmpPublish.ts
// beside it at the stack's commit, the fixtures fixtures/synthetic.json names (each checked by
// its sha256, and fetched by their public URLs in the dev Space, so with no key
// of any team's), and runs the replay server on port 9400, whose ufw admits
// the stack's public address alone. The stack's Caddy proxies
// https://<name>.<stack domain>/__e2e/publishers to the publisher's public
// address, behind the fault token, and the stack's RTMP port admits the
// publisher's address too. Its cameras reach the ingest over the internet, as
// real cameras do. Both addresses are the machines' Mason `address`; a ready
// machine with none blocks `up` as `mason-gap:machine-address`. The stack's services then name `stream-publisher`
// once the publisher's health answers; a ref without the replay server
// fails `up`. A stack without the service has no publisher machine, Caddy
// route, ufw rule or handle `publisher`.
//
// `--bench-ip <address>` opens the stack's RTMP port to that address, on any
// stack. A stack brought up with `rtmp-bench` records the address its
// bench's phones publish from as the handle's `rtmpBench: { address }`:
// `--bench-ip`'s when given; else, once the stack is healthy, the caller's
// address as the stack sees it (`GET <origin>/__e2e/caller` behind the fault
// token), which it opens with `ufw allow` on the stack's machine. A caller
// the stack sees at an address that is not public blocks `up`.
//
// Then it writes the stack handle, ~/.config/teamstation-e2e/stacks/<id>.json
// (mode 0600: it holds the database password and the fault token), and
// prints its path.
//
// Last, once the stack is healthy and before any scenario can run on it, it
// seeds TeamStation's `baseline` fixture world through the stack's own
// fault-server seed route, `POST <origin>/__e2e/seed { world: 'baseline',
// mailbox }` behind the fault token: the route the harness's
// stack.control.seed and `e2e dump` call, on the harness's mailbox
// (BASELINE_MAILBOX). Baseline sets what every scenario takes for granted,
// such as the organization-setup flag a game's scheduling reads. A stack
// with no seed route, or a seed that fails, fails `up` with
// `baseline seed failed: <message>` (a Blocked, so the run that asked is
// blocked) and is taken down. Every entry seeds it, the script entry
// (`main`, `npm run e2e-stack -- up`) as much as the runner's.
//
// Any failure in `up` runs `down` before it exits non-zero. `down <id>` first
// copies the machine's logs, and the publisher's journal, into
// ~/.local/state/teamstation-e2e/stack-logs/<id>/, deletes the Space, destroys
// both machines (which frees the name's pair), confirms each is gone, and
// deletes the run's handle. `status` lists the pool from Mason's address
// pairs, each name free or held and by which machine, then the ledgers not
// removed, the key's stack machines holding no name and its live Spaces.
// `reap` takes down every ledger whose run is over without being up, and
// every stack this machine brought up whose run has ended and whose machine
// has carried no traffic for IDLE_MS (isIdle), and destroys the key's stack
// and browser machines and Spaces no live ledger names once they are left
// over. A ledger from before Mason (version 2, a
// DigitalOcean stack) is never acted on: it is named, to be taken down with
// the old runner before this one is used. Nothing printed holds the Mason
// key, a Space secret, the database password, the fault token or the
// caller's key for a service the stack is brought up with (`speech`,
// `googleMaps`).
import { createHash, randomBytes } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { isIP } from 'node:net'
import { homedir, hostname } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { appLinksBlock, loadAppLinks } from '../appLinks.mjs'
import { loadConfig, REPOSITORY } from '../config.mjs'
import { anglesIn, MANIFEST, parseDevSpace } from '../fixtures/synthetic.mjs'
import { spaceClient } from '../goldens.mjs'
import {
  imageConfig,
  imageSnapshot,
  placedName,
  STREAMTEST_IMAGE
} from '../images/image.mjs'
import { masonTarget, runMasonHomes } from '../mason.mjs'
import {
  addressOf,
  MasonError,
  masonFor,
  masonMachines,
  placeCannotMake,
  platformOf,
  relayEnvOf,
  requestOf,
  sizeOf,
  spaceGone
} from '../mason/machines.mjs'
import { execFile, relayOnlySsh, remote } from '../mason/remote.mjs'
import { removeOwnFiles } from '../ownFiles.mjs'
import { hide, rememberSecret } from '../redact.mjs'
import { Blocked, remember, spaceKeyOf } from '../secrets.mjs'
import { stackDomain, stackPool, testingSpace } from '../site.mjs'
import {
  appBuildIn,
  appBuildStep,
  appBuildStore,
  keepAppBuildStep
} from './appBuild.mjs'
import { BUILDER_PORT, BUILDS_ROUTE, SERVE_ROUTE } from './builder.mjs'
import { certificatesLocation, certificateStoreOf } from './certStore.mjs'
import {
  BROWSER_TAG,
  ID,
  parseId,
  STACK_PREFIX,
  stackId,
  stampIn,
  stampOf
} from './names.mjs'

export const TAG = 'teamstation-e2e-stack'
/** The label a stack's machine holds its pool name by, with the name after it. */
export const NAME_LABEL = 'name:'
export const PREFIX = STACK_PREFIX
/**
 * The pages stand-in's host, as a label on the stack's own name:
 * `pages.<name>.<stack domain>`. It is not the app's origin, so the app's
 * preview rule (linkPreview.ts) treats a link to it as an external page. The one place its home is chosen: pagesSiteOf
 * reads it alone.
 */
export const PAGES_LABEL = 'pages'
// The stacks' domain, their pool of names and their Spaces' fallback region
// are the site's (site.mjs: Mason's address pairs), never
// committed here. A pool name is one of Mason's address pairs,
// `<name>.<stack domain>` on its reserved IP.
export const siteOf = name => `${name}.${stackDomain()}`
export const originOf = name => `https://${siteOf(name)}`
/** The pages stand-in's site and origin: pages.<name>.<stack domain>, on 443. */
export const pagesSiteOf = name => `${PAGES_LABEL}.${siteOf(name)}`
export const pagesOriginOf = name => `https://${pagesSiteOf(name)}`
/** The regions Mason makes test Spaces in (docs/api.md §19). */
export const SPACES_REGIONS = [
  'sfo3',
  'nyc3',
  'ams3',
  'fra1',
  'lon1',
  'sgp1',
  'syd1',
  'blr1',
  'tor1',
  'atl1'
]
/** A stack machine's size, unless `--size` names another (a slug, or <cores>x<GB>), read as Mason's minimums; the image is built to fit it (images/stack.json `builderSize`). */
export const SIZE = 's-4vcpu-8gb-amd'
// The stack machine's disk floor: npm ci, the build and the images fill the 10 GB a VM host gives a VM by default. DigitalOcean's 4-core sizes carry 160 GB.
export const STACK_DISK_GB = 50
/** How long a stack's machines live unless the caller names a TTL: a sweep's day, with room. `down` ends them sooner. */
export const STACK_TTL_MINUTES = 24 * 60
/** A stack's Space outlives its machines by a day, so `down` can still read it; Mason's reaper deletes it after. */
export const SPACE_EXTRA_HOURS = 24
/**
 * The CORS rule a stack's Space is made with (Mason's `TestSpaceCors`, docs/api.md
 * "CORS"): the web app on the stack's own origin reads the Space cross-origin
 * through presigned URLs (chat attachment downloads, HLS playlists and
 * segments, the three.js logo textures), so it allows GET and HEAD from that
 * origin alone, with the Range header a video player sends. The pages
 * stand-in reads nothing from the Space, and the server's own reads and
 * uploads are not a browser's, so neither needs a rule. Mason's rule has no
 * exposed headers: the reads need none past the CORS-safelisted ones.
 */
export const spaceCorsOf = name => ({
  origins: [originOf(name)],
  methods: ['GET', 'HEAD'],
  allowedHeaders: ['Range']
})
/** The Blocked reason when Mason makes a stack's Space without the CORS it was asked for: a Mason before 2.3.0, which ignores `cors`. */
export const spaceCorsMissing = id =>
  `mason-gap:space-cors: Mason made the Space ${id} without the CORS rule it was asked for; test Space CORS needs Mason 2.3.0 or later`
export const RTMP_PORT = 1936

/** A service a stack is brought up with: its API's dictation on xAI's real recogniser and Grok, and Anthropic's Claude, in place of the ref's stand-ins. */
export const REAL_DICTATION = 'real-dictation'
/** A service a stack is brought up with: a Google Maps web key, so the app's Info tab draws Google's map rather than Leaflet's. */
export const GOOGLE_MAPS = 'google-maps'
/** A service a stack is brought up with: the publisher machine, which replays the synthetic cameras into the stack's ingest. */
export const STREAM_PUBLISHER = 'stream-publisher'
/** A service a stack is brought up with: its RTMP ingest open to the bench's address, for a phone that publishes. */
export const RTMP_BENCH = 'rtmp-bench'
/** xAI's dictation endpoints, as TeamStation's serverConfigSchema.ts defaults them for production. */
export const XAI_DICTATION = {
  baseUrl: 'https://api.x.ai/v1',
  sttUrl: 'wss://api.x.ai/v1/stt'
}

/** A service a stack is brought up with: Tess on Anthropic's real model, with the caller's `anthropic` key, in place of the ref's stand-in. */
export const REAL_MODEL = 'real-model'
/** A service a stack is brought up with: the stack's builder (builder.mjs), which builds and serves other web and API builds. */
export const STACK_BUILDS = 'stack-builds'
/** A service a stack is brought up with: TeamStation's real log collector, in front of the ref's OpenSearch stand-in, and the stack's own DSN in its web build. */
export const LOG_COLLECTOR = 'log-collector'
/** A service a stack is brought up with: the viewport probe pages (e2e/fixtures/viewportProbe) in the stack's own web build, which a phone browser's layout is read through. */
export const VIEWPORT_PROBE = 'viewport-probe'
/** A service a stack is brought up with: push sent to Apple's APNs with the caller's `apns` key, beside the push capture. */
export const REAL_PUSH = 'real-push'
/** The fields of the `apns` testing secret's JSON text, each a non-empty string: TeamStation's push.apns. */
export const APNS_FIELDS = ['keyId', 'teamId', 'p8Key', 'topic']

/**
 * The `apns` testing secret's JSON text, parsed: `{ keyId, teamId, p8Key,
 * topic }`, its key and key id remembered for redaction. Never the topic, the
 * develop app's bundle id, which every build and install line names, nor the
 * team id. Blocked when the text is not JSON,
 * or lacks one of the fields as a non-empty string. A Mason testing secret is
 * one text value, so the four travel as one JSON text.
 */
export function apnsOf(text) {
  const refused = () =>
    new Blocked(
      `secret apns (APNS) is not JSON holding ${APNS_FIELDS.slice(0, -1).join(', ')} and ${APNS_FIELDS.at(-1)}`
    )
  let parsed
  try {
    parsed = JSON.parse(String(text))
  } catch {
    throw refused()
  }
  if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed))
    throw refused()
  const apns = {}
  for (const field of APNS_FIELDS) {
    if (typeof parsed[field] !== 'string' || parsed[field] === '')
      throw refused()
    apns[field] = parsed[field]
  }
  remember([apns.p8Key, apns.keyId])
  return apns
}

/** Anthropic's API, as TeamStation's schema defaults Tess to for production. */
export const ANTHROPIC_API = 'https://api.anthropic.com/v1'

/** The builder's port (builder.mjs), root's, behind Caddy's /__e2e/builds and /__e2e/serve. */
export { BUILDER_PORT }
/** The log collector's port, and its OpenSearch stand-in's, which the ref's fault server runs. */
export const COLLECTOR_PORT = 9700
export const SEARCH_PORT = 9701
/** The project id an app build's DSN names: develop's, as TeamStation's Masonfile.ts serverLogDsn makes it; stored as app TS. */
export const LOG_PROJECT = '101'
/** The project id a web build's DSN names: a seat's, as the deploy repository's deployWorktree.sh seat_dsn makes it; stored as app TS web. */
export const LOG_WEB_PROJECT = '102'
/** The DSN a stack's web builds post their errors to: the stack's own collector, under the web project. */
export const dsnOf = site => `https://develop@${site}/${LOG_WEB_PROJECT}`

/** The builder's file, unit and source, written on the machine beside the restarter (whose token check and health wait it imports). */
export const BUILDER = {
  file: '/opt/teamstation-e2e/builder.mjs',
  unit: 'teamstation-e2e-builder',
  source: readFileSync(new URL('./builder.mjs', import.meta.url), 'utf8')
}
/** The log collector's unit, and where its configs, its stand-in's certificate and both stores live. */
export const COLLECTOR = {
  unit: 'teamstation-e2e-logs',
  dir: '/srv/e2e/logs',
  entry: 'lib/logServer/current.cjs'
}

/**
 * The services `up` brings a stack up with when asked (`options.services`):
 * for each, the caller's secrets it needs, by name, and the serverConfig.json
 * sections those keys make. Only that stack has them; a stack may have
 * several. An entry may also carry, each rendered with `{ site, sha,
 * services }`:
 *
 *   - `merge`: the sections merged key by key over the ones the deploy
 *     already wrote, rather than replacing them;
 *   - `prepare`: deploy text run after `npm run build.web`, before the API starts;
 *   - `start`: deploy text run, with the fault server, after the restarter:
 *     it starts the entry's unit, waits on its health, and only then adds
 *     its name to E2E_RUNNING, which the services line reads (viewport-probe
 *     has no unit: it looks for its pages instead);
 *   - `webEnv`: variables on the deploy's own `npm run build.web` line;
 *   - `check(keys)`: run on the caller's keys before anything is made.
 */
export const BROUGHT_UP = {
  // dictation.anthropic is the Anthropic key TeamStation's schema names (its baseUrl defaults to Anthropic's own), so /health offers
  // claude-haiku-5-5, production's DEFAULT_DICTATION_MODEL, beside Grok; the recogniser stays xAI's. It replaces the stand-ins' whole
  // dictation section, their placeholder Anthropic entry with it. Replay narration speaks with `speech`'s key; a stand-in stack sets it
  // empty (narration off), so this one sets it too.
  [REAL_DICTATION]: {
    secrets: ['speech', 'anthropic'],
    sections: keys => ({
      dictation: {
        apiKey: keys.speech,
        ...XAI_DICTATION,
        anthropic: { apiKey: keys.anthropic }
      },
      speech: { apiKey: keys.speech }
    })
  },
  [GOOGLE_MAPS]: {
    secrets: ['googleMaps'],
    sections: keys => ({ googleMaps: { webApiKey: keys.googleMaps } })
  },
  // Tess's key and Anthropic's URL over the stand-in's tess section, whose other settings stay.
  [REAL_MODEL]: {
    secrets: ['anthropic'],
    merge: ['tess', 'recap'],
    sections: keys => ({
      tess: { apiKey: keys.anthropic, baseUrl: ANTHROPIC_API },
      recap: { apiKey: keys.anthropic, baseUrl: ANTHROPIC_API }
    })
  },
  // push.apns as the object TeamStation's schema takes, never its text; merged, so the stand-ins' capture logFile stays and every send is still recorded.
  [REAL_PUSH]: {
    secrets: ['apns'],
    check: keys => apnsOf(keys.apns),
    merge: ['push'],
    sections: keys => ({ push: { apns: apnsOf(keys.apns), logOnly: false } })
  },
  [STACK_BUILDS]: {
    secrets: [],
    // The builder's builds take the DSN the stack's own build.web does: the collector's with log-collector, else none.
    prepare: render =>
      stackBuildsPrepare({
        sha: render.sha,
        dsn: webEnvOf(render.services, render).TS_SENTRY_DSN
      }),
    start: () =>
      startText({
        title: 'the stack builder',
        unit: BUILDER.unit,
        health: `http://127.0.0.1:${BUILDER_PORT}/health`,
        name: STACK_BUILDS
      })
  },
  [LOG_COLLECTOR]: {
    secrets: [],
    prepare: ({ site }) => logCollectorPrepare(site),
    start: () =>
      startText({
        title: 'the log collector',
        unit: COLLECTOR.unit,
        health: `http://127.0.0.1:${COLLECTOR_PORT}/health`,
        name: LOG_COLLECTOR
      }),
    webEnv: ({ site }) => ({ TS_SENTRY_DSN: dsnOf(site) })
  },
  // The probe pages beside the web build Caddy serves; no unit, no route.
  [VIEWPORT_PROBE]: {
    secrets: [],
    prepare: () => VIEWPORT_PROBE_PREPARE,
    start: () => VIEWPORT_PROBE_START
  },
  // The publisher machine and its synthetic cameras; no secret, no section; a sweep's stack of its own (ownStack).
  [STREAM_PUBLISHER]: { secrets: [], ownStack: true, sections: () => ({}) },
  // RTMP from the bench's address (--bench-ip, else the caller's as the stack sees it); no secret, no section; a sweep's stack of its own.
  [RTMP_BENCH]: { secrets: [], ownStack: true, sections: () => ({}) }
}
/** Each service a stack is brought up with, and the caller's secrets it needs. */
export const SERVICE_SECRETS = Object.fromEntries(
  Object.entries(BROUGHT_UP).map(([service, { secrets }]) => [service, secrets])
)

/** The services of `services` a stack is brought up with, rather than one every stack of the ref has. */
export const broughtUpWith = services =>
  (Array.isArray(services) ? services : []).filter(service =>
    Object.hasOwn(BROUGHT_UP, service)
  )

/**
 * The services of `services` a stack is brought up with that choose a stack:
 * those needing a secret of the caller's (real-dictation, google-maps,
 * real-model, real-push) and those that make a stack of their own
 * (`ownStack`: stream-publisher's publisher machine, rtmp-bench's RTMP rule).
 * A sweep brings one stack more up for each set of them. The rest
 * (stack-builds, log-collector, viewport-probe) go on every stack of a sweep
 * that declares them.
 */
export const keyedServices = services =>
  broughtUpWith(services).filter(
    service =>
      BROUGHT_UP[service].secrets.length > 0 ||
      BROUGHT_UP[service].ownStack === true
  )

/** The variables the services add to the deploy's `npm run build.web` line. */
export const webEnvOf = (services, render = {}) =>
  Object.assign(
    {},
    ...broughtUpWith(services).map(
      service => BROUGHT_UP[service].webEnv?.(render) ?? {}
    )
  )

/**
 * The caller's secrets a stack with `services` is brought up with, by name:
 * `speech` and `anthropic` for `real-dictation`, `googleMaps` for
 * `google-maps`, `anthropic` for `real-model`. Blocks naming the first secret
 * the caller left out, or one its service's check refuses, before anything is
 * made.
 */
export function serviceSecrets(services, secrets = {}) {
  const picked = {}
  for (const service of broughtUpWith(services)) {
    for (const name of SERVICE_SECRETS[service]) {
      const value = secrets?.[name]
      if (value == null || value === '')
        throw new Blocked(
          `${service} needs the caller's ${name} secret, which was not supplied`
        )
      picked[name] = String(value)
    }
    BROUGHT_UP[service].check?.(
      Object.fromEntries(
        SERVICE_SECRETS[service].map(name => [name, picked[name]])
      )
    )
  }
  return picked
}

/**
 * The serverConfig.json sections of a stack brought up with `services`, from
 * the caller's keys (serviceSecrets): `dictation` on xAI with Anthropic's
 * entry, and `speech`, for `real-dictation`; `googleMaps` for `google-maps`;
 * `tess` for `real-model`.
 */
export const serviceSections = (services, keys = {}) =>
  Object.assign(
    {},
    ...broughtUpWith(services).map(service => {
      const { secrets, sections } = BROUGHT_UP[service]
      return (
        sections?.(
          Object.fromEntries(secrets.map(name => [name, String(keys[name])]))
        ) ?? {}
      )
    })
  )

/** The sections of `services` merged over the deploy's rather than replacing them. */
export const mergedSections = services =>
  broughtUpWith(services).flatMap(service => BROUGHT_UP[service].merge ?? [])
export const API_PORT = 9100
export const PG_PORT = 5432
/** The fault server, between Caddy and the API, and its Places stand-in. */
export const FAULT_PORT = 9200
export const PLACES_PORT = 9300
/**
 * The restart-api route's own server (restarter.mjs), root's, since the
 * fault server's user may not restart the API's unit. Caddy sends it
 * /__e2e/restart-api alone, with the fault token.
 */
export const RESTART_PORT = 9500
export const RESTARTER = {
  file: '/opt/teamstation-e2e/restarter.mjs',
  unit: 'teamstation-e2e-restarter',
  source: readFileSync(new URL('./restarter.mjs', import.meta.url), 'utf8')
}
/** The publisher's replay server, reached by the stack's machine alone. */
export const PUBLISHER_PORT = 9400
/** Replaying costs next to nothing: the smallest machine with room for the fixtures in memory. */
export const PUBLISHER_SIZE = 's-1vcpu-2gb-amd'
export const PUBLISHER_BASE = 'ubuntu-24-04-x64'
export const PUBLISHER_DIR = '/srv/e2e-publisher'
export const PUBLISHER_UNIT = 'teamstation-e2e-publisher'
/** Where a commit keeps the replay server and rtmpPublish.ts, newest first: e2e/publisher/, else (before the move) e2e/rigs/streaming/. */
export const PUBLISHER_PATHS = ['e2e/publisher', 'e2e/rigs/streaming']
export const DEFAULT_REF = 'develop'
/** The fixture world every stack is seeded with before its first scenario. */
export const BASELINE_WORLD = 'baseline'
/** The mailbox baseline's accounts are addressed at: TeamStation's harness's HARNESS_MAILBOX. */
export const BASELINE_MAILBOX = 'e2e@example.test'
/** How long the seed route may take: the harness's own control timeout. */
export const SEED_TIMEOUT_MS = 120_000
/** A run that is neither up nor visibly still going, from another machine, is left over after this. */
export const LEFTOVER_MS = 6 * 60 * 60 * 1000
/**
 * How old a stack machine or Space no ledger here names must be before
 * `reap` takes it: it may be a stack another machine brought up, whose ledger
 * is there, and an end-to-end run can last most of a day.
 */
export const ORPHAN_MS = 24 * 60 * 60 * 1000
/**
 * How old a sweep's browser machine must be before `reap` takes it when this
 * machine's runs folder holds its sweep's ledger and that sweep has ended. A
 * machine whose sweep no ledger here names waits ORPHAN_MS.
 */
export const BROWSER_LEFTOVER_MS = 6 * 60 * 60 * 1000
/** How long a stack that is up, with no run of this machine holding it, may carry no traffic before `reap` takes it down. */
export const IDLE_MS = 2 * 60 * 60 * 1000
/**
 * The most a stack's machine may send and receive together, in Mbps,
 * averaged between two of `reap`'s samples, and still count as carrying no
 * traffic.
 */
export const IDLE_MBPS = 0.01
/** Two traffic samples further apart than this say nothing of the time between them: the quiet is counted again from the later one. */
export const IDLE_GAP_MS = 45 * 60 * 1000
/** What a stack's machine answers for its traffic: its boot id, then the bytes every interface but loopback has sent and received. */
export const TRAFFIC_COMMAND =
  'cat /proc/sys/kernel/random/boot_id; t=0; for f in /sys/class/net/*/statistics/rx_bytes /sys/class/net/*/statistics/tx_bytes; do case $f in */lo/*) ;; *) t=$((t+$(cat $f)));; esac; done; echo $t'
/**
 * A sweep ledger from before ledgers named their host and pid counts as
 * going on while its ledger, or its newest run's result, changed this
 * recently.
 */
export const SWEEP_STALE_MS = 24 * 60 * 60 * 1000

/** Where everything lives on the machine. */
export const SERVER = {
  root: '/srv/e2e',
  app: '/srv/e2e/app',
  media: '/srv/e2e/media',
  work: '/srv/e2e/work',
  logs: '/srv/e2e/log',
  serverLog: '/srv/e2e/log/api.log',
  ingestLog: '/srv/e2e/log/ingest.log',
  faultsLog: '/srv/e2e/log/faults.log',
  caddyLog: '/var/log/caddy/caddy.log',
  hlsRoot: '/srv/e2e/media/work/videos',
  /** The fault server's bearer token, readable by its unit alone. */
  faultToken: '/etc/teamstation-e2e/token',
  /** The fault server's environment: the stack's DATABASE_URL, for the seed route. */
  faultsEnv: '/etc/teamstation-e2e/faults.env'
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const message = error =>
  error instanceof Error ? error.message : String(error)
export const shellQuote = text => `'${String(text).replaceAll("'", `'\\''`)}'`
const secret = () => randomBytes(32).toString('hex')

/** A stack's analytics reader role, beside its own role. */
export const readerOf = role => `${role}_reader`

// ---- Files here ----------------------------------------------------------------

/**
 * The stacks directory (handles, run keys), the ledger directory, the stack
 * logs directory, the local certificate store (TS_E2E_CERTIFICATES; unset,
 * the store is the testing Space), and the runs directory, where each
 * sweep keeps its ledger. Ledgers are in the runner's state directory,
 * ~/.config/teamstation-e2e/ledgers, unless TS_E2E_LEDGERS names a directory
 * several machines share; Mason's labels and TTL still end a stack whose
 * ledger is on another machine. A stack's copied logs (about 1 MB each, a
 * thousand a week) stay on the machine that took them down, in ~/.local/state.
 */
export function dirsOf(env = process.env) {
  const home = env.HOME ?? homedir()
  return {
    runs: join(home, '.config', 'teamstation-e2e', 'runs'),
    stacks:
      env.TS_E2E_STACKS ?? join(home, '.config', 'teamstation-e2e', 'stacks'),
    ledgers:
      env.TS_E2E_LEDGERS ?? join(home, '.config', 'teamstation-e2e', 'ledgers'),
    stackLogs:
      env.TS_E2E_STACK_LOGS ??
      join(home, '.local', 'state', 'teamstation-e2e', 'stack-logs'),
    certificates: certificatesLocation(env)
  }
}

export const filesOf = (dirs, id) => ({
  handle: join(dirs.stacks, `${id}.json`),
  ledger: join(dirs.ledgers, `${id}.json`),
  logs: join(dirs.stackLogs ?? dirs.ledgers, id),
  // reap's last traffic sample of the stack's machine (isIdle), beside the ledger and kept as it is.
  traffic: join(dirs.ledgers, 'traffic', `${id}.json`)
})

/** Written whole and renamed into place at mode 0600, so a crash leaves the last good one. */
export function writePrivate(file, value) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(`${file}.new`, `${JSON.stringify(value, null, 2)}\n`, {
    mode: 0o600
  })
  chmodSync(`${file}.new`, 0o600)
  renameSync(`${file}.new`, file)
}

export function readLedger(dirs, id) {
  const file = filesOf(dirs, id).ledger
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined
}

/** Every e2e-stack ledger in the ledger directory. */
export function readLedgers(dirs) {
  if (!existsSync(dirs.ledgers)) return []
  return readdirSync(dirs.ledgers)
    .map(name => /^(.+)\.json$/.exec(name)?.[1])
    .filter(id => id != null && ID.test(id))
    .map(id => readLedger(dirs, id))
}

export { stampIn }

/** When a file last changed, in milliseconds, or 0 when it cannot be read. */
const changedAt = file => {
  try {
    return statSync(file).mtimeMs
  } catch {
    return 0
  }
}

/**
 * Every sweep's ledger in the runs directory, each at
 * `e2e-sweep-<stamp>/ledger.json`, with `changedAt`: when it, or its newest
 * run's result.json, last changed. One that does not read is skipped.
 */
export function readSweepLedgers(runs) {
  if (runs == null || !existsSync(runs)) return []
  return readdirSync(runs)
    .filter(name => /^e2e-sweep-\d{8}-\d{6}$/.test(name))
    .flatMap(name => {
      const file = join(runs, name, 'ledger.json')
      try {
        const ledger = JSON.parse(readFileSync(file, 'utf8'))
        const runDirs = join(runs, name, 'runs')
        const results = existsSync(runDirs)
          ? readdirSync(runDirs).map(run =>
              changedAt(join(runDirs, run, 'result.json'))
            )
          : []
        return [{ ...ledger, changedAt: Math.max(changedAt(file), ...results) }]
      } catch {
        return []
      }
    })
}

/**
 * Whether a sweep is going on: not ended, and its process, on this machine,
 * alive. A ledger from before sweeps recorded their host and pid cannot say
 * so: it counts as going on until neither it nor its newest run's result has
 * changed for SWEEP_STALE_MS.
 */
export function isSweepLive(ledger, ctx) {
  if (!['starting', 'running'].includes(ledger.state)) return false
  if (ledger.pid == null || ledger.host == null)
    return ctx.now().getTime() - (ledger.changedAt ?? 0) < SWEEP_STALE_MS
  return ledger.host === ctx.host && ctx.alive(ledger.pid)
}

/** When a stamp (`YYYYMMDD-HHMMSS`, UTC) was made, in milliseconds. */
export const stampTime = stamp =>
  Date.parse(
    `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}Z`
  )

const pidAlive = pid => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

/**
 * Whether a ledger's stack is in use: it is up, or a run is making or
 * removing it still. On another machine that cannot be asked, so a run there
 * counts as going on until it is LEFTOVER_MS old.
 */
export function isLive(ledger, ctx) {
  if (ledger.state === 'removed') return false
  if (ledger.state === 'up') return true
  // This process is no other run: what it left behind is its own to clear,
  // unless it brings several stacks up at once (a sweep), each its own run.
  if (ledger.host === ctx.host)
    return ledger.pid === ctx.pid ? ctx.ownLive === true : ctx.alive(ledger.pid)
  return (
    ctx.now().getTime() - new Date(ledger.createdAt).getTime() < LEFTOVER_MS
  )
}

/**
 * A ledger as it stands now when its stack is left over, or undefined. The
 * process that brings a stack up saves it `up` as its last act and ends, so
 * one read as `creating` whose process has since ended may be up: only the
 * ledger read again, after the process was found gone, can say.
 */
function leftOver(ledger, ctx) {
  if (isLive(ledger, ctx)) return undefined
  const now = readLedger(ctx.dirs, ledger.id)
  if (now == null || now.state === 'removed' || isLive(now, ctx))
    return undefined
  return now
}

/** A machine's answer to TRAFFIC_COMMAND as `{ boot, bytes }`, or undefined when it is not one. */
export function trafficOf(stdout) {
  const [boot, bytes] = String(stdout)
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '')
  if (boot == null || !/^\d+$/.test(bytes ?? '')) return undefined
  return { boot, bytes: Number(bytes) }
}

/**
 * Since when, in milliseconds, a stack's machine has carried no traffic,
 * given reap's last sample of it (`{ boot, bytes, at, quietSince }`, or
 * none) and this one taken at `now`. A first sample, a reboot, counters that
 * went back, a gap past IDLE_GAP_MS, or more than IDLE_MBPS between the two
 * starts the quiet again at `now`.
 */
export function quietSinceOf(last, sample, now) {
  if (
    last == null ||
    last.boot !== sample.boot ||
    !Number.isFinite(last.bytes) ||
    !Number.isFinite(last.quietSince) ||
    sample.bytes < last.bytes ||
    !(now > last.at) ||
    now - last.at > IDLE_GAP_MS
  )
    return now
  const mbps =
    ((sample.bytes - last.bytes) * 8) / ((now - last.at) / 1000) / 1e6
  return mbps > IDLE_MBPS ? now : last.quietSince
}

/** reap's last traffic sample of a stack, or undefined when there is none or it does not read. */
function readTraffic(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

/**
 * Whether a stack this machine brought up, which no run of this machine
 * holds and which is older than IDLE_MS, has carried no traffic for
 * IDLE_MS. Each call samples its machine's counters through mason ssh and
 * keeps the sample beside the ledger (filesOf `traffic`), so reap, every 15
 * minutes, follows it. A machine that does not answer stays.
 */
export async function isIdle(ctx, ledger) {
  const machine = ledger.resources?.machine?.id
  if (ledger.state !== 'up' || machine == null || ledger.host !== ctx.host)
    return false
  // A run still going holds its stacks, whatever they carry: a sweep's are its own process's.
  if (ledger.pid === ctx.pid ? ctx.ownLive === true : ctx.alive(ledger.pid))
    return false
  const now = ctx.now().getTime()
  if (now - new Date(ledger.createdAt).getTime() < IDLE_MS) return false
  const answer = await answered(() =>
    withDeadline(ctx.remoteFor(machine)).ssh(TRAFFIC_COMMAND)
  )
  const sample = answer.code === 0 ? trafficOf(answer.stdout) : undefined
  if (sample == null) {
    ctx.say(
      `could not read ${ledger.id}'s traffic, so it stays: ${answer.code === 0 ? `its machine answered ${JSON.stringify(answer.stdout.slice(0, 80))}` : failure('ssh', answer)}`
    )
    return false
  }
  const file = filesOf(ctx.dirs, ledger.id).traffic
  const quietSince = quietSinceOf(readTraffic(file), sample, now)
  writePrivate(file, { ...sample, at: now, quietSince })
  return now - quietSince >= IDLE_MS
}

// ---- The Space ------------------------------------------------------------------

/** A Spaces bucket's name, as Spaces allows one, or a throw: it goes into a shell line. */
export function validBucket(bucket) {
  if (
    typeof bucket !== 'string' ||
    !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)
  )
    throw new Error(`${bucket} is not a Spaces bucket's name`)
  return bucket
}

// ---- The API ----------------------------------------------------------------------

/** An IPv4 address, or a throw: it goes into a firewall rule and a pg_hba line. */
export function validIp(text) {
  const parts = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(
    String(text)
  )
  if (parts == null || parts.slice(1).some(part => Number(part) > 255))
    throw new Error('the bench address is not an IPv4 address')
  return text
}

/** SSH from Mason's relay alone (remote.mjs relayOnlySsh: Mason runs the init script over the relay's own connection). */
export const RELAY_SSH = relayOnlySsh()

/**
 * The machine's own firewall, as ufw commands: incoming denied by default and
 * everything out allowed, then
 *
 *   - a stack: 80 (Caddy's ACME challenge and its redirect) and 443, which
 *     serves both its sites, the name and its pages stand-in, from any
 *     source, IPv4 and IPv6, since any client reaches a stack (a browser
 *     machine, a bench device, a cloud device); SSH from Mason's relay; RTMP
 *     from the bench only when `benchIp` names it. Postgres is never opened:
 *     it listens on localhost, reached through `mason ssh --forward`;
 *   - a publisher: SSH from Mason's relay; its replay port is opened to the
 *     stack's own address by its setup, once the stack has one.
 *
 * A browser machine serves nothing and sets no firewall of its own.
 */
export function ufwRules(role, benchIp) {
  const bench = port =>
    benchIp == null
      ? []
      : [`ufw allow proto tcp from ${validIp(benchIp)} to any port ${port}`]
  const world = port => `ufw allow ${port}/tcp`
  const base = [
    'ufw --force reset',
    'ufw default deny incoming',
    'ufw default allow outgoing',
    RELAY_SSH
  ]
  if (role === 'stack')
    return [
      ...base,
      ...[80, 443].map(world),
      ...bench(RTMP_PORT),
      'ufw --force enable'
    ]
  if (role === 'publisher') return [...base, 'ufw --force enable']
  throw new Error(`no firewall rules for a ${role} machine`)
}

/**
 * A machine's init script, which Mason runs as root once the machine
 * answers: no package upgrades under a run (an unattended upgrade restarts
 * Postgres and the API mid-run), then the firewall.
 */
export function initScriptOf(rules) {
  return [
    '#!/bin/bash',
    'set -euo pipefail',
    'systemctl disable --now apt-daily.timer apt-daily-upgrade.timer unattended-upgrades.service || true',
    ...rules,
    ''
  ].join('\n')
}

/** The full commit a ref names on GitHub; a full commit is taken as it is. */
export async function resolveRef(exec, ref) {
  if (/^[0-9a-f]{40}$/.test(ref)) return ref
  const listed = await exec('git', ['ls-remote', REPOSITORY, ref, `${ref}^{}`])
  if (listed.code !== 0)
    throw new Error(
      `could not ask GitHub about ${ref}: ${listed.stderr.trim()}`
    )
  const rows = listed.stdout
    .split('\n')
    .map(line => line.split('\t'))
    .filter(([sha, name]) => sha != null && name != null)
  const pick = [`refs/tags/${ref}^{}`, `refs/heads/${ref}`, `refs/tags/${ref}`]
    .map(name => rows.find(row => row[1] === name))
    .find(row => row != null)
  if (pick == null)
    throw new Error(
      `teamstation has no branch or tag ${ref}; give one, or a full commit`
    )
  return pick[0]
}

// ---- The machine's side ------------------------------------------------------------

/** The server's settings, every key one the ref's serverConfigSchema.ts names. */
/** The issuer whose app links a development build's server carries. */
export const DEVELOP_ISSUER = 'https://develop.teamstation.app'

export function serverConfigOf(
  { site, space, role, dbPassword, secrets, sections },
  appLinksData = loadAppLinks()
) {
  return {
    listenHost: '127.0.0.1',
    listenPort: API_PORT,
    clusterWorkers: 2,
    databaseUrl: `postgres://${role}:${encodeURIComponent(dbPassword)}@127.0.0.1:${PG_PORT}/teamstation`,
    redis: { url: 'redis://127.0.0.1:6379' },
    workDir: SERVER.work,
    mediaDir: SERVER.media,
    space: {
      endpoint: space.endpoint,
      region: space.region,
      bucket: space.name,
      accessKeyId: space.accessKeyId,
      secretAccessKey: space.secretAccessKey
    },
    sessionSecret: secrets.session,
    mediaSecret: secrets.media,
    deviceEventControlSecret: secrets.deviceEventControl,
    primaryUrlOverride: site,
    corsOrigins: [`https://${site}`],
    sentry: { dsn: '', environment: 'e2e-stack' },
    // A stack holds only invented data: the ref's fixtures run against it, and
    // its test settings (such as a world's rate limit scale) are read.
    testSettings: true,
    // Chat history recovery and fresh keys, which the messaging specs exercise
    // as the old local stack (legacyStack.ts) had them on.
    chatHistoryRecoveryEnabled: true,
    live: { enabled: true, bindHost: '0.0.0.0', port: RTMP_PORT },
    // The e2e builds are TeamStation Develop and TeamStation TV builds, which name
    // develop's origin as their app: this server signs them in as a development seat does.
    appLinks: appLinksBlock(appLinksData, DEVELOP_ISSUER),
    // A stack's brought-up services' sections (serviceSections), with the caller's keys. Others have none here, and the ref's stand-ins.
    ...(sections ?? {})
  }
}

/**
 * The Caddyfile: the stress node's API and site snippets, which are
 * production's, on this server's paths. `upstream` is the API's port, or the
 * fault server's, which then also answers its control routes under /__e2e/
 * and serves the pages stand-in at `pagesSite`, pages.<name>.<stack domain>.
 * Through the fault server, `services` the stack is brought up with add their
 * routes: stack-builds sends /__e2e/builds* and /__e2e/serve to the builder
 * and serves the site from the builder's /srv/e2e/web; log-collector sends
 * the collector's two ingest paths to it. No services, no change.
 */
export function caddyfileOf(
  site,
  upstream = API_PORT,
  stressCaddyfile = readFileSync(
    new URL('./caddy.snippets', import.meta.url),
    'utf8'
  ),
  publisher = null,
  pagesSite = pagesSiteOf(site.split('.')[0]),
  deployCaddyfile = readFileSync(
    new URL('./caddy.snippets', import.meta.url),
    'utf8'
  ),
  services = []
) {
  const faulted = upstream === FAULT_PORT
  const builds = faulted && broughtUpWith(services).includes(STACK_BUILDS)
  const logs = faulted && broughtUpWith(services).includes(LOG_COLLECTOR)
  const to = (path, port) => `	handle ${path} {
		reverse_proxy 127.0.0.1:${port}
	}
`
  // The builder's routes beside the restarter's; the collector's ahead of the API's /api/* (handle blocks run in order).
  const added =
    (builds
      ? to(`${BUILDS_ROUTE}*`, BUILDER_PORT) + to(SERVE_ROUTE, BUILDER_PORT)
      : '') +
    (logs
      ? `	@e2eLogs path /ingest/* /api/*/envelope /api/*/envelope/
	handle @e2eLogs {
		request_body {
			max_size 256KB
		}
		reverse_proxy 127.0.0.1:${COLLECTOR_PORT}
	}
`
      : '')
  const snippet = (name, from = stressCaddyfile, which = 'stress') => {
    const found = new RegExp(`^\\(${name}\\) \\{$[\\s\\S]*?^\\}$`, 'm').exec(
      from
    )
    if (found == null)
      throw new Error(`the ${which} Caddyfile has no (${name}) snippet`)
    return found[0]
  }
  const replay =
    publisher == null
      ? ''
      : `	handle /__e2e/publishers* {
		reverse_proxy ${publisher}
	}
`
  // The restart-api and store routes go to the restarter, ahead of the fault server's other routes.
  const control =
    (upstream === FAULT_PORT
      ? `	handle /__e2e/restart-api {
		reverse_proxy 127.0.0.1:${RESTART_PORT}
	}
	handle /__e2e/store {
		reverse_proxy 127.0.0.1:${RESTART_PORT}
	}
${added}`
      : '') +
    replay +
    (upstream === FAULT_PORT
      ? `	handle /__e2e/* {
		reverse_proxy 127.0.0.1:${FAULT_PORT}
	}
`
      : '')
  // The pages stand-in's site: pages.<name>.<stack domain>, on 443, to the fault server, which tells it by the header.
  const pages =
    upstream === FAULT_PORT
      ? `
${pagesSite} {
	# Its certificate comes by the HTTP challenge on 80 too, and is kept with the name's.
	tls {
		issuer acme {
			disable_tlsalpn_challenge
		}
	}
	reverse_proxy 127.0.0.1:${FAULT_PORT} {
		header_up X-E2E-Site pages
	}
}
`
      : ''
  return `# An e2e stack's Caddy configuration, written by pool.mjs.
{
	log {
		output file ${SERVER.caddyLog}
	}
	key_type rsa2048
	preferred_chains {
		root_common_name "ISRG Root X1"
	}
}

${snippet('securityHeaders')}

${snippet('teamstationApi')}

${snippet('teamstationSite')}

${snippet('siteAppLinkPaths', deployCaddyfile, 'deploy')}

${site} {
	import securityHeaders "max-age=31536000; includeSubDomains"
	# The certificate comes by the HTTP challenge on 80, which ufw admits from anywhere.
	tls {
		issuer acme {
			disable_tlsalpn_challenge
		}
	}
${control}	import teamstationApi ${upstream} ${SERVER.media}
	# The app-link paths (the app's site association files, /tv-login, an issued sign-in link) go to the server, as on a production site.
	import siteAppLinkPaths ${upstream}
	import teamstationSite ${builds ? `${SERVER.root}/web` : `${SERVER.app}/dist`}
}
${pages}`
}

/** A systemd unit for the API, the ingest or the fault server, its output appended to a log file the harness reads through mason ssh on the machine. */
export function unitOf({
  description,
  entry,
  log,
  ingest = false,
  environmentFile,
  environment = {}
}) {
  return `[Unit]
Description=${description}
After=network-online.target postgresql.service valkey-server.service
Wants=network-online.target

[Service]
Type=simple
User=teamstation
Group=teamstation
WorkingDirectory=${SERVER.app}
${environmentFile == null ? '' : `EnvironmentFile=${environmentFile}\n`}${Object.entries(
    environment
  )
    .map(([name, value]) => `Environment=${name}=${value}\n`)
    .join('')}ExecStart=/opt/node/bin/node ${entry}
Restart=on-failure
RestartSec=5
UMask=0027
StandardOutput=append:${log}
StandardError=inherit
${ingest ? 'KillMode=control-group\n' : ''}OOMPolicy=continue
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=${SERVER.root}

[Install]
WantedBy=multi-user.target
`
}

/**
 * The restarter's unit: root's, as it restarts the API's unit and stops and
 * starts Valkey's, serving POST /__e2e/restart-api and /__e2e/store with the
 * fault token (restarter.mjs).
 */
export function restarterUnitOf() {
  return `[Unit]
Description=TeamStation e2e restart-api route
After=network-online.target teamstation-e2e-faults.service
Wants=network-online.target

[Service]
Type=simple
ExecStart=/opt/node/bin/node ${RESTARTER.file} --listen 127.0.0.1:${RESTART_PORT} --token-file ${SERVER.faultToken} --unit teamstation --health http://127.0.0.1:${API_PORT}/api/v1/health
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true

[Install]
WantedBy=multi-user.target
`
}

/** The build environment the deploy script exports, which the builder's builds need too: cargo for the chat crypto and scheduler WebAssembly and the Node addon. */
export const BUILD_ENVIRONMENT = {
  RUSTUP_HOME: '/opt/rust/rustup',
  CARGO_HOME: '/opt/rust/cargo',
  HOME: '/root',
  PATH: '/opt/rust/cargo/bin:/opt/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
}

/**
 * The builder's unit: root's, as the deploy's builds are (/opt/rust is
 * root's), in the deploy's build environment, with no ProtectHome, so rustup
 * and npm may write under /root. Its builds take `dsn` as their
 * TS_SENTRY_DSN, the one the stack's own build.web had (none without
 * log-collector).
 */
export function builderUnitOf({ sha, dsn }) {
  return `[Unit]
Description=TeamStation e2e stack builds
After=network-online.target teamstation-e2e-faults.service
Wants=network-online.target

[Service]
Type=simple
Environment=${Object.entries(BUILD_ENVIRONMENT)
    .map(([name, value]) => `${name}=${value}`)
    .join(' ')}
ExecStart=/opt/node/bin/node ${BUILDER.file} --listen 127.0.0.1:${BUILDER_PORT} --token-file ${SERVER.faultToken} --root ${SERVER.root} --app ${SERVER.app} --repository ${REPOSITORY} --sha ${sha} --unit teamstation --health http://127.0.0.1:${API_PORT}/api/v1/health --api-log ${SERVER.serverLog}${dsn == null || dsn === '' ? '' : ` --dsn ${dsn}`}
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
`
}

const heredoc = (marker, text) =>
  `<<'${marker}'\n${text.endsWith('\n') ? text : `${text}\n`}${marker}`

/**
 * A brought-up service's `start`, inside the fault server's block: its unit,
 * written by its `prepare`, started; its health waited on; and only then its
 * name added to E2E_RUNNING, read always as `${E2E_RUNNING:-}`, since the
 * script runs under `set -u` and nothing sets it before the first start.
 */
export const startText = ({ title, unit, health, name }) => `  step "${title}"
  systemctl daemon-reload
  systemctl enable --now ${unit}
  healthy ${health} || { journalctl -u ${unit} -n 30 --no-pager; exit 1; }
  E2E_RUNNING="\${E2E_RUNNING:-} ${name}"
`

/** viewport-probe's prepare: the probe pages written into the web build just made, before the deploy gives the checkout to the service user. */
export const VIEWPORT_PROBE_PREPARE = `step "viewport-probe: the probe pages in the web build"
node e2e/fixtures/viewportProbe/stage.mjs dist
`
/** viewport-probe's start: its scoring page must name the recorder, which the app's own index.html does not; only then is the service reported. */
export const VIEWPORT_PROBE_START = `  step "the viewport probe pages"
  grep -qs '/viewportProbe/surface\\.js' dist/viewportProbe/scoring.html || { echo "viewport-probe: dist/viewportProbe/scoring.html is not the probe's page" >&2; exit 1; }
  E2E_RUNNING="\${E2E_RUNNING:-} ${VIEWPORT_PROBE}"
`

/** stack-builds' prepare: the served web root (the ref's dist until a serve moves it), the builds' directory, the builder and its unit. */
export const stackBuildsPrepare = ({
  sha,
  dsn
}) => `step "stack-builds: the served web root, the builds' directory and the builder"
ln -sfn ${SERVER.app}/dist ${SERVER.root}/web
install -d -m 0750 -o teamstation -g teamstation ${SERVER.root}/builds
install -d -o root -g root -m 0755 $(dirname ${BUILDER.file})
cat >${BUILDER.file} ${heredoc('BUILDER', BUILDER.source)}
chmod 0644 ${BUILDER.file}
cat >/etc/systemd/system/${BUILDER.unit}.service ${heredoc('UNIT', builderUnitOf({ sha, dsn }))}
`

/**
 * The program that writes the collector's two configs in the directory its
 * argument names: the stand-in's search.json, and the collector's
 * config.json (LogServerConfig), sharing a random password; the collector's
 * read token random too. Nothing is printed.
 */
export const collectorConfigProgram = site =>
  `const fs=require("fs"),c=require("crypto"),d=process.argv[1],p=c.randomBytes(16).toString("hex");` +
  `fs.writeFileSync(d+"/search.json",JSON.stringify({listen:"127.0.0.1:${SEARCH_PORT}",cert:d+"/search.crt",key:d+"/search.key",username:"e2e",password:p,dir:d+"/search"},null,2),{mode:0o640});` +
  `fs.writeFileSync(d+"/config.json",JSON.stringify({host:"127.0.0.1",port:${COLLECTOR_PORT},spool:d+"/spool/rows.jsonl",origins:${JSON.stringify([`https://${site}`])},projects:{"${LOG_PROJECT}":{app:"TS",environment:"development"},"${LOG_WEB_PROJECT}":{app:"TS web",environment:"development"}},readToken:c.randomBytes(24).toString("hex"),search:{url:"https://127.0.0.1:${SEARCH_PORT}/",username:"e2e",password:p,ca:fs.readFileSync(d+"/search.crt","utf8")}},null,2),{mode:0o640})`

/**
 * log-collector's prepare: the collector's bundle, its OpenSearch stand-in's
 * certificate (the collector takes only an https: store it can verify, so the
 * stand-in speaks TLS for 127.0.0.1), both configs, and the collector's unit.
 * The ref's fault server starts the stand-in when search.json is there.
 */
export const logCollectorPrepare =
  site => `step "log-collector: the collector, its OpenSearch stand-in's certificate and both configs"
npm run build.logs
install -d -o teamstation -g teamstation -m 2750 ${COLLECTOR.dir} ${COLLECTOR.dir}/spool ${COLLECTOR.dir}/search
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 30 -subj /CN=127.0.0.1 -addext subjectAltName=IP:127.0.0.1 -keyout ${COLLECTOR.dir}/search.key -out ${COLLECTOR.dir}/search.crt 2>/dev/null
node -e ${shellQuote(collectorConfigProgram(site))} ${COLLECTOR.dir}
chown -R teamstation:teamstation ${COLLECTOR.dir}
chmod -R g+rX,o-rwx ${COLLECTOR.dir}
cat >/etc/systemd/system/${COLLECTOR.unit}.service ${heredoc(
    'UNIT',
    unitOf({
      description: 'TeamStation e2e log collector',
      entry: COLLECTOR.entry,
      log: `${SERVER.logs}/collector.log`,
      environment: { TS_LOG_CONFIG: `${COLLECTOR.dir}/config.json` }
    })
  )}
`

/**
 * The deploy step of a stack brought up with services: their sections
 * (serviceSections) written over serverConfig.json, after stackConfig.ts
 * pointed it at the stand-ins, so real-dictation's dictation is back on xAI.
 * The sections go in on node's stdin through a quoted heredoc, never as an
 * argument, and nothing prints them. No sections, no step. A section `merge`
 * names (mergedSections: real-model's tess and recap) is merged key by key over the
 * one there, so the stand-in's other settings stay.
 */
export function serviceSectionsStep(sections = {}, merge = []) {
  const keys = Object.keys(sections)
  if (keys.length === 0) return ''
  const write =
    merge.length === 0
      ? 'Object.assign(c,JSON.parse(t))'
      : `const s=JSON.parse(t),m=${JSON.stringify(merge)};for(const k of Object.keys(s))c[k]=m.includes(k)&&c[k]!=null&&typeof c[k]==="object"?{...c[k],...s[k]}:s[k]`
  return `step "serverConfig.json's ${keys.join(', ')} for the services the stack is brought up with"
node -e 'let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{const fs=require("fs"),f="serverConfig.json",c=JSON.parse(fs.readFileSync(f,"utf8"));${write};fs.writeFileSync(f,JSON.stringify(c,null,2))})' ${heredoc('SECTIONS', JSON.stringify(sections))}
`
}

/**
 * The deploy script's Postgres step: the cluster on `PG_PORT`, listening on
 * localhost alone, with the role and the analytics reader admitted from
 * 127.0.0.1. Every client off the machine arrives there through
 * `mason ssh --forward`, whose SSH carries the traffic, so no certificate is
 * made. Then the role, the database and its extensions.
 */
export function postgresSection({ site, role, dbPassword, readerPassword }) {
  const pg = `/etc/postgresql/18/main`
  const reader = readerOf(role)
  return `step "postgres on ${PG_PORT}, localhost only, for ${site}"
cat >${pg}/conf.d/e2e.conf ${heredoc(
    'CONF',
    `port = ${PG_PORT}
listen_addresses = 'localhost'
ssl = off
password_encryption = 'scram-sha-256'`
  )}
cat >${pg}/pg_hba.conf ${heredoc(
    'HBA',
    `local   all          postgres                    peer
host    teamstation  ${role}  127.0.0.1/32       scram-sha-256${
      readerPassword == null
        ? ''
        : `
host    teamstation  ${reader}  127.0.0.1/32  scram-sha-256`
    }`
  )}
# The cluster's own file names the port as well, which Debian's psql and pg_ctlcluster read.
sed -i "s/^port = .*/port = ${PG_PORT}/" ${pg}/postgresql.conf
systemctl restart postgresql@18-main
for i in $(seq 1 90); do
  pg_isready -q -h 127.0.0.1 -p ${PG_PORT} && break
  [ "$i" = 90 ] && { echo "postgres did not start on ${PG_PORT}" >&2; tail -n 20 /var/log/postgresql/postgresql-18-main.log >&2; exit 1; }
  sleep 1
done
runuser -u postgres -- psql -X -q -p ${PG_PORT} -v ON_ERROR_STOP=1 ${heredoc(
    'SQL',
    `create role ${role} login password '${dbPassword}';
create database teamstation owner ${role};
\\c teamstation
create extension if not exists pg_trgm;
create extension if not exists pgcrypto;
create extension if not exists citext;`
  )}
`
}

/** The commit's own Rust toolchain, which its native builds need. */
const RUST_TOOLCHAIN =
  'if [ -d crates/chat-crypto ]; then (cd crates/chat-crypto && rustup toolchain install --no-self-update); fi'

/**
 * What root runs on the machine. It arrives on ssh's stdin and is written to a
 * file of root's alone before it runs, so no secret is ever an argument, and
 * it prints no secret: no `set -x`.
 */
export function deployScript({
  site,
  pagesSite = pagesSiteOf(site.split('.')[0]),
  ref,
  sha,
  stamp,
  role,
  dbPassword,
  readerPassword,
  faultToken,
  serverConfig,
  caddyfiles,
  publisherIp,
  sections,
  services = [],
  mediaBucket,
  // The signed URLs of the commit's kept build (appBuild.mjs), `{ get, put }`; without them the stack makes its own.
  appBuild,
  restarter = RESTARTER.source
}) {
  // The analytics reader: a role of its own that may read analytics.events alone, as TeamStation's AnalyticsReader checks before each query.
  const reader = readerOf(role)
  // The brought-up services' own steps (BROUGHT_UP), each rendered with what the deploy knows; none without services.
  const render = { site, sha, services }
  const entries = broughtUpWith(services).map(service => BROUGHT_UP[service])
  const prepares = entries.map(entry => entry.prepare?.(render) ?? '').join('')
  const starts = entries.map(entry => entry.start?.(render) ?? '').join('')
  const webEnv = Object.entries(webEnvOf(services, render))
    .map(([name, value]) => ` ${name}=${shellQuote(value)}`)
    .join('')
  // The services the stack supplies: what the ref's fault server names (mail capture, push capture, …), dictation-model when its
  // stand-ins answer dictation, each service the stack is brought up with, and each service whose start step saw it ready.
  const servicesLine = `  # The services the stack supplies: what the ref's fault server names (mail capture, push capture, …), dictation-model when its stand-ins answer dictation, and each service the stack is brought up with.
  echo "services: $(curl -fsS --max-time 5 http://127.0.0.1:${FAULT_PORT}/__e2e/health | E2E_RUNNING="\${E2E_RUNNING:-}" node -e ${shellQuote(servicesProgram)})"
`
  const versionLine = `VERSION="$(node -p 'require("./package.json").version')-e2e-${stamp}-${sha.slice(0, 7)}"`
  const mediaOriginsLines = `MEDIA_ORIGINS=""
if [ -f src/deploy/mediaOrigins.mjs ]; then MEDIA_ORIGINS="$(node src/deploy/mediaOrigins.mjs serverConfig.json)"; fi
echo "media origins: $MEDIA_ORIGINS"`
  return `set -euo pipefail
# The script itself arrived under umask 077; what it writes is for the services to read.
umask 022
export DEBIAN_FRONTEND=noninteractive
export RUSTUP_HOME=/opt/rust/rustup CARGO_HOME=/opt/rust/cargo
export PATH=/opt/rust/cargo/bin:/opt/node/bin:$PATH
step() { printf '== %s\\n' "$*"; }

# A fresh machine's first boot is still settling when ssh first answers.
cloud-init status --wait >/dev/null 2>&1 || true

step "the firewall"
# ufw came up from the machine's init script; the publisher's cameras send RTMP from its own address.
${publisherIp == null ? '' : `ufw allow proto tcp from ${validIp(publisherIp)} to any port ${RTMP_PORT}\n`}ufw status verbose | sed -n '1,3p'

step "users and directories"
id teamstation >/dev/null 2>&1 || useradd --system --home-dir ${SERVER.root} --shell /usr/sbin/nologin teamstation
for dir in ${SERVER.root} ${SERVER.media} ${SERVER.work} ${SERVER.logs}; do install -d -o teamstation -g teamstation -m 2750 "$dir"; done
touch ${SERVER.serverLog} ${SERVER.ingestLog} ${SERVER.faultsLog}
chown teamstation:teamstation ${SERVER.serverLog} ${SERVER.ingestLog} ${SERVER.faultsLog}
chmod 0640 ${SERVER.serverLog} ${SERVER.ingestLog} ${SERVER.faultsLog}
install -d -o root -g teamstation -m 0750 $(dirname ${SERVER.faultToken})
printf '%s' ${shellQuote(faultToken)} >${SERVER.faultToken}
chown root:teamstation ${SERVER.faultToken}
chmod 0640 ${SERVER.faultToken}
# The fault server seeds worlds on the stack's own database (POST /__e2e/seed).
printf 'DATABASE_URL=%s\\n' ${shellQuote(`postgres://${role}:${encodeURIComponent(dbPassword)}@127.0.0.1:${PG_PORT}/teamstation`)} >${SERVER.faultsEnv}
${
  mediaBucket == null
    ? ''
    : `# The dev Space's bucket, where the ref's stack-media catalogue (e2e/faults/stackMedia.json, which names no bucket) is public.
printf 'E2E_MEDIA_BUCKET=%s\\n' ${shellQuote(validBucket(mediaBucket))} >>${SERVER.faultsEnv}
`
}chown root:teamstation ${SERVER.faultsEnv}
chmod 0640 ${SERVER.faultsEnv}

${postgresSection({ site, role, dbPassword, readerPassword })}
step "teamstation at ${sha}"
git init -q ${SERVER.app}
git -C ${SERVER.app} remote add origin ${REPOSITORY}
git -C ${SERVER.app} fetch -q --depth 1 origin ${sha}
git -C ${SERVER.app} checkout -q FETCH_HEAD
cd ${SERVER.app}
cat >serverConfig.json ${heredoc('CONFIG', JSON.stringify(serverConfig, null, 2))}
chmod 0640 serverConfig.json
# A ref with the fault server runs it, and its Places stand-in, in front of the API.
FAULTS=no
if [ -f e2e/faults/server.ts ]; then
  FAULTS=yes
  node -e 'const f="serverConfig.json",c=JSON.parse(require("fs").readFileSync(f,"utf8"));c.googlePlaces={apiKey:"stub",baseUrl:"http://127.0.0.1:${PLACES_PORT}"};require("fs").writeFileSync(f,JSON.stringify(c,null,2))'
  # A ref whose schema names jev ranks search through the Jev stand-in on the Places listener.
  if grep -q '^[[:space:]]*jev:' src/server/serverConfigSchema.ts; then
    node -e 'const f="serverConfig.json",c=JSON.parse(require("fs").readFileSync(f,"utf8"));c.jev={baseUrl:"http://127.0.0.1:${PLACES_PORT}"};require("fs").writeFileSync(f,JSON.stringify(c,null,2))'
  fi
fi
echo "faults: $FAULTS"
${
  readerPassword == null
    ? ''
    : `# A ref whose schema names analyticsReaderUrl reads analytics through the stack's own reader role, made after migrations.
READER=no
if grep -q '^[[:space:]]*analyticsReaderUrl:' src/server/serverConfigSchema.ts; then
  READER=yes
  node -e 'const f="serverConfig.json",c=JSON.parse(require("fs").readFileSync(f,"utf8"));c.analyticsReaderUrl=process.argv[1];require("fs").writeFileSync(f,JSON.stringify(c,null,2))' ${shellQuote(`postgres://${reader}:${encodeURIComponent(readerPassword)}@127.0.0.1:${PG_PORT}/teamstation`)}
fi
`
}
step "npm ci"
npm ci --no-audit --fund=false --loglevel=error
# A ref whose fault server hosts more stand-ins points the server at them itself.
if [ "$FAULTS" = yes ] && [ -f e2e/faults/stackConfig.ts ]; then
  step "serverConfig.json pointed at the ref's stand-ins"
  node -r sucrase/register e2e/faults/stackConfig.ts serverConfig.json --places 127.0.0.1:${PLACES_PORT}
fi
${serviceSectionsStep(sections, mergedSections(services))}step "serverConfig.json against the ref's schema"
node -r sucrase/register -e '
const { asServerConfig } = require("./src/server/serverConfigSchema")
const config = JSON.parse(require("fs").readFileSync("serverConfig.json", "utf8"))
const unknown = Object.keys(config).filter(key => !(key in asServerConfig.shape))
if (unknown.length > 0) { console.error("serverConfig.json keys the schema does not name: " + unknown.join(", ")); process.exit(1) }
asServerConfig(config)'
${appBuild == null ? `${RUST_TOOLCHAIN}\n` : ''}
step "ffmpeg"
if [ -f scripts/testTools.mjs ] && grep -q "$(cat /opt/ffmpeg/sha256)" scripts/testTools.mjs; then
  install -d .test-tools && cp -a /opt/ffmpeg .test-tools/ffmpeg
fi
if [ -f scripts/testTools.mjs ]; then
  node scripts/testTools.mjs ffmpeg --server-config >/dev/null
else
  node -e 'const f="serverConfig.json",c=JSON.parse(require("fs").readFileSync(f,"utf8"));c.ffmpegPath="/opt/ffmpeg/bin/ffmpeg";require("fs").writeFileSync(f,JSON.stringify(c,null,2))'
fi
FFMPEG=$(node -p 'require("./serverConfig.json").ffmpegPath')
encoders=$("$FFMPEG" -hide_banner -encoders)
decoders=$("$FFMPEG" -hide_banner -decoders)
grep -q libx265 <<<"$encoders" || { echo "$FFMPEG has no libx265" >&2; exit 1; }
grep -qw hevc <<<"$decoders" || { echo "$FFMPEG decodes no HEVC" >&2; exit 1; }

${
  appBuild == null
    ? `step "npm run build"
${versionLine}
# The build number is the deploy's whole version, as deploy.sh makes it: a web release names it, and the log collector keeps a version only when it starts with a digit.
TS_BUILD_INFO=$(node -e 'const [buildNumber, ref, sha] = process.argv.slice(1); process.stdout.write(JSON.stringify({ app: "TeamStation", version: require("./package.json").version, buildNumber, branch: ref, commit: sha, builtAt: new Date().toISOString() }))' "$VERSION" ${shellQuote(ref)} ${sha})
export TS_BUILD_INFO
npm run build
step "npm run build.web"
${mediaOriginsLines}
TS_MEDIA_ORIGINS="$MEDIA_ORIGINS"${webEnv} npm run build.web
`
    : `${versionLine}
${mediaOriginsLines}
${appBuildStep({ sha, get: appBuild.get, toolchain: RUST_TOOLCHAIN })}`
}${prepares}printf '{"version": "%s", "commit": "%s", "deployedAt": "%s"}\\n' "$VERSION" ${sha.slice(0, 7)} "$(date -Iseconds)" >build.json
chown -R teamstation:teamstation ${SERVER.app}
chmod -R g+rX,o-rwx ${SERVER.app}

step "migrate"
runuser -u teamstation -- env "PATH=$PATH" npm run -s migrate -- up
${
  readerPassword == null
    ? ''
    : `if [ "$READER" = yes ]; then
  step "the analytics reader"
  # Login, no inherit, no TEMP on the database, SELECT on analytics.events and nothing else: what AnalyticsReader checks.
  runuser -u postgres -- psql -X -q -p ${PG_PORT} -d teamstation -v ON_ERROR_STOP=1 ${heredoc(
    'SQL',
    `create role ${reader} login noinherit password '${readerPassword}';
revoke temp on database teamstation from public;
grant usage on schema analytics to ${reader};
grant select on analytics.events to ${reader};`
  )}
fi
`
}
step "the API and the ingest"
# TS_E2E_WORKER_HEADER: each scoreboard socket's upgrade names the API worker holding it (x-teamstation-worker), which the two-worker scenarios read.
cat >/etc/systemd/system/teamstation.service ${heredoc('UNIT', unitOf({ description: 'TeamStation e2e API', entry: 'lib/server/index.js', log: SERVER.serverLog, environment: { TS_E2E_WORKER_HEADER: '1' } }))}
cat >/etc/systemd/system/teamstation-ingest.service ${heredoc(
    'UNIT',
    unitOf({
      description: 'TeamStation e2e live ingest',
      entry: 'lib/server/ingest/main.js',
      log: SERVER.ingestLog,
      ingest: true
    })
  )}
systemctl daemon-reload
systemctl enable --now teamstation teamstation-ingest
healthy() { for _ in $(seq 1 90); do curl -fsS --max-time 3 "$1" >/dev/null 2>&1 && return 0; sleep 2; done; return 1; }
healthy http://127.0.0.1:${API_PORT}/api/v1/health || { journalctl -u teamstation -n 30 --no-pager; tail -n 30 ${SERVER.serverLog}; exit 1; }
healthy http://127.0.0.1:${API_PORT + 1000}/health || { journalctl -u teamstation-ingest -n 30 --no-pager; tail -n 30 ${SERVER.ingestLog}; exit 1; }
if [ "$FAULTS" = yes ]; then
  step "the fault server and the Places stand-in"
  cat >/etc/systemd/system/teamstation-e2e-faults.service ${heredoc(
    'UNIT',
    unitOf({
      description: 'TeamStation e2e fault server',
      entry: `-r sucrase/register e2e/faults/server.ts --listen 127.0.0.1:${FAULT_PORT} --target http://127.0.0.1:${API_PORT} --places 127.0.0.1:${PLACES_PORT} --token-file ${SERVER.faultToken}`,
      log: SERVER.faultsLog,
      environmentFile: SERVER.faultsEnv
    })
  )}
  systemctl daemon-reload
  systemctl enable --now teamstation-e2e-faults
  healthy http://127.0.0.1:${FAULT_PORT}/__e2e/health || { journalctl -u teamstation-e2e-faults -n 30 --no-pager; tail -n 30 ${SERVER.faultsLog}; exit 1; }
${starts === '' ? servicesLine : ''}  step "the restart-api route"
  install -d -o root -g root -m 0755 $(dirname ${RESTARTER.file})
  cat >${RESTARTER.file} ${heredoc('RESTARTER', restarter)}
  chmod 0644 ${RESTARTER.file}
  cat >/etc/systemd/system/${RESTARTER.unit}.service ${heredoc('UNIT', restarterUnitOf())}
  systemctl daemon-reload
  systemctl enable --now ${RESTARTER.unit}
  healthy http://127.0.0.1:${RESTART_PORT}/health || { journalctl -u ${RESTARTER.unit} -n 30 --no-pager; exit 1; }
${starts === '' ? '' : `${starts}${servicesLine}`}fi

step "caddy"
if [ "$FAULTS" = yes ]; then
  cat >/etc/caddy/Caddyfile ${heredoc('CADDY', caddyfiles.faults)}
else
  cat >/etc/caddy/Caddyfile ${heredoc('CADDY', caddyfiles.direct)}
fi
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
usermod -aG teamstation caddy
# Validating as root opens the log file as root; Caddy runs as caddy.
install -d -o caddy -g caddy /var/log/caddy
chown -R caddy:caddy /var/log/caddy
if [ -f /root/caddy-certs.tgz ]; then
  install -d -o caddy -g caddy /var/lib/caddy/.local/share/caddy
  # An archive that does not unpack is dropped: Caddy then asks Let's Encrypt, as for a new name.
  if ! tar -xzf /root/caddy-certs.tgz -C /var/lib/caddy/.local/share/caddy; then
    echo "the kept certificates did not unpack; Caddy asks Let's Encrypt" >&2
    rm -f /root/caddy-certs.tgz
  fi
  chown -R caddy:caddy /var/lib/caddy/.local/share/caddy
fi
systemctl enable caddy
systemctl restart caddy
# Up to 10 minutes for a certificate: a kept one is ready at once, a new one waits on Let's Encrypt.
for i in $(seq 1 150); do
  curl -fsS --max-time 5 --resolve ${site}:443:127.0.0.1 https://${site}/api/v1/health >/dev/null 2>&1 && break
  [ "$i" = 150 ] && { echo "caddy has no certificate for ${site}" >&2; systemctl status caddy --no-pager -n 0 >&2 || true; tail -n 15 /var/log/caddy/caddy.log >&2; exit 1; }
  sleep 4
done
if [ "$FAULTS" = yes ]; then
  # The pages stand-in's certificate too, before the store is packed: any answer over TLS will do.
  for i in $(seq 1 150); do
    curl -sS -o /dev/null --max-time 5 --resolve ${pagesSite}:443:127.0.0.1 https://${pagesSite}/ >/dev/null 2>&1 && break
    [ "$i" = 150 ] && { echo "caddy has no certificate for ${pagesSite}" >&2; tail -n 15 /var/log/caddy/caddy.log >&2; exit 1; }
    sleep 4
  done
fi
${PACK_CERTIFICATES}
chmod 0600 /root/caddy-certs.tgz
step "deployed ${sha.slice(0, 7)}"
${appBuild == null ? '' : keepAppBuildStep({ put: appBuild.put })}`
}

/**
 * Sets the publisher machine up, on plain Ubuntu: Node, the replay server and
 * its one dependency from teamstation at `sha`, the fixtures checked by their
 * sha256, and the replay server's unit. It prints `publisher: yes`, or
 * `publisher: no` for a ref without the replay server at any of
 * PUBLISHER_PATHS. Piped to `bash -s`, so
 * the token is never on a command line.
 */
export function publisherScript({ sha, token, node, angles, stackIp }) {
  const raw = `https://raw.githubusercontent.com/TeamStationApp/teamstation/${sha}`
  const fetches = angles
    .map(
      angle =>
        `fixture ${shellQuote(angle.label)} ${shellQuote(angle.url)} ${angle.sha256}`
    )
    .join('\n')
  return `set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
step() { echo "== $*"; }
cloud-init status --wait >/dev/null 2>&1 || true
# No package upgrades under a run: an unattended upgrade re-executes systemd
# and restarts the replay server, which ends every camera. One already
# running is let finish first.
systemctl disable --now apt-daily.timer apt-daily-upgrade.timer unattended-upgrades.service || true
for _ in $(seq 1 120); do pgrep -f "unattended-upgrade|apt.systemd.daily|needrestart" >/dev/null || break; sleep 5; done
install -d -m 0755 ${PUBLISHER_DIR}/app ${PUBLISHER_DIR}/fixtures
# The replay server answers the stack's machine alone, at its public address.
${
  stackIp == null
    ? ''
    : `ufw allow proto tcp from ${validIp(stackIp)} to any port ${PUBLISHER_PORT}
`
}# The replay server and rtmpPublish.ts beside it: e2e/publisher/, else (a commit before the move) e2e/rigs/streaming/.
replay=""
for dir in ${PUBLISHER_PATHS.join(' ')}; do
  if curl -fsSL --retry 3 ${raw}/$dir/replayServer.ts -o ${PUBLISHER_DIR}/app/replayServer.ts; then replay=$dir; break; fi
done
if [ -z "$replay" ]; then
  echo "publisher: no"
  exit 0
fi
curl -fsSL --retry 3 ${raw}/$replay/rtmpPublish.ts -o ${PUBLISHER_DIR}/app/rtmpPublish.ts
step "node ${node}"
curl -fsSL --retry 3 https://nodejs.org/dist/v${node}/node-v${node}-linux-x64.tar.xz -o /tmp/node.tar.xz
install -d /opt/node
tar -xf /tmp/node.tar.xz -C /opt/node --strip-components=1
cd ${PUBLISHER_DIR}/app
printf '{"private":true}\n' >package.json
PATH=/opt/node/bin:$PATH npm install --no-audit --no-fund --loglevel=error sucrase@3.35.0 >/dev/null
step "the fixtures"
fixture() {
  curl -fsSL --retry 3 "$2" -o "${PUBLISHER_DIR}/fixtures/$1.flv"
  echo "$3  ${PUBLISHER_DIR}/fixtures/$1.flv" | sha256sum -c --quiet || { echo "the $1 fixture is not the one the manifest names" >&2; exit 1; }
}
${fetches}
step "the replay server"
id -u publisher >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin publisher
( umask 077; printf '%s' ${shellQuote(token)} >${PUBLISHER_DIR}/token )
chown publisher ${PUBLISHER_DIR}/token
cat >/etc/systemd/system/${PUBLISHER_UNIT}.service <<'UNIT'
[Unit]
Description=TeamStation e2e synthetic camera replay
After=network-online.target

[Service]
User=publisher
WorkingDirectory=${PUBLISHER_DIR}/app
ExecStart=/opt/node/bin/node -r sucrase/register replayServer.ts --fixtures ${PUBLISHER_DIR}/fixtures --token-file ${PUBLISHER_DIR}/token --port ${PUBLISHER_PORT} --host 0.0.0.0 --labels ${angles.map(angle => angle.label).join(',')}
Restart=on-failure

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now ${PUBLISHER_UNIT}
for i in $(seq 1 30); do
  curl -fsS --max-time 2 http://127.0.0.1:${PUBLISHER_PORT}/__e2e/health >/dev/null 2>&1 && break
  [ "$i" = 30 ] && { journalctl -u ${PUBLISHER_UNIT} -n 30 --no-pager >&2; exit 1; }
  sleep 1
done
echo "publisher: yes"
`
}

/** Makes the publisher machine, with the stack's labels and a public address, and answers it with that address. */
async function makePublisher(ctx, { ledger, ttlMinutes, initScript }) {
  const { resources } = ledger
  const name = `${ledger.id}-pub`
  resources.publisher = { name }
  save(ctx, ledger)
  const machine = await ctx.machines.make(
    requestOf({
      purpose: `${ledger.id}: the stack's synthetic cameras`,
      labels: [TAG, ledger.id, 'publisher'],
      ttlMinutes,
      size: PUBLISHER_SIZE,
      platform: platformOf(PUBLISHER_BASE),
      publicIp: true,
      initScript
    }),
    {
      say: ctx.say,
      onCreated: made => {
        resources.publisher.id = made.id
        save(ctx, ledger)
      }
    }
  )
  const ip = addressOf(machine)
  // A machine just `ready` may not answer the relay's first session yet.
  const host = ctx.remoteFor(machine.id)
  await host.waitForSsh()
  Object.assign(resources.publisher, { id: machine.id, ip })
  save(ctx, ledger)
  ctx.say(`publisher ${name} is up as ${machine.id}, at ${ip}`)
  return resources.publisher
}

/** Sets the publisher up; answers whether the ref has a replay server for it to run. */
async function setUpPublisher(
  ctx,
  { publisher, sha, token, devSpace, stackIp }
) {
  // makePublisher waited for its ssh.
  const host = ctx.remoteFor(publisher.id)
  const angles = anglesIn(JSON.parse(ctx.readFile(MANIFEST)), devSpace)
  const script = publisherScript({
    sha,
    token,
    node: imageConfig().node,
    angles,
    stackIp
  })
  const done = await host.ssh('bash -s', script)
  if (done.code !== 0)
    throw new Error(
      `the publisher's setup failed:\n${done.stdout.trim()}\n${done.stderr.trim()}`
    )
  return /^publisher: yes$/m.test(done.stdout)
}

// ---- Commands ------------------------------------------------------------------------

/** A pool name's address pair in Mason's listing, or undefined. */
const pairOf = (pairs, name) => pairs.find(pair => pair.name === siteOf(name))

/** The testing names Mason's address pairs hold (`<pool name>.<stack domain>`), lowest first: what a stack started without a name may take. */
export const namesOf = pairs =>
  stackPool().filter(name => pairOf(pairs, name) != null)

/** The lane label a name is taken with, as said in a reason. */
const withLabel = ctx =>
  ctx.addressLabel == null ? '' : ` labelled ${ctx.addressLabel}`

/** Why a pair is not free: held by its machine, or its state and Mason's reason. */
const heldBy = pair =>
  pair == null
    ? "not in Mason's address pool"
    : pair.machine != null
      ? `held by ${pair.machine}`
      : `${pair.state}${pair.reason == null ? '' : ` (${pair.reason})`}`

/** Why no stack started without a name can be: Mason lists no free testing name (with the lane label). */
export const noFreeName = (ctx, pairs) =>
  new Blocked(
    `mason-gap:address-pairs: no free address pair${withLabel(ctx)} on Mason for a stack started without a name (${namesOf(
      pairs
    )
      .map(name => `${name} ${heldBy(pairOf(pairs, name))}`)
      .join('; ')}); give one (--name, a sweep's --names), or take one down`
  )

/**
 * What every command works from. `deps.machines` is the Mason client
 * (machines.mjs), else one made from `deps.mason` (`{ url, key }`) at its
 * first use, so a command that fails before reaching Mason says why: every
 * caller passes the Mason target's (machines.mjs masonFor).
 * `deps.remoteFor(id)` is a machine's ssh (remote.mjs). `deps` stands in for
 * the clock and this machine in tests.
 */
export function contextOf(deps = {}) {
  const env = deps.env ?? process.env
  const print = deps.say ?? (line => process.stdout.write(`${line}\n`))
  const exec = deps.exec ?? execFile
  let made
  const client = () =>
    (made ??=
      deps.machines ??
      masonMachines({
        ...(deps.mason ?? {}),
        ...(deps.sleep == null ? {} : { sleep: deps.sleep }),
        pollMs: deps.pollMs ?? 5000
      }))
  // mason ssh and scp ask the relay with the key and URL the machines are made with.
  const relayEnv = relayEnvOf(deps.mason)
  // The runs directory is the runner setting `runsDir` when the caller passes it.
  const dirs = {
    ...dirsOf(env),
    ...(deps.runsDir == null ? {} : { runs: deps.runsDir })
  }
  // mason ssh and scp run under the caller's run's Mason homes (`masonHomes`), else, made when first asked, this context's own
  // under a directory of its own in the runs directory: never ~/.mason (mason.mjs runMasonHomes).
  let homes = deps.masonHomes
  const homesOf = () => {
    if (homes == null) {
      mkdirSync(dirs.runs, { recursive: true })
      homes = runMasonHomes({
        scratch: mkdtempSync(join(dirs.runs, 'stacks-')),
        env
      })
    }
    return homes
  }
  const askSpace = testingSpaceOf({
    env,
    key: deps.testingSpaceKey,
    makeSpace: deps.spaceClient,
    fetchFn: deps.fetchFn
  })
  // One client for the certificates and the kept builds; one that could not be made is asked for again.
  let madeSpace
  const space = async () => {
    madeSpace ??= askSpace()
    try {
      return await madeSpace
    } catch (error) {
      madeSpace = undefined
      throw error
    }
  }
  return {
    env,
    dirs,
    machines: new Proxy({}, { get: (_, property) => client()[property] }),
    // The lane label a stack started without a name takes its pair with (config.mjs addressPairLabel), if any.
    addressLabel:
      deps.addressLabel == null || deps.addressLabel === ''
        ? undefined
        : deps.addressLabel,
    exec,
    remoteFor:
      deps.remoteFor ??
      (id =>
        remote(id, {
          exec,
          homes: homesOf(),
          ...(relayEnv == null ? {} : { env: relayEnv })
        })),
    say: line => print(hide(line)),
    now: () => deps.now ?? new Date(),
    clock: deps.clock ?? (() => Date.now()),
    pollMs: deps.pollMs ?? 5000,
    sleep: deps.sleep ?? sleep,
    confirmTries: deps.confirmTries ?? 24,
    alive: deps.alive ?? pidAlive,
    // A sweep's stacks share its process: each one's ledger counts as live to the others' reaps.
    ownLive: deps.ownLive === true,
    host: deps.hostname ?? hostname(),
    pid: deps.pid ?? process.pid,
    readFile: deps.readFile ?? (file => readFileSync(file, 'utf8')),
    fetchFn: deps.fetchFn ?? fetch,
    // Where each name's certificate archive is kept: the testing Space, else TS_E2E_CERTIFICATES's directory (certStore.mjs).
    certificates: deps.certificates ?? certificateStoreOf({ env, space }),
    // The builds earlier stacks kept, by commit, in the testing Space (appBuild.mjs).
    appBuilds: deps.appBuilds ?? appBuildStore(space)
  }
}

/**
 * The testing Space's client, for the certificate store and the kept builds: with `key` (the
 * caller's `testingSpace` testing secret, or a function answering it) when
 * there is one, else with Mason's `testingSpace`, fetched from the Mason
 * target `env` names. Answers a function, asked when the store is first used.
 */
export function testingSpaceOf({
  env = process.env,
  key,
  makeSpace = spaceClient,
  fetchFn
}) {
  return async () => {
    let value = typeof key === 'function' ? await key() : key
    if (value == null) {
      // Imported here: testingSecrets.mjs imports this module.
      const { testingSecretsFor } = await import('../testingSecrets.mjs')
      value = (
        await testingSecretsFor({
          names: ['testingSpace'],
          resolveTarget: () => masonTarget({ env }),
          ...(fetchFn == null ? {} : { fetchFn })
        })
      ).testingSpace
    }
    return makeSpace({ key: spaceKeyOf(value), space: testingSpace() })
  }
}

/** The run's label: `teamstation-` and the stack id, which for an unlabelled id is the old `teamstation-e2e-stack-<stamp>`. */
export const runTagOf = id => `teamstation-${id}`

const save = (ctx, ledger) =>
  writePrivate(filesOf(ctx.dirs, ledger.id).ledger, ledger)

/** How many seconds `claimStackId` steps on before it gives up. */
export const CLAIM_TRIES = 5

/**
 * The ledger `make(id, stamp)` builds, written as a new file, so its id is
 * this run's alone. The stamp is to the second, and two runs started in one
 * second would otherwise share an id and its Space, and the later one's
 * failed `up` would take the earlier one's stack down. An id whose ledger or
 * handle is already there is another run's: the next second's is tried,
 * CLAIM_TRIES times.
 */
export async function claimStackId(ctx, label, make) {
  for (let tries = 0; ; tries++) {
    const stamp = stampOf(ctx.now())
    const id = stackId(label, stamp)
    const files = filesOf(ctx.dirs, id)
    if (!existsSync(files.handle)) {
      const ledger = make(id, stamp)
      mkdirSync(dirname(files.ledger), { recursive: true, mode: 0o700 })
      try {
        writeFileSync(files.ledger, `${JSON.stringify(ledger, null, 2)}\n`, {
          flag: 'wx',
          mode: 0o600
        })
        return ledger
      } catch (error) {
        if (error.code !== 'EEXIST') throw error
      }
    }
    if (tries + 1 >= CLAIM_TRIES)
      throw new Error(
        `no free stack id: ${id} and the ${tries} before it are other runs'`
      )
    ctx.say(`${id} is another run's; trying the next second's`)
    await (ctx.sleep ?? sleep)(1000 - (ctx.now().getTime() % 1000) + 5)
  }
}

/** What `up` says when it is not given the dev Space. */
export const DEV_SPACE_NEEDED =
  "a pool stack needs the dev Space that holds e2e-fixtures/synthetic: --dev-space <bucket>/<region>, else Mason's DEV_SPACE testing secret"

/**
 * The dev Space a pool stack's fixtures are in, `{ bucket, region }`:
 * `given` (--dev-space's), else the `devSpace` testing secret (Mason's
 * DEV_SPACE, `<bucket>/<region>`), else undefined. A secret that is not
 * `<bucket>/<region>` is Blocked without its value.
 */
export function devSpaceFrom(given, secrets = {}) {
  if (given != null) return given
  if (secrets.devSpace == null) return undefined
  try {
    return parseDevSpace(String(secrets.devSpace).trim())
  } catch {
    throw new Blocked(
      "Mason's DEV_SPACE testing secret is not <bucket>/<region>"
    )
  }
}

/** `--ref`, `--name`, `--bench-ip`, `--size` and `--dev-space`. */
export function parseUpArgs(argv) {
  const known = new Set([
    '--ref',
    '--name',
    '--bench-ip',
    '--size',
    '--dev-space'
  ])
  const values = {}
  for (let i = 0; i < argv.length; i++) {
    if (!known.has(argv[i]) || argv[i + 1] == null) {
      throw new Error(
        `up takes --ref <ref>, --name <pool name>, --bench-ip <address>, --size <slug or NxGB> and --dev-space <bucket>/<region> (else Mason's DEV_SPACE), not ${argv[i]}`
      )
    }
    values[argv[i]] = argv[++i]
  }
  const name = values['--name']
  if (name != null && !stackPool().includes(name))
    throw new Error(
      `--name is one of ${stackPool()[0]} … ${stackPool().at(-1)}, not ${name}`
    )
  const size = values['--size'] ?? SIZE
  sizeOf(size)
  return {
    ref: values['--ref'] ?? DEFAULT_REF,
    name,
    benchIp: values['--bench-ip'],
    size,
    ...(values['--dev-space'] == null
      ? {}
      : { devSpace: devSpaceFlag(values['--dev-space']) })
  }
}

/** `--dev-space <bucket>/<region>` as `{ bucket, region }`; a malformed value is the caller's mistake: Blocked (exit 2), as a bad --size is, never a failure. */
export function devSpaceFlag(value) {
  try {
    return parseDevSpace(value)
  } catch (error) {
    throw new Blocked(error.message)
  }
}

/** The stack id among a machine's labels, or undefined. */
export const stackIdOf = labels => (labels ?? []).find(label => ID.test(label))

/** The pool name a stack machine holds, from its labels, or undefined. */
export const nameOf = labels =>
  (labels ?? [])
    .find(label => label.startsWith(NAME_LABEL))
    ?.slice(NAME_LABEL.length)

/**
 * Makes the stack, recording each piece; on any failure takes down what it
 * made and throws. Answers the handle's path. `options.onLedger(id)` is told
 * the stack's id once its ledger is written, before anything is made; an
 * aborted `options.signal` stops it at its next step, and it takes down what
 * it made as on any failure. `options.onFailed()` is awaited before that
 * teardown, for what the caller holds only for a stack that comes up.
 */
export async function up(ctx, options) {
  const stop = () => options.signal?.throwIfAborted()
  stop()
  // A service asked for is one a stack is brought up with, and its secret the caller's: else nothing is made.
  const services = options.services ?? []
  const unknown = services.filter(
    service => !broughtUpWith([service]).includes(service)
  )
  if (unknown.length > 0)
    throw new Blocked(
      `a stack is brought up with ${Object.keys(SERVICE_SECRETS).join(', ')}, not ${unknown.join(', ')}`
    )
  const keys = serviceSecrets(services, options.secrets)
  Object.values(keys).forEach(rememberSecret)
  // The dev Space that holds the fixtures, --dev-space's or Mason's DEV_SPACE, which the caller resolved: without it, nothing is made.
  const { devSpace } = options
  if (devSpace?.bucket == null || devSpace?.region == null)
    throw new Blocked(DEV_SPACE_NEEDED)
  const benchIp = options.benchIp == null ? undefined : validIp(options.benchIp)
  const size = options.size ?? SIZE
  sizeOf(size)
  // Not the idle stacks: sampling each one's machine would hold this up, and the reaper's job takes them.
  const reaped = await reap(ctx, { idle: false })
  if (reaped.length > 0)
    ctx.say(`reaped what earlier runs left: ${reaped.join(', ')}`)
  const sha = await resolveRef(ctx.exec, options.ref)
  // The id says what the stack is for: `e2e-stack-<label>-<stamp>`, or `e2e-stack-<stamp>` with no label;
  // the ledger names the services it is brought up with, never their secrets.
  const ledger = await claimStackId(ctx, options.label, (id, stamp) => {
    const label = parseId(id).label
    return {
      version: 3,
      id,
      stamp,
      ...(label == null ? {} : { label }),
      ...(services.length === 0 ? {} : { services }),
      ref: options.ref,
      commit: sha,
      state: 'creating',
      host: ctx.host,
      pid: ctx.pid,
      createdAt: ctx.now().toISOString(),
      resources: {}
    }
  })
  const { id } = ledger
  const files = filesOf(ctx.dirs, id)
  options.onLedger?.(id)
  ctx.say(
    `${id}: teamstation ${options.ref} at ${sha.slice(0, 7)}${services.length === 0 ? '' : `, with ${services.join(', ')}`}`
  )
  try {
    stop()
    return await build(ctx, {
      ledger,
      files,
      benchIp,
      sha,
      size,
      options,
      devSpace,
      services,
      keys,
      stop
    })
  } catch (error) {
    ctx.say(`up failed: ${message(error)}`)
    try {
      await options.onFailed?.()
    } catch (failedError) {
      ctx.say(message(failedError))
    }
    ctx.say(`taking ${id} down`)
    try {
      await down(ctx, id)
    } catch (downError) {
      ctx.say(message(downError))
    }
    throw error
  }
}

/** Blocks, as a Mason gap, when the wanted name is not in Mason's address pool, or, without one, no testing name is (with the lane label). */
export function namesInPool(ctx, pairs, wanted) {
  if (wanted != null && pairOf(pairs, wanted) == null)
    throw new Blocked(
      `mason-gap:address-pairs: ${siteOf(wanted)} is not in Mason's address pool`
    )
  if (wanted == null && namesOf(pairs).length === 0)
    throw new Blocked(
      `mason-gap:address-pairs: Mason's address pool holds no testing name${withLabel(ctx)}`
    )
}

/** Mason's address pairs, asked with the lane label when there is one. */
export const pairsOf = async ctx =>
  await ctx.machines.addresses(
    ctx.addressLabel == null ? {} : { label: ctx.addressLabel }
  )

/**
 * The places a stack can be made in, from the candidate names' address pairs
 * (`wanted`, else every testing name Mason lists): one for each region and
 * cloud account, `{ place, region, account, host, names }`, lowest name first.
 * `place` is `<region>[-<account>]`, in the streamtest image's name, so each
 * place has its own image and one elsewhere is never taken for it. `names`
 * are its names whose pair is free and not in `tried`.
 */
export function placesOf(pairs, wanted, tried = new Set()) {
  const places = new Map()
  for (const name of wanted == null ? namesOf(pairs) : [wanted]) {
    const { region, account, host, state } = pairOf(pairs, name)
    const place = `${region ?? 'no region'}${account == null ? '' : `-${account}`}`
    if (!places.has(place))
      places.set(place, { place, region, account, host, names: [] })
    if (state === 'free' && !tried.has(name)) places.get(place).names.push(name)
  }
  return [...places.values()]
}

/** A place's free names, as said in a reason. */
const pairsAt = ({ names }) =>
  names.length === 1
    ? `${names[0]}'s address pair`
    : `${names.length} free address pairs`

/**
 * Why an available streamtest image cannot make a machine at `place`, or
 * undefined: Mason makes one only in the image's regions and cloud account. A
 * VM host's pair (`host`) is the host's, whose region is its alone; its
 * account is only the one whose domain holds its record.
 */
export function imageOutside(snapshot, image, place) {
  const regions = snapshot?.regions ?? []
  const provider = snapshot?.provider
  const sameAccount =
    provider == null ||
    place.account == null ||
    place.host != null ||
    provider === `digitalocean ${place.account}`
  if (regions.includes(place.region) && sameAccount) return undefined
  return `the streamtest image is in ${regions.length === 0 ? 'no region' : regions.join(', ')}${provider == null ? '' : ` of ${provider}`}, ${pairsAt(place)} in ${place.region}${sameAccount ? '' : ` of ${place.account}`}; ${image} is used by its name until it expires unused or is deleted on Mason, and the next up then builds it anew`
}

/**
 * Why a streamtest image's builder is refused, or undefined: Mason made it
 * outside the region it was asked for, where a snapshot would be reused by
 * its name though no pair of that region can use it.
 */
export const builderOutside = (region, builder) =>
  builder.region == null || builder.region === region
    ? undefined
    : `Mason made the streamtest image's builder in ${builder.region}, and the candidate names' address pairs are in ${region}; the builder is destroyed and no image was taken`

/**
 * The one place a stack is made in, with its image's name: of those with a
 * free pair, a VM host before a cloud region, whose machines are paid by the
 * hour; then one whose image is there already, else one whose image another
 * run is building, else one to build it in; of several alike, the one with
 * the most free pairs, then the lowest name. `imageFirst`, for a stack that
 * devices are held for, puts a place whose image is there before one, a VM
 * host too, whose image is still to be made. `refused` keeps why each place
 * already found unable to hold the stack is; with no other left, it blocks
 * naming them.
 */
async function choosePlace(
  ctx,
  { pairs, wanted, tried, refused, imageFirst = false }
) {
  const places = placesOf(pairs, wanted, tried)
  const open = places.filter(({ names }) => names.length > 0)
  if (open.length === 0) throw noFreeName(ctx, pairs)
  const choices = []
  for (const place of open) {
    if (refused.has(place.place)) continue
    if (place.region == null) {
      refused.set(place.place, `Mason gives ${pairsAt(place)} no region`)
      continue
    }
    const image = placedName(STREAMTEST_IMAGE, place.place)
    const found = await ctx.machines.snapshot(image)
    const ready = found?.state === 'available'
    const why = ready ? imageOutside(found, image, place) : undefined
    if (why != null) refused.set(place.place, why)
    else
      choices.push({
        ...place,
        image,
        rank: ready ? 0 : found?.state === 'creating' ? 1 : 2
      })
  }
  if (choices.length === 0)
    throw new Blocked(
      `mason-gap:machine-region: ${[
        ...refused.values(),
        ...places
          .filter(
            ({ place, names }) => names.length === 0 && !refused.has(place)
          )
          .map(({ place }) => `${place} has no free address pair`)
      ].join('; ')}`
    )
  return choices.sort(
    (a, b) =>
      (imageFirst ? a.rank - b.rank : 0) ||
      (a.host == null) - (b.host == null) ||
      a.rank - b.rank ||
      b.names.length - a.names.length
  )[0]
}

/**
 * Whether devices may be leased before the stack is made: a place that can
 * hold it now has its image, which `up` with `imageFirst` then takes. False,
 * and said, when every such image is still to be made, which takes longer
 * than devices are held for, or when no place can hold a stack, which `up`
 * then blocks on at once. True when Mason could not be asked.
 */
export async function stackImageReady(ctx) {
  try {
    const pairs = await pairsOf(ctx)
    const place = await choosePlace(ctx, {
      pairs,
      tried: new Set(),
      refused: new Map(),
      imageFirst: true
    })
    if (place.rank === 0) return true
    ctx.say(`the stack's image is still to be made in ${place.place}`)
    return false
  } catch (error) {
    ctx.say(`the stack's image was not found: ${message(error)}`)
    return !(error instanceof Blocked)
  }
}

/**
 * Finds the place a stack is made in and its image there, built when it is
 * missing, then claims a name of that place (`claimAt`). A place that turns
 * out unable to hold the stack (its image or its builder is elsewhere, or
 * Mason cannot make the image's builder or the stack there now, such as a VM
 * host that is full, away, or short of `STACK_DISK_GB`: `placeCannotMake`) or
 * whose free pairs other runs took is left for the next one. `onImage` is called once the first image is ready.
 */
async function claim(ctx, { onImage, stop, wanted, imageFirst, ...options }) {
  const { machines, say } = ctx
  const { id } = options.ledger
  const tried = new Set()
  const refused = new Map()
  for (;;) {
    // The names first: an image is not built for a stack no name in Mason's pool can hold.
    stop()
    const pairs = await pairsOf(ctx)
    namesInPool(ctx, pairs, wanted)
    if (wanted != null) wantedFree(pairs, wanted)
    const place = await choosePlace(ctx, {
      pairs,
      wanted,
      tried,
      refused,
      imageFirst
    })
    const { region, image } = place
    say(
      `the stack is made in ${place.place}, where ${pairsAt(place)} can be used`
    )
    const refuse = why => {
      refused.set(place.place, why)
      say(`no stack in ${place.place}: ${why}`)
    }
    let misplaced
    try {
      await imageSnapshot(machines, {
        name: id,
        remoteFor: ctx.remoteFor,
        say,
        variant: STREAMTEST_IMAGE,
        labels: [TAG, id],
        refuse: builder => {
          const why = builderOutside(region, builder)
          if (why != null) misplaced = new Error(why)
          return misplaced
        },
        place: place.place,
        region
      })
    } catch (error) {
      if (error !== misplaced && !placeCannotMake(error)) throw error
      refuse(error.message)
      continue
    }
    const why = imageOutside(await machines.snapshot(image), image, place)
    if (why != null) {
      refuse(why)
      continue
    }
    stop()
    onImage()
    let claimed
    try {
      claimed = await claimAt(ctx, { ...options, place, wanted, tried })
    } catch (error) {
      if (!placeCannotMake(error)) throw error
      refuse(error.message)
      continue
    }
    if (claimed != null) return claimed
    say(`other runs took the free address pairs of ${place.place}`)
  }
}

/** Fails when the wanted name's pair is not free, naming its holder. */
function wantedFree(pairs, wanted) {
  const pair = pairOf(pairs, wanted)
  if (pair.state !== 'free') throw new Error(`${wanted} is ${heldBy(pair)}`)
}

/**
 * Claims a pool name of `place` by asking Mason for the stack's machine with
 * that name's address pair: Mason holds the pair for the machine in its own
 * create, so the assignment is the lock, and a pair another run took first is
 * refused (422) and the next free name tried. Answers nothing when the place
 * has no free name left; a create the place cannot make now
 * (`placeCannotMake`) is thrown, for `claim` to leave the place. A machine made from a snapshot lives in one of its
 * regions, so the request names the place's.
 */
async function claimAt(
  ctx,
  { ledger, place, size, wanted, tried, ttlMinutes, initScript }
) {
  const { machines, say } = ctx
  const { id, resources } = ledger
  for (;;) {
    const pairs = await pairsOf(ctx)
    namesInPool(ctx, pairs, wanted)
    if (wanted != null) wantedFree(pairs, wanted)
    const name = placesOf(pairs, wanted, tried).find(
      row => row.place === place.place
    )?.names[0]
    if (name == null) return undefined
    tried.add(name)
    // Named before it is asked for: a create that never answered still carries the stack's label.
    resources.machine = { name: id, pool: name }
    save(ctx, ledger)
    try {
      const machine = await machines.make(
        requestOf({
          purpose: `${id}: teamstation's e2e stack ${name}`,
          labels: [TAG, id, `${NAME_LABEL}${name}`],
          ttlMinutes,
          size,
          minDiskGb: STACK_DISK_GB,
          fromSnapshot: place.image,
          addressPairName: siteOf(name),
          region: place.region,
          initScript
        }),
        {
          say,
          onCreated: made => {
            Object.assign(resources.machine, { id: made.id })
            ledger.owner = made.owner
            save(ctx, ledger)
          }
        }
      )
      Object.assign(resources.machine, {
        id: machine.id,
        region: machine.region
      })
      ledger.owner = machine.owner
      save(ctx, ledger)
      say(
        `machine ${machine.id} is up, as ${name} (${machine.addressPair?.ip ?? 'no pair answered'})`
      )
      return { machine, name }
    } catch (error) {
      if (placeCannotMake(error)) {
        // The name stays free for the place: `claim` refuses the place, and its block then names Mason's refusal, not a missing name.
        tried.delete(name)
        resources.machine = { name: id }
        save(ctx, ledger)
        throw error
      }
      if (
        !(error instanceof MasonError) ||
        error.status !== 422 ||
        !/^Mason POST .* answered 422: Address pair /.test(error.message)
      )
        throw error
      if (wanted != null)
        throw new Error(`${wanted} was claimed first by another run`)
      say(`${name} was claimed first by another run; trying the next name`)
      resources.machine = { name: id }
      save(ctx, ledger)
    }
  }
}

/** The region of a stack's Space: the stack's own, when Mason makes Spaces there; else the testing Space's region, which has Spaces. */
export const spaceRegionOf = region =>
  SPACES_REGIONS.includes(region) ? region : testingSpace().region

async function build(
  ctx,
  {
    ledger,
    files,
    benchIp,
    sha,
    size,
    options,
    devSpace,
    services: asked = [],
    keys = {},
    stop = () => {}
  }
) {
  const { machines, say } = ctx
  const { id, stamp, resources } = ledger
  const ttlMinutes = options.ttlMinutes ?? STACK_TTL_MINUTES

  // Made while the stack's machine is, and only for a stack brought up with stream-publisher: it is ready long before the deploy is.
  const publishes = asked.includes(STREAM_PUBLISHER)
  let publishing
  const publish = () => {
    if (publishing != null || !publishes) return
    publishing = makePublisher(ctx, {
      ledger,
      ttlMinutes,
      initScript: initScriptOf(ufwRules('publisher'))
    })
    // Settled now and read below, so a failure here is never unheard.
    publishing.catch(() => undefined)
  }
  let claimed
  try {
    claimed = await claim(ctx, {
      ledger,
      size,
      wanted: options.name,
      imageFirst: options.imageFirst,
      ttlMinutes,
      initScript: initScriptOf(ufwRules('stack', benchIp)),
      onImage: publish,
      stop
    })
  } catch (error) {
    // The publisher is finished first, so the `down` that follows finds it in the ledger and removes it.
    await publishing?.catch(() => undefined)
    throw error
  }
  const { machine, name } = claimed
  const publisher = await publishing
  stop()
  const ip = addressOf(machine)
  const host = ctx.remoteFor(machine.id)
  // A machine just `ready` may not answer the relay's first session yet.
  await host.waitForSsh()
  resources.machine.ip = ip
  save(ctx, ledger)
  const site = siteOf(name)
  const origin = originOf(name)
  const pagesSite = pagesSiteOf(name)

  stop()
  resources.space = { name: id }
  save(ctx, ledger)
  // Mason sets the Space's CORS before it answers; one it refuses fails the create with Mason's reason, and up takes the stack down.
  const space = await machines.createSpace({
    name: id,
    region: spaceRegionOf(machine.region),
    ttlHours: Math.ceil(ttlMinutes / 60) + SPACE_EXTRA_HOURS,
    cors: spaceCorsOf(name)
  })
  resources.space.region = space.region
  save(ctx, ledger)
  if (space.cors == null) throw new Blocked(spaceCorsMissing(id))
  say(`the Space ${id} and its key are made, in ${space.region}`)

  const role = `e2e_${stamp.replace('-', '_')}`
  const dbPassword = secret()
  rememberSecret(dbPassword)
  const readerPassword = secret()
  rememberSecret(readerPassword)
  const faultToken = secret()
  rememberSecret(faultToken)
  const replaying =
    publisher == null
      ? Promise.resolve(false)
      : setUpPublisher(ctx, {
          publisher,
          sha,
          token: faultToken,
          devSpace,
          stackIp: ip
        })
  // Settled now and read after the deploy, so a failure here is never unheard.
  replaying.catch(() => undefined)
  const secrets = {
    session: secret(),
    media: secret(),
    deviceEventControl: secret()
  }
  Object.values(secrets).forEach(rememberSecret)
  const sections = serviceSections(asked, keys)
  const serverConfig = serverConfigOf({
    site,
    space,
    role,
    dbPassword,
    secrets,
    sections
  })

  stop()
  await sendCertificate(ctx, host, name)
  say(
    `deploying ${sha.slice(0, 7)}: clone, npm ci, build, build.web, migrate, units, caddy`
  )
  const publisherAt =
    publisher == null ? null : `${publisher.ip}:${PUBLISHER_PORT}`
  const script = deployScript({
    site,
    pagesSite,
    ref: options.ref,
    sha,
    stamp,
    role,
    dbPassword,
    readerPassword,
    faultToken,
    serverConfig,
    publisherIp: publisher?.ip,
    caddyfiles: {
      direct: caddyfileOf(
        site,
        API_PORT,
        undefined,
        publisherAt,
        pagesSite,
        undefined,
        asked
      ),
      faults: caddyfileOf(
        site,
        FAULT_PORT,
        undefined,
        publisherAt,
        pagesSite,
        undefined,
        asked
      )
    },
    sections,
    services: asked,
    mediaBucket: devSpace.bucket,
    appBuild: await appBuildLinks(ctx, sha, webEnvOf(asked, { site }))
  })
  const deployed = await host.ssh(
    'umask 077 && cat >/root/e2e-deploy.sh && bash /root/e2e-deploy.sh </dev/null >/root/e2e-deploy.log 2>&1; code=$?; rm -f /root/e2e-deploy.sh; grep -m1 "^faults: " /root/e2e-deploy.log; grep -m1 "^services: " /root/e2e-deploy.log; grep -m1 "^app build: " /root/e2e-deploy.log; tail -n 40 /root/e2e-deploy.log; exit $code',
    script
  )
  if (deployed.code !== 0)
    throw new Error(
      `the deploy failed:\n${deployed.stdout.trim()}\n${deployed.stderr.trim()}`
    )
  await sayAppBuild(ctx, sha, appBuildIn(deployed.stdout))
  const faults = /^faults: yes$/m.test(deployed.stdout)
  const replays = await replaying
  // A stack brought up with stream-publisher replays the cameras, or it is not up.
  if (publishes && !replays)
    throw new Error(
      `${options.ref} has no replay server (${PUBLISHER_PATHS.map(dir => `${dir}/replayServer.ts`).join(' or ')}): a stack brought up with ${STREAM_PUBLISHER} would have no cameras`
    )
  if (publishes) say('the publisher replays the synthetic cameras')

  // By its name, as the bench's devices reach it: the name's record never moves off the pair's address.
  const health = await healthFromHere(ctx, site, sha)
  say(`healthy from here: ${health.status}, version ${health.version}`)

  // RTMP from the bench, once the stack answers: --bench-ip's address (its init script opened it), else the caller's as the stack sees it.
  stop()
  const rtmpBench = asked.includes(RTMP_BENCH)
    ? await openRtmpBench(ctx, {
        host,
        faults: faults
          ? { url: `${origin}/__e2e/`, token: faultToken }
          : undefined,
        benchIp
      })
    : undefined
  if (rtmpBench != null) say(`rtmp-bench: RTMP is open to ${rtmpBench.address}`)

  // What the services line reports, with the publisher once its health answered and the bench's RTMP once it is open.
  const services = suppliedServices(servicesIn(deployed.stdout), {
    publisher: replays,
    rtmpBench: rtmpBench != null
  })
  // Each service it was brought up with is one the stack supplies, from the config it runs with.
  const missing = asked.filter(service => !services.includes(service))
  if (missing.length > 0)
    throw new Error(
      `${id} was brought up with ${missing.join(', ')}, which its services line does not report: ${JSON.stringify(services)}`
    )

  await keepCertificate(ctx, host, name)

  const handle = {
    // 4: the stack is reached by its Mason machine id, through mason ssh, and its database through a forward.
    version: 4,
    id,
    name,
    origin,
    api: `${origin}/api/v1`,
    // The stack's Mason test machine: `mason ssh <machine>` reaches it, through Mason's relay alone.
    machine: machine.id,
    // The machine's own address, which it sends from; inbound comes by the pair's.
    machineIp: ip,
    // The testing name's address pair.
    address: { name: site, ip: machine.addressPair?.ip },
    serverLog: SERVER.serverLog,
    hlsRoot: SERVER.hlsRoot,
    // The database as the machine sees it; a client off the machine forwards PG_PORT and swaps in its own port.
    databaseUrl: `postgres://${role}:${encodeURIComponent(dbPassword)}@127.0.0.1:${PG_PORT}/teamstation`,
    rtmp: `rtmp://${site}:${RTMP_PORT}`,
    bucket: {
      name: space.name,
      region: space.region,
      endpoint: space.endpoint
    },
    ...(faults
      ? {
          faults: { url: `${origin}/__e2e/`, token: faultToken },
          pagesOrigin: pagesOriginOf(name)
        }
      : {}),
    // What the stack supplies beside the ref's API and web build: what its fault server names.
    services,
    ...(ledger.label == null ? {} : { label: ledger.label }),
    ...(replays
      ? {
          publisher: {
            machine: publisher.id,
            ip: publisher.ip,
            url: `${origin}/__e2e/publishers`,
            token: faultToken
          }
        }
      : {}),
    // The address the bench's phones publish RTMP from, which the stack admits (rtmp-bench).
    ...(rtmpBench == null ? {} : { rtmpBench }),
    createdAt: ledger.createdAt,
    // What a seed from the bench needs to mint stream keys this server's ingest accepts.
    serverConfig: {
      sessionSecret: serverConfig.sessionSecret,
      live: serverConfig.live
    },
    stamp,
    ref: options.ref,
    commit: sha
  }
  writePrivate(files.handle, handle)
  stop()
  const roles = await seedBaseline(ctx, handle)
  say(
    `seeded ${BASELINE_WORLD} on ${id} through its seed route: ${roles.length} account(s), ${roles.join(', ')}`
  )
  ledger.state = 'up'
  ledger.upAt = ctx.now().toISOString()
  save(ctx, ledger)
  say(`${id} is up at ${origin}`)
  return files.handle
}

/**
 * Seeds `baseline` on the stack through its fault server's seed route, as
 * the harness's stack.control.seed does, and answers the roles of the
 * accounts its manifest names (never their passwords). Throws a Blocked,
 * `baseline seed failed: <message>`, when the stack has no seed route or
 * the route fails.
 */
export async function seedBaseline(ctx, handle) {
  const failed = reason => new Blocked(`baseline seed failed: ${reason}`)
  if (handle.faults?.url == null)
    throw failed(`${handle.id} has no fault server, so no seed route`)
  const base = handle.faults.url.endsWith('/')
    ? handle.faults.url
    : `${handle.faults.url}/`
  let reply
  try {
    reply = await ctx.fetchFn(`${base}seed`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${handle.faults.token}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        world: BASELINE_WORLD,
        mailbox: BASELINE_MAILBOX
      }),
      signal: AbortSignal.timeout(SEED_TIMEOUT_MS)
    })
  } catch (error) {
    throw failed(`POST ${base}seed: ${message(error)}`)
  }
  const text = await reply.text().catch(() => '')
  if (!reply.ok)
    throw failed(
      `POST ${base}seed answered ${reply.status}${text === '' ? '' : `: ${text.slice(0, 300)}`}`
    )
  let manifest
  try {
    manifest = JSON.parse(text)
  } catch {
    throw failed(`POST ${base}seed answered no manifest`)
  }
  const roles = Object.keys(manifest?.accounts ?? {})
  if (roles.length === 0)
    throw failed(`the ${BASELINE_WORLD} manifest names no account`)
  return roles
}

/**
 * What a stack supplies beside the ref's API and web build: the services
 * its fault server's health answer names, and `dictation-model` when the
 * ref's stand-ins (e2e/faults/standIns.ts, which the fault server runs on
 * the stack) are there and its serverConfig.json points dictation's model
 * and recogniser at them on the loopback, as e2e/faults/stackConfig.ts
 * writes it. A scenario that needs the real model declares `real-model`
 * instead. `real-dictation` when dictation's model and recogniser are
 * xAI's own (XAI_DICTATION) and it has a key, whatever its Anthropic entry, and `google-maps` when
 * `googleMaps.webApiKey` is a key: a stack brought up with each.
 * `real-model` when Tess has a key and its URL is not the loopback's.
 * `real-push` when `push.apns` has a key and `push.logOnly` is false.
 * `stack-builds`, `log-collector` and `viewport-probe` when `running` (the
 * names the deploy's start steps added to E2E_RUNNING, each once its unit was
 * healthy or its pages were there) holds them. It runs on the machine, inside
 * the deploy script, so it stands alone.
 */
export function stackServices(health, config, hasStandIns, running) {
  const named = Array.isArray(health?.services)
    ? health.services.filter(service => typeof service === 'string')
    : []
  const loopback = url =>
    typeof url === 'string' &&
    /^(https?|wss?):\/\/127\.0\.0\.1:\d+(\/|$)/.test(url)
  const dictation = config?.dictation
  const standIn =
    hasStandIns === true &&
    loopback(dictation?.baseUrl) &&
    loopback(dictation?.sttUrl)
  // A key is a real one: not empty, and not the stand-ins' placeholder.
  const keyed = key => typeof key === 'string' && key !== '' && key !== 'stub'
  const real =
    keyed(dictation?.apiKey) &&
    dictation.baseUrl === 'https://api.x.ai/v1' &&
    dictation.sttUrl === 'wss://api.x.ai/v1/stt'
  const maps = keyed(config?.googleMaps?.webApiKey)
  const model =
    keyed(config?.tess?.apiKey) &&
    typeof config.tess.baseUrl === 'string' &&
    !loopback(config.tess.baseUrl)
  const push = keyed(config?.push?.apns?.p8Key) && config.push.logOnly === false
  const ran = String(running ?? '').split(/\s+/)
  const started = ['stack-builds', 'log-collector', 'viewport-probe'].filter(
    name => ran.includes(name)
  )
  return [
    ...new Set([
      ...named,
      ...(standIn ? ['dictation-model'] : []),
      ...(real ? ['real-dictation'] : []),
      ...(maps ? ['google-maps'] : []),
      ...(model ? ['real-model'] : []),
      ...(push ? ['real-push'] : []),
      ...started
    ])
  ]
}

/** The deploy script's program for the services line: the health answer on stdin, the ref's serverConfig.json and stand-ins beside it, the started services in E2E_RUNNING. */
export const servicesProgram = `let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{const fs=require("fs");let h={};try{h=JSON.parse(t)}catch{};let c={};try{c=JSON.parse(fs.readFileSync("serverConfig.json","utf8"))}catch{};process.stdout.write(JSON.stringify((${stackServices.toString()})(h,c,fs.existsSync("e2e/faults/standIns.ts"),process.env.E2E_RUNNING)))})`

/** The services a deploy's log names (`services: [...]`), or none. */
export function servicesIn(log) {
  const line = /^services: (.*)$/m.exec(String(log))?.[1]
  try {
    const parsed = JSON.parse(line ?? '[]')
    return Array.isArray(parsed)
      ? parsed.filter(row => typeof row === 'string')
      : []
  } catch {
    return []
  }
}

/**
 * The services a stack supplies: what its deploy's services line reports,
 * and `stream-publisher` when its publisher's health answered (setUpPublisher's
 * `publisher: yes`), and `rtmp-bench` when the bench's RTMP is open.
 */
export const suppliedServices = (
  services,
  { publisher = false, rtmpBench = false } = {}
) => [
  ...new Set([
    ...services,
    ...(publisher ? [STREAM_PUBLISHER] : []),
    ...(rtmpBench ? [RTMP_BENCH] : [])
  ])
]

/**
 * An IPv6 address's eight 16-bit groups, `::` expanded and a dotted IPv4
 * tail (`::ffff:192.168.1.1`) read as its last two; undefined for anything else.
 */
function ipv6Groups(address) {
  let text = address.toLowerCase()
  const tail = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(text)
  if (tail != null) {
    if (isIP(tail[2]) !== 4) return undefined
    const [a, b, c, d] = tail[2].split('.').map(Number)
    text = `${tail[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }
  const halves = text.split('::')
  if (halves.length > 2) return undefined
  const part = half =>
    half === '' ? [] : half.split(':').map(group => parseInt(group, 16))
  const head = part(halves[0])
  const rest = halves.length === 2 ? part(halves[1]) : []
  const groups =
    halves.length === 2
      ? [...head, ...Array(8 - head.length - rest.length).fill(0), ...rest]
      : head
  return groups.length === 8 &&
    groups.every(
      group => Number.isInteger(group) && group >= 0 && group <= 0xffff
    )
    ? groups
    : undefined
}

/**
 * Whether `text` is a public IPv4 or IPv6 address: not private, loopback,
 * link-local, shared, unspecified, multicast, reserved, benchmarking or one
 * of the documentation and protocol-assignment blocks (192.0.0.0/24,
 * 192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24, 2001:db8::/32). An IPv4
 * address mapped into IPv6, in either form, is judged as itself.
 */
export function isPublicAddress(text) {
  const address = String(text ?? '').trim()
  const kind = isIP(address)
  if (kind === 4) {
    const [a, b, c] = address.split('.').map(Number)
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false
    if (a === 100 && b >= 64 && b <= 127) return false
    if (a === 169 && b === 254) return false
    if (a === 172 && b >= 16 && b <= 31) return false
    if (a === 192 && b === 168) return false
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return false
    if (a === 198 && (b === 18 || b === 19)) return false
    if (a === 198 && b === 51 && c === 100) return false
    if (a === 203 && b === 0 && c === 113) return false
    return true
  }
  if (kind === 6) {
    const groups = ipv6Groups(address)
    if (groups == null) return false
    // ::ffff:0:0/96, an IPv4 address mapped into IPv6.
    if (
      groups.slice(0, 5).every(group => group === 0) &&
      groups[5] === 0xffff
    ) {
      return isPublicAddress(
        [
          groups[6] >> 8,
          groups[6] & 0xff,
          groups[7] >> 8,
          groups[7] & 0xff
        ].join('.')
      )
    }
    // ::/80 holds the unspecified and loopback addresses and the deprecated IPv4-compatible block.
    if (groups.slice(0, 5).every(group => group === 0)) return false
    const first = groups[0]
    // fc00::/7 unique local, fe80::/10 link-local, ff00::/8 multicast, 2001:db8::/32 documentation.
    if (
      (first & 0xfe00) === 0xfc00 ||
      (first & 0xffc0) === 0xfe80 ||
      (first & 0xff00) === 0xff00
    )
      return false
    if (first === 0x2001 && groups[1] === 0x0db8) return false
    return true
  }
  return false
}

/**
 * A stack's `rtmp-bench`: `{ address }`, the address its bench's phones
 * publish RTMP from. `benchIp` when the caller gave one (the init script's
 * ufw rules already admit it), and nothing more is asked. Else the caller's
 * address as the stack sees it, `GET <faults.url>caller` behind the fault
 * token, opened with `ufw allow` through the stack's `host`. Blocks when the
 * stack has no fault server, the route fails, or the address is not public.
 */
export async function openRtmpBench(ctx, { host, faults, benchIp }) {
  if (benchIp != null) return { address: benchIp }
  if (faults?.url == null)
    throw new Blocked(
      "rtmp-bench: the stack has no fault server to read the caller's address from, and no --bench-ip was given"
    )
  const base = faults.url.endsWith('/') ? faults.url : `${faults.url}/`
  let reply
  try {
    reply = await ctx.fetchFn(`${base}caller`, {
      headers: { authorization: `Bearer ${faults.token}` },
      signal: AbortSignal.timeout(30_000)
    })
  } catch (error) {
    throw new Blocked(`rtmp-bench: GET ${base}caller: ${message(error)}`)
  }
  if (!reply.ok)
    throw new Blocked(`rtmp-bench: GET ${base}caller answered ${reply.status}`)
  const address = String((await reply.json().catch(() => ({})))?.address ?? '')
  if (!isPublicAddress(address))
    throw new Blocked(
      `rtmp-bench: the stack saw the caller as ${address === '' ? 'no address' : address}, not a public address`
    )
  const opened = await host.ssh(
    `ufw allow proto tcp from ${address} to any port ${RTMP_PORT}`
  )
  if (opened.code !== 0)
    throw new Error(
      `rtmp-bench: ufw allow for ${address} failed: ${opened.stderr.trim()}`
    )
  return { address }
}

/**
 * The signed URLs of the commit's kept build, or undefined for a stack whose
 * build takes variables of its own (`webEnv`), or when the testing Space
 * cannot be asked, which is said: such a stack makes its own build.
 */
async function appBuildLinks(ctx, sha, webEnv) {
  if (Object.keys(webEnv).length > 0) return undefined
  try {
    const links = await ctx.appBuilds.links(sha)
    Object.values(links).forEach(rememberSecret)
    return links
  } catch (error) {
    ctx.say(
      `the kept builds cannot be asked: ${message(error)}; this stack makes its own`
    )
    return undefined
  }
}

/** Says what the deploy did for its build, and, once one was kept, removes the builds kept long enough; a removal that fails is said. */
async function sayAppBuild(ctx, sha, build) {
  if (build == null) return
  const commit = sha.slice(0, 7)
  ctx.say(
    {
      reused: `the build of ${commit} is one an earlier stack kept`,
      kept: `built ${commit}, and kept the build for the next stack of it`,
      made: `built ${commit}; the build was not kept`
    }[build]
  )
  if (build !== 'kept') return
  try {
    await ctx.appBuilds.prune(ctx.clock())
  } catch (error) {
    ctx.say(`old kept builds were not removed: ${message(error)}`)
  }
}

/** Where the deploy script finds a name's kept certificate archive, and packs Caddy's store again. */
export const CERTIFICATE_ARCHIVE = '/root/caddy-certs.tgz'

/**
 * Packs Caddy's certificate store. Caddy may still be writing it, a
 * certificate just issued or a lock coming and going, and tar fails on a file
 * that changes or goes while it is read: so up to five tries, two seconds
 * apart.
 */
export const PACK_CERTIFICATES = `(cd /var/lib/caddy/.local/share/caddy && for try in 1 2 3 4 5; do tar -czf ${CERTIFICATE_ARCHIVE} $(ls -d certificates acme 2>/dev/null) && exit 0; sleep 2; done; exit 1)`

/**
 * Copies the name's kept certificate archive (certStore.mjs) to the
 * machine, as base64 on mason ssh's stdin, mode 0600. None kept, or a store
 * that cannot be read, is said: Caddy then asks Let's Encrypt, as for a new
 * name.
 */
async function sendCertificate(ctx, host, name) {
  const store = ctx.certificates
  let bytes
  try {
    bytes = await store.load(name)
  } catch (error) {
    ctx.say(
      `${name}: no kept certificate read from ${store.where}: ${message(error)}; Caddy asks Let's Encrypt`
    )
    return
  }
  if (bytes == null || bytes.length === 0) {
    ctx.say(
      `${name}: no certificate kept in ${store.where}; Caddy asks Let's Encrypt`
    )
    return
  }
  const sent = await host.ssh(
    `umask 077 && base64 -d > ${CERTIFICATE_ARCHIVE}`,
    Buffer.from(bytes).toString('base64')
  )
  ctx.say(
    sent.code === 0
      ? `${name}: certificate from ${store.where}`
      : `${name}: could not copy the certificate kept in ${store.where}: ${sent.stderr.trim()}`
  )
}

/**
 * Packs Caddy's certificate store for the name on the machine, reads it back
 * as its SHA-256 line and then base64 on mason ssh's stdout, and keeps it in
 * the certificate store (certStore.mjs). Only bytes whose digest matches and
 * that are gzip replace the kept copy: anything else is said and the kept one
 * stays. A pack, read or save that fails is said, never thrown.
 */
async function keepCertificate(ctx, host, name) {
  const store = ctx.certificates
  const packed = await host.ssh(
    `${PACK_CERTIFICATES} && chmod 0600 ${CERTIFICATE_ARCHIVE} && sha256sum ${CERTIFICATE_ARCHIVE} && base64 -w0 ${CERTIFICATE_ARCHIVE}`
  )
  const read = packed.code === 0 ? readArchive(packed.stdout) : undefined
  if (read == null || read.bytes.length === 0) {
    ctx.say(`${name}: Caddy's certificates were not packed, so none was kept`)
    return
  }
  const { digest, bytes } = read
  if (createHash('sha256').update(bytes).digest('hex') !== digest) {
    ctx.say(
      `${name}: the certificate archive read back does not match its SHA-256, so the one in ${store.where} stays`
    )
    return
  }
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) {
    ctx.say(
      `${name}: the certificate archive read back is not gzip, so the one in ${store.where} stays`
    )
    return
  }
  try {
    await store.save(name, bytes)
    ctx.say(`${name}: certificate saved to ${store.where}`)
  } catch (error) {
    ctx.say(
      `${name}: certificate not saved to ${store.where}: ${message(error)}`
    )
  }
}

/**
 * The archive's digest and bytes from keepCertificate's stdout: sha256sum's
 * line for the archive, then its base64 on the rest. No such line gives
 * undefined.
 */
function readArchive(stdout) {
  const line = new RegExp(
    `^([0-9a-f]{64}) [ *]${CERTIFICATE_ARCHIVE.replaceAll('.', '\\.')}$`,
    'm'
  ).exec(stdout)
  if (line == null) return undefined
  const rest = stdout.slice(line.index + line[0].length).trim()
  return { digest: line[1], bytes: Buffer.from(rest, 'base64') }
}

/** The site's health from here, by its name, at the deployed commit. */
async function healthFromHere(ctx, site, sha) {
  let last = ''
  for (let attempt = 1; attempt <= 10; attempt++) {
    try {
      const reply = await ctx.fetchFn(`https://${site}/api/v1/health`, {
        signal: AbortSignal.timeout(10_000)
      })
      if (reply.ok) {
        const body = await reply.json()
        if (body.status !== 'ok')
          throw new Error(`the health check answered ${body.status}`)
        if (!String(body.version).endsWith(sha.slice(0, 7)))
          throw new Error(
            `the server is at ${body.version}, not ${sha.slice(0, 7)}`
          )
        return body
      }
      last = `answered ${reply.status}`
    } catch (error) {
      if (/^the (health check answered|server is at)/.test(message(error)))
        throw error
      last = message(error)
    }
    await ctx.sleep(ctx.pollMs)
  }
  throw new Error(`https://${site} did not answer from here: ${last}`)
}

/** Whether a ledger is from before Mason: a DigitalOcean stack, which nothing here can reach. */
export const isDigitalOceanLedger = ledger => (ledger.version ?? 1) < 3

/** What `down`, `reap` and `status` say of a DigitalOcean stack's ledger, and leave it. */
export const digitalOceanLedgerLine = ledger =>
  `a DigitalOcean stack's ledger (${ledger.id}, ${ledger.state}): take it down with origin/master's stack prune before the base merges`

/** Throws on a ledger entry this tool may not remove. */
export function guardLedger(ledger) {
  if (!ID.test(ledger.id))
    throw new Error(`refusing ledger ${ledger.id}: not an e2e-stack id`)
  const { resources } = ledger
  for (const row of [resources.machine, resources.publisher, resources.space]) {
    if (row != null && !String(row.name).startsWith(ledger.id))
      throw new Error(
        `refusing to remove ${row.name}: it is not ${ledger.id}'s`
      )
  }
  if (
    resources.machine?.pool != null &&
    !stackPool().includes(resources.machine.pool)
  )
    throw new Error(
      `refusing the machine of ${resources.machine.pool}: not a pool name`
    )
}

/** The ledger's machines that Mason recorded an id for and that are not removed yet. */
const recordedMachines = ledger =>
  [ledger.resources.machine, ledger.resources.publisher].filter(
    row => row?.id != null && row.removed !== true
  )

/**
 * Refuses a ledger whose machines are not its own before anything is
 * removed: one whose labels do not hold the stack id, or one Mason answers
 * 404 for. Mason keeps every machine's row, a destroyed one's too, and shows
 * it only to the key that made it, so a 404 means another key made the
 * machine, never that it is gone.
 */
export async function guardMachines(ctx, ledger) {
  for (const row of recordedMachines(ledger)) {
    const now = await ctx.machines.get(row.id)
    if (now == null)
      throw new Error(
        `${ledger.id}'s machines were made by ${ledger.owner ?? 'another key'}; this key cannot see them: take it down with that key`
      )
    if (!(now.labels ?? []).includes(ledger.id))
      throw new Error(
        `refusing to remove the machine ${row.id}: it is not ${ledger.id}'s`
      )
  }
}

/** Machine states Mason is ending or has ended. */
const ENDED = ['destroying', 'destroyed']

/**
 * Everything the ledger names that still exists: its machines and the ids
 * in `labelled` (the key's machines `down` found labelled with the stack id,
 * a create that never answered), each read by its id, not destroying or
 * destroyed, and its Space while it is neither deleting nor deleted. The
 * key's whole machine list, which Mason never shortens, is not read again.
 */
export async function remainingOf(ctx, ledger, labelled = []) {
  const { machines } = ctx
  const left = new Set()
  for (const id of new Set([
    ...recordedMachines(ledger).map(row => row.id),
    ...labelled
  ])) {
    const now = await machines.get(id)
    if (now != null && !ENDED.includes(now.state)) left.add(`machine ${id}`)
  }
  const { space } = ledger.resources
  if (space != null && !spaceGone(await machines.space(space.name)))
    left.add(`Space ${space.name}`)
  return [...left]
}

/** The most of one log that comes back over ssh when scp cannot copy it: its end, where a failure is. */
export const LOG_CAP = 16 * 1024 * 1024

/** An exec that throws answers as one that failed, so nothing here stops a `down`. */
async function answered(run) {
  try {
    return await run()
  } catch (error) {
    return { code: 1, stdout: '', stderr: message(error) }
  }
}

/** `<how> exit <code>: <the first line of stderr>`. */
const failure = (how, got) => {
  const line = String(got.stderr ?? '')
    .split('\n')
    .map(row => row.trim())
    .find(row => row !== '')
  return `${how} exit ${got.code}${line == null ? '' : `: ${line}`}`
}

const MIB = 1024 * 1024
const sizeOfBytes = bytes =>
  bytes >= MIB ? `${Math.round(bytes / MIB)} MiB` : `${bytes} bytes`

/**
 * Brings one log back at mode 0600: by scp, else streamed over the ssh that
 * works, its last LOG_CAP bytes when it is bigger, with a note that says so.
 * Answers `{ ok, note }`, or `{ ok: false, why }` naming both failures.
 */
export async function fetchLog(host, from, to, cap = LOG_CAP) {
  const copied = await answered(() => host.copyBack(from, to))
  if (copied.code === 0) {
    try {
      chmodSync(to, 0o600)
    } catch {
      // scp said it copied: a file it did not leave is caught by whoever reads it.
    }
    return { ok: true }
  }
  // The first line is the file's size, so a cut is known; the rest is its end.
  const streamed = await answered(() =>
    host.ssh(
      `stat -c %s -- ${shellQuote(from)} && tail -c ${cap} -- ${shellQuote(from)}`
    )
  )
  if (streamed.code !== 0)
    return {
      ok: false,
      why: `${failure('scp', copied)}; ${failure('ssh', streamed)}`
    }
  const cut = streamed.stdout.indexOf('\n')
  const size = Number(streamed.stdout.slice(0, cut))
  const body = cut < 0 ? '' : streamed.stdout.slice(cut + 1)
  const truncated = Number.isFinite(size) && size > cap
  const head = truncated
    ? `[truncated: the last ${sizeOfBytes(cap)} of ${sizeOfBytes(size)}]\n`
    : ''
  writeFileSync(to, head + body, { mode: 0o600 })
  chmodSync(to, 0o600)
  return {
    ok: true,
    note: truncated
      ? `over ssh, the last ${sizeOfBytes(cap)} of ${sizeOfBytes(size)}`
      : 'over ssh'
  }
}

/** The units whose journal comes back with the logs. */
export const UNITS = [
  'teamstation',
  'teamstation-ingest',
  'teamstation-e2e-faults',
  RESTARTER.unit,
  BUILDER.unit,
  COLLECTOR.unit,
  'caddy'
]

/** How long each of a teardown's ssh and scp calls may take: a relay that stalls on a machine going away ends there. */
export const BRING_BACK_TIMEOUT_MS = 60_000

/** `host` whose ssh and copyBack end past BRING_BACK_TIMEOUT_MS, unless a call gives its own. */
const withDeadline = host => ({
  ...host,
  ssh: async (command, input, options = {}) =>
    await host.ssh(command, input, {
      timeoutMs: BRING_BACK_TIMEOUT_MS,
      ...options
    }),
  copyBack: async (from, to, options = {}) =>
    await host.copyBack(from, to, {
      timeoutMs: BRING_BACK_TIMEOUT_MS,
      ...options
    })
})

/**
 * Copies the machine's logs into ~/.local/state/teamstation-e2e/stack-logs/<id>/, and its pool name's
 * certificate into the cache. Nothing here stops a `down`: a machine that no
 * longer answers is still destroyed.
 */
async function bringBack(ctx, ledger) {
  const files = filesOf(ctx.dirs, ledger.id)
  const host = withDeadline(ctx.remoteFor(ledger.resources.machine.id))
  mkdirSync(files.logs, { recursive: true, mode: 0o700 })
  const copied = []
  const missing = []
  for (const log of [
    SERVER.serverLog,
    SERVER.ingestLog,
    SERVER.faultsLog,
    SERVER.caddyLog
  ]) {
    const name = log.split('/').at(-1)
    const got = await fetchLog(host, log, join(files.logs, name))
    if (got.ok) copied.push(got.note == null ? name : `${name} (${got.note})`)
    else missing.push(`${name} (${got.why})`)
  }
  const journals = [
    {
      name: 'journal.log',
      host,
      command: `journalctl ${UNITS.map(unit => `-u ${unit}`).join(' ')} --no-pager -o short-iso`
    }
  ]
  const publisher = ledger.resources.publisher
  if (publisher?.id != null && publisher.removed !== true) {
    journals.push({
      name: 'publisher.log',
      host: withDeadline(ctx.remoteFor(publisher.id)),
      command: `journalctl -u ${PUBLISHER_UNIT} --no-pager -o short-iso`
    })
  }
  for (const { name, host: from, command } of journals) {
    const got = await answered(() => from.ssh(command))
    if (got.code === 0) {
      writeFileSync(join(files.logs, name), got.stdout, { mode: 0o600 })
      copied.push(name)
    } else missing.push(`${name} (${failure('ssh', got)})`)
  }
  const notBack =
    missing.length === 0 ? '' : `; not back: ${missing.join(', ')}`
  ctx.say(
    copied.length === 0
      ? `no logs came back from ${ledger.id}${notBack}`
      : `logs in ${files.logs}: ${copied.join(', ')}${notBack}`
  )
  const name = ledger.resources.machine.pool
  if (name != null) await keepCertificate(ctx, host, name)
}

/**
 * Stops a stack that is still coming up, for a lone run's stop and a
 * sweep's alike (run.mjs, sweep/sweep.mjs): one path, the wait its
 * caller's. `state()` answers `{ made, failedAlone }` of its `up`
 * (`failedAlone`: it failed by itself, never stopped), and `settled` is a
 * promise that settles once that up answers either way. Answers:
 *
 *  - `failed`: the up failed by itself and took down what it made; nothing is done.
 *  - `made`: the up answered a handle; the caller takes the stack down.
 *  - `stopped`: the up stopped at its next step; what its ledger names is taken down.
 *  - `late`: the up did not answer within `waitMs`, twice. What its ledger
 *    names was taken down after each wait; an up that answers after that
 *    made what no ledger take-down saw, which the caller takes down when it
 *    can hear it (a lone run, in its finally).
 *
 * Before up answers, `abort()` tells it to stop at its next step; once a
 * wait runs out, what its ledger names (`takeDown`) goes, and it is waited
 * on once more. `name()` names the stack in what is said.
 */
export async function stopStackComingUp({
  abort,
  settled,
  state,
  takeDown,
  waitMs,
  sleep: wait = sleep,
  say = () => {},
  name = () => 'the stack'
}) {
  if (state().failedAlone) return 'failed'
  if (state().made) return 'made'
  abort()
  say(`${name()} is still being made: stopping it, and taking it down`)
  const within = async () =>
    await Promise.race([settled, wait(waitMs).then(() => 'late')])
  let late = (await within()) === 'late'
  if (late) {
    say(
      `${name()} did not stop within ${waitMs / 1000} s: taking down what its ledger names, then again once it stops`
    )
    await takeDown().catch(error =>
      say(`taking ${name()} down failed: ${error.message}`)
    )
    late = (await within()) === 'late'
  }
  if (state().failedAlone) return 'failed'
  if (state().made) return 'made'
  await takeDown()
  return late ? 'late' : 'stopped'
}

/**
 * Removes what the ledger names, confirms it is gone, and deletes the run's
 * local files. The Space goes first (its key revoked at once), then both
 * machines; destroying the stack's machine frees its name's pair.
 */
export async function down(ctx, id) {
  if (!ID.test(String(id)))
    throw new Error(
      `${id} is not an e2e-stack id (e2e-stack-[<label>-]<stamp>)`
    )
  const ledger = readLedger(ctx.dirs, id)
  if (ledger == null)
    throw new Error(`no ledger for ${id} in ${ctx.dirs.ledgers}`)
  if (isDigitalOceanLedger(ledger))
    throw new Error(`refusing ${digitalOceanLedgerLine(ledger)}`)
  guardLedger(ledger)
  await guardMachines(ctx, ledger)
  const { machines, say } = ctx
  const { resources } = ledger
  Object.assign(ledger, { state: 'removing', host: ctx.host, pid: ctx.pid })
  save(ctx, ledger)
  const problems = []
  const attempt = async (what, work) => {
    try {
      await work()
    } catch (error) {
      problems.push(what)
      say(`could not remove ${what}: ${message(error)}`)
    }
  }
  // The machine's logs, and its certificate, before anything goes: not from a machine Mason says has ended or is gone.
  if (resources.machine?.id != null && resources.machine.removed !== true) {
    const asked = await machines.get(resources.machine.id).then(
      found => ({ state: found == null ? 'gone' : found.state }),
      () => ({})
    )
    if (
      asked.state === 'gone' ||
      ENDED.includes(asked.state) ||
      asked.state === 'init-failed'
    )
      say(
        `${resources.machine.id} is ${asked.state} on Mason: no logs to bring back`
      )
    else await bringBack(ctx, ledger)
  }

  const { space } = resources
  if (space != null && space.removed !== true) {
    await attempt(`the Space ${space.name}`, async () => {
      await machines.deleteSpace(space.name)
      space.removed = true
      save(ctx, ledger)
      say(`deleted the Space ${space.name}`)
    })
  }
  for (const row of [resources.publisher, resources.machine]) {
    if (row == null || row.removed === true) continue
    await attempt(`the machine ${row.id ?? row.name}`, async () => {
      if (row.id != null) await machines.destroy(row.id)
      row.removed = true
      save(ctx, ledger)
      say(`destroyed ${row.name}${row.id == null ? '' : ` (${row.id})`}`)
    })
  }
  // A machine whose create never answered still carries the stack's label: the key's machines are listed once, and each found is confirmed by its id.
  const labelled = []
  await attempt(`the machines labelled ${id}`, async () => {
    for (const machine of await machines.list()) {
      if (
        (machine.labels ?? []).includes(id) &&
        (machine.labels ?? []).includes(TAG) &&
        !ENDED.includes(machine.state)
      ) {
        labelled.push(machine.id)
        await machines.destroy(machine.id)
        say(`destroyed ${machine.id}, labelled ${id}`)
      }
    }
  })

  let left = []
  for (let tries = 1; ; tries++) {
    left = await remainingOf(ctx, ledger, labelled)
    if (left.length === 0 || tries >= ctx.confirmTries) break
    await ctx.sleep(ctx.pollMs)
  }
  if (problems.length > 0 || left.length > 0) {
    save(ctx, ledger)
    throw new Error(
      `${id} is not all gone: ${[...new Set([...problems, ...left])].join(', ')}; run down again, or reap`
    )
  }
  const files = filesOf(ctx.dirs, id)
  // Removed, and saved so, before its files go: a refused file never leaves a gone stack looking live to the next down or reap.
  Object.assign(ledger, {
    state: 'removed',
    removedAt: ctx.now().toISOString()
  })
  save(ctx, ledger)
  say(
    `${id} is removed and confirmed gone; its ledger stays at ${files.ledger}`
  )
  // The handle carries the stack's fault token and database password: removed from the stacks directory alone (ownFiles.mjs, the
  // approved exception), the directory the runner was given resolved first, so a linked one (TS_E2E_STACKS) counts as its own.
  for (const refusal of removeOwnFiles(resolve(ctx.dirs.stacks), [
    basename(files.handle)
  ]))
    say(`${id}: ${refusal}; remove it by hand`)
}

/** A sweep's stamp in a browser machine's labels (its run tag, `teamstation-e2e-browser-<stamp>`), or undefined. */
export const browserStampOf = labels =>
  (labels ?? [])
    .map(
      label => new RegExp(`^${BROWSER_TAG}-(\\d{8}-\\d{6})$`).exec(label)?.[1]
    )
    .find(stamp => stamp != null)

/**
 * Takes down every ledger that is neither up nor going on, and every stack
 * that is up but idle (isIdle) unless `idle` is false, then destroys the
 * key's stack machines and deletes its `e2e-stack-*` Spaces that no live
 * ledger names, once left over, and its sweeps' browser machines over
 * BROWSER_LEFTOVER_MS old whose sweep is not going on (isSweepLive). A
 * DigitalOcean stack's ledger is named and left. Answers what went.
 */
export async function reap(ctx, { idle: probe = true } = {}) {
  const { machines } = ctx
  const gone = []
  for (const { id } of readLedgers(ctx.dirs)) {
    // Read again at its turn: taking down the ones before it takes minutes.
    const ledger = readLedger(ctx.dirs, id)
    if (ledger == null || ledger.state === 'removed') continue
    if (isDigitalOceanLedger(ledger)) {
      ctx.say(digitalOceanLedgerLine(ledger))
      continue
    }
    // An up stack whose machine Mason has ended (its TTL ran out) is over, whatever its ledger says.
    const ended =
      ledger.state === 'up' &&
      ledger.resources?.machine?.id != null &&
      ENDED.includes(
        (await machines.get(ledger.resources.machine.id).catch(() => undefined))
          ?.state
      )
    const idle = probe && !ended && (await isIdle(ctx, ledger))
    if (!ended && !idle && leftOver(ledger, ctx) == null) continue
    ctx.say(
      ended
        ? `${ledger.id}'s machine has ended; taking it down`
        : idle
          ? `${ledger.id} is up but has carried no traffic for ${IDLE_MS / 3600000} h; taking it down`
          : `${ledger.id} was left ${ledger.state}; taking it down`
    )
    try {
      await down(ctx, ledger.id)
      gone.push(ledger.id)
    } catch (error) {
      ctx.say(message(error))
    }
  }
  const ledgers = readLedgers(ctx.dirs).filter(
    ledger => !isDigitalOceanLedger(ledger)
  )
  const liveIds = new Set(
    ledgers
      .filter(
        ledger => ledger.state !== 'removed' && leftOver(ledger, ctx) == null
      )
      .map(ledger => ledger.id)
  )
  const known = new Set(ledgers.map(ledger => ledger.id))
  const now = ctx.now().getTime()
  // Named by no ledger here: perhaps another machine's stack, so only once it is ORPHAN_MS old.
  const orphan = (stack, madeAt) =>
    stack != null &&
    !liveIds.has(stack) &&
    (known.has(stack) || now - madeAt > ORPHAN_MS)
  // A sweep's browser machines: its pass destroys them, so one still here outlived its sweep.
  const sweepStamp = ledger =>
    ledger.stamp ?? String(ledger.id).slice('e2e-sweep-'.length)
  const sweepLedgers = readSweepLedgers(ctx.dirs.runs)
  const liveSweeps = new Set(
    sweepLedgers.filter(ledger => isSweepLive(ledger, ctx)).map(sweepStamp)
  )
  const knownSweeps = new Set(sweepLedgers.map(sweepStamp))
  // A sweep this machine's runs folder knows, and that has ended, leaves its
  // browser machines after BROWSER_LEFTOVER_MS. One it does not know may be
  // another lane's sweep with a runs folder of its own, going on for most of
  // a day: like a stack no ledger here names, it waits ORPHAN_MS.
  const browserLeft = (stamp, madeAt) =>
    stamp != null &&
    !liveSweeps.has(stamp) &&
    now - madeAt > (knownSweeps.has(stamp) ? BROWSER_LEFTOVER_MS : ORPHAN_MS)
  for (const machine of await machines.list()) {
    const labels = machine.labels ?? []
    if (ENDED.includes(machine.state)) continue
    const madeAt = machine.createdAt ?? now
    if (labels.includes(TAG) && orphan(stackIdOf(labels), madeAt)) {
      await machines.destroy(machine.id)
      gone.push(`machine ${machine.id} of ${stackIdOf(labels)}`)
    } else if (
      labels.includes(BROWSER_TAG) &&
      browserLeft(browserStampOf(labels), madeAt)
    ) {
      ctx.say(
        `destroying the browser machine ${machine.id}: ${knownSweeps.has(browserStampOf(labels)) ? `its sweep is not going on, and it is over ${BROWSER_LEFTOVER_MS / 3600000} h old` : `no sweep ledger here names it, and it is over ${ORPHAN_MS / 3600000} h old`}`
      )
      await machines.destroy(machine.id)
      gone.push(`browser machine ${machine.id}`)
    }
  }
  for (const space of await machines.spaces()) {
    if (space.state !== 'ready' || !ID.test(space.name)) continue
    if (!orphan(space.name, space.createdAt ?? now)) continue
    await machines.deleteSpace(space.name)
    gone.push(`Space ${space.name}`)
  }
  return gone
}

/**
 * The pool from Mason's address pairs, each name free or held and by which
 * machine and stack; then every ledger not yet removed, the key's stack
 * machines holding no name, and its live `e2e-stack-*` Spaces, as lines.
 */
export async function status(ctx) {
  const { machines } = ctx
  const lines = []
  const pairs = await machines.addresses()
  const ledgers = readLedgers(ctx.dirs)
  const stackOfMachine = new Map(
    ledgers.flatMap(ledger =>
      [ledger.resources?.machine?.id]
        .filter(id => id != null)
        .map(id => [id, ledger.id])
    )
  )
  for (const name of stackPool()) {
    const pair = pairOf(pairs, name)
    if (pair == null) lines.push(`${name}: not in Mason's address pool`)
    else if (pair.state === 'free')
      lines.push(`${name}: free (${pair.ip}, ${pair.region})`)
    else
      lines.push(
        `${name}: ${heldBy(pair)}${pair.machine != null && stackOfMachine.has(pair.machine) ? ` (${stackOfMachine.get(pair.machine)})` : ''}, ${pair.ip} in ${pair.region}`
      )
  }
  for (const ledger of ledgers) {
    if (ledger.state === 'removed') continue
    lines.push(
      isDigitalOceanLedger(ledger)
        ? `ledger ${ledger.id}: ${digitalOceanLedgerLine(ledger)}`
        : `ledger ${ledger.id}: ${ledger.state}${isLive(ledger, ctx) ? '' : ', left over'}, from ${ledger.host}`
    )
  }
  for (const machine of await machines.list()) {
    const labels = machine.labels ?? []
    if (
      !labels.includes(TAG) ||
      ENDED.includes(machine.state) ||
      machine.addressPair != null
    )
      continue
    lines.push(
      labels.includes('publisher')
        ? `machine ${machine.id} (${machine.state}), ${stackIdOf(labels)}'s publisher`
        : `machine ${machine.id} (${machine.state}) of ${stackIdOf(labels) ?? 'no stack'}, holding no name`
    )
  }
  for (const space of await machines.spaces())
    if (ID.test(space.name)) lines.push(`Space ${space.name} (${space.state})`)
  return lines
}

/** Mason's DEV_SPACE testing secret, `{ devSpace }`, from the Mason target `env` names; Blocked when Mason has none. */
export async function devSpaceSecret(env = process.env) {
  // Imported here: testingSecrets.mjs imports this module.
  const { testingSecretsFor } = await import('../testingSecrets.mjs')
  return await testingSecretsFor({
    names: ['devSpace'],
    resolveTarget: () => masonTarget({ env })
  })
}

export const USAGE =
  'usage: npm run e2e-stack -- up [--ref <ref>] [--name <pool name>] [--bench-ip <address>] [--size <slug or NxGB>] [--dev-space <bucket>/<region>] | down <id> | status | reap'

/**
 * The script entry, `npm run e2e-stack`, which a person and the reaper's
 * launchd job call with no secrets
 * file: its Mason is the Mason target (machines.mjs masonFor), with this
 * runner setting addressPairLabel, as the runner's and `cli.mjs stack`'s is. Answers its
 * exit code.
 */
export async function main(argv, deps = {}) {
  const [command, ...rest] = argv
  const env = deps.env ?? process.env
  let ctx
  try {
    const config = loadConfig({ env })
    ctx = contextOf({
      mason: masonFor(env),
      addressLabel: config.addressPairLabel,
      runsDir: config.runsDir,
      ...deps
    })
  } catch (error) {
    ;(deps.say ?? console.log)(message(error))
    return 1
  }
  try {
    // The site (../site.mjs), Mason's testing secrets, before a command that names a stack.
    if (['up', 'down', 'status', 'reap'].includes(command)) {
      const [{ loadSite }, { masonTarget }] = await Promise.all([
        import('../testingSecrets.mjs'),
        import('../mason.mjs')
      ])
      await (deps.loadSite ?? loadSite)({
        resolveTarget: () => masonTarget({ env }),
        fetchFn: deps.fetchFn,
        say: ctx.say
      })
    }
    if (command === 'up') {
      // A plain stack, seeded with baseline; a stack with services is `npm run e2e -- stack up --services …`.
      const options = parseUpArgs(rest)
      // Without --dev-space, Mason's DEV_SPACE: Blocked naming it when Mason has none.
      if (options.devSpace == null)
        options.devSpace = devSpaceFrom(
          undefined,
          await (deps.devSpaceSecret ?? devSpaceSecret)(env)
        )
      const handle = await up(ctx, options)
      ctx.say(`handle: ${handle}`)
    } else if (command === 'down' && rest.length === 1) {
      await down(ctx, rest[0])
    } else if (command === 'status' && rest.length === 0) {
      for (const line of await status(ctx)) ctx.say(line)
    } else if (command === 'reap' && rest.length === 0) {
      const gone = await reap(ctx)
      ctx.say(
        gone.length === 0 ? 'nothing to reap' : `reaped ${gone.join(', ')}`
      )
    } else {
      ctx.say(USAGE)
      return 2
    }
    return 0
  } catch (error) {
    ctx.say(message(error))
    return 1
  }
}

if (
  process.argv[1] != null &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  main(process.argv.slice(2)).then(code => process.exit(code))
}
