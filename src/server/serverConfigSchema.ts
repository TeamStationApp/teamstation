import {
  asArray,
  asBoolean,
  asEither,
  asNumber,
  asObject,
  asOptional,
  asString,
  asValue
} from 'cleaners'

import { asHttpsUrl } from '../common/distribution'
import { asAppLinksConfig, asOrigin } from './appLinks/config'
import { GOOGLE_ISSUER } from './auth/google/settings'
import type { SpaceSettings } from './media/spacesHls'
import { asOAuthConfig } from './oauth/config'

/** How often the ingest syncs when nothing woke it sooner: `live.resyncMs`. */
export const LIVE_RESYNC_MS = 15_000

/**
 * How many seconds of a live stream's newest pieces the ingest keeps on its
 * own disk once the Space has them: `live.localTailSec`.
 */
export const LIVE_LOCAL_TAIL_SEC = 60

export const asServerConfig = asObject({
  apiRateLimitMode: asOptional(asValue('off', 'observe', 'enforce'), 'observe'),
  /** Fresh publications only; history delivery remains enabled independently. */
  chatHistoryRecoveryEnabled: asOptional(asBoolean, false),
  /** Separate restricted login; never substitute the application owner. */
  analyticsReaderUrl: asOptional(asString),
  logWriteToken: asOptional(asString),
  oauth: asOptional(asOAuthConfig),
  buildsUrl: asOptional(asHttpsUrl),
  /**
   * The display key for browsers; never a server or Android credential. The web
   * map sends no `Referer`, so it cannot carry an HTTP-referrer restriction.
   */
  googleMaps: asOptional(asObject({ webApiKey: asString })),
  /**
   * Sign in with Google: the web client's credentials, and which of the
   * website and the two apps offer it. Without credentials, none does.
   * `issuer` is Google unless a test names a stand-in: `https`, or `http` on
   * 127.0.0.1 (`src/server/auth/google/settings.ts`).
   */
  googleSignIn: asOptional(
    asObject({
      clientId: asString,
      clientSecret: asString,
      issuer: asOptional(asString, GOOGLE_ISSUER),
      web: asOptional(asBoolean, false),
      ios: asOptional(asBoolean, false),
      android: asOptional(asBoolean, false)
    })
  ),
  /** The address-search and geocoding service (Photon) of a server with no Google Places key. */
  eventGeocoderUrl: asOptional(asString),
  googlePlaces: asOptional(
    asObject({
      apiKey: asString,
      baseUrl: asOptional(asString, 'https://places.googleapis.com')
    })
  ),
  /**
   * Where search's Jev ranking calls TypeSafe's System One API. The key is a
   * node setting (`PUT /node/jev-key`), never in this file. Tests and the
   * end-to-end stack point `baseUrl` at a stand-in.
   */
  jev: asOptional(
    asObject({
      baseUrl: asOptional(asString, 'https://api.typesafe.ai')
    }),
    { baseUrl: 'https://api.typesafe.ai' }
  ),
  /**
   * Where the server keeps DB-IP's free IP-to-city database (CC BY 4.0,
   * credited on About TeamStation), which ranks a reader's place pills near
   * their address when no group of theirs has a place. Absent, it is kept
   * in `ipPlaces` under the service's state directory (`STATE_DIRECTORY`),
   * and off where there is none (a laptop, the test suites); `false` turns
   * it off.
   * `source` is the download address, `{month}` for `YYYY-MM`; tests point
   * it at a stand-in.
   */
  ipPlaces: asOptional(
    asEither(
      asValue(false),
      asObject({ dir: asString, source: asOptional(asString) })
    )
  ),
  /** Where the API listens. */
  listenHost: asOptional(asString, '127.0.0.1'),
  listenPort: asOptional(asNumber, 9100),

  /**
   * How many worker processes to fork. Zero means one per CPU, which is what
   * production wants; set it to 1 when debugging so breakpoints behave.
   */
  clusterWorkers: asOptional(asNumber, 0),

  /**
   * Whether this process forks and supervises the stats builder.
   *
   * On by default. Only for debugging: switch it off to run `stats-builder`
   * by hand beside the server.
   */
  statsBuilder: asOptional(asBoolean, true),

  /**
   * Whether this node's primary runs the purges, the key sweep, the hourly
   * sweep that finishes discards, the warnings of expiring local copies, the
   * reopening of interrupted uploads, the chat reconciler and the stats
   * builder (which `statsBuilder` then still governs). True on exactly one
   * node, false on the others. The relay is not among them: each API primary
   * is a candidate.
   *
   * These act on the disk of the node they run on, so a second API node needs
   * ownership first. A Director upload's parts are on the node that received
   * it, and reopening has no owner filter: a node with this off leaves its own
   * interrupted uploads `assembling`, and the jobs node's restart could reopen
   * another node's. The discard sweep deletes part folders from its own node's
   * uploads, so a discard's parts on another node are marked done and left
   * behind. Chat attachment and replaced-recording purges have the same limit.
   */
  backgroundJobs: asOptional(asBoolean, true),

  /** Postgres for TeamStation's own data. */
  databaseUrl: asOptional(
    asString,
    'postgres://localhost:5432/teamstation_dev'
  ),

  /**
   * A transaction-mode connection pooler in front of the same database, which
   * request traffic goes through. Empty means `databaseUrl`, so a deployment
   * without a pooler connects directly. `LISTEN` and migrations never use it.
   */
  databasePoolUrl: asOptional(asString, ''),

  /**
   * How a process hears the server's notices. `postgres` holds a direct
   * connection in every process. `valkey` holds one, in one elected API
   * primary, which republishes to Valkey for the rest.
   */
  changeFeed: asOptional(asValue('postgres', 'valkey'), 'postgres'),

  /**
   * The oldest game socket protocol (`GAME_SOCKET_PROTOCOL`) a game or scope
   * subscribe, or an app's save of a game's plays, may name. An app that
   * sends an older one, or none, is told to update: it follows no game live
   * and no screen's notices, or saves no plays. It only raises the floors in
   * code, 3 for a subscribe (`MINIMUM_GAME_SOCKET_PROTOCOL`) and 7 for a save
   * (`MINIMUM_SAVE_PROTOCOL`): every server writes the value it started with
   * back into this file, so a lower one stays pinned here.
   */
  gameSocketMinimumProtocol: asOptional(asNumber, 3),

  /** How many connections each kind of process keeps in its pool. */
  databasePoolSizes: asOptional(
    asObject({
      worker: asOptional(asNumber, 10),
      primary: asOptional(asNumber, 3),
      statsBuilder: asOptional(asNumber, 3),
      ingest: asOptional(asNumber, 3),
      pushSender: asOptional(asNumber, 3)
    }),
    () => ({
      worker: 10,
      primary: 3,
      statsBuilder: 3,
      ingest: 3,
      pushSender: 3
    })
  ),

  /**
   * Whether each process times the first statement of every checkout from its
   * pool, which is where a transaction-mode pooler hands out a server
   * connection, and logs a `db-wait` line of those times once a minute. Each
   * time is that statement's round trip: the pooler's wait and the
   * statement's execution, not Node's own queue for a pool client.
   */
  logDatabaseWait: asOptional(asBoolean, false),

  /**
   * PeerTube's database, read-only, used only by the importer. Empty when
   * there is nothing to import.
   */
  peertubeDatabaseUrl: asOptional(asString, ''),

  /** Where uploads and live streams are remuxed before they go to the Space. */
  workDir: asOptional(asString, '/var/app/work'),

  /** Finished HLS, served from here until it is verified in the Space. */
  mediaDir: asOptional(asString, '/var/app/media'),
  /**
   * Where a Director's upload waits while its parts arrive.
   *
   * Its own setting rather than a corner of `mediaDir`, because the two are
   * different kinds of thing: media is what the site serves and may be
   * read-only, while this is scratch — gigabytes of parts that exist for an
   * hour and are deleted.
   *
   * Empty means `<mediaDir>/uploads`.
   */
  uploadsDir: asOptional(asString, ''),

  /** PeerTube's HLS, read-only, for videos imported from it. */
  peertubeMediaDir: asOptional(asString, ''),

  /** The pinned build. The FFmpeg contract tests refuse to run on another. */
  ffmpegPath: asOptional(asString, '/opt/homebrew/bin/ffmpeg'),
  ffmpegVersion: asOptional(asString, '9.0.2'),

  /** DigitalOcean Space holding finished HLS. */
  space: asOptional(
    asObject<SpaceSettings>({
      endpoint: asOptional(asString, 'https://sfo3.digitaloceanspaces.com'),
      region: asOptional(asString, 'sfo3'),
      bucket: asOptional(asString, 'media-bucket'),
      accessKeyId: asOptional(asString, ''),
      secretAccessKey: asOptional(asString, ''),
      pathStyle: asOptional(asBoolean, false),
      /**
       * Where viewers fetch public media (pieces and recordings under a
       * video's secret path): the CDN endpoint's origin, or any base URL with
       * a path. Empty means the bucket's own base. The web app's CSP allows
       * its origin, and is fixed when the web app is built, so a change here
       * means a build, not just a restart.
       */
      mediaBaseUrl: asOptional(asString, ''),
      readOnlySource: asOptional(
        asObject({
          endpoint: asString,
          region: asString,
          bucket: asString,
          accessKeyId: asString,
          secretAccessKey: asString,
          pathStyle: asOptional(asBoolean, false),
          keys: asArray(asString)
        })
      )
    }),
    {
      endpoint: 'https://sfo3.digitaloceanspaces.com',
      region: 'sfo3',
      bucket: 'media-bucket',
      accessKeyId: '',
      secretAccessKey: '',
      pathStyle: false,
      mediaBaseUrl: ''
    }
  ),

  /**
   * Where sign-in codes are sent from. Empty means nothing is sent, and the
   * code is only written to the log — which is fine in development and is a
   * locked door in production, since many of the migrated accounts have no
   * password and a code is their only way in.
   *
   * `caFile` is a PEM file of the certificates the relay's is checked
   * against, in place of the system's: for a relay whose certificate no
   * public authority signed, such as an end-to-end stack's mail capture
   * (`e2e/faults/mailCapture.ts`). Empty, the system's are used.
   */
  smtp: asOptional(
    asObject({
      host: asOptional(asString, ''),
      port: asOptional(asNumber, 587),
      secure: asOptional(asBoolean, false),
      user: asOptional(asString, ''),
      password: asOptional(asString, ''),
      fromAddress: asOptional(asString, ''),
      fromName: asOptional(asString, 'TeamStation'),
      caFile: asOptional(asString, '')
    }),
    {
      host: '',
      port: 587,
      secure: false,
      user: '',
      password: '',
      fromAddress: '',
      fromName: 'TeamStation',
      caFile: ''
    }
  ),

  /** Signing key for session tokens. Generated on first run if left empty. */
  sessionSecret: asOptional(asString, ''),

  /** Signs `/media` playback tokens. The reverse proxy has them checked. */
  mediaSecret: asOptional(asString, ''),

  /**
   * Derives each account's key for device event control: the protocol a
   * Director uses to set the publishing event of nearby devices signed in to
   * the same account (`GET /api/v1/device-event-control/key`).
   *
   * Its own secret, and deliberately not `sessionSecret`, which also seals
   * live stream keys: this one can be rotated at any time, and the only cost
   * is that every device fetches its key again. Empty switches the feature
   * off; the route then answers 503 `deviceEventControlUnavailable`. Generate
   * one with 32 random bytes as hex. A secret shorter than 32 bytes is refused
   * the same way, and said at startup: its key ID, which every signed-in
   * device receives, would give it away.
   */
  deviceEventControlSecret: asOptional(asString, ''),

  /**
   * The issuer device event control derives each account's key from, where
   * that is not `publicUrl`.
   *
   * Devices cache their key per server and pair on the LAN only with peers
   * that name the same issuer, so the key must not change when the
   * deployment's public address does. A deployment that moves its address
   * names the old origin here and every key it ever handed out stays good.
   * Absent is `publicUrl`.
   */
  eventControlIssuer: asOptional(asOrigin),

  /**
   * The apps this server signs in through their own link hosts, and the other
   * servers those hosts may send a browser to (`src/server/appLinks/`).
   *
   * A sign-in request names its app's link host as `appOrigin`; one that is not
   * listed here is refused. The hosts listed here are answered with the app's
   * verification files and `GET /signin/:token`. Absent is no apps, which
   * refuses every `appOrigin` and leaves sign-in links on `publicUrl`.
   */
  appLinks: asOptional(asAppLinksConfig, () => ({
    knownServers: [],
    apps: []
  })),

  /**
   * What this deployment is called, where that is not `PRIMARY_HOST`.
   *
   * A **host**, with no scheme: `devhost2.example-ts.test`, `127.0.0.1:9100`.
   * `https` is implied, except for an IP address or `localhost`, which imply
   * `http`; the stream URL is built from the same name. Every link this
   * server hands out — playback, invites, sign-in, RTMP — is built from it.
   *
   * Empty is production, which is the whole point of it being empty: the one
   * deployment that runs at the address in the source says nothing, and the
   * development clones each say their own name once, here, instead of a
   * branch editing a tracked file it must then remember not to land.
   */
  primaryUrlOverride: asOptional(asString, ''),

  /**
   * True only on a seat or stack that holds invented data: the fixtures script
   * (`npm run fixtures`) refuses to run anywhere else, and `test.rateLimitScale`
   * applies only here. Production never sets it, so production neither reads
   * that setting nor pays for the query.
   */
  testSettings: asOptional(asBoolean, false),

  /**
   * Where this server reports crashes and unhandled errors: a Sentry DSN, and
   * the environment its events are filed under.
   *
   * An empty DSN reports nothing. An empty environment is worked out from
   * `primaryHost` — `production`, or a development seat's own name — so a
   * checkout without `primaryUrlOverride` would call itself production; one
   * that reports from a workstation says `development` here.
   */
  sentry: asOptional(
    asObject({
      dsn: asOptional(asString, ''),
      environment: asOptional(asString, '')
    }),
    { dsn: '', environment: '' }
  ),

  /**
   * Serve `/media` from Node. **Development only**: in production a proxy serves
   * those bytes, and turning this on would put every segment of every video
   * through the API.
   */
  serveMediaLocally: asOptional(asBoolean, false),

  /**
   * Whether this deployment deletes recordings an upload replaced, once their
   * month is up.
   *
   * **Off by default, and it has to be, because a bucket may be shared.**
   * Another deployment may hold rows naming the same objects, and one that
   * swept would delete bytes the other is serving. The deletion is real and
   * irreversible, so it is opt-in per deployment rather than something a
   * branch can switch on by being deployed.
   */
  purgeReplacedRecordings: asOptional(asBoolean, false),

  /** Origins the app may call the API from. */
  corsOrigins: asOptional(asArray(asString), [
    'http://localhost:8080',
    'http://127.0.0.1:8080'
  ]),

  /**
   * Redis, which holds every game's scoreboard and carries its changes from
   * worker to worker. Empty `prefix` means `ts:<database name>`, so deployments
   * that share one Redis, each with its own database, never meet.
   *
   * `caFile` is the certificate authority to check TLS against, for a server
   * that signs with its own CA. Empty for a local Redis.
   */
  redis: asOptional(
    asObject({
      url: asOptional(asString, 'redis://127.0.0.1:6379'),
      prefix: asOptional(asString, ''),
      caFile: asOptional(asString, '')
    }),
    { url: 'redis://127.0.0.1:6379', prefix: '', caFile: '' }
  ),

  /**
   * Dictation on the scoring screen: xAI's dictation model for speech to text
   * and an LLM for the tool calls — xAI's by default, OpenAI's or Anthropic's
   * when their keys are here and the scorer picks one. Absent, the route is not mounted and
   * `/health` says so, which is how the client knows not to show the button.
   * `baseUrl` and `sttUrl` exist so a test can point either somewhere else.
   */
  dictation: asOptional(
    asObject({
      apiKey: asString,
      baseUrl: asOptional(asString, 'https://api.x.ai/v1'),
      sttUrl: asOptional(asString, 'wss://api.x.ai/v1/stt'),
      sttModel: asOptional(asString, 'grok-voice-transcribe-2.0'),
      model: asOptional(asString, 'grok-4.3'),
      /** Keys for the GPT and Claude models; without one, those are not offered. */
      openai: asOptional(
        asObject({
          apiKey: asString,
          baseUrl: asOptional(asString, 'https://api.openai.com/v1')
        })
      ),
      anthropic: asOptional(
        asObject({
          apiKey: asString,
          baseUrl: asOptional(asString, 'https://api.anthropic.com/v1')
        })
      )
    })
  ),

  /**
   * The replay's announcer: xAI's text to speech reads the sentences the
   * server writes from a game's own plays. `apiKey` falls back to
   * dictation's; with neither, narration is off and `/health` says so.
   * `baseUrl` exists so a test can point it somewhere else.
   */
  speech: asOptional(
    asObject({
      apiKey: asOptional(asString),
      baseUrl: asOptional(asString, 'https://api.x.ai/v1'),
      voice: asOptional(asString, 'rex'),
      speed: asOptional(asNumber, 1.1),
      bitRate: asOptional(asNumber, 64000)
    })
  ),

  /**
   * Tess, the assistant: Anthropic's Messages API. `apiKey` falls back to
   * dictation's Anthropic key; with neither, Tess is off and `/health` says
   * so. `baseUrl` exists so a test can point it somewhere else.
   */
  tess: asOptional(
    asObject({
      apiKey: asOptional(asString),
      baseUrl: asOptional(asString, 'https://api.anthropic.com/v1'),
      model: asOptional(asString, 'claude-sonnet-5-5')
    })
  ),

  /**
   * Notifications on phones and browsers (`src/server/push/config.ts`).
   *
   * Each service is off until its keys are here, and the devices registered
   * for it are kept and skipped. `apns.p8Key` is the auth key's PEM, `fcm`
   * the service account's email and PEM, `webPush` the VAPID pair in
   * base64url with its `mailto:` or `https:` subject. `iosFiltering` is on
   * once Apple has granted the notification-filtering entitlement: group
   * messages then go to iPhones as alerts the app may hide, rather than as
   * background pushes. `logFile` also writes every message, one JSON line
   * each, for a development seat or an end-to-end test to replay;
   * `logOnly` writes them there and sends none on, for an end-to-end stack.
   * `chatHoldSeconds` is how long a chat post waits before it wakes anybody,
   * so a member who reads it in the app meanwhile is not notified; an
   * end-to-end stack sets it low.
   */
  push: asOptional(
    asObject({
      apns: asOptional(
        asObject({
          keyId: asString,
          teamId: asString,
          p8Key: asString,
          topic: asString
        })
      ),
      fcm: asOptional(
        asObject({
          projectId: asString,
          clientEmail: asString,
          privateKey: asString
        })
      ),
      webPush: asOptional(
        asObject({
          publicKey: asString,
          privateKey: asString,
          subject: asString
        })
      ),
      iosFiltering: asOptional(asBoolean, false),
      logFile: asOptional(asString, ''),
      logOnly: asOptional(asBoolean, false),
      chatHoldSeconds: asOptional(asNumber, 15)
    })
  ),

  /** Log every request. Noisy, but useful while the server is still new. */
  logRequests: asOptional(asBoolean, true),

  /**
   * Live streaming in: the RTMP ingest, and the URL people are given for it.
   *
   * `bindHost` is what the ingest listens on; what a stream URL is *printed*
   * as comes from `primaryUrlOverride` above, because the name an encoder on
   * somebody's laptop reaches this machine by is the same name a browser
   * reaches it by, and there is no reason for a deployment to say it twice.
   *
   * Moving the port changes every URL shown from then on; keys already issued keep working, since the key is
   * not tied to the port.
   */
  live: asOptional(
    asObject({
      enabled: asOptional(asBoolean, true),
      bindHost: asOptional(asString, '0.0.0.0'),
      port: asOptional(asNumber, 1936),
      /** The RTMP application name: `rtmp://host:port/<app>/<key>`. */
      app: asOptional(asString, 'live'),
      /** Segment length. A multiple of the encoder's keyframe interval. */
      segmentSeconds: asOptional(asNumber, 4),
      /**
       * How much room must be left before a new stream is allowed to start.
       *
       * A game writes steadily for hours; a volume that fills mid-game kills
       * ffmpeg and looks to an operator like a stream that stopped for no
       * reason. Refusing to start costs a sentence, which is cheaper.
       */
      freeDiskFloorGb: asOptional(asNumber, 10),
      /**
       * How often the ingest reads every stream's row when nothing told it
       * to. A `live_changes` notice, a deadline it found on a row and a gap
       * in the change feed each wake it sooner; this catches what no notice
       * covers, such as an account disabled or a role removed.
       */
      resyncMs: asOptional(asNumber, LIVE_RESYNC_MS),
      /**
       * How much of a live stream stays on the ingest's disk during the
       * game, in seconds of its newest pieces. A piece older than that goes
       * once the Space holds it, the wall clock scan has read it, and its
       * writer can no longer rewrite it; the playlist and the init file stay
       * until the game closes. Only while the stream publishes to a
       * configured Space: without one the whole recording stays here. 0
       * keeps every piece.
       */
      localTailSec: asOptional(asNumber, LIVE_LOCAL_TAIL_SEC),
      /**
       * Where the ingest process answers `GET /health`, on 127.0.0.1 only.
       *
       * Absent, it is `listenPort + 1000`: every deployment already has a
       * `listenPort` of its own, so every ingest gets a health port of its
       * own with nothing to set. 0 picks a free one, for tests.
       */
      healthPort: asOptional(asNumber)
    }),
    {
      enabled: true,
      bindHost: '0.0.0.0',
      port: 1936,
      app: 'live',
      segmentSeconds: 4,
      freeDiskFloorGb: 10,
      resyncMs: LIVE_RESYNC_MS,
      localTailSec: LIVE_LOCAL_TAIL_SEC,
      healthPort: undefined
    }
  )
})
export type ServerConfig = ReturnType<typeof asServerConfig>
export type SmtpSettings = ServerConfig['smtp']
/**
 * `healthPort` is the ingest process's alone, and may be left out, as may
 * `resyncMs` and `localTailSec`, which the ingest then takes as their
 * defaults.
 */
export type LiveSettings = Omit<
  ServerConfig['live'],
  'healthPort' | 'resyncMs' | 'localTailSec'
> & {
  healthPort?: number
  resyncMs?: number
  localTailSec?: number
}
