import { writeFileSync } from 'node:fs'

import { dismissNotificationAskOn } from '../../../../src/test/notificationAsk'
import { signInOnAnySurface } from '../../../core/signIn'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { flattenPublicHierarchy } from '../../../rigs/chat2Maestro'
import { accountOf, clientOf, exact, scopeChat } from './chatNavigation'

/**
 * The native header's Back and the system's Back gesture (Android's Back,
 * iOS's edge swipe) return straight to the entity's Chats section the chat
 * was opened from: a team reached from Home, or a league reached through
 * Search.
 */
async function backToChats(
  ctx: HarnessContext,
  from: 'home' | 'search'
): Promise<void> {
  const platform = ctx.surface === 'ios-app' ? 'ios' : 'android'
  const world = await ctx.fixture(
    from === 'home' ? 'messaging' : 'chat-recovery'
  )
  const account = accountOf(world, from === 'home' ? 'observer' : 'L')
  const { client } = await clientOf(ctx.stack.origin, account)
  const chat = await scopeChat(
    client,
    from === 'home' ? 'teamMembers' : 'leagueOrg'
  )
  const entity = exact(chat.scopeName)
  const group = exact(chat.title)
  const m = ctx.attached('phone')
  await m.launchApp({
    appId: ctx.app(
      platform === 'ios' ? 'teamstation-ios' : 'teamstation-android'
    ),
    stopApp: true,
    environment: { TS_DECLARED_AGE_LOWER: '18' }
  })
  const labels = flattenPublicHierarchy(await m.hierarchy()).map(
    node => node.text
  )
  if (labels.includes('Sign in')) await m.tapOn({ text: '^Sign in$' })
  if (labels.includes('Use a password instead') || labels.includes('Sign in'))
    await signInOnAnySurface(m, account)
  await m.tapOn({ text: '^Home$', timeout: 30000 })
  await m.tapOn({ text: '^Home$' })
  if (from === 'search') {
    await m.tapOn({ text: '^Search$' })
    await m.tapOn({ text: '^Leagues$' })
  }
  await m.tapOn({ text: entity })
  await m.tapOn({ text: '^Chats$' })
  await m.assertVisible({ id: 'entity-chat-list', timeout: 15000 })
  await m.tapOn({ text: group })
  await m.assertVisible({ text: '^Message$', timeout: 30000 })
  // Opening a conversation asks about notifications once per person.
  await dismissNotificationAskOn(m)
  writeFileSync(ctx.artifact('narrow-after.png'), await m.screenshot())
  await m.tapOn({ text: '^Back$' })
  await m.assertVisible({ id: 'entity-chat-list', timeout: 15000 })
  await m.assertVisible({ text: group })
  await m.tapOn({ text: group })
  await m.assertVisible({ text: '^Message$', timeout: 15000 })
  if (platform === 'android') await m.back()
  else await m.swipe({ start: '1%,50%', end: '85%,50%', duration: 400 })
  await m.assertVisible({ id: 'entity-chat-list', timeout: 15000 })
  await m.assertVisible({ text: group })
  writeFileSync(ctx.artifact('system-back-after.png'), await m.screenshot())
}

export default defineHarness({
  id: 'messaging/chat-navigation/entity-chats-back',
  title:
    'Back from an entity’s chat returns straight to that entity’s Chats section on the phones',
  kind: 'e2e',
  covers: [
    'src/app/chat/ChatLinks.tsx',
    'src/app/chat/entityChats.ts',
    'src/app/chat/ConversationScreen.tsx',
    'src/app/navigation/**'
  ],
  stack: 'isolated',
  fixtures: ['messaging', 'chat-recovery'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'team-chats-from-home': async ctx => {
      await backToChats(ctx, 'home')
    },
    'league-chats-from-search': async ctx => {
      await backToChats(ctx, 'search')
    }
  }
})
