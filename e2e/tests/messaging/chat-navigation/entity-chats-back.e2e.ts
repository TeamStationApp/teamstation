import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import { dismissNotificationAskOn } from '../../../../src/test/notificationAsk'
import type { MaestroDevice } from '../../../core/maestro'
import { signInOnAnySurface } from '../../../core/signIn'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { appBack, flattenPublicHierarchy } from '../../../rigs/chat2Maestro'
import { accountOf, clientOf, exact, scopeChat } from './chatNavigation'

const centre = (b: {
  x: number
  y: number
  width: number
  height: number
}): string =>
  `${Math.round(b.x + b.width / 2)},${Math.round(b.y + b.height / 2)}`

/**
 * Taps an entity's section chip. The chips scroll sideways, and a phone that
 * draws text larger (a Galaxy) leaves the last ones off screen: the row is
 * swiped left at its own height until the chip is whole.
 */
async function tapSectionChip(m: MaestroDevice, label: string): Promise<void> {
  const sections = ['Videos', 'Schedule', 'Team', 'Stats', label]
  for (let swipes = 0; ; swipes++) {
    const nodes = flattenPublicHierarchy(await m.hierarchy())
    const screen = nodes.find(node => node.bounds != null)?.bounds
    assert(screen != null, 'The screen must have bounds')
    const chip = nodes.find(
      node => node.text === label && node.bounds != null
    )?.bounds
    if (
      chip != null &&
      chip.x >= screen.x &&
      chip.x + chip.width <= screen.x + screen.width
    ) {
      await m.tapOnPoint({ point: centre(chip) })
      return
    }
    assert(swipes < 4, `The ${label} section chip must come into view`)
    const row = nodes.find(
      node =>
        sections.includes(node.text ?? '') &&
        node.bounds != null &&
        node.bounds.y < screen.y + screen.height / 2
    )?.bounds
    assert(row != null, 'The section chips must be on screen')
    const y = Math.round(((row.y + row.height / 2) / screen.height) * 100)
    await m.swipe({ start: `80%,${y}%`, end: `20%,${y}%`, duration: 400 })
  }
}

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
  // The entity's Chats list names a chat by its kind ("Members"), not its
  // title: its row is found by the conversation it opens.
  const group = { id: `entity-chat-${chat.id}` }
  const m = ctx.attached('phone')
  await m.launchApp({
    appId: ctx.app(
      platform === 'ios' ? 'teamstation-ios' : 'teamstation-android'
    ),
    stopApp: true,
    environment: { TS_DECLARED_AGE_LOWER: '18' }
  })
  // A cold launch draws its splash first: read the screen once it shows
  // either the sign-in route or the signed-in Home.
  let labels: Array<string | undefined> = []
  for (let deadline = Date.now() + 30000; Date.now() < deadline;) {
    labels = flattenPublicHierarchy(await m.hierarchy()).map(node => node.text)
    if (
      ['Sign in', 'Use a password instead', 'Your Home'].some(label =>
        labels.includes(label)
      )
    )
      break
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  if (labels.includes('Sign in')) await m.tapOn({ text: '^Sign in$' })
  if (labels.includes('Use a password instead') || labels.includes('Sign in'))
    await signInOnAnySurface(m, account)
  await m.tapOn({ text: '^Home$', timeout: 30000 })
  await m.tapOn({ text: '^Home$' })
  if (from === 'search') {
    // Search opens on Discover, its field and no category list: the league
    // is found by its name, typed short of its last letter so that only the
    // result, not the field, reads as the whole name.
    await m.tapOn({ text: '^Search$' })
    await m.tapOn({ id: 'search-field-input', timeout: 15000 })
    await m.inputText({ text: chat.scopeName.slice(0, -1) })
  }
  // A search result reads its name with its kind ("…, League"); Home's team
  // row is the name alone.
  const row =
    from === 'search'
      ? entity.replace(/^\^/, '.*').replace(/\$$/, '.*')
      : entity
  await m.assertVisible({ text: row, timeout: 30000 })
  await m.tapOn({ text: row })
  await tapSectionChip(m, 'Chats')
  await m.assertVisible({ id: 'entity-chat-list', timeout: 15000 })
  await m.tapOn(group)
  await m.assertVisible({ id: 'chat-composer', timeout: 30000 })
  // Opening a conversation asks about notifications once per person.
  await dismissNotificationAskOn(m)
  writeFileSync(ctx.artifact('narrow-after.png'), await m.screenshot())
  // The header's own Back: Android's three-button bar lists a system Back
  // of its own.
  const back = appBack(flattenPublicHierarchy(await m.hierarchy()))?.bounds
  assert(back != null, "The conversation header's Back must be on screen")
  await m.tapOnPoint({ point: centre(back) })
  await m.assertVisible({ id: 'entity-chat-list', timeout: 15000 })
  await m.assertVisible(group)
  await m.tapOn(group)
  await m.assertVisible({ id: 'chat-composer', timeout: 15000 })
  if (platform === 'android') await m.back()
  else await m.swipe({ start: '1%,50%', end: '85%,50%', duration: 400 })
  await m.assertVisible({ id: 'entity-chat-list', timeout: 15000 })
  await m.assertVisible(group)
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
