import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

import { signInOnAnySurface } from '../../../core/signIn'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  flattenPublicHierarchy,
  type PublicNode
} from '../../../rigs/chat2Maestro'
import { approvalWorld, type Provider, withProviders } from './approvalChat'

const timeout = 15000

/** Safari's web view names the chat composer by its placeholder. */
const isComposer = (n: PublicNode): boolean =>
  n.type === 'TextView' && n.id === 'Message'

/**
 * Signs Safari in as the approver and has their provider approve the code
 * it shows, answering the app's own questions on the way, until the
 * conversation's composer is on screen.
 */
async function untilComposer(
  m: any,
  approver: Provider,
  room: string
): Promise<void> {
  let approved = false
  const deadline = Date.now() + 90000
  while (Date.now() < deadline) {
    const nodes = flattenPublicHierarchy(await m.hierarchy())
    const labels = nodes.map(node => node.text ?? '')
    if (nodes.some(isComposer)) return
    if (labels.includes('Save Password?') && labels.includes('Not Now')) {
      // iOS's own offer after the password sign-in, over the page.
      await m.tapOn({ text: '^Not Now$', timeout: 5000 })
    } else if (
      labels.includes('Later') &&
      labels.some(label => label.includes('asks to read your chats'))
    ) {
      await m.tapOn({ text: '^Later$', timeout: 5000 })
    } else if (
      labels.includes('Use a password instead') ||
      labels.includes('Sign in')
    ) {
      await signInOnAnySurface(m, approver.person)
      // Signed in, Safari opens the conversation itself.
      await m.openLink({ link: room, browser: true })
    } else if (labels.includes('I’m 18 or Older')) {
      await m.tapOn({ id: 'chat-age-adult' })
    } else if (nodes.some(node => node.id === 'notification-ask-not-now')) {
      await m.tapOn({ id: 'notification-ask-not-now' })
    } else if (!approved) {
      const code = labels
        .map(label => /^(?:Six-digit code )?(\d{3})\s?(\d{3})$/.exec(label))
        .find(Boolean)
      if (code != null) {
        await approver.approve(code[1] + code[2], 'web')
        approved = true
      }
    }
    await delay(300)
  }
  throw new Error('The approved conversation did not open in Safari')
}

/**
 * Safari on an iPhone: with the composer focused, it sits above the
 * keyboard and the app's tab bar is hidden; Done brings the tab bar back,
 * and it stays through a turn to landscape and back.
 */
async function navHiddenThenRestored(ctx: HarnessContext): Promise<void> {
  const w = await approvalWorld(ctx)
  await withProviders(w, async approver => {
    const room = w.f.origin + '/chat/' + w.conversationId
    const m = await ctx.mobileBrowser('phone', room)
    await untilComposer(m, approver, room)
    const field = flattenPublicHierarchy(await m.hierarchy()).find(
      isComposer
    )?.bounds
    assert(field != null, 'The composer must expose its touch target')
    await m.tapOnPoint({
      point: `${Math.round(field.x + field.width / 2)},${Math.round(field.y + field.height / 2)}`
    })
    // The keyboard slides in and the page then lifts the composer: read
    // the screen once both have settled, or as it is after ten seconds.
    let nodes: PublicNode[] = []
    const deadline = Date.now() + 10000
    do {
      nodes = flattenPublicHierarchy(await m.hierarchy())
      const keyboard = nodes.find(n => n.type === 'Keyboard')?.bounds
      const composer = nodes.find(isComposer)?.bounds
      if (
        keyboard != null &&
        composer != null &&
        composer.y + composer.height <= keyboard.y &&
        !nodes.some(n => n.text === 'Home')
      )
        break
      await delay(250)
    } while (Date.now() < deadline)
    const keyboard = nodes.find(n => n.type === 'Keyboard')?.bounds
    const composer = nodes.find(isComposer)?.bounds
    assert(keyboard != null && composer != null)
    assert(composer.y + composer.height <= keyboard.y)
    assert(!nodes.some(n => n.text === 'Home'))
    await ctx.checkpoint(
      'safari-keyboard',
      { expect: [{ text: 'Home', absent: true }] },
      m
    )
    await m.tapOn({ text: 'Done', timeout })
    await m.assertVisible({ text: 'Home', timeout })
    await m.setOrientation({ orientation: 'LANDSCAPE' })
    await m.assertVisible({ text: 'Home', timeout })
    await m.setOrientation({ orientation: 'PORTRAIT' })
    await m.assertVisible({ text: 'Home', timeout })
  })
}

export default defineHarness({
  id: 'messaging/device-approval/safari-composer',
  title:
    'In Safari the composer clears the keyboard and the tab bar returns after it',
  kind: 'e2e',
  covers: [
    'src/app/chat/ConversationScreen.tsx',
    'src/app/chat/LinkDeviceScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['device-approval'],
  exclusive: false,
  surfaces: {
    'web-safari-ios': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'nav-hidden-then-restored': navHiddenThenRestored }
})
