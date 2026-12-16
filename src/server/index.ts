import './sentry/instrument'

import { fork, type ForkOptions } from 'node:child_process'
import cluster from 'node:cluster'
import { createHmac, randomBytes } from 'node:crypto'
import { availableParallelism } from 'node:os'
import path from 'node:path'

import express from 'express'

import { defaultTvAppOrigin } from '../common/tvLogin'
import {
  accountCodeSender,
  deliverSignInCode,
  mergeCodeSender
} from './auth/codeDelivery'
import { deviceEventControlSecretProblem } from './auth/deviceEventControl'
import { actorForToken } from './auth/sessions'
import { sessionToken } from './auth/tokens'
import {
  type BackgroundJobs,
  skipWhileRunning,
  startBackgroundJobs,
  type Stoppable
} from './backgroundJobs'
import { versionOf } from './buildVersion'
import { makeValkeyCache } from './cache/valkeyCache'
import type { ChangeFeed } from './changeFeed/feed'
import { makeChangeFeed } from './changeFeed/makeChangeFeed'
import { type FeedRelay, startFeedRelay } from './changeFeed/relay'
import { spaceObjectStore, startChatPurge } from './chat/attachments'
import { startChatReconciler } from './chat/reconciler'
import { makeDatabase } from './db/database'
import { purgeExpiredKeys } from './db/syncIdempotency'
import { requestRecorder } from './dev/requestRecorder'
import { modelsOf } from './dictation/models'
import { attachDictation } from './dictation/route'
import { dictationScopes } from './dictation/scopes'
import { finishDiscards } from './director/discard'
import { purgeReplacedRecordings } from './director/purge'
import { reopenInterruptedUploadsSoon } from './director/uploads'
import { deliverAccountMail } from './email/accountMail'
import {
  type AddedNotice,
  addedNoticeSender,
  type GuardianInvitation,
  guardianInviteSender,
  mailConfigured,
  mergedNoticeSender,
  sendInvitation
} from './email/sendMail'
import { setHttpTimeouts } from './httpTimeouts'
import { jsonBody } from './jsonBody'
import { DIRECTOR_CLAIM_LABEL } from './live/streamKeys'
import { livingWorkers } from './livingWorkers'
import { eventGeocoder } from './location/eventGeocoder'
import { eventPlaceSearch } from './location/eventPlaces'
import { googlePlaces } from './location/googlePlaces'
import {
  answerIpLookup,
  type IpChannel,
  ipLookupsFrom,
  ipPlacesConfigOf,
  startIpPlaces
} from './location/ipPlaces'
import { FeedHolder, type MediaContext } from './media/mediaContext'
import { republishOwnedImages, settlesWithin } from './media/republishImages'
import { spaceConfigured } from './media/spacesHls'
import { withApiKeyCeiling } from './middleware/apiKeyCeiling'
import { apiRateLimits } from './middleware/apiRateLimits'
import { withAudit } from './middleware/withAudit'
import { spokenRequests, withActor } from './middleware/withAuth'
import { withCors } from './middleware/withCors'
import { errorHandler, notFoundHandler } from './middleware/withErrors'
import { recordLocalCopyWarnings } from './notifications/recordingReminders'
import { oauthRequestLimit, scheduleOAuthPrune } from './oauth/maintenance'
import { createOAuthProvider } from './oauth/provider'
import { oauthInteractionRoutes } from './oauth/routes'
import { rateMetrics } from './observability/apiRateMetrics'
import { requestLogs, startServerLogging } from './observability/logging'
import { startAnalytics } from './observability/service'
import { openApiDocument } from './openapi'
import { pushSettings, webPushKey } from './push/config'
import {
  chatRequestOf,
  makePushEnqueuer,
  type PushEnqueuer,
  readRequestOf
} from './push/queue'
import { queueReminders } from './push/rsvpReminders'
import { recapWriter } from './recap/model'
import { startRecapWorker } from './recap/worker'
import { speechSettings } from './replay/speech'
import { accountRoutes } from './routes/account'
import { adminRoutes } from './routes/admin'
import { apiKeyRoutes } from './routes/apiKeys'
import { appLinkRoutes } from './routes/appLinks'
import { authRoutes } from './routes/auth'
import { chatRoutes } from './routes/chat'
import { chatAttachmentRoutes } from './routes/chatAttachments'
import { chatEpochRoutes } from './routes/chatEpochs'
import { chatKeyRoutes } from './routes/chatKeys'
import { chatMessageRoutes } from './routes/chatMessages'
import { deviceEventControlRoutes } from './routes/deviceEventControl'
import { devMediaRoutes } from './routes/devMedia'
import { directorRoutes } from './routes/director'
import { directorUploadRoutes } from './routes/directorUploads'
import { divisionRoutes } from './routes/divisions'
import { eventInfoRoutes } from './routes/eventInfo'
import { eventListRoutes } from './routes/eventList'
import { eventRoutes } from './routes/events'
import { followRoutes } from './routes/follows'
import { forfeitRoutes } from './routes/forfeit'
import { gameApprovalRoutes } from './routes/gameApprovals'
import { gamePlanRoutes } from './routes/gamePlans'
import { gameRulesRoutes } from './routes/gameRules'
import { eachGameWritten } from './routes/gameWritten'
import { graphqlRoutes } from './routes/graphql'
import { groupRoutes } from './routes/groups'
import { guardianRoutes } from './routes/guardians'
import { healthRoutes } from './routes/health'
import { inviteRoutes } from './routes/invites'
import { legacySeasonRoutes } from './routes/legacySeasons'
import { lineupRoutes } from './routes/lineups'
import type { LiveRouteOptions } from './routes/live'
import { liveRoutes } from './routes/live'
import { locationRoutes } from './routes/location'
import { manageRoutes } from './routes/manage'
import { meRoutes } from './routes/me'
import { mediaAuthRoute, mediaRoutes } from './routes/media'
import { mergeRoutes } from './routes/merges'
import { narrationRoutes } from './routes/narrations'
import { nodeAdministrationRoutes } from './routes/nodeAdministration'
import { nodeSampleVideoRoutes } from './routes/nodeSampleVideo'
import { notificationRoutes } from './routes/notifications'
import { onboardingRoutes } from './routes/onboarding'
import { peopleRoutes } from './routes/people'
import { pictureRoutes } from './routes/pictures'
import { playerRoutes } from './routes/players'
import { practicePreviewRoutes } from './routes/practicePreviews'
import { pushRoutes } from './routes/push'
import { recapRoutes } from './routes/recap'
import { scheduleRoutes } from './routes/schedule'
import { schedulePreviewRoutes } from './routes/schedulePreviews'
import { schedulingSetupRoutes } from './routes/schedulingSetup'
import { scoreboardRoutes } from './routes/scoreboard'
import { seasonRoutes } from './routes/seasons'
import { sponsorRoutes } from './routes/sponsors'
import { statsRoutes } from './routes/stats'
import { teamMemberRoutes } from './routes/teamMembers'
import { teamRoutes } from './routes/teams'
import { tessRoutes } from './routes/tess'
import { timeRoutes } from './routes/time'
import { umpireRoutes } from './routes/umpires'
import { userRoutes } from './routes/users'
import { venueRoutes } from './routes/venues'
import { walkUpSongRoutes } from './routes/walkUpSongs'
import { attachScoreboard } from './scoreboard/attachScoreboard'
import { startScoreboard } from './scoreboard/scoreboardService'
import {
  makeScoreboardClient,
  makeScoreboardSubscriber,
  quit,
  scoreboardPrefix
} from './scoreboard/scoreboardStore'
import { warmLocationsInBackground } from './search/locations'
import { attachSearchSocket, upgradeClientIp } from './search/socket'
import {
  eventControlIssuerOf,
  primaryHost,
  publicUrl,
  recapSettings,
  requestDatabaseUrl,
  serverConfig,
  tessSettings
} from './serverConfig'
import { bindUpgrades } from './socket/bindUpgrades'
import { attachGameSocket } from './socket/gameSocket'
import { supportsUpgrade } from './socket/upgradePaths'
import { halfInningHook } from './sponsors/reels'
import { startSponsorSweeps } from './sponsors/sweeps'
import {
  exitAfterBuilder,
  forceStop,
  startStatsBuilder,
  type StatsBuilderHandle
} from './statsBuilder/serverHooks'
import {
  supervise,
  type SupervisedChild,
  superviseStatsBuilder
} from './statsBuilder/supervisor'
import { stopWorker } from './stopWorker'
import { rosterCacheOn, startRosterBumpPrune } from './teams/rosterCore'
import { startTessClearing } from './tess/changes'
import { loopbackOrigin } from './tess/loopback'
import { startUmpireDigests } from './umpires/notices'
import { nameCursors } from './users/namePages'
import { sharedBudgets } from './valkey/apiBudgets'

/**
 * What is actually running, not just what the package says.
 *
 * A build drops a `build.json` beside itself with its full version.
 * Reporting a bare `0.1.0` meant a reviewer had to infer "the build
 * changed" from the hash in the bundle's file name, five rounds running — the
 * one number that would have answered it for certain was already being
 * generated and then thrown away.
 *
 * No file — a checkout, a test, a laptop — and it is the package version,
 * which is the honest answer there.
 */
const VERSION = versionOf()
const stopLogging = startServerLogging({
  dsn: serverConfig.sentry.dsn,
  writeToken: serverConfig.logWriteToken,
  directory: path.join(serverConfig.workDir, 'logs'),
  role: 'server',
  version: VERSION
})

/**
 * How long a stop may take before it is taken rather than waited for.
 *
 * The service manager's own stop timeout is 90 seconds and every one is a 502,
 * so this has to be far below it: a deploy should cost a blink, not a minute
 * and a half.
 */
const FORCE_STOP_MS = 10_000

/**
 * A worker's own budget, which has to finish inside `FORCE_STOP_MS`.
 *
 * The primary's force is for a worker that cannot answer at all — a stopped
 * process, a wedged event loop. Anything a worker can decide for itself it
 * decides before then, so the ordinary path is a worker that left cleanly and
 * a primary that never had to take anything.
 */
const WORKER_STOP_MS = 6_000
const WORKER_CUT_CONNECTIONS_MS = 3_000

/**
 * How often the primary looks again for workers that have gone.
 *
 * A worker's exit is an edge, and a stop that decides on the edge alone has
 * nothing to fall back on when it misses one. Looking again costs a quarter of
 * a second in the case that used to cost ten.
 */
const WORKER_SWEEP_MS = 250
const MEDIA_SECRET_ENV = 'TS_MEDIA_SECRET'

/**
 * The key that signs `/media` tokens.
 *
 * Every worker has to agree on it, or a playlist minted by one worker would be
 * refused by the next, so the primary generates it before forking and the
 * workers inherit it. A generated one does not survive a restart, which only
 * means playback URLs issued before it stop verifying; the player asks for a
 * fresh one on a 403 and resumes where it was. Production sets `mediaSecret`.
 */
function resolveMediaSecret(): string {
  if (serverConfig.mediaSecret !== '') return serverConfig.mediaSecret
  const inherited = process.env[MEDIA_SECRET_ENV]
  if (inherited != null && inherited !== '') return inherited
  const generated = randomBytes(32).toString('base64url')
  process.env[MEDIA_SECRET_ENV] = generated
  return generated
}

/** The link hosts of the apps this server signs in through their own links. */
const appOrigins = serverConfig.appLinks.apps.map(app => app.origin)

/**
 * Delivers a sign-in code.
 *
 * With no relay configured it logs the code and says so plainly, rather than
 * pretending to have sent mail. With a configured relay, delivery failure is
 * propagated so the endpoint can invalidate the request and offer a retry.
 */
async function sendCode(
  email: string,
  code: string,
  link?: string
): Promise<void> {
  await deliverSignInCode(serverConfig.smtp, email, code, link)
}

/**
 * Delivers an invitation an administrator addressed to somebody.
 *
 * Logged rather than sent with no relay configured, the same as a sign-in
 * code — and unlike that one it is **thrown** on failure, because the person
 * who typed the address is standing there waiting to be told whether it went.
 */
async function sendInvite(
  email: string,
  invitation: { scopeName: string; invitedBy: string; link: string }
): Promise<void> {
  if (!mailConfigured(serverConfig.smtp)) {
    console.log(
      `[no mail configured] invitation for ${email}: ${invitation.link}`
    )
    return
  }
  const sent = await sendInvitation(serverConfig.smtp, email, invitation)
  console.log(
    `invitation sent to ${email}: ${sent.accepted} accepted, id ${sent.messageId}`
  )
}

function liveRouteOptions(): LiveRouteOptions {
  return {
    live: serverConfig.live,
    sessionSecret: serverConfig.sessionSecret,
    // The name this deployment goes by, the same fact the playback URLs are
    // built from. A stream URL names it when the node has no ingest host set
    // (`live.ingestHost`), and an ingest host is stored for it.
    host: primaryHost,
    space: serverConfig.space,
    mediaRoot: serverConfig.mediaDir,
    uploadsDir: uploadsDir()
  }
}

/**
 * The primary forks one worker per CPU and replaces any that dies; the workers
 * share the listening socket, so a slow request on one never blocks another.
 * Set `clusterWorkers` to 1 when debugging, so breakpoints land in the only
 * process there is.
 */
/**
 * Uploads a stopped process left half-taken-in.
 *
 * Called from **both** ways this server starts. It was attached to the
 * forking path alone, which meant a server configured with one worker — the
 * way anything being debugged runs — never swept at all,
 * and an upload interrupted there stayed `assembling` for ever.
 */
function reopenInterrupted(db: ReturnType<typeof makeDatabase>): void {
  reopenInterruptedUploadsSoon(db)
}

/** How often replaced recordings whose month is up are looked for. */
const PURGE_INTERVAL_MS = 6 * 60 * 60 * 1000

/**
 * Deletes recordings an upload replaced, once their month is up.
 *
 * On the way up as well as on the timer: a server that was off for a week comes
 * back with a week of recordings owed a deletion, and waiting six hours to
 * start is six hours of a Space being paid for copies on no page.
 *
 * Only where a Space is configured — with local storage there is nothing to
 * be charged for and nothing to delete remotely.
 */
function startPurge(db: ReturnType<typeof makeDatabase>): void {
  // Off unless this deployment says so: deleting from a bucket another
  // deployment also serves would delete bytes it still needs. See
  // `purgeReplacedRecordings` in serverConfig.
  if (!serverConfig.purgeReplacedRecordings) return
  if (!spaceConfigured(serverConfig.space)) return
  const sweep = (): void => {
    purgeReplacedRecordings({
      db,
      space: serverConfig.space,
      mediaDir: serverConfig.mediaDir,
      log: message => {
        console.log(message)
      }
    })
      .then(gone => {
        if (gone.length > 0) {
          console.log(`purged ${gone.length} replaced recording(s)`)
        }
      })
      .catch((error: unknown) => {
        console.error(`purging replaced recordings: ${String(error)}`)
      })
  }
  sweep()
  const timer = setInterval(sweep, PURGE_INTERVAL_MS)
  timer.unref?.()
}

/** How often a camera's delete that stopped partway is carried on. */
const DISCARD_SWEEP_INTERVAL_MS = 60 * 60 * 1000

/**
 * Finishes the deletes of cameras that left the list with something still to
 * delete, and of uploads given up on that still name a video, on the way up
 * and then every hour.
 */
function startDiscardSweep(db: ReturnType<typeof makeDatabase>): void {
  const sweep = (): void => {
    finishDiscards({
      db,
      space: serverConfig.space,
      mediaRoot: serverConfig.mediaDir,
      uploadsDir: uploadsDir()
    })
      .then(finished => {
        if (finished > 0) console.log(`finished ${finished} camera delete(s)`)
      })
      .catch((error: unknown) => {
        console.error(`finishing camera deletes: ${String(error)}`)
      })
  }
  sweep()
  const timer = setInterval(sweep, DISCARD_SWEEP_INTERVAL_MS)
  timer.unref?.()
}

/** How often expired `Idempotency-Key`s are swept. */
const KEY_SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000

/**
 * Deletes expired `Idempotency-Key`s, on the way up and then every six
 * hours: the only place they go, so a keyed request deletes nothing.
 */
function startKeySweep(db: ReturnType<typeof makeDatabase>): void {
  const sweep = (): void => {
    purgeExpiredKeys(db)
      .then(gone => {
        if (gone > 0) console.log(`swept ${gone} expired idempotency key(s)`)
      })
      .catch((error: unknown) => {
        console.error(`sweeping idempotency keys: ${String(error)}`)
      })
  }
  sweep()
  const timer = setInterval(sweep, KEY_SWEEP_INTERVAL_MS)
  timer.unref?.()
}

/** How often cameras nearing the phone's 30-day limit are looked for. */
const LOCAL_COPY_WARNING_INTERVAL_MS = 60 * 60 * 1000

/**
 * Warns the owners of cameras whose phone's copy is about to expire, on the way
 * up and then every hour: the window is a day wide, so a restart misses none.
 */
function startLocalCopyWarnings(db: ReturnType<typeof makeDatabase>): void {
  const sweep = (): void => {
    recordLocalCopyWarnings(db)
      .then(warned => {
        if (warned > 0) console.log(`warned of ${warned} expiring local copies`)
      })
      .catch((error: unknown) => {
        console.error(`warning of expiring local copies: ${String(error)}`)
      })
  }
  sweep()
  const timer = setInterval(sweep, LOCAL_COPY_WARNING_INTERVAL_MS)
  timer.unref?.()
}

/** How often events about to start are looked for, to remind who said yes. */
const RSVP_REMINDER_INTERVAL_MS = 5 * 60 * 1000

function logError(message: string): void {
  console.error(message)
}

/** The API's side of the push queue, on this process's own connection. */
function pushEnqueuer(): PushEnqueuer {
  return makePushEnqueuer(serverConfig, logError)
}

/**
 * Asks the push sender to remind people of the events they said yes to, two
 * hours ahead: once Valkey is first there on the way up, and then every five
 * minutes, one request for each event start in the window. The sender writes
 * each reminder down before it sends it, so a request queued again, or by a
 * second node, sends nothing twice; one lost with Valkey away is queued again
 * by the next sweep. Answers how to stop: the timer, and the sweep's own
 * queue client.
 */
function startRsvpReminders(db: ReturnType<typeof makeDatabase>): Stoppable {
  const queue = pushEnqueuer()
  const sweep = skipWhileRunning(async () => {
    await queueReminders(db, new Date(), queue, logError)
  })
  queue.whenReady(sweep)
  const timer = setInterval(sweep, RSVP_REMINDER_INTERVAL_MS)
  timer.unref?.()
  return {
    stop: async () => {
      clearInterval(timer)
      await queue.close()
    }
  }
}

/**
 * Where uploads wait while their parts arrive: a Director's recordings, and
 * chat attachments under `chat/`.
 */
function uploadsDir(): string {
  return serverConfig.uploadsDir === ''
    ? path.join(serverConfig.mediaDir, 'uploads')
    : serverConfig.uploadsDir
}

/**
 * Chat attachments no message references, swept hourly whenever a Space is
 * configured — unlike `startPurge`, not gated by `purgeReplacedRecordings`.
 */
function startChatAttachmentPurge(db: ReturnType<typeof makeDatabase>): void {
  startChatPurge(db, { space: serverConfig.space, uploadsDir: uploadsDir() })
}

/** Why a process's feed lost its connection, and the like, for its log. */
function logFeed(message: string): void {
  console.error(`change feed: ${message}`)
}

/** Each API primary is a candidate to carry Postgres's notices to Valkey. */
function startRelayIfNeeded(): FeedRelay | undefined {
  return serverConfig.changeFeed === 'valkey'
    ? startFeedRelay(serverConfig, logFeed)
    : undefined
}

/** Leaves the role at once, rather than a standby waiting out the key. */
async function stopRelay(relay: FeedRelay | undefined): Promise<void> {
  await relay?.stop().catch((error: unknown) => {
    console.error(`change feed: the relay's stop failed: ${String(error)}`)
  })
}

/** What runs on the node with `backgroundJobs`, on either way of starting. */
function jobsOn(
  db: ReturnType<typeof makeDatabase>,
  feed: () => ChangeFeed
): BackgroundJobs<StatsBuilderHandle> {
  const forkChild = (
    modulePath: string,
    args: string[],
    options: ForkOptions
  ): SupervisedChild => fork(modulePath, args, options) as SupervisedChild
  const say = (message: string): void => {
    console.log(message)
  }
  return {
    reopenInterrupted: () => {
      reopenInterrupted(db)
    },
    startPurge: () => {
      startPurge(db)
    },
    startDiscardSweep: () => {
      startDiscardSweep(db)
    },
    startLocalCopyWarnings: () => {
      startLocalCopyWarnings(db)
    },
    startRsvpReminders: () => startRsvpReminders(db),
    startUmpireDigests: () => startUmpireDigests(db, pushEnqueuer(), logError),
    startChatAttachmentPurge: () => {
      startChatAttachmentPurge(db)
    },
    startChatReconciler: () => {
      startChatReconciler(db, feed())
    },
    startRosterBumpPrune: () => {
      startRosterBumpPrune(db, message => {
        console.log(message)
      })
    },
    startTessClearing: () => {
      startTessClearing(db, message => {
        console.log(message)
      })
    },
    startSponsorSweeps: () =>
      startSponsorSweeps({
        db,
        space: serverConfig.space,
        redis: serverConfig.redis,
        databaseUrl: serverConfig.databaseUrl,
        log: say
      }),
    startRecapWorker: () =>
      startRecapWorker({ db, write: recapWriter(recapSettings(serverConfig)) }),
    // The only process that reads the push keys and sends.
    startPushSender: () =>
      supervise({
        fork: forkChild,
        log: say,
        clock: () => new Date(),
        modulePath: require.resolve('./push/sender/start'),
        name: 'push sender'
      }),
    startStatsBuilder: () =>
      startStatsBuilder({
        enabled: serverConfig.statsBuilder,
        supervise: () =>
          superviseStatsBuilder({
            fork: forkChild,
            log: say,
            clock: () => new Date()
          }),
        log: say
      })
  }
}

/** Starts `jobs`, if this node runs them. Answers what to stop on the way down. */
function startJobs(
  jobs: BackgroundJobs<StatsBuilderHandle>
): StatsBuilderHandle {
  return startBackgroundJobs(
    serverConfig.backgroundJobs,
    jobs,
    { stop: async () => undefined },
    message => {
      console.log(message)
    }
  )
}

function runPrimary(workerCount: number): void {
  // Before forking, so every worker inherits the same one.
  resolveMediaSecret()
  const primaryDb = makeDatabase(requestDatabaseUrl(serverConfig), {
    role: 'primary'
  })
  const relay = startRelayIfNeeded()
  const builder = startJobs({
    ...jobsOn(primaryDb, () => makeChangeFeed(serverConfig, logFeed)),
    startKeySweep: () => {
      startKeySweep(primaryDb)
    }
  })
  const exitWithBuilder = exitAfterBuilder(builder, code => {
    const exit = (): never => process.exit(code)
    stopLogging().then(exit, exit)
  })
  const forceExit = forceStop(builder, code => {
    process.exit(code)
  })
  // The primary holds the IP database, one copy for the server, keeps it
  // fresh, and answers its workers' lookups.
  const ipPlacesConfig = ipPlacesConfigOf(serverConfig.ipPlaces)
  const ipPlaces =
    ipPlacesConfig == null ? undefined : startIpPlaces(ipPlacesConfig)
  if (ipPlaces != null)
    cluster.on('message', (worker, message) => {
      answerIpLookup(ipPlaces, worker, message)
    })
  console.log(`teamstation ${VERSION}: forking ${workerCount} workers`)
  for (let i = 0; i < workerCount; i++) cluster.fork()

  let stopping = false

  /**
   * The last worker out turns the lights off. Without this the primary
   * signalled its workers and then sat there for ever: the service manager waited
   * out its whole stop timeout on every deploy, SIGKILLed it, and each of those ninety
   * seconds was a 502 for anybody using the site.
   *
   * `noticedBy` is in the log so the two ways of getting here can be told
   * apart. A stop that only ever finishes on the sweep is a stop whose exit
   * events are arriving too early to be believed.
   */
  const finishIfEveryWorkerHasGone = (noticedBy: string): void => {
    if (livingWorkers(cluster.workers).length > 0) return
    if (noticedBy !== 'exit') {
      console.log(`every worker has gone, noticed by the ${noticedBy}`)
    }
    exitWithBuilder(0)
  }

  cluster.on('exit', (worker, code, signal) => {
    if (stopping) {
      finishIfEveryWorkerHasGone('exit')
      return
    }
    console.error(
      `worker ${worker.process.pid ?? '?'} exited (${signal ?? code}), replacing it`
    )
    cluster.fork()
  })

  const stop = (signal: string): void => {
    if (stopping) return
    stopping = true
    ipPlaces?.stop()
    stopRelay(relay).catch(() => undefined)
    builder.stop(signal).catch((error: unknown) => {
      console.error('stats builder: stop failed', error)
    })
    const workers = livingWorkers(cluster.workers)
    console.log(`${signal}: stopping ${workers.length} workers`)
    if (workers.length === 0) {
      exitWithBuilder(0)
      return
    }
    for (const worker of workers) worker.kill(signal)

    // Looking again, because a worker that has already gone sends no further
    // exit event and the primary would otherwise wait out its whole budget
    // over an empty process table.
    const sweep = setInterval(() => {
      finishIfEveryWorkerHasGone('sweep')
    }, WORKER_SWEEP_MS)
    sweep.unref()

    // A worker finishing a request deserves a moment; one that is wedged must
    // not hold a deploy open. Ten seconds, then take it.
    const forced = setTimeout(() => {
      console.error(`${signal}: workers did not stop in time, forcing`)
      for (const worker of livingWorkers(cluster.workers)) {
        worker.process.kill('SIGKILL')
      }
      forceExit(1)
    }, FORCE_STOP_MS)
    forced.unref()
  }
  process.on('SIGTERM', () => {
    stop('SIGTERM')
  })
  process.on('SIGINT', () => {
    stop('SIGINT')
  })
}

function runWorker(): void {
  const db = makeDatabase(requestDatabaseUrl(serverConfig), { role: 'worker' })
  const mediaSecret = resolveMediaSecret()
  // Redis is connected to and not waited for: the API comes up without it,
  // and only the scoreboard notices that it is away.
  const log = (message: string): void => {
    console.error(`worker ${process.pid}: ${message}`)
  }
  // Live playlists are followed in Valkey: one connection reads the lists,
  // one hears their notices. Without Valkey they are read from the Space.
  const playlistClient = makeScoreboardClient(
    serverConfig.redis.url,
    log,
    'live playlists',
    serverConfig.redis.caFile
  )
  const playlistSubscriber = makeScoreboardSubscriber(
    playlistClient,
    log,
    'live playlists subscriber'
  )
  for (const client of [playlistClient, playlistSubscriber])
    client.connect().catch((error: unknown) => {
      log(`live playlists: ${String(error)}`)
    })
  // Filled with the change feed once it is made, after the routes.
  const liveFeed = new FeedHolder()
  const mediaContext: MediaContext = {
    ffmpegPath: serverConfig.ffmpegPath,
    mediaRoot: serverConfig.mediaDir,
    mediaSecret,
    publicUrl,
    space: serverConfig.space,
    liveFeed,
    livePlaylists: {
      client: playlistClient,
      subscriber: playlistSubscriber,
      prefix: scoreboardPrefix(
        serverConfig.redis.prefix,
        serverConfig.databaseUrl
      )
    }
  }
  const scoreboard = startScoreboard({
    db,
    redis: serverConfig.redis,
    databaseUrl: serverConfig.databaseUrl,
    log
  })
  // After every committed write to a game: its board and timeline notice,
  // then its half-inning ends, which the sponsor reels are placed after.
  const onGameWritten = eachGameWritten(
    scoreboard.onGameWritten,
    halfInningHook({ db, log })
  )
  // Team rosters' cores, read through on every roster read outside a write,
  // and the game socket's frames of a live post's edits; without Valkey they
  // are read from Postgres, as before.
  const rosterCache = rosterCacheOn(
    makeValkeyCache({
      redis: serverConfig.redis,
      databaseUrl: serverConfig.databaseUrl,
      log
    }),
    db,
    { log }
  )
  // What a new post asks the push sender for; never waited on, and dropped
  // with Valkey away.
  const pushQueue = pushEnqueuer()
  const app = express()

  app.set('trust proxy', 'loopback')
  app.disable('x-powered-by')
  app.use(requestLogs)
  // Development scenarios read which requests arrived: off unless set.
  const recorder = requestRecorder()
  if (recorder != null) app.use(recorder)
  app.use(withCors(serverConfig.corsOrigins))

  // Who is calling, and the ceiling of an API key, then their body, which
  // for a picture is read only when somebody is signed in, then what they
  // changed, then the routes.
  const mode = serverConfig.apiRateLimitMode
  log('API rate limit mode: ' + mode)
  const metrics =
    mode === 'off'
      ? undefined
      : rateMetrics(
          mode,
          serverConfig.sentry.dsn === ''
            ? (event, props) => {
                log(event + ' ' + JSON.stringify(props))
              }
            : undefined
        )
  const rateSummary =
    metrics == null ? undefined : setInterval(metrics.flush, 60000)
  rateSummary?.unref()
  const rateStore = sharedBudgets(
    playlistClient,
    scoreboardPrefix(serverConfig.redis.prefix, serverConfig.databaseUrl),
    mode,
    log,
    metrics?.storeDegraded
  )
  const loopbackKey =
    mode === 'observe'
      ? createHmac('sha256', mediaSecret)
          .update('teamstation/api-rate/observe-parent')
          .digest('base64url')
      : undefined
  const limits = apiRateLimits(rateStore.spend, mode, metrics, loopbackKey)
  app.use(['/api/v1', '/oauth'], limits.beforeAuth)
  app.use(spokenRequests())
  app.use(withActor(db))
  app.use(['/api/v1', '/oauth'], limits.afterAuth)
  app.use(withApiKeyCeiling())
  if (serverConfig.oauth?.enabled === true) {
    const provider = createOAuthProvider(db, serverConfig.oauth, publicUrl)
    app.use(['/oauth', '/api/v1/oauth/approvals'], oauthRequestLimit(db))
    app.use(oauthInteractionRoutes(db, provider, publicUrl))
    scheduleOAuthPrune(db)
    app.use('/oauth', provider.callback())
  }
  app.use(jsonBody)
  app.post('/api/v1/teams/:teamId/games', limits.scheduleBatch)
  app.use(withAudit(db))
  // A 1.x app's season addresses, told to update before any router reads them.
  app.use('/api/v1', legacySeasonRoutes())

  app.get('/api/v1/openapi.json', (req, res) => {
    res.json(openApiDocument(VERSION))
  })
  app.use(
    '/api/v1',
    healthRoutes(db, VERSION, {
      rateStore: rateStore.health,
      narration: speechSettings(serverConfig) != null,
      tess: tessSettings(serverConfig) != null,
      dictation: serverConfig.dictation != null,
      dictationModels:
        serverConfig.dictation == null ? [] : modelsOf(serverConfig.dictation)
    })
  )
  app.use('/api/v1', timeRoutes())
  app.use(
    '/api/v1',
    authRoutes(db, {
      passwordParameterSecret: serverConfig.sessionSecret,
      sendCode,
      space: serverConfig.space,
      publicUrl,
      appOrigins,
      tvAppOrigin: defaultTvAppOrigin(
        publicUrl,
        serverConfig.appLinks.apps
          .filter(app => app.tvLogin === true)
          .map(app => app.origin)
      ),
      tvAppOrigins: serverConfig.appLinks.apps
        .filter(
          app =>
            app.tvLogin === true || app.origin === 'https://app.teamstation.app'
        )
        .map(app => app.origin)
    })
  )
  app.use('/api/v1', inviteRoutes(db, { sendCode, publicUrl, appOrigins }))
  const sendAccountInvite = async (
    email: string,
    invitation: { scopeName: string; invitedBy: string; link: string }
  ): Promise<void> => {
    await deliverAccountMail(db, email, async () => {
      await sendInvite(email, invitation)
    })
  }
  const sendAddedMail = addedNoticeSender(serverConfig.smtp)
  const sendAdded = async (
    email: string,
    notice: AddedNotice
  ): Promise<void> => {
    await deliverAccountMail(db, email, async () => {
      await sendAddedMail(email, notice)
    })
  }
  const sendGuardianMail = guardianInviteSender(serverConfig.smtp)
  const sendGuardianInvite = async (
    email: string,
    invitation: GuardianInvitation
  ): Promise<void> => {
    await deliverAccountMail(db, email, async () => {
      await sendGuardianMail(email, invitation)
    })
  }
  app.use(
    '/api/v1',
    manageRoutes(db, { sendInvite: sendAccountInvite, sendAdded, publicUrl })
  )
  app.use('/api/v1', peopleRoutes(db, mediaContext, { sendAdded, publicUrl }))
  app.use(
    '/api/v1',
    groupRoutes(
      db,
      mediaContext,
      undefined,
      {
        sendInvite: sendAccountInvite,
        sendGuardianInvite,
        sendAdded,
        publicUrl
      },
      { store: scoreboard.store, log }
    )
  )
  app.use(
    '/api/v1',
    nodeAdministrationRoutes(db, primaryHost, {
      space: mediaContext.space,
      models: {
        tess: tessSettings(serverConfig),
        recap: recapSettings(serverConfig)
      }
    })
  )
  app.use(
    '/api/v1',
    gameApprovalRoutes(db, undefined, {
      onGameWritten
    })
  )
  app.use('/api/v1', umpireRoutes(db, mediaContext, { push: pushQueue }))
  app.use('/api/v1', notificationRoutes(db))
  app.use('/api/v1', guardianRoutes(db, { sendInvite, publicUrl }))
  app.use('/api/v1', followRoutes(db, mediaContext))
  app.use('/api/v1', divisionRoutes(db, mediaContext))
  // The lists of people a season's administrator pages through.
  // Every worker opens a cursor another sealed: with no `sessionSecret`, by
  // the media key, which the primary makes for them all.
  const cursors = nameCursors(
    serverConfig.sessionSecret === '' ? mediaSecret : serverConfig.sessionSecret
  )
  app.use('/api/v1', seasonRoutes(db, mediaContext, { cursors }))
  app.use('/api/v1', gameRulesRoutes(db))
  app.use('/api/v1', forfeitRoutes(db))
  app.use(
    '/api/v1',
    eventListRoutes(db, mediaContext, { store: scoreboard.store })
  )
  const placesProvider =
    serverConfig.googlePlaces == null
      ? undefined
      : googlePlaces(serverConfig.googlePlaces)
  app.use(
    '/api/v1',
    eventInfoRoutes(db, mediaContext, {
      geocoder: eventGeocoder(db, {
        googlePlaces: placesProvider,
        url: serverConfig.eventGeocoderUrl
      })
    })
  )
  app.use(
    '/api/v1',
    teamRoutes(db, mediaContext, scoreboard.store, rosterCache)
  )
  app.use('/api/v1', chatRoutes(db, mediaContext))
  app.use('/api/v1', chatKeyRoutes(db))
  app.use(
    '/api/v1',
    chatEpochRoutes(db, () => new Date(), {
      freshEpochsEnabled: () => serverConfig.chatHistoryRecoveryEnabled
    })
  )
  // A delete takes the attachments only it referenced off the Space; a new
  // post asks the push sender to wake the members' phones and browsers, and
  // a read to take what that showed down from the reader's other devices.
  app.use(
    '/api/v1',
    chatMessageRoutes(db, mediaContext, {
      objects: spaceConfigured(serverConfig.space)
        ? spaceObjectStore(serverConfig.space)
        : undefined,
      wakes: async message => await pushQueue.add(chatRequestOf(message)),
      reads: async read => await pushQueue.addRead(readRequestOf(read))
    })
  )
  // Its parts are raw bytes, read by its own `express.raw` (9 MiB a part).
  app.use(
    '/api/v1',
    chatAttachmentRoutes(db, {
      space: serverConfig.space,
      uploadsDir: uploadsDir()
    })
  )
  // A sponsor upload's body is raw bytes, read by the route's own
  // `express.raw` once the caller is known to administer the league.
  app.use(
    '/api/v1',
    sponsorRoutes(db, mediaContext, { uploadsDir: uploadsDir() })
  )
  // Its body streams to a file, counted up to 120 MB, once the caller is a
  // node administrator.
  app.use(
    '/api/v1',
    nodeSampleVideoRoutes(db, mediaContext, { uploadsDir: uploadsDir() })
  )
  app.use('/api/v1', scheduleRoutes(db, { onGameWritten }))
  app.use('/api/v1', teamMemberRoutes(db, mediaContext))
  app.use(
    '/api/v1',
    eventRoutes(db, {
      onGameWritten,
      cache: rosterCache,
      minimumProtocol: serverConfig.gameSocketMinimumProtocol
    })
  )
  app.use(
    '/api/v1',
    lineupRoutes(db, {
      onGameWritten,
      cache: rosterCache
    })
  )
  app.use('/api/v1', gamePlanRoutes(db))
  app.use('/api/v1', narrationRoutes(db, speechSettings(serverConfig)))
  app.use('/api/v1', recapRoutes(db))
  app.use('/api/v1', scoreboardRoutes(db, scoreboard.store))
  app.use('/api/v1', adminRoutes())
  const stopAnalytics = startAnalytics(app, db, serverConfig.analyticsReaderUrl)
  app.use('/api/v1', statsRoutes(db, mediaContext))
  app.use('/api/v1', playerRoutes(db, mediaContext, rosterCache))
  app.use('/api/v1', walkUpSongRoutes(db))
  app.use('/api/v1', userRoutes(db, mediaContext.space, cursors))
  app.use('/api/v1', meRoutes(db, serverConfig.buildsUrl, mediaContext))
  // Tess's tools call this same server back, as the person they act for.
  app.use(
    '/api/v1',
    tessRoutes(db, {
      settings: tessSettings(serverConfig),
      origin: () => loopbackOrigin(serverConfig)
    })
  )
  // Each field of a query is read from its REST route on this same server,
  // as the caller.
  app.use(
    '/api/v1',
    graphqlRoutes({ db, origin: () => loopbackOrigin(serverConfig) })
  )
  app.use('/api/v1', pictureRoutes(db, mediaContext.space))
  app.use('/api/v1', onboardingRoutes(db, mediaContext))
  app.use(
    '/api/v1',
    locationRoutes(eventPlaceSearch({ url: serverConfig.eventGeocoderUrl }), {
      db,
      googlePlaces: placesProvider
    })
  )
  app.use('/api/v1', venueRoutes(db, mediaContext, { places: placesProvider }))
  app.use('/api/v1', schedulingSetupRoutes(db, { places: placesProvider }))
  app.use(
    '/api/v1',
    practicePreviewRoutes(db, { testSettings: serverConfig.testSettings })
  )
  app.use(
    '/api/v1',
    schedulePreviewRoutes(db, { testSettings: serverConfig.testSettings })
  )
  app.use(
    '/api/v1',
    deviceEventControlRoutes(db, {
      secret: serverConfig.deviceEventControlSecret,
      issuer: eventControlIssuerOf(serverConfig, publicUrl)
    })
  )
  app.use(
    '/api/v1',
    accountRoutes(db, {
      ...mediaContext,
      sendCode: accountCodeSender(serverConfig.smtp)
    })
  )
  const sendMergedMail = mergedNoticeSender(serverConfig.smtp)
  app.use(
    '/api/v1',
    mergeRoutes(db, {
      sendMergeCode: mergeCodeSender(serverConfig.smtp),
      sendMerged: async (email, account) => {
        await deliverAccountMail(db, email, async () => {
          await sendMergedMail(email, account)
        })
      }
    })
  )
  app.use(
    '/api/v1',
    apiKeyRoutes(db, { sessionSecret: serverConfig.sessionSecret })
  )
  app.use(
    '/api/v1',
    pushRoutes(db, {
      // The public half only: the keys that send are the push sender's.
      webPushKey: webPushKey(pushSettings(serverConfig))
    })
  )
  app.use('/api/v1', mediaRoutes(db, mediaContext))
  app.use('/api/v1', liveRoutes(db, liveRouteOptions()))
  app.use(
    '/api/v1',
    directorRoutes(db, {
      ...liveRouteOptions(),
      space: serverConfig.space,
      // What a camera claimed by a Director is called, so a coach with an iPad
      // and a laptop pointed at one game can tell which row is which.
      deviceLabel: DIRECTOR_CLAIM_LABEL
    })
  )
  // Its own router because its bodies are not JSON: a part is megabytes of
  // recording, and `express.json` on the way in would try to parse it.
  app.use(
    '/api/v1',
    directorUploadRoutes(db, {
      uploadsDir: uploadsDir(),
      mediaRoot: serverConfig.mediaDir,
      ffmpegPath: serverConfig.ffmpegPath,
      space: serverConfig.space
    })
  )

  // What the reverse proxy's auth check calls. Not under /api/v1: it is not a
  // public endpoint, and the proxy is the only thing that should ever reach it.
  app.use(mediaAuthRoute(mediaSecret))

  // Development only; the reverse proxy serves these bytes in production.
  if (serverConfig.serveMediaLocally) {
    app.use(devMediaRoutes(serverConfig.mediaDir, mediaSecret))
  }

  // The apps' link hosts: their verification files and the sign-in link a
  // browser without the app opens. Not under /api/v1: Apple and Google ask for
  // these paths at the root of each host.
  app.use(appLinkRoutes({ appLinks: serverConfig.appLinks, publicUrl }))

  app.use(notFoundHandler)
  app.use(errorHandler)

  const where = `${serverConfig.listenHost}:${serverConfig.listenPort}`
  // Express 5 calls a listen callback on a failed listen too, so a worker
  // whose port another process held said "listening" and sat there deaf.
  // Only `listening` says so now, and a worker that cannot listen stops.
  const server = app.listen(serverConfig.listenPort, serverConfig.listenHost)
  setHttpTimeouts(server)
  const cannotListen = (error: Error): void => {
    console.error(
      `worker ${process.pid} cannot listen on ${where}: ${error.message}`
    )
    // Its background jobs, database and log go as on any stop.
    stop(1)
  }
  server.once('error', cannotListen)
  server.once('listening', () => {
    server.off('error', cannotListen)
    // Once listening, an error (a refused accept) is logged, not thrown.
    server.on('error', error => {
      console.error(`worker ${process.pid}: server: ${error.message}`)
    })
    console.log(`worker ${process.pid} listening on ${where}`)
    // The place catalog and its search indexes, built once the worker
    // listens rather than by the first search, in short stretches that
    // leave requests answered meanwhile. A search waits for them.
    warmLocationsInBackground(line => {
      console.log(`worker ${process.pid}: ${line}`)
    })
  })
  // One upgrade listener. Node delivers an upgrade to every listener on the
  // same socket, so each socket takes only the paths it owns.
  const feed = makeChangeFeed(serverConfig, logFeed)
  liveFeed.fill(feed)
  const gameSocket = attachGameSocket(server, db, serverConfig.databaseUrl, {
    feed,
    minimumProtocol: serverConfig.gameSocketMinimumProtocol,
    fanout: { cache: rosterCache },
    listenForUpgrades: false
  })
  const closeScoreboard = attachScoreboard(server, scoreboard.hub, {
    listen: false
  })
  // Dictation is a WebSocket too, asked before the scoreboard, which takes
  // whatever is left.
  const dictation =
    serverConfig.dictation == null
      ? null
      : attachDictation(server, {
          db,
          config: serverConfig.dictation,
          scopes: dictationScopes({
            tess: tessSettings(serverConfig) != null
          }),
          allowedOrigins: [...serverConfig.corsOrigins, publicUrl],
          listenForUpgrades: false
        })
  // Where a reader's address is: looked up here when this is the only
  // process, else by the primary that forked this worker.
  const ipPlacesConfig = ipPlacesConfigOf(serverConfig.ipPlaces)
  const localIpPlaces =
    ipPlacesConfig != null && cluster.isPrimary
      ? startIpPlaces(ipPlacesConfig)
      : undefined
  const ipPlaces =
    ipPlacesConfig == null
      ? undefined
      : (localIpPlaces ?? ipLookupsFrom(process as IpChannel))
  // The search field's socket, for anybody, signed in or not.
  const searchSocket = attachSearchSocket({
    spendSearch: async (ip, userId, socket) =>
      await limits.request(ip, userId, 'aggregate', 'search', socket),
    db,
    deps: { space: mediaContext.space, jevBaseUrl: serverConfig.jev.baseUrl },
    allowedOrigins: [...serverConfig.corsOrigins, publicUrl],
    ...(ipPlaces == null ? {} : { ipPlaces })
  })
  const unbindUpgrades = bindUpgrades(
    server,
    [
      (req, socket, head) => gameSocket.acceptUpgrade(req, socket, head),
      (req, socket, head) =>
        dictation?.acceptUpgrade(req, socket, head) === true,
      (req, socket, head) => searchSocket.acceptUpgrade(req, socket, head),
      (req, socket, head) => {
        scoreboard.hub.handleUpgrade(req, socket, head)
        return true
      }
    ],
    mode === 'off'
      ? undefined
      : async req =>
          await limits.upgrade(
            req.socket,
            upgradeClientIp(req),
            supportsUpgrade(req.url, dictation != null)
              ? async () => {
                  const token = sessionToken(
                    req.headers.authorization,
                    req.headers.cookie
                  )
                  return token == null
                    ? undefined
                    : (await actorForToken(db, token, { recordUse: false }))
                        ?.userId
                }
              : undefined
          )
  )

  // Unclustered — one process, which is the whole API. Live ingest is a
  // process of its own, `ingest/main.ts`.
  let builder: StatsBuilderHandle = {
    stop: async () => undefined
  }
  let relay: FeedRelay | undefined
  if (cluster.isPrimary) {
    relay = startRelayIfNeeded()
    builder = startJobs(jobsOn(db, () => feed))
  }

  let closing = false
  /** Stops the worker, then exits with `code`: 0 when asked to, 1 when it could not listen. */
  const stop = (code: number): void => {
    if (closing) return
    closing = true
    dictation?.close()
    searchSocket.close()
    localIpPlaces?.stop()
    unbindUpgrades()
    // Before the server: an upgraded socket is not one of its connections,
    // so closing the server would leave every scoreboard socket open.
    closeScoreboard().catch((error: unknown) => {
      console.error(`worker ${process.pid}: scoreboard close: ${String(error)}`)
    })
    stopWorker({
      server,
      destroyDatabase: async () => {
        rateStore.close()
        clearInterval(rateSummary)
        metrics?.flush()
        await stopLogging()
        await stopRelay(relay)
        await feed.close()
        await rosterCache.close()
        await pushQueue.close()
        await Promise.all([quit(playlistSubscriber), quit(playlistClient)])
        // Last before the pool: a prune still running holds one of its
        // connections, and waiting on it first would let a blocked prune run
        // out the stop deadline before the closes above.
        await stopAnalytics()
        await db.destroy()
      },
      cutConnectionsMs: WORKER_CUT_CONNECTIONS_MS,
      deadlineMs: WORKER_STOP_MS,
      exit: exitAfterBuilder(builder, stopped => {
        process.exit(code === 0 ? stopped : code)
      }),
      log: message => {
        console.error(`worker ${process.pid}: ${message}`)
      }
    })
  }
  const shutdown = (): void => {
    stop(0)
  }
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)
}

const workerCount =
  serverConfig.clusterWorkers > 0
    ? serverConfig.clusterWorkers
    : availableParallelism()

// Said once, by the process that starts the rest, rather than by every worker.
const eventControlProblem = deviceEventControlSecretProblem(
  serverConfig.deviceEventControlSecret
)
if (cluster.isPrimary && eventControlProblem != null) {
  console.log(
    `device event control is off: ${eventControlProblem}, so ` +
      'GET /api/v1/device-event-control/key answers 503'
  )
}

/**
 * Moves the pictures stored before names were random to public ones, by the
 * process that starts the rest, so no two processes copy one picture. It
 * waits at most `REPUBLISH_WAIT_MS` before it forks or listens, and the rest
 * goes on in this process after the server is up: each prefix's rows move in
 * one transaction and the old objects outlive the move by a day, so a request
 * that reads a row mid-move still draws its picture. A failure is logged and
 * the server serves those pictures signed.
 */
const REPUBLISH_WAIT_MS = 10_000

async function republishBeforeStart(): Promise<void> {
  const db = makeDatabase(requestDatabaseUrl(serverConfig), {
    role: 'primary'
  })
  const work = republishOwnedImages(db, serverConfig.space, message => {
    console.error(`pictures: ${message}`)
  })
    .then(
      ({ moved, skipped, failed }) => {
        if (moved > 0 || failed > 0)
          console.log(
            `pictures: ${moved} made public, ${failed} failed, ${skipped} left alone`
          )
      },
      (error: unknown) => {
        console.error('pictures: republishing failed', error)
      }
    )
    .finally(async () => {
      await db.destroy()
    })
  if (!(await settlesWithin(work, REPUBLISH_WAIT_MS)))
    console.log(
      `pictures: still republishing after ${REPUBLISH_WAIT_MS / 1000} s; starting, and the rest goes on`
    )
}

function start(): void {
  if (cluster.isPrimary && workerCount > 1) runPrimary(workerCount)
  else runWorker()
}

// With no Space there is nothing to move, and the server starts at once.
if (cluster.isPrimary && spaceConfigured(serverConfig.space))
  republishBeforeStart().then(start, (error: unknown) => {
    console.error('pictures: republishing failed', error)
    start()
  })
else start()
