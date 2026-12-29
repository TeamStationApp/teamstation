import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { withReduceMotion } from '../../../rigs/app/tabBarMotion'
import { MediaTilesChat, platformOf } from '../../../rigs/chat/mediaTilesChat'
import { attachmentMotion } from '../../../rigs/chat/mediaTilesMotion'
import { videoPoster } from '../../../rigs/chat/mediaTilesPoster'
import {
  postedTiles,
  tileSends,
  trayLimits,
  trayRoutes
} from '../../../rigs/chat/mediaTilesTray'
import {
  mediaShare,
  oneTapVideo,
  photoViewer,
  viewerLifetimes
} from '../../../rigs/chat/mediaTilesViewer'
import {
  mediaWorld,
  photo,
  practiceClip,
  textFile
} from '../../../rigs/chat/mediaTilesWorld'
import { chatAppKind } from '../../../rigs/chat/messageLinkUi'

const PHONE = { width: 390, height: 844 }
const DESKTOP = { width: 1280, height: 900 }

/**
 * Pictures of the staged files, the posted ones, a tap on a posted photo and
 * the drop overlay, with one fixture and one framing, for before and after.
 */
async function captureAt(
  ctx: HarnessContext,
  pass: string,
  size?: { width: number; height: number }
): Promise<void> {
  const world = await mediaWorld(ctx)
  try {
    const room = await world.room(['B'])
    const { engine } = await world.engine('B')
    const chat = await MediaTilesChat.start(ctx, world, { size })
    const shot = async (name: string): Promise<void> => {
      await chat.m.waitForAnimationToEnd({ timeout: 3000 })
      writeFileSync(ctx.artifact(`${name}.png`), await chat.m.screenshot())
    }
    const portrait = photo('portrait.jpg', 600, 900, 40)
    const landscape = photo('landscape.jpg', 900, 600, 140)
    const clip = await practiceClip(ctx)

    await chat.open(room)
    if (chat.web != null) {
      await chat.dragFile('over', 'notes.txt')
      await delay(500)
      await shot(`drop-overlay-${pass}`)
      await chat.dragFile('away', 'notes.txt')
      await delay(400)
    }
    let staged = 0
    for (const file of [portrait, landscape, clip]) {
      await chat.pick(file)
      staged++
      // Android's tree leaves out what the tray has scrolled away.
      if (chat.platform === 'android') await chat.stagedOrMore(1)
      else await chat.stagedCount(staged)
    }
    if (chat.web != null) {
      await chat.dragFile(
        'drop',
        'a-very-long-file-name-for-the-spring-schedule-final-v3.txt'
      )
      await chat.stagedCount(++staged)
    }
    await delay(800)
    await shot(`tray-${pass}`)
    for (; staged > 0; staged--) {
      await chat.removeFirst()
      if (chat.platform === 'android') await delay(1500)
      else await chat.stagedCount(staged - 1)
    }

    const sent = await engine.attach(
      room,
      [
        portrait,
        landscape,
        {
          ...clip,
          poster: {
            bytes: photo('poster.jpg', 480, 270, 40).bytes,
            contentType: 'image/jpeg',
            width: 480,
            height: 270
          }
        },
        textFile('practice-lineup.txt')
      ],
      'Tiles for the spring album: the far field, the dugout and the warm up.'
    )
    assert(sent != null, 'The posted files must be sent')
    const id = 'chat-message-' + sent.id
    await chat.shown({ id }, 30000)
    // Every picture has decrypted before the capture.
    await delay(5000)
    await shot(`posted-${pass}`)
    const single = await engine.attach(room, [portrait], 'One photo')
    assert(single != null, 'The posted photo must be sent')
    await chat.shown({ id: 'chat-message-' + single.id }, 30000)
    await delay(4000)
    await chat.m.tapOn(
      chat.web == null
        ? {
            text: '^(Open )?portrait\\.jpg$',
            childOf: { id: 'chat-message-' + single.id }
          }
        : {
            css: `[data-testid="chat-message-${single.id}"] [aria-label$="portrait.jpg"]`
          }
    )
    await delay(1500)
    await shot(`viewer-${pass}`)
    await chat.web?.close()
  } finally {
    await world.stop()
  }
}

async function capture(ctx: HarnessContext): Promise<void> {
  if (platformOf(ctx) !== 'web') {
    await captureAt(ctx, 'phone')
    return
  }
  await captureAt(ctx, '390', PHONE)
  await captureAt(ctx, 'desktop', DESKTOP)
}

/** Each size is looked at, and answers for itself, whatever the other did. */
async function bothSizes(passes: Array<() => Promise<void>>): Promise<void> {
  const failed: unknown[] = []
  for (const pass of passes)
    try {
      await pass()
    } catch (error) {
      // What the target cannot do blocks the scenario as it is.
      if (error instanceof BlockedError) throw error
      failed.push(error)
    }
  if (failed.length === 1) throw failed[0]
  if (failed.length > 1)
    throw new Error(
      failed
        .map(error => (error instanceof Error ? error.message : String(error)))
        .join('\n')
    )
}

/**
 * Every state change around attachments, the composer band and the history.
 * `GATED_THROUGH` (e2e/rigs/chat/motionAudit.ts) says whose changes must
 * move; the rest are written to `<pass>-motion-audit.json`.
 */
async function motion(ctx: HarnessContext): Promise<void> {
  const platform = platformOf(ctx)
  if (platform !== 'web') {
    await attachmentMotion(ctx, { pass: platform })
    return
  }
  await bothSizes([
    async () => {
      await attachmentMotion(ctx, { pass: '390', size: PHONE })
    },
    async () => {
      await attachmentMotion(ctx, { pass: '1280', size: DESKTOP })
    }
  ])
}

/** The same with Reduce Motion on: the browser's, or the phone's own. */
async function motionReduced(ctx: HarnessContext): Promise<void> {
  const platform = platformOf(ctx)
  if (platform !== 'web') {
    await attachmentMotion(ctx, {
      pass: `${platform}-reduced`,
      reduced: true,
      around: async (chat, steps) => {
        await withReduceMotion(
          chat.m,
          ctx.app(chatAppKind(platform)),
          steps,
          platform
        )
      }
    })
    return
  }
  await bothSizes([
    async () => {
      await attachmentMotion(ctx, {
        pass: '390-reduced',
        size: PHONE,
        reduced: true
      })
    },
    async () => {
      await attachmentMotion(ctx, {
        pass: '1280-reduced',
        size: DESKTOP,
        reduced: true
      })
    }
  ])
}

/** A phone, or a browser as one with a finger and as a desktop's with a mouse. */
const everySize =
  (
    run: (
      ctx: HarnessContext,
      options: {
        pass: string
        size?: { width: number; height: number }
        touch?: boolean
      }
    ) => Promise<unknown>
  ) =>
  async (ctx: HarnessContext): Promise<void> => {
    const platform = platformOf(ctx)
    if (platform !== 'web') {
      await run(ctx, { pass: platform })
      return
    }
    await bothSizes([
      async () => {
        await run(ctx, { pass: '390', size: PHONE, touch: true })
      },
      async () => {
        await run(ctx, { pass: '1280', size: DESKTOP })
      }
    ])
  }

export default defineHarness({
  id: 'messaging/chat/media-tiles',
  title:
    'Photos, videos and files come and go in the draft and the history without a snap',
  kind: 'e2e',
  covers: [
    'src/app/chat/AttachmentView.tsx',
    'src/app/chat/MessageBubble.tsx',
    'src/app/chat/ChatMediaTile.tsx',
    'src/app/chat/AttachmentTray.tsx',
    'src/app/chat/mediaTileLayout.ts',
    'src/app/chat/useDraftPreview.ts',
    'src/app/chat/usePreparations.ts',
    'src/app/components/PlayDisc.tsx',
    'src/app/chat/Composer.tsx',
    'src/app/chat/ConversationScreen.tsx',
    'src/app/chat/ChatLinkPreviewCard.tsx',
    'src/app/chat/PinnedMessage*',
    'src/app/chat/ChatAttentionControl.tsx',
    'src/app/chat/ChatActionOverlay.tsx',
    'src/app/chat/ChatBlockConfirmation.tsx',
    'src/app/chat/BlockedPeople.tsx',
    'src/app/chat/ChatOverlayHost.tsx',
    'src/app/chat/ChatDropTarget.tsx',
    'src/app/chat/ChatMediaViewer.tsx',
    'src/app/chat/ChatGlassButton.tsx',
    'src/app/chat/useViewer*',
    'src/app/chat/viewerGestureModel.ts',
    'src/app/chat/openedMedia.ts',
    'src/app/chat/chatPhotos*',
    'src/app/chat/chatPhotoModel.ts',
    'src/app/chat/chatShareCopies.ts',
    'src/app/chat/chatVideoPrime*',
    'src/app/chat/NativeChatPhotos.ts',
    'src/app/chat/chatFiles.ts',
    'src/app/chat/chatFiles.native.ts',
    'src/app/chat/ChatVideo.tsx',
    'src/app/chat/ChatVideo.native.tsx',
    'src/app/chat/HeldContent.tsx',
    'src/app/chat/chatHold.ts',
    'src/app/chat/NativeChatVideoPoster.ts',
    'src/app/chat/engine/engine.ts',
    'src/app/chat/engine/posterCache.ts',
    'src/common/chatContent.ts',
    'src/app/components/Reveal.tsx'
  ],
  stack: 'isolated',
  fixtures: ['web-chat'],
  exclusive: true,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['video'], codecs: ['h264'] }
    },
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'never' }]
    },
    'android-app': {
      devices: [{ role: 'phone', needs: ['android-phone'], simulator: 'never' }]
    }
  },
  // The phone's own Reduce Motion is set and put back.
  scenarioNeeds: { 'attachment-motion-reduced': ['appearance'] },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 30,
  guards: [],
  // Their failures are injected inside the scenarios, as request rules.
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    capture,
    'attachment-motion': motion,
    'attachment-motion-reduced': motionReduced,
    'tray-routes': everySize(trayRoutes),
    'tile-sends': everySize(tileSends),
    'tray-limits': everySize(trayLimits),
    'posted-tiles': everySize(postedTiles),
    'video-poster': everySize(videoPoster),
    'photo-viewer': everySize(photoViewer),
    'one-tap-video': everySize(oneTapVideo),
    'viewer-lifetimes': everySize(viewerLifetimes),
    // A browser shares nothing: on the phones alone.
    'media-share': async ctx => {
      if (platformOf(ctx) === 'web')
        throw new BlockedError('media-share needs a phone’s share sheet')
      await mediaShare(ctx, { pass: platformOf(ctx) })
    }
  }
})
