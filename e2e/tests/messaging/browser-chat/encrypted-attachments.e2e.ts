import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import jpeg from 'jpeg-js'

import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  apiGet,
  BROWSER_CHAT_SPEC,
  chatIdOf,
  chatWorld,
  openChat,
  press,
  send,
  sql,
  until,
  waitForText,
  withDevices
} from './browserChat'

/** The size of the legacy run's clip, which takes the upload past two of its 8 MiB parts. */
const CLIP_BYTES = 20 * 1024 * 1024
/** Longer than the 30 s the opened video must last. */
const CLIP_SECONDS = 40

/** A 640 × 480 photo of a green field, as a camera's JPEG. */
function photo(): Buffer {
  const width = 640
  const height = 480
  const data = Buffer.alloc(width * height * 4)
  for (let i = 0; i < data.length; i += 4) {
    const y = Math.floor(i / 4 / width)
    data[i] = 40
    data[i + 1] = 120 + Math.round((y / height) * 80)
    data[i + 2] = 50
    data[i + 3] = 255
  }
  return jpeg.encode({ data, width, height }, 90).data
}

/**
 * A clip of `CLIP_SECONDS` (HEVC with sound), made on the stack as a
 * programme and fetched from its pages stand-in, then grown to `CLIP_BYTES`
 * with a trailing `free` box, which every MP4 reader skips.
 */
async function clip(ctx: HarnessContext): Promise<Buffer> {
  const control = ctx.stack.control
  const pages = ctx.stack.pagesOrigin
  if (control == null || pages == null)
    throw new BlockedError(
      'needs the stack’s remux route and pages stand-in to make the video clip'
    )
  const path = `/attachments/${Date.now()}/clip.mp4`
  await control.remux({ action: 'programme', seconds: CLIP_SECONDS, path })
  const response = await fetch(pages + path)
  assert(response.ok, `the take at ${path}: HTTP ${response.status}`)
  const take = Buffer.from(await response.arrayBuffer())
  if (take.length >= CLIP_BYTES - 8) return take
  const free = Buffer.alloc(CLIP_BYTES - take.length)
  free.writeUInt32BE(free.length, 0)
  free.write('free', 4, 'latin1')
  return Buffer.concat([take, free])
}

/**
 * B attaches a JPEG and a 20 MB MP4; both open decrypted elsewhere, and
 * neither object in the Space starts with its format's magic.
 */
async function pictureAndVideo(ctx: HarnessContext): Promise<void> {
  const world = await chatWorld(ctx)
  const files = {
    'photo.jpg': ctx.artifact('photo.jpg'),
    'clip.mp4': ctx.artifact('clip.mp4')
  }
  writeFileSync(files['photo.jpg'], photo())
  writeFileSync(files['clip.mp4'], await clip(ctx))
  const video = { emulation: { h264: true } }
  await withDevices(ctx, world, 'attachments', async devices => {
    const parentB = await devices.device('B', 1, video)
    await openChat(devices, parentB, world.hawksMembers)
    for (const [source, file] of [
      ['Photos', 'photo.jpg'],
      ['File', 'clip.mp4']
    ] as const) {
      await press(parentB, 'Attach')
      // The source opens the browser's own chooser on the input it creates
      // for that pick; the chooser is answered with the file.
      const [chooser] = await Promise.all([
        parentB.page.waitForFileChooser({ timeout: 15000 }),
        press(parentB, source)
      ])
      await chooser.accept([files[file]])
      await waitForText(parentB, file)
    }
    await send(parentB, 'Photos from practice')
    await devices.shot(parentB, 'e11-1-b-sent')

    const coach = await devices.device('Hc', 1, video)
    await openChat(devices, coach, world.hawksMembers)
    await waitForText(coach, 'Photos from practice')
    await until(
      'the picture to open',
      async () =>
        await coach.page.evaluate(() =>
          Array.from(document.querySelectorAll('img')).some(
            image => image.src.startsWith('blob:') && image.naturalWidth > 0
          )
        )
    )
    await press(coach, 'Open clip.mp4')
    const duration = await until(
      'the video to open',
      async () =>
        await coach.page.evaluate(() => {
          const element = document.querySelector('video')
          return element !== null &&
            element.src.startsWith('blob:') &&
            element.readyState >= 1
            ? element.duration
            : undefined
        }),
      60000
    )
    assert(duration > 30)
    await devices.shot(coach, 'e11-2-hc-opened')

    const members = await chatIdOf(coach, world.hawksMembers)
    const rows = await sql(
      ctx,
      `select id, object_key, size::text as size from chat_attachments
       where completed_at is not null and conversation_id = $1
       order by created_at desc limit 2`,
      [members]
    )
    assert.equal(rows.length, 2)
    const heads: string[] = []
    for (const row of rows) {
      // The Space object, through the presigned GET the API answers a member.
      const view = await apiGet(coach, `/chat/attachments/${String(row.id)}`)
      assert.equal(view.status, 200)
      const url = new URL(String(view.body.url), devices.origin).toString()
      const response = await fetch(url, { headers: { range: 'bytes=0-11' } })
      assert(response.ok, `${String(row.object_key)}: HTTP ${response.status}`)
      const head = Buffer.from(await response.arrayBuffer()).subarray(0, 12)
      assert.notEqual(head.subarray(0, 3).toString('hex'), 'ffd8ff')
      assert.notEqual(head.subarray(4, 8).toString('latin1'), 'ftyp')
      heads.push(
        `${String(row.object_key)} ${String(row.size)} bytes, starts ${head.toString('hex')}`
      )
    }
    writeFileSync(ctx.artifact('objects.txt'), heads.join('\n') + '\n')
    await ctx.checkpoint(
      'opened',
      { expect: [{ text: 'Photos from practice' }] },
      coach.m
    )
  })
}

export default defineHarness({
  ...BROWSER_CHAT_SPEC,
  id: 'messaging/browser-chat/encrypted-attachments',
  title:
    'A picture and a video sent in a chat open decrypted for another member and are ciphertext in the Space',
  covers: [
    'src/app/chat/chatFiles.ts',
    'src/app/chat/engine/send.ts',
    'src/server/chat/attachments.ts',
    'src/server/routes/chatAttachments.ts'
  ],
  surfaces: {
    // The coach's page plays the H.264 clip it opened.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['video'], codecs: ['hevc'] }
    }
  },
  minutes: 6,
  scenarios: { 'picture-and-video-encrypted-end-to-end': pictureAndVideo }
})
