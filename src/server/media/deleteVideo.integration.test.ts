import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { HttpError } from '../../common/errors'
import { migrations } from '../../migrate/migrations'
import { migrateUp } from '../../migrate/runner'
import { testDatabaseUrl } from '../../migrate/testDatabase'
import type { Database } from '../db/database'
import { makeDatabase } from '../db/database'
import { deleteVideo, type DeleteVideoContext } from './deleteVideo'
import { spaceConfigured } from './spacesHls'

/**
 * Deleting a recording removes `<mediaRoot>/work/videos/<id>`. The id is a
 * row's key, so one that walks out of that directory must be refused before
 * anything is removed: here a sibling of `videos` that holds a file the
 * delete has no business with.
 */
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_deletevideo_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

const NO_SPACE = {
  endpoint: '',
  region: '',
  bucket: '',
  accessKeyId: '',
  secretAccessKey: '',
  pathStyle: false
}

async function exists(path: string): Promise<boolean> {
  return await stat(path).then(
    () => true,
    () => false
  )
}

describe('deleting a video', function () {
  this.timeout(60000)

  let admin: Pool | undefined
  let db: Kysely<Database> | undefined
  let mediaRoot = ''
  let context: DeleteVideoContext

  before(async function () {
    admin = new Pool({ connectionString: adminUrl })
    try {
      await admin.query('select 1')
    } catch {
      await admin.end()
      admin = undefined
      this.skip()
      return
    }
    await admin.query(`create database ${scratchName}`)
    const pool = new Pool({ connectionString: scratchUrl })
    await migrateUp(pool, migrations)
    await pool.end()
    db = makeDatabase(scratchUrl)

    mediaRoot = await mkdtemp(join(tmpdir(), 'tsDeleteVideo-'))
    await mkdir(join(mediaRoot, 'work', 'escape'), { recursive: true })
    await writeFile(join(mediaRoot, 'work', 'escape', 'keep.txt'), 'keep')
    await mkdir(join(mediaRoot, 'work', 'videos', 'vid_ok'), {
      recursive: true
    })
    await writeFile(
      join(mediaRoot, 'work', 'videos', 'vid_ok', 'seg.m4s'),
      'segment'
    )
    context = { db, space: NO_SPACE, mediaRoot }
  })

  after(async function () {
    if (db != null) await db.destroy()
    if (admin != null) {
      await admin.query(`drop database if exists ${scratchName}`)
      await admin.end()
    }
    if (mediaRoot !== '') await rm(mediaRoot, { recursive: true, force: true })
  })

  async function addVideo(
    id: string,
    extra: { hidden?: boolean; replaced_by?: string } = {}
  ): Promise<void> {
    await db
      ?.insertInto('videos')
      .values({
        id,
        game_id: null,
        kind: 'program',
        title: id,
        storage: 'spaces',
        status: 'ready',
        ...extra
      })
      .execute()
  }

  async function rowExists(id: string): Promise<boolean> {
    const row = await db
      ?.selectFrom('videos')
      .select('id')
      .where('id', '=', id)
      .executeTakeFirst()
    return row != null
  }

  it('runs with no Space, so nothing here reaches the network', function () {
    if (db == null) this.skip()
    expect(spaceConfigured(context.space)).equals(false)
  })

  it('refuses an id that resolves outside the videos directory, and removes nothing', async function () {
    if (db == null) this.skip()
    await addVideo('../escape')

    let caught: unknown
    try {
      await deleteVideo(context, '../escape')
    } catch (error: unknown) {
      caught = error
    }
    expect(caught).instanceOf(HttpError)
    const refusal = caught as HttpError
    expect(refusal.status).equals(400)
    expect(refusal.code).equals('badRequest')
    expect(refusal.message).equals('That recording cannot be deleted here.')

    expect(await exists(join(mediaRoot, 'work', 'escape', 'keep.txt'))).equals(
      true
    )
    expect(await rowExists('../escape')).equals(true)
  })

  for (const id of ['x/../vid_ok', 'vid_ok/sub']) {
    it(`refuses ${id}, which names another directory on the way, and removes nothing`, async function () {
      if (db == null) this.skip()
      await addVideo(id)

      let caught: unknown
      try {
        await deleteVideo(context, id)
      } catch (error: unknown) {
        caught = error
      }
      expect(caught).instanceOf(HttpError)
      const refusal = caught as HttpError
      expect(refusal.status).equals(400)
      expect(refusal.message).equals('That recording cannot be deleted here.')

      expect(
        await exists(join(mediaRoot, 'work', 'videos', 'vid_ok', 'seg.m4s'))
      ).equals(true)
      expect(await rowExists(id)).equals(true)
    })
  }

  it('deletes an ordinary video, its directory and its row, and restores what it displaced', async function () {
    if (db == null) this.skip()
    await addVideo('vid_ok')
    await addVideo('vid_old', { hidden: true, replaced_by: 'vid_ok' })

    const deleted = await deleteVideo(context, 'vid_ok')
    expect(deleted).deep.equals({ removedFromSpace: 0, restored: ['vid_old'] })

    expect(await exists(join(mediaRoot, 'work', 'videos', 'vid_ok'))).equals(
      false
    )
    expect(await rowExists('vid_ok')).equals(false)
    const old = await db
      ?.selectFrom('videos')
      .select(['hidden', 'replaced_by'])
      .where('id', '=', 'vid_old')
      .executeTakeFirstOrThrow()
    expect(old).deep.equals({ hidden: false, replaced_by: null })
  })
})
