import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { asBoolean, asNumber, asObject, asOptional, asString } from 'cleaners'
import express, { Router } from 'express'
import { type Kysely, type Selectable, sql, type Transaction } from 'kysely'

import {
  badRequest,
  conflict,
  forbidden,
  notFound,
  unauthorized
} from '../../common/errors'
import { makeId } from '../../common/ids'
import { namedTeamIds } from '../../common/openSides'
import { canFilm, roleScopes } from '../access'
import { atomic } from '../db/atomic'
import type { Database, DirectorUploadsTable } from '../db/database'
import { deleteVideoIfThere } from '../director/discard'
import {
  assembleParts,
  covers,
  ensureUploadDir,
  failureToShow,
  isComplete,
  liveToReplace,
  missingParts,
  PART_SIZE,
  partBytes,
  partCount,
  partName,
  purgeDateFor,
  receivedBytes,
  receivedParts,
  recordingStart,
  startOf,
  uploadDir
} from '../director/uploads'
import { isDiscarded, refuseDiscarded } from '../live/streamKeys'
import { ingestVideoFile } from '../media/ingestFile'
import { spaceConfigured, type SpaceSettings } from '../media/spacesHls'
import { setAudit } from '../middleware/withAudit'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'
import { settleRecordingReminder } from '../notifications/recordingReminders'
import { recordOutcome } from '../observability/outcomes'
import { noteGameFigures } from '../socket/syncRevision'

/**
 * Where TS Director sends the recording it made.
 *
 * The stream is what people watched live, and it is the worst copy of that
 * game that will ever exist: it went out over a ball field's uplink at
 * whatever bitrate the moment allowed. The iPad kept a better one the whole
 * time. These routes are how it gets here, and what happens to the stream
 * when it does.
 *
 * **In parts, resumable, by design.** See `director/uploads.ts` for why. The
 * shape from the app's side:
 *
 *   POST   /director/uploads                 → { uploadId, partSize, parts }
 *   PUT    /director/uploads/:id/parts/:n    ← the bytes of one part
 *   GET    /director/uploads/:id             → what has landed, what is left
 *   POST   /director/uploads/:id/finish      → { videoId }
 *   DELETE /director/uploads/:id             → give up, and take the parts
 *
 * Asking before sending is not optional politeness: it is how an app that was
 * killed half way through a nine-gigabyte upload carries on instead of
 * starting again.
 */

export interface DirectorUploadRouteOptions {
  /** Where the parts wait. Scratch, not media: see `serverConfig`. */
  uploadsDir: string
  /** Where a video's files are, to delete one whose camera was deleted. */
  mediaRoot: string
  ffmpegPath: string
  space?: SpaceSettings
  /** What makes a video of the assembled file. */
  ingest?: typeof ingestVideoFile
}

const asNewUpload = asObject({
  gameId: asString,
  title: asString,
  /** `program` for the programme output, or the camera's own name. */
  kind: asOptional(asString, 'program'),
  filename: asString,
  sizeBytes: asNumber,
  /**
   * When the recording began, ISO 8601. Not decoration: the library places a
   * video on the game's wall clock and the multi-camera view aligns a take's
   * angles on it, so two cameras of one take must arrive saying the same
   * instant however far apart they were sent.
   */
  startAt: asOptional(asString),
  /**
   * The server's clock less the app's while it recorded, in ms, from
   * `GET /time`. `startAt` is on the app's clock; this is what moves the
   * video onto the server's, where the scoring and the scoreboard are. An app
   * that did not measure it leaves it out, and the start stays as it said.
   */
  serverClockOffsetMs: asOptional(asNumber),
  /**
   * The phone stream this recording was made alongside. Counted only for a
   * stream of the caller's, on this game, that keeps its own recording and
   * has not been replaced yet; anything else is ignored, so an upload that
   * would succeed without it still does.
   */
  liveStreamId: asOptional(asString),
  /** The recording ran for every moment that stream published. */
  wholeStream: asOptional(asBoolean)
})

/**
 * A day either way: further than that is not a clock, it is a mistake. The
 * bound also keeps the stored value well inside the `integer` column.
 */
const OFFSET_LIMIT_MS = 24 * 3_600_000

/**
 * The offset as stored, or null without one or with one no clock could have.
 *
 * An absurd offset is dropped, not refused. An iPad whose clock is a day out
 * (a reset clock with no network at the field, or a wall anchored at launch to
 * a wrong system clock) sends it with every file of the take, so refusing it
 * would refuse the take on every open and every retry. Dropped, the upload
 * goes in as one that never measured, on the app's own clock, as it did
 * before the offset existed.
 */
export function clockOffsetOf(value: number | undefined): number | null {
  if (value == null) return null
  if (!Number.isFinite(value) || Math.abs(value) > OFFSET_LIMIT_MS) {
    console.warn(
      `director upload: ignoring serverClockOffsetMs ${String(value)}, ` +
        'which is not a clock offset'
    )
    return null
  }
  return Math.round(value)
}

/** What an upload of an angle that is still on the air is told. */
export const STOP_STREAMING_FIRST =
  'Stop streaming this angle before uploading its recording'

/**
 * A recording of a stream another account owns: a take made on a phone that
 * somebody else has since signed in on. It is theirs to upload.
 */
export const ANOTHER_ACCOUNTS_RECORDING =
  'This recording was made on another account. Sign in as that account to upload it'

/** The largest single part this will take, with room over `PART_SIZE`. */
const PART_LIMIT = PART_SIZE + 1024 * 1024

export function directorUploadRoutes(
  db: Kysely<Database>,
  options: DirectorUploadRouteOptions
): Router {
  const router = Router()

  /**
   * The Space, or a sentence saying why there is nowhere to put this.
   *
   * Asked before a byte is taken rather than after nine gigabytes have
   * arrived: a server with no Space configured cannot finish an upload, and
   * the honest moment to say so is when it is offered one.
   */
  const theSpace = (): SpaceSettings => {
    const space = options.space
    if (space == null || !spaceConfigured(space)) {
      throw badRequest('This server has nowhere to put a recording.')
    }
    return space
  }

  /** The upload, if it is this account's and still worth talking about. */
  const mine = async (
    uploadId: string,
    userId: string
  ): Promise<Selectable<DirectorUploadsTable>> => {
    const row = await db
      .selectFrom('director_uploads')
      .selectAll()
      .where('id', '=', uploadId)
      .executeTakeFirst()
    // Somebody else's upload is not found rather than forbidden: an id is not
    // a thing to confirm the existence of.
    if (row?.user_id !== userId) throw notFound()
    return row
  }

  /**
   * A game this account may put a recording on.
   *
   * The same rule as claiming one to stream: a videographer of either team,
   * which its administrators are. An upload naming a game they do not film
   * is not found, for the same reason as above.
   */
  const gameIRun = async (
    gameId: string,
    userId: string,
    isAdmin: boolean
  ): Promise<{ id: string; startAt: Date }> => {
    const game = await db
      .selectFrom('games')
      .select([
        'id',
        'start_at as startAt',
        'home_team_id as home',
        'away_team_id as away'
      ])
      .where('id', '=', gameId)
      .executeTakeFirst()
    if (game == null) throw notFound()
    // A videographer of either team, which an administrator of it is.
    const scopes = await roleScopes(db, userId, isAdmin)
    const allowed = namedTeamIds(game.home, game.away).some(teamId =>
      canFilm(scopes, teamId)
    )
    if (!allowed) throw notFound()
    return { id: game.id, startAt: new Date(game.startAt) }
  }

  const state = async (row: {
    id: string
    size_bytes: string
    part_size: number
    state: string
    step: string | null
    video_id: string | null
    message: string | null
  }): Promise<Record<string, unknown>> => {
    const dir = uploadDir(options.uploadsDir, row.id)
    const parts = partCount(Number(row.size_bytes), row.part_size)
    // The directory is the truth about what has arrived — until the upload is
    // taken in and the parts are deleted, at which point the directory says
    // nothing arrived at all. An upload that is `ready` has every part by
    // definition, and reporting `received: []` for it read as an upload that
    // had lost its bytes.
    const settled = row.state === 'ready' || row.state === 'assembling'
    const received = settled
      ? Array.from({ length: parts }, (_, index) => index)
      : await receivedParts(dir)
    return {
      uploadId: row.id,
      state: row.state,
      // Which part of taking it in, while it is being taken in, so a screen
      // can say what is happening rather than showing a still bar.
      step: row.step,
      partSize: row.part_size,
      parts,
      received,
      missing: missingParts(received, parts),
      receivedBytes: settled
        ? Number(row.size_bytes)
        : await receivedBytes(dir),
      videoId: row.video_id,
      message: row.message
    }
  }

  /** Opens one, and says how to send it. */
  router.post(
    '/director/uploads',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const body = asNewUpload(req.body)
      if (body.sizeBytes <= 0) throw badRequest('That recording is empty.')
      const serverClockOffsetMs = clockOffsetOf(body.serverClockOffsetMs)
      theSpace()
      const game = await gameIRun(body.gameId, actor.userId, actor.isAdmin)
      await refuseDiscarded(db, body.liveStreamId)

      // Ended and revoked streams still count: a recording made before an
      // End can still replace its own angle's live copy.
      const named =
        body.liveStreamId == null
          ? undefined
          : await db
              .selectFrom('live_streams')
              .select(['id', 'state'])
              .where('id', '=', body.liveStreamId)
              .where('user_id', '=', actor.userId)
              .where('game_id', '=', game.id)
              .where('records_locally', '=', true)
              .where('local_recording', '<>', 'uploaded')
              .executeTakeFirst()
      if (named?.state === 'publishing') throw conflict(STOP_STREAMING_FIRST)
      // Somebody else's stream is refused, not ignored. Opened unnamed, the
      // take would go down the coverage rule as this account's upload — it
      // can hide this account's own live copies — and its maker's reminder
      // would never settle.
      //
      // This account's own stream that it may not replace — another game's,
      // one already replaced, one that keeps no recording — is still kept on
      // the upload, so the upload replaces nothing: opened unnamed, a phone's
      // take would go down the coverage rule meant for Director and the
      // Distributor, and could hide a coach's streaming-software copy or
      // another account's Director angle. The finish re-checks the stream and
      // finds nothing to replace.
      let ownStream: string | undefined
      if (named == null && body.liveStreamId != null) {
        const owner = await db
          .selectFrom('live_streams')
          .select(['id', 'user_id as userId'])
          .where('id', '=', body.liveStreamId)
          .executeTakeFirst()
        if (owner != null && owner.userId !== actor.userId) {
          throw forbidden(ANOTHER_ACCOUNTS_RECORDING)
        }
        ownStream = owner?.id
      }

      const uploadId = makeId('directorUpload')
      await ensureUploadDir(options.uploadsDir, uploadId)
      await db
        .insertInto('director_uploads')
        .values({
          id: uploadId,
          user_id: actor.userId,
          game_id: game.id,
          title: body.title,
          kind: body.kind,
          filename: body.filename,
          size_bytes: String(Math.round(body.sizeBytes)),
          part_size: PART_SIZE,
          started_at: recordingStart(body.startAt),
          server_clock_offset_ms: serverClockOffsetMs,
          live_stream_id: named?.id ?? ownStream ?? null,
          whole_stream: named != null && body.wholeStream === true
        })
        .execute()
      setAudit(res.locals, { entityType: 'directorUpload', entityId: uploadId })

      res.status(201).json({
        uploadId,
        partSize: PART_SIZE,
        parts: partCount(body.sizeBytes, PART_SIZE),
        received: []
      })
    })
  )

  /** What has landed, so the app knows what to send next. */
  router.get(
    '/director/uploads/:uploadId',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const row = await mine(String(req.params.uploadId), actor.userId)
      res.json(await state(row))
    })
  )

  /**
   * One part.
   *
   * Writing it twice is not an error: an app that lost the reply and sent it
   * again is the ordinary way a flaky network behaves, and refusing the
   * repeat would strand the upload.
   */
  router.put(
    '/director/uploads/:uploadId/parts/:index',
    requireActor,
    express.raw({ type: '*/*', limit: PART_LIMIT }),
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const row = await mine(String(req.params.uploadId), actor.userId)
      // `failed` takes parts again: what failed is the conversion, and an
      // operator whose recording was refused for being short a part must be
      // able to send that part rather than the whole nine gigabytes again.
      if (row.state !== 'open' && row.state !== 'failed') {
        throw badRequest(
          `This upload is ${row.state}, and takes no more parts.`
        )
      }

      const index = Number(req.params.index)
      const total = partCount(Number(row.size_bytes), row.part_size)
      if (!Number.isInteger(index) || index < 0 || index >= total) {
        throw badRequest(
          `There is no part ${String(req.params.index)} of this recording.`
        )
      }
      const body = req.body
      if (!Buffer.isBuffer(body) || body.length === 0) {
        throw badRequest('That part carried no bytes.')
      }
      const expected = partBytes(index, Number(row.size_bytes), row.part_size)
      if (body.length !== expected) {
        // A short part is the failure that assembles into a recording which
        // plays until it does not, so it is refused rather than stored.
        throw badRequest(
          `Part ${index} should be ${expected} bytes and arrived as ${body.length}.`
        )
      }

      const dir = await ensureUploadDir(options.uploadsDir, row.id)
      await writeFile(join(dir, partName(index)), body)

      const received = await receivedParts(dir)
      const noted = await db
        .updateTable('director_uploads')
        .set({
          received_bytes: String(await receivedBytes(dir)),
          updated_at: new Date()
        })
        .where('id', '=', row.id)
        .where('state', '<>', 'abandoned')
        .executeTakeFirst()
      // Abandoned while this part was on its way: it made the folder again.
      if (Number(noted.numUpdatedRows) === 0) {
        await rm(dir, { recursive: true, force: true })
        throw badRequest('This upload is abandoned, and takes no more parts.')
      }

      res.json({
        received: received.length,
        parts: total,
        missing: missingParts(received, total)
      })
    })
  )

  /**
   * Every part is here: make it a video.
   *
   * The work is the same sequence every other whole file takes — assemble,
   * probe, remux, copy, verify, write the row — and then the part this
   * endpoint exists for: the live recording of that game steps aside.
   */
  router.post(
    '/director/uploads/:uploadId/finish',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const row = await mine(String(req.params.uploadId), actor.userId)
      const space = theSpace()
      if (row.state === 'ready' && row.video_id != null) {
        // Asked twice: the same answer, not a second video.
        res.json({ videoId: row.video_id, state: row.state })
        return
      }
      await refuseDiscarded(db, row.live_stream_id)
      // A failed upload can be asked again. Its parts are still on disk —
      // that is the whole reason they are kept — so what a retry costs is the
      // conversion and not the upload. Before this, `failed` was a dead end:
      // the parts could not be added to, the upload could not be finished,
      // and nothing reclaimed the disk, so a nine-gigabyte take that failed
      // at the probe left eighteen gigabytes behind for ever.
      if (row.state !== 'open' && row.state !== 'failed') {
        throw badRequest(`This upload is ${row.state}.`)
      }
      if (row.game_id == null) throw badRequest('This upload names no game.')

      const dir = uploadDir(options.uploadsDir, row.id)
      const total = partCount(Number(row.size_bytes), row.part_size)
      const received = await receivedParts(dir)
      if (!isComplete(received, total)) {
        // A cancel takes the parts, and can land after the read above: an
        // upload given up on says so, rather than asking for its parts again.
        const now = await mine(row.id, actor.userId)
        if (now.state !== 'open' && now.state !== 'failed') {
          throw badRequest(`This upload is ${now.state}.`)
        }
        throw badRequest(
          `${missingParts(received, total).length} parts have not arrived yet.`
        )
      }
      // Asked before the row is claimed. Refused after it, the upload would
      // say `assembling` with no take-in behind it, and a cancel leaves the
      // video of an upload assembling to a take-in that would never come.
      const game = await gameIRun(row.game_id, actor.userId, actor.isAdmin)

      // Only from where it was read. A cancel, or another finish, can land
      // between that read and this write: overwriting the cancel's
      // `abandoned` would take in an upload its owner gave up, on a video the
      // cancel is deleting, and a second `assembling` would start a second
      // take-in. Either way this one answers as it would have, had it read
      // the row a moment later. The take-in starts from the row as claimed,
      // with whatever video another try wrote on it since.
      const claimed = await db
        .updateTable('director_uploads')
        .set({
          state: 'assembling',
          step: 'assembling',
          message: null,
          updated_at: new Date()
        })
        .where('id', '=', row.id)
        .where('state', 'in', ['open', 'failed'])
        .returningAll()
        .executeTakeFirst()
      if (claimed == null) {
        const now = await mine(row.id, actor.userId)
        if (now.state === 'ready' && now.video_id != null) {
          res.json({ videoId: now.video_id, state: now.state })
          return
        }
        throw badRequest(`This upload is ${now.state}.`)
      }
      setAudit(res.locals, { entityType: 'directorUpload', entityId: row.id })

      // Answered now, worked on behind. Everything that can be refused has
      // been refused above — the upload is the caller's, its parts are all
      // here, the game is one they run — so what is left is minutes of file
      // work whose outcome the caller reads from `GET /director/uploads/:id`.
      res.status(202).json({ state: 'assembling', step: 'assembling' })

      takeItIn({
        row: claimed,
        game,
        space,
        dir,
        total,
        app:
          req.header('x-teamstation-app') ??
          (claimed.live_stream_id == null ? undefined : 'TS')
      }).catch((error: unknown) => {
        // `takeItIn` writes every outcome to the row itself, so reaching here
        // means the writing failed too. Nothing is left to tell but the log.
        console.error(`taking in ${row.id}: ${String(error)}`)
      })
    })
  )

  /**
   * Turns a finished upload into a video, behind the request that asked for
   * it.
   *
   * Nothing here may throw into an Express handler — by the time it runs the
   * response has been sent — so every outcome, including an unexpected one,
   * is written to the row. An upload whose row says nothing is an upload an
   * app waits on for ever.
   *
   * A video made by an earlier try is on the row, and a retry uses it: it goes
   * only with the upload, when the camera is deleted or the upload given up on.
   */
  async function takeItIn(work: {
    app: unknown
    row: Selectable<DirectorUploadsTable>
    game: { id: string; startAt: Date }
    space: SpaceSettings
    dir: string
    total: number
  }): Promise<void> {
    const { row, game, space, dir, total } = work
    const whole = join(dir, 'whole')
    const ingest = options.ingest ?? ingestVideoFile
    // An earlier try may have made the video and failed after it. A retry goes
    // on from that one, so a game never holds two copies of one upload.
    let videoId = row.video_id ?? undefined
    /**
     * The camera was deleted, or the upload given up on, while this ran. That
     * is no failure and no success: nothing of it stays and nobody is told.
     */
    const drop = async (): Promise<void> => {
      // The row's own, where this try has none: an ingest can fail after the
      // commit that wrote its video and named it on the row.
      const named =
        videoId ??
        (
          await db
            .selectFrom('director_uploads')
            .select('video_id')
            .where('id', '=', row.id)
            .executeTakeFirst()
        )?.video_id
      if (named != null) {
        await deleteVideoIfThere(
          { db, space, mediaRoot: options.mediaRoot },
          named
        )
      }
      await db
        .updateTable('director_uploads')
        .set({ state: 'abandoned', step: null, updated_at: new Date() })
        .where('id', '=', row.id)
        .execute()
      await rm(dir, { recursive: true, force: true })
    }
    const notes = async (step: string): Promise<void> => {
      await db
        .updateTable('director_uploads')
        .set({ step, updated_at: new Date() })
        .where('id', '=', row.id)
        .execute()
    }
    // The app's clock moved onto the server's, by the offset the app measured
    // while it recorded. Only a start the app gave is on the app's clock: the
    // game's own time, the fallback, is not, and moving it would only make a
    // guess look measured.
    const offsetMs = row.started_at == null ? null : row.server_clock_offset_ms
    const recorded = startOf(row.started_at, game.startAt)
    try {
      if (videoId == null) {
        await assembleParts({ dir, total, into: whole })
        const ingested = await ingest({
          db,
          space,
          ffmpegPath: options.ffmpegPath,
          file: whole,
          gameId: game.id,
          kind: 'program',
          title: row.title,
          // What the app said when it opened the upload; failing that, the
          // game's own time. Never when the upload happened to be opened —
          // that is a property of the network, and using it put a take's two
          // cameras thirty-four minutes apart in the multi-camera view.
          startAt:
            offsetMs == null
              ? recorded
              : new Date(recorded.getTime() + offsetMs),
          startAtClockOffsetMs: offsetMs,
          // How the start was *worked out*, not which program sent it. Every
          // value in this column is a method — a filename, a live session, a
          // publish date, somebody typing — and `distributor` is "the
          // recording told us". Both apps derive it the same way, out of the
          // take's own archive index, so both say this; it reads like an app
          // name and is not one.
          startAtSource: 'distributor',
          // On the row in the commit that makes the video: stopped after it,
          // the row still names the video, so finishing again goes on from it
          // and giving the upload up deletes it.
          onWritten: async (trx, made) => {
            await trx
              .updateTable('director_uploads')
              .set({ video_id: made, updated_at: new Date() })
              .where('id', '=', row.id)
              .execute()
          },
          onStep: step => {
            notes(step).catch(() => {
              // A step nobody could write down is not worth failing an upload
              // for: it costs the screen its word, not the recording.
            })
          }
        })

        videoId = ingested.videoId

        // On the row before the camera is looked at, because a discard writes
        // `discarded_at` before it reads these rows. However the two fall, one
        // of them sees the other and this video goes.
        await db
          .updateTable('director_uploads')
          .set({ video_id: videoId, updated_at: new Date() })
          .where('id', '=', row.id)
          .execute()
      }
      const video = videoId

      // Replaced and ready in one step, with the row held: an upload given up
      // on replaces nothing, and one given up on a moment later finds it ready.
      // A failure undoes the replacement as well, so a retry starts clean.
      const finished = await atomic(db, async trx => {
        const held = await trx
          .selectFrom('director_uploads')
          .select(['state', 'video_id as videoId'])
          .where('id', '=', row.id)
          .forUpdate()
          .executeTakeFirst()
        if (
          held?.state !== 'assembling' ||
          held.videoId == null ||
          (await isDiscarded(trx, row.live_stream_id))
        ) {
          return false
        }
        await replaceLiveRecording(trx, game.id, video, namedBy(row))
        await trx
          .updateTable('director_uploads')
          .set({ state: 'ready', step: null, updated_at: new Date() })
          .where('id', '=', row.id)
          .execute()
        return true
      })
      if (!finished) {
        await drop()
        return
      }

      // It is ready from here on, and what is left only tidies up after it.
      const andLog = (error: unknown): void => {
        console.error(`after taking in ${row.id}: ${String(error)}`)
      }
      if (row.live_stream_id != null) {
        await settleUploadedCopy(db, row.live_stream_id).catch(andLog)
      }
      await recordOutcome(
        db,
        work.app,
        { userId: row.user_id, isAdmin: false },
        'processing_ready',
        { vi: video, bytes: Number(row.size_bytes) }
      )
      // The parts have done their job and are several gigabytes.
      await rm(dir, { recursive: true, force: true }).catch(andLog)
    } catch (error) {
      // The whole of it goes to the log; what the operator is shown is the
      // sentence without the server's paths in it.
      console.error(`taking in ${row.id}: ${String(error)}`)
      // Its parts can go from under it, and then this is what that looks like:
      // the camera was deleted or the upload given up on, and nobody is told.
      const failed = (await isDiscarded(db, row.live_stream_id))
        ? undefined
        : await db
            .updateTable('director_uploads')
            .set({
              state: 'failed',
              step: null,
              message: failureToShow(error),
              updated_at: new Date()
            })
            .where('id', '=', row.id)
            .where('state', '=', 'assembling')
            .executeTakeFirst()
      if (Number(failed?.numUpdatedRows ?? 0) === 0) {
        await drop()
        return
      }
      await recordOutcome(
        db,
        work.app,
        { userId: row.user_id, isAdmin: false },
        'processing_failed',
        { ec: 'internal' }
      )
      // The parts stay: whatever went wrong here, sending nine gigabytes
      // again is the last resort and not the first, and `finish` will take
      // this upload again. What does not stay is the file assembled out of
      // them — it is the recording a second time over, it can be built again
      // from the parts in minutes, and leaving it doubled the disk every
      // failure cost.
      await rm(whole, { force: true })
    }
  }

  /** Given up on, with the parts. */
  router.delete(
    '/director/uploads/:uploadId',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const row = await mine(String(req.params.uploadId), actor.userId)
      // Abandoned before its parts go, so an upload assembling finds out why
      // they went. A finished one is a video on the game, and stays.
      //
      // Read under the row's lock in the same transaction, so what happens to
      // its video goes by the row as it was given up, not as `mine` read it a
      // moment before: a take-in can make it ready, or name a video on it, in
      // between.
      const given = await atomic(db, async trx => {
        const held = await trx
          .selectFrom('director_uploads')
          .select(['state', 'video_id as videoId'])
          .where('id', '=', row.id)
          .forUpdate()
          .executeTakeFirst()
        if (held == null || held.state === 'ready') return undefined
        await trx
          .updateTable('director_uploads')
          .set({ state: 'abandoned', updated_at: new Date() })
          .where('id', '=', row.id)
          .execute()
        return held
      })
      if (given != null) {
        await rm(uploadDir(options.uploadsDir, row.id), {
          recursive: true,
          force: true
        })
        // Whatever video the row names goes with it: a failed try's, one a
        // restart reopened with its video already made, one an earlier cancel
        // could not finish deleting, or one a take-in is still working on. A
        // take-in uses its video only in its ready step, which holds this row
        // and refuses it once it is abandoned, and its `drop()` finds the
        // video already gone. One it makes after this is named on the row in
        // the commit that makes it, and `drop()` deletes that.
        if (given.videoId != null) {
          await deleteVideoIfThere(
            { db, space: theSpace(), mediaRoot: options.mediaRoot },
            given.videoId
          )
        }
      }
      setAudit(res.locals, { entityType: 'directorUpload', entityId: row.id })
      res.status(204).end()
    })
  )

  return router
}

/**
 * The stream an upload names, for `replaceLiveRecording`: none for an upload
 * from TS Director or the Distributor, which go by the coverage rule.
 */
export function namedBy(row: {
  live_stream_id: string | null
  whole_stream: boolean
}): { liveStreamId: string; wholeStream: boolean } | undefined {
  return row.live_stream_id == null
    ? undefined
    : { liveStreamId: row.live_stream_id, wholeStream: row.whole_stream }
}

/**
 * The live recording of this game steps aside for the upload.
 *
 * Hidden now, and deleted in thirty days on a deployment that has turned the
 * sweep on. Hiding is instant and reversible, which matters while the upload
 * is the only thing anybody has checked; the purge is what stops the Space
 * being paid for ever for a copy on no page — and it stays off by default,
 * because a deployment may only delete from a bucket it owns.
 *
 * **Unnamed**, from TS Director or the Distributor: the coverage rule picks
 * which live copies the upload covers, among streams that do not keep their
 * own recording. A phone's angle is never hidden by somebody else's upload.
 *
 * **Named**, from the phone that recorded the angle: only that stream's live
 * copy, and only while it is not publishing. With `wholeStream` it is hidden
 * whatever the coverage test says; without, only if the test passes. When it
 * is hidden, the upload takes its title, the stream is ended and marked
 * `uploaded`, and its reminder is settled. When it is not, the upload stands
 * as a video of its own, and `settleUploadedCopy` settles the reminder once it
 * is ready, since the phone has deleted its copy. A stream with no live copy at
 * all — its phone never reached the server, so the placeholder went when it
 * ended — has nothing to hide: the upload is the angle's only copy, and the
 * stream is ended, marked `uploaded` and its reminder settled all the same.
 * A named stream that is another game's, keeps no recording, or was replaced
 * already replaces nothing. Nor does one its owner deleted: `takeItIn` deletes
 * the upload, so one already under way cannot bring a deleted video back.
 */
export async function replaceLiveRecording(
  db: Kysely<Database>,
  gameId: string,
  uploadedId: string,
  named?: { liveStreamId: string; wholeStream: boolean }
): Promise<string[]> {
  if (named != null) {
    return await replaceNamedStream(db, gameId, uploadedId, named)
  }
  // Read and hidden in one transaction, which tells the game's event last.
  return await atomic(
    db,
    async trx => await replaceCovered(trx, gameId, uploadedId)
  )
}

/** The coverage rule's half of `replaceLiveRecording`, on its transaction. */
async function replaceCovered(
  db: Kysely<Database>,
  gameId: string,
  uploadedId: string
): Promise<string[]> {
  const videos = await db
    .selectFrom('videos')
    .select([
      'id',
      'kind',
      'hidden',
      'start_at as startAt',
      'duration_sec as durationSec'
    ])
    .where('game_id', '=', gameId)
    .where(eb =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('live_streams')
            .select('live_streams.id')
            .whereRef('live_streams.video_id', '=', 'videos.id')
            .where('live_streams.records_locally', '=', true)
        )
      )
    )
    .execute()

  // Where the upload sits in time, which is what says whether it reaches the
  // end of the stream it would displace.
  const uploaded = videos.find(one => one.id === uploadedId)
  const replaced = liveToReplace(videos, uploadedId, uploaded)
  if (replaced.length === 0) return []

  const now = new Date()
  await db
    .updateTable('videos')
    .set({
      hidden: true,
      replaced_by: uploadedId,
      purge_after: purgeDateFor(now),
      updated_at: now
    })
    .where('id', 'in', replaced)
    .execute()
  // The game's videos changed, which its division's row counts.
  await noteGameFigures(db, gameId)
  return replaced
}

async function replaceNamedStream(
  db: Kysely<Database>,
  gameId: string,
  uploadedId: string,
  named: { liveStreamId: string; wholeStream: boolean }
): Promise<string[]> {
  if (await isDiscarded(db, named.liveStreamId)) return []
  const stream = await db
    .selectFrom('live_streams')
    .select(['id', 'state', 'video_id as videoId', 'local_recording'])
    .where('id', '=', named.liveStreamId)
    .where('game_id', '=', gameId)
    .where('records_locally', '=', true)
    .executeTakeFirst()
  // Publishing again since the upload began, or replaced by another upload
  // already: nothing is replaced, and the upload is a video of its own.
  if (
    stream == null ||
    stream.state === 'publishing' ||
    stream.local_recording === 'uploaded'
  ) {
    return []
  }
  if (stream.videoId == null) {
    // Never on the air, so nothing to hide: the upload is all there is of
    // this angle, and it settles the angle as a replacement would.
    const now = new Date()
    await atomic(db, async trx => {
      if (await claimAsUploaded(trx, stream.id, now)) {
        await settleRecordingReminder(trx, stream.id, now)
        await noteGameFigures(trx, gameId)
      }
    })
    return []
  }
  const videos = await db
    .selectFrom('videos')
    .select([
      'id',
      'title',
      'hidden',
      'start_at as startAt',
      'duration_sec as durationSec'
    ])
    .where('id', 'in', [stream.videoId, uploadedId])
    .execute()
  const live = videos.find(one => one.id === stream.videoId)
  const uploaded = videos.find(one => one.id === uploadedId)
  if (live == null || uploaded == null) return []
  if (!named.wholeStream && (live.hidden || !covers(uploaded, live))) {
    return []
  }

  const now = new Date()
  const replaced = await atomic(db, async trx => {
    // Ended, so the next take on this angle asks for a fresh stream and
    // video rather than this one, whose copy is now the upload. First, and
    // only while it is still neither publishing nor replaced: the phone may
    // have dialled it again since it was read above, and a stream that is on
    // the air keeps its key and its video.
    if (!(await claimAsUploaded(trx, stream.id, now))) return false
    await trx
      .updateTable('videos')
      .set({
        hidden: true,
        replaced_by: uploadedId,
        purge_after: purgeDateFor(now),
        updated_at: now
      })
      .where('id', '=', live.id)
      .execute()
    // The angle strip names a video after its title, so the upload takes
    // the angle's, whatever the app called it.
    await trx
      .updateTable('videos')
      .set({ title: live.title, updated_at: now })
      .where('id', '=', uploadedId)
      .execute()
    await settleRecordingReminder(trx, stream.id, now)
    await noteGameFigures(trx, gameId)
    return true
  })
  return replaced ? [live.id] : []
}

/**
 * What a finished upload of a phone's take settles when it replaced nothing:
 * the phone deletes a take once its upload lands (`markUploaded`), so a stream
 * still marked `recorded` holds no copy any more. It becomes `removed`, and its
 * reminder and copy warning are settled. Not while it is publishing again, when
 * the phone may be filming into it.
 */
async function settleUploadedCopy(
  db: Kysely<Database>,
  streamId: string
): Promise<void> {
  const now = new Date()
  const marked = await db
    .updateTable('live_streams')
    .set({ local_recording: 'removed', updated_at: now })
    .where('id', '=', streamId)
    .where('local_recording', '=', 'recorded')
    .where('state', '<>', 'publishing')
    .executeTakeFirst()
  if (Number(marked.numUpdatedRows) > 0) {
    await settleRecordingReminder(db, streamId, now)
  }
}

/**
 * Marks a stream `uploaded` and ends it, so the next take on its angle asks
 * for a fresh stream and video while this one stays listed, and says whether
 * it did: only while it is neither publishing nor replaced already, since the
 * phone may have dialled it again since it was read. Its key stops here, and
 * the ingest closes its playlist if it was never finished. A camera its owner
 * removed stays removed, however late its upload lands.
 */
async function claimAsUploaded(
  trx: Transaction<Database>,
  streamId: string,
  now: Date
): Promise<boolean> {
  const claimed = await trx
    .updateTable('live_streams')
    .set({
      local_recording: 'uploaded',
      state: sql`case when state = 'revoked' then 'revoked' else 'ended' end`,
      closes_at: now,
      updated_at: now
    })
    .where('id', '=', streamId)
    .where('state', '<>', 'publishing')
    .where('local_recording', '<>', 'uploaded')
    .where('discarded_at', 'is', null)
    .executeTakeFirst()
  return Number(claimed.numUpdatedRows) > 0
}
