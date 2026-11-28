import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { defineHarness, type DeviceNeed } from '../../../core/spec'
import {
  type Box,
  boxOf,
  flatten,
  type Node
} from '../../../rigs/app/keyboardDock'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import { APP_OF, openPhoneScorer } from '../../../rigs/scoring/phoneScorer'
import { apiPeer } from '../../../rigs/scoringLayout'

/**
 * The native scoring screen on a physical phone: the deck 4 under the
 * catcher's card, the remote log 8 under the deck with a peer's play in it,
 * and the strip along the bottom, unmoved by the play and by a turn (the
 * app holds a phone portrait).
 */

/** The scoring screen draws in 3D, which only a physical phone's GPU draws. */
const phone = (deviceClass: string): DeviceNeed => ({
  role: 'phone',
  needs: [deviceClass, 'gpu'],
  simulator: 'never'
})

export default defineHarness({
  id: 'scoring/layout/stacked',
  title:
    'The native scoring deck sits above its remote updates and bottom strip',
  kind: 'e2e',
  covers: [
    'src/app/field/BaseballScreen.tsx',
    'src/app/field/scoringFrame.ts',
    'src/app/field/NativeNameplates.tsx'
  ],
  stack: 'isolated',
  fixtures: ['coach-game'],
  exclusive: false,
  surfaces: {
    'ios-app': { devices: [phone('ios-phone')] },
    'android-app': { devices: [phone('android-phone')] }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    native: async ctx => {
      const world = await ctx.fixture('coach-game')
      const platform = ctx.surface === 'ios-app' ? 'ios' : 'android'
      const appId = ctx.app(APP_OF[ctx.surface]!)
      // Cleared, pointed at the stack, launched fresh and signed in through
      // the real password form.
      const { m: device } = await openPhoneScorer(ctx, 'scorekeeper', 'phone')
      await openInApp(device, appId, appLink(`games/${world.ids.game}/score`))
      await device.assertVisible({ text: '^Ball$', timeout: 60000 })
      const boxes = async (): Promise<
        Record<'root' | 'holder' | 'face' | 'deck' | 'strip', Box>
      > => {
        const nodes = flatten((await device.hierarchy()) as Node)
        const rect = (id: string): Box => {
          const box = boxOf(nodes.find(n => n.id?.split('/').pop() === id))
          if (box == null) throw new Error(`Missing bounds for ${id}`)
          return box
        }
        return {
          root: rect('baseball-screen'),
          holder: rect('scoring-field-holder'),
          face: rect('scoring-catcher-face'),
          deck: rect('scoring-deck'),
          strip: rect('scoring-notice-strip')
        }
      }
      // The peer scores through the API: an app surface's run has no browser.
      const peer = await apiPeer(ctx, world)
      // Turned sideways too: the app holds the phone portrait, or the phone
      // refuses to turn at all.
      const orientations = ['PORTRAIT', 'LANDSCAPE'] as const
      try {
        for (const orientation of orientations) {
          try {
            await device.setOrientation({ orientation })
          } catch (error) {
            // Scoring holds a phone portrait, so the device may refuse to
            // turn at all (WDA's "Unable To Rotate Device", UiAutomator's
            // "Is it locked programmatically?"): the lock at work.
            if (orientation === 'PORTRAIT' || !/rotat/i.test(String(error)))
              throw error
          }
          await device.assertVisible({
            id: 'scoring-catcher-face',
            timeout: 45000
          })
          const first = await boxes()
          // A phone scores upright: turned sideways, the app stays portrait
          // and the layout is the portrait one (tablets turn, in E11).
          expect(first.root.width > first.root.height).equals(false)
          await peer.pitch()
          await device.assertVisible({ text: '.*Score P.*', timeout: 45000 })
          const after = await boxes()
          expect(after).deep.equals(first)
          const { face, deck, strip, holder, root } = after
          const scale = deck.height / 120
          // The hierarchy gives whole points, and the face and deck round
          // apart: a gap of 3 can read as 2.98 once scaled.
          expect((deck.y - face.y - face.height) / scale).closeTo(4, 1.5)
          expect(
            (strip.y + strip.height - root.y - root.height) / scale
          ).closeTo(0, 1)
          expect(strip.height / scale).at.least(39.5)
          expect(holder.height).at.least(root.height - 1)
          expect(holder.y + holder.height).closeTo(root.y + root.height, scale)
          const tree = (await device.hierarchy()) as Node
          const nodes = flatten(tree)
          const panel = boxOf(
            nodes.find(n => n.id?.endsWith('remote-scoring-updates') === true)
          )!
          const body = boxOf(
            nodes.find(
              n => n.id?.endsWith('remote-scoring-update-lines') === true
            )
          )!
          expect((panel.y - deck.y - deck.height) / scale).closeTo(8, 1.5)
          expect(body.height / scale).at.least(19.5)
          expect(panel.y + panel.height).at.most(strip.y + scale)
          writeFileSync(
            ctx.artifact(
              `stacked-native-${orientation.toLowerCase()}-after.png`
            ),
            await device.screenshot()
          )
          writeFileSync(
            ctx.artifact(
              `stacked-native-${orientation.toLowerCase()}-measurements.json`
            ),
            JSON.stringify({ platform, first, after, panel, body }, null, 2)
          )
        }
      } finally {
        try {
          await device.setOrientation({ orientation: 'PORTRAIT' })
        } finally {
          await peer.close()
        }
      }
    }
  }
})
