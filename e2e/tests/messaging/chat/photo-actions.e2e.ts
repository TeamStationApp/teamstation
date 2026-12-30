import assert from 'node:assert/strict'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { platformOf } from '../../../rigs/chat/mediaTilesChat'
import type { Pass } from '../../../rigs/chat/mediaTilesTray'
import {
  capturePhotos,
  desktopCopyAndDownload,
  phoneBrowserDownload,
  photosRefused,
  saveStopped,
  saveToPhotos
} from '../../../rigs/chat/photoActions'

const PHONE = { width: 390, height: 844 }
const DESKTOP = { width: 1280, height: 900 }

/** A phone's app, or a desktop's browser. */
const here = (ctx: HarnessContext): Pass => {
  const platform = platformOf(ctx)
  return platform === 'web'
    ? { pass: 'web', size: DESKTOP }
    : { pass: platform }
}

export default defineHarness({
  id: 'messaging/chat/photo-actions',
  title:
    'A message’s photos are saved to a phone, and copied or downloaded in a browser, from its menu',
  kind: 'e2e',
  covers: [
    'src/app/chat/MessageMenu.tsx',
    'src/app/chat/chatModel.ts',
    'src/app/chat/chatPhotoModel.ts',
    'src/app/chat/chatPhotos.ts',
    'src/app/chat/chatPhotos.native.ts',
    'src/app/chat/usePhotoActions.ts',
    'src/app/chat/NativeChatPhotos.ts',
    'ios/TeamStation/ChatMedia/ChatPhotos.mm',
    'ios/TeamStation/ChatMedia/ChatPhotoSave.*',
    'ios/TeamStation/Info.plist',
    'android/app/src/main/java/app/teamstation/app/chat/ChatPhotosModule.kt',
    'android/app/src/main/java/app/teamstation/app/chat/ChatPhotoSave.kt'
  ],
  stack: 'isolated',
  fixtures: ['web-chat'],
  exclusive: true,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } },
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'never' }]
    },
    'android-app': {
      devices: [{ role: 'phone', needs: ['android-phone'], simulator: 'never' }]
    }
  },
  scenarioOn: {
    'save-to-photos': ['ios-app', 'android-app'],
    'photos-refused': ['ios-app'],
    'desktop-copy-and-download': ['web-chromium'],
    'phone-browser-download': ['web-chromium']
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 20,
  guards: [],
  // Their failures are injected inside the scenarios, as request rules.
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    capture: async ctx => {
      const { opened, offered } = await capturePhotos(ctx, here(ctx))
      assert.equal(opened, 2, 'A tap opens the photo each time')
      assert.deepEqual(
        offered,
        platformOf(ctx) === 'web'
          ? ['Copy photo', 'Download']
          : ['Save to Photos']
      )
    },
    'save-to-photos': async ctx => {
      await saveToPhotos(ctx, here(ctx))
    },
    'photos-refused': photosRefused,
    'desktop-copy-and-download': async ctx => {
      await desktopCopyAndDownload(ctx, here(ctx))
    },
    'phone-browser-download': async ctx => {
      await phoneBrowserDownload(ctx, { pass: '390', size: PHONE, touch: true })
    },
    'save-stopped-by-block': async ctx => {
      await saveStopped(ctx, here(ctx))
    }
  }
})
