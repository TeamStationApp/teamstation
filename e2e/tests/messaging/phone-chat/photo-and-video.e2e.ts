import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { dismissNotificationAskOn } from '../../../../src/test/notificationAsk'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { providerFor } from '../../../rigs/chat/messageLinkFixture'
import { chatLinkUi } from '../../../rigs/chat/messageLinkUi'
import { tapImportedPhoto, until } from '../../../rigs/chat2Maestro'
import {
  openOnPhone,
  phoneChatFixture,
  preparePhone,
  shot,
  signInPhone
} from './phoneChat'

/** The size of B's video, as the legacy run's E11 attached it. */
const CLIP_BYTES = 20 * 1024 * 1024

/**
 * A playable clip of `CLIP_BYTES`: the committed twelve-second test pattern
 * (its frames change every fifteenth of a second), padded with a top-level
 * `free` box, which every MP4 reader skips.
 */
function twentyMegabyteClip(): Buffer {
  const clip = readFileSync(join(__dirname, 'clip.mp4'))
  const pad = CLIP_BYTES - clip.length
  assert(pad > 8)
  const box = Buffer.alloc(pad)
  box.writeUInt32BE(pad, 0)
  box.write('free', 4, 'latin1')
  return Buffer.concat([clip, box])
}

/** The decrypted pictures a browser page shows. */
async function blobPictures(
  page: { evaluate: (fn: () => number) => Promise<number> },
  loaded: boolean
): Promise<number> {
  return loaded
    ? await page.evaluate(
        () =>
          Array.from(document.querySelectorAll('img')).filter(
            image => image.src.startsWith('blob:') && image.naturalWidth > 0
          ).length
      )
    : await page.evaluate(
        () =>
          Array.from(document.querySelectorAll('img')).filter(image =>
            image.src.startsWith('blob:')
          ).length
      )
}

/**
 * P3, on an iPhone: a parent in Members sends a photo from the system's
 * picker, which the coach's page shows; then they open B's 20 MB video,
 * decrypted to a cache file and played, and two screenshots two seconds
 * apart differ.
 */
async function photoThenVideo(ctx: HarnessContext): Promise<void> {
  const f = await phoneChatFixture(ctx, 'coach')
  const { m, appId } = await preparePhone(ctx, 'ios')
  // The coach's device grants N the history, B's video in it.
  const coachDevice = await providerFor(f, f.as('coach'))
  const parentDevice = await providerFor(f, f.as('second'))
  try {
    const video = await parentDevice.engine.attach(
      f.members,
      [
        {
          bytes: twentyMegabyteClip(),
          contentType: 'video/mp4',
          fileName: 'clip.mp4'
        }
      ],
      'Practice clip'
    )
    assert(video?.mine === true, 'B’s video must be sent')
    // The photo for this run, the newest in the phone's library.
    const photo = join(ctx.runDir, 'practice.png')
    writeFileSync(
      photo,
      readFileSync(
        join(__dirname, '../../../../src/app/assets/sports/baseball-192.png')
      )
    )
    await m.addMedia({ files: [photo] })

    await signInPhone(m, f.people.first)
    await openOnPhone(m, appId, `/chat/${encodeURIComponent(f.members)}`, {
      id: 'chat-composer'
    })
    await dismissNotificationAskOn(m)
    await m.assertNotVisible({
      text: 'Waiting for history to unlock…',
      timeout: 60000
    })

    const coach = await chatLinkUi(ctx, f, coachDevice, 'web')
    await coach.enter()
    const page = coach.web
    assert(page != null)
    const picturesBefore = await blobPictures(page.page, false)

    await m.tapOn({ text: 'Attach' })
    await m.tapOn({ text: 'Photos' })
    // The system's picker runs outside the app: the photo added for this
    // run is its newest, tapped where it settles.
    await new Promise(resolve => setTimeout(resolve, 4000))
    await shot(ctx, m, 'p3-1-library.png')
    await tapImportedPhoto(m, 'ios')
    await m.assertVisible({ id: 'chat-attachment-chip', timeout: 30000 })
    await m.tapOn({ text: 'Send' })
    await m.assertNotVisible({ id: 'chat-attachment-chip', timeout: 60000 })
    await shot(ctx, m, 'p3-2-phone-photo-sent.png')
    await until(
      async () =>
        (await blobPictures(page.page, true)) > picturesBefore
          ? true
          : undefined,
      'the photo on Hc’s page',
      60000
    )
    await shot(ctx, coach.m, 'p3-3-hc-web-photo.png')

    // B's 20 MB video, decrypted to a cache file and played.
    await m.scrollUntilVisible({
      element: { text: 'Open clip.mp4' },
      direction: 'UP',
      timeout: 60000
    })
    // Tapped again if the first lands while the list is still settling
    // from the scroll.
    for (let attempt = 0; ; attempt++) {
      await m.tapOn({ text: 'Open clip.mp4' })
      try {
        await m.assertNotVisible({ text: 'Open clip.mp4', timeout: 20000 })
        break
      } catch (error) {
        if (attempt >= 2) throw error
      }
    }
    await new Promise(resolve => setTimeout(resolve, 3000))
    const a = await shot(ctx, m, 'p3-4-video-a.png')
    await new Promise(resolve => setTimeout(resolve, 2000))
    const b = await shot(ctx, m, 'p3-5-video-b.png')
    assert(
      !a.equals(b),
      'The two screenshots of the playing video are the same'
    )
    console.log(
      `P3: the photo on Hc’s page; the video's two frames differ (${a.length} vs ${b.length} bytes)`
    )
  } finally {
    parentDevice.engine.stop()
    coachDevice.engine.stop()
  }
}

export default defineHarness({
  id: 'messaging/phone-chat/photo-and-video',
  title:
    'A parent sends a photo from the iPhone’s picker to Members and plays another parent’s 20 MB video',
  kind: 'e2e',
  covers: [
    'src/app/chat/Composer.tsx',
    'src/app/chat/ConversationScreen.tsx',
    'src/app/chat/ChatVideo.native.tsx',
    'src/app/chat/chatVideoProps.ts',
    'src/app/chat/chatFiles*'
  ],
  stack: 'isolated',
  fixtures: ['phone-chat'],
  exclusive: false,
  surfaces: {
    // The app on the iPhone, the coach on the runner's browser.
    'web-chromium': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }],
      browser: { role: 'browser', needs: [] }
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'photo-then-video': photoThenVideo }
})
