import { strict as assert } from 'node:assert'

import { dismissNotificationAskOn } from '../../../../src/test/notificationAsk'
import { defineHarness } from '../../../core/spec'
import { boxOf, flatten, prove } from '../../../rigs/app/keyboardDock'
import { navTab } from '../../../rigs/app/navTab'
import {
  chatFixture,
  chatTabPixels,
  dragTab,
  openChatList,
  openTabBar,
  pointTabBarAt,
  requireSystemTabBar,
  withIosAppearance
} from '../../../rigs/app/tabBar'
import { controlBox, longHome, windowBox } from '../../../rigs/app/tabBarLayout'
import { assertCompactSnap } from '../../../rigs/app/tabBarLogic'
import {
  compactSnapCenters,
  recordCompact,
  withReduceMotion
} from '../../../rigs/app/tabBarMotion'
import { within } from '../../../rigs/search/searchRig'

/** An origin nothing answers, so the app shows its offline banner. */
const UNREACHABLE_ORIGIN = 'https://offline.invalid'

/**
 * A simulator may stand in for the iPhone (`simulator: 'allowed'`): no
 * scenario needs a camera, push, a GPU or a real keyboard, and
 * `composer-clearance` reads the software keyboard's frame, which a
 * simulator draws too. `reduce-motion-compact` records through maestro-d
 * and `unread-in-dark-appearance` switches the appearance through it, so
 * which device they get is the runner's placement alone.
 */
export default defineHarness({
  id: 'app-shell/tab-bar/system',
  title: 'The iOS system tab bar selects labelled destinations by tap and drag',
  kind: 'e2e',
  covers: [
    'ios/TeamStation/TSTabBarComponentView.mm',
    'src/app/components/SystemTabBar.ios.tsx',
    'src/app/components/AppNav.tsx'
  ],
  stack: 'isolated',
  fixtures: ['team-with-roster'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'device', needs: ['ios-phone'], simulator: 'allowed' }]
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  // The scenarios that set the phone's OS appearance or accessibility settings.
  scenarioNeeds: {
    'unread-in-dark-appearance': ['appearance'],
    'reduce-motion-compact': ['appearance']
  },
  scenarios: {
    'reduce-motion-compact': async ctx => {
      const handset = await longHome(ctx)
      await withReduceMotion(handset, ctx.app('teamstation-ios'), async () => {
        const window = await windowBox(handset)
        const full = await controlBox(handset, 'tab-home')
        const { file, compact } = await recordCompact(
          handset,
          ctx.runDir,
          async () => {
            await handset.swipe({
              start: '50%, 76%',
              end: '50%, 18%',
              duration: 600
            })
            await within(6000, async () => {
              assert(
                (await controlBox(handset, 'tab-home')).width < full.width - 3
              )
            })
            return await controlBox(handset, 'tab-home')
          }
        )
        assertCompactSnap(
          await compactSnapCenters(file, window, full, compact),
          full,
          compact
        )
      })
    },
    'unread-in-dark-appearance': async ctx => {
      const { world, roomId } = await chatFixture(ctx)
      const handset = await openTabBar(ctx, { role: 'coach', world })
      await requireSystemTabBar(handset)
      await withIosAppearance(handset, async set => {
        await set('dark')
        await openChatList(handset, roomId)
        const pixels = await chatTabPixels(handset)
        assert(pixels.red > 6, 'the Chat icon has a red unread badge')
        assert(
          pixels.lightFraction > 0.5,
          'the bar retains the light app theme'
        )
        await prove(ctx, handset, 'ios27-dark-chat-after.png')
      })
    },
    'composer-clearance': async ctx => {
      const { world, roomId } = await chatFixture(ctx)
      const handset = await openTabBar(ctx, { role: 'coach', world })
      await openChatList(handset, roomId)
      await handset.tapOn({ id: 'chat-conversation-' + roomId })
      await handset.tapOn({ id: 'chat-composer', timeout: 20000 })
      const nodes = flatten(await handset.hierarchy())
      const composer = boxOf(nodes.find(node => node.id === 'chat-composer'))
      const bar = boxOf(nodes.find(node => node.type === 'TabBar'))
      const keyboard = boxOf(nodes.find(node => node.type === 'Keyboard'))
      assert(
        composer != null && (bar != null || keyboard != null),
        'focused composer and bottom controls have frames'
      )
      if (bar != null)
        assert(
          composer.y + composer.height <= bar.y + 1,
          'composer clears the tab bar'
        )
      if (keyboard != null)
        assert(
          composer.y + composer.height <= keyboard.y + 1,
          'composer clears the keyboard'
        )
      await ctx.checkpoint(
        'composer-above-controls',
        { expect: [{ id: 'chat-composer' }] },
        handset
      )
    },
    'offline-banner-clearance': async ctx => {
      const handset = await openTabBar(ctx)
      try {
        // The develop build's own server link, as the runner points it.
        await pointTabBarAt(ctx, handset, UNREACHABLE_ORIGIN)
        await handset.assertVisible({
          id: 'offlineBanner',
          timeout: 45000
        })
        const nodes = flatten(await handset.hierarchy())
        const banner = boxOf(nodes.find(node => node.id === 'offlineBanner'))
        const tab = boxOf(nodes.find(node => node.id === 'tab-home'))
        assert(
          banner != null && tab != null && tab.y + tab.height <= banner.y + 1,
          'the tab sits above the offline banner'
        )
        await ctx.checkpoint(
          'offline-bar-clearance',
          { expect: [{ id: 'offlineBanner' }, { id: 'tab-home' }] },
          handset
        )
      } finally {
        await pointTabBarAt(ctx, handset, ctx.stack.origin)
      }
    },
    'five-tabs': async ctx => {
      const handset = await openTabBar(ctx)
      for (const id of [
        'videos',
        'schedule',
        'search',
        'chat',
        'home'
      ] as const) {
        await navTab(handset, id)
        await ctx.checkpoint(
          'selected-' + id,
          { expect: [{ id: 'tab-' + id }] },
          handset
        )
        // Entering messaging asks about notifications, over the bar; nothing
        // here is about that, so answer it Not Now as other scenarios do.
        if (id === 'chat') await dismissNotificationAskOn(handset)
      }
    },
    'drag-lens': async ctx => {
      const handset = await openTabBar(ctx)
      await requireSystemTabBar(handset)
      await dragTab(handset, 'home', 'search')
      await ctx.checkpoint(
        'search-after-drag',
        { expect: [{ id: 'tab-search' }] },
        handset
      )
    }
  }
})
