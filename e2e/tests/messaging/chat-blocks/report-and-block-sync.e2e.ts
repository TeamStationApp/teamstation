import assert from 'node:assert/strict'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import {
  authenticatedActor,
  providerFor
} from '../../../rigs/chat/messageLinkFixture'
import { chatAppKind, chatLinkUi } from '../../../rigs/chat/messageLinkUi'
import { tapIfShown } from '../phone-chat/phoneChat'
import { BLOCK_COVERS, blocksFixture, hidden } from './blockJourney'

/**
 * The blocker reports and blocks the peer from the app on an iPhone, while
 * the blocker's own browser, a second client, has the Members chat open:
 * the peer's post leaves the browser without a reload, the teammate's
 * stays, and a post the peer makes while blocked never shows on either.
 * Unblocking from the phone's chat info brings both posts back on the
 * browser, again without a reload.
 */
async function secondBrowserSync(ctx: HarnessContext): Promise<void> {
  const { f, teammateKey } = await blocksFixture(ctx)
  const group = f.conversationId
  const peerId = f.people.peer.userId
  const providers: Array<Awaited<ReturnType<typeof providerFor>>> = []
  try {
    // The blocker's own chat device approves the phone and the browser;
    // the peer and the teammate post from theirs.
    const blockerDevice = await providerFor(f, f.observer)
    providers.push(blockerDevice)
    const peer = await providerFor(f, f.sender)
    providers.push(peer)
    const teammate = await providerFor(f, {
      actor: 'teammate',
      keyFile: teammateKey
    })
    providers.push(teammate)
    const blocker = (await authenticatedActor(f, f.observer, 'provider')).client
    await blocker.setChatBlock(peerId, false)

    const phone = await chatLinkUi(ctx, f, blockerDevice, 'ios')
    await phone.enter()
    const browser = await chatLinkUi(ctx, f, blockerDevice, 'web')
    await browser.enter()
    const m = phone.m
    const b = browser.m

    // Posts made once both of the blocker's devices exist, so each reads them.
    await peer.engine.open(group)
    await peer.engine.fillGrants()
    await teammate.engine.open(group)
    const stamp = Date.now().toString(36)
    const old = `Blocking sync old ${stamp}`
    const future = `Blocking sync future ${stamp}`
    const other = `Visible teammate ${stamp}`
    assert(
      (await peer.engine.sendText(group, old)) != null,
      'The peer’s post must be sent'
    )
    await teammate.engine.sendText(group, other)
    const peerName = (await blocker.chatMembers(group)).find(
      member => member.userId === peerId
    )?.shortName
    assert(peerName != null, 'The peer must be in the Members chat')

    const appId = ctx.app(chatAppKind('ios'))
    const open = async (path: string): Promise<void> => {
      await openInApp(m, appId, appLink(path))
    }
    for (const device of [m, b]) {
      await device.assertVisible({ text: old, timeout: 30000 })
      await device.assertVisible({ text: other, timeout: 30000 })
    }

    // Report and Block on the phone, from the peer's post.
    await m.hideKeyboard()
    await tapIfShown(m, { text: 'Go to latest message' }, 2000)
    await m.longPressOn({ text: old, timeout: 15000 })
    await m.tapOn({ text: 'Report and Block', timeout: 15000 })
    await m.assertVisible({
      text: '.*Nothing else in this chat is shared.*',
      timeout: 30000
    })
    await m.tapOn({ id: 'chat-safety-confirm' })
    await hidden(m, old)

    // The browser, open all along, drops the post without a reload.
    await hidden(b, old)
    await b.assertVisible({ text: other, timeout: 15000 })
    assert(
      (await blocker.chatBlocks()).some(row => row.userIds.includes(peerId)),
      'The peer must be blocked'
    )
    await peer.engine.sendText(group, future)
    await hidden(b, future)
    await hidden(m, future)
    await ctx.checkpoint('browser-blocked', { expect: [{ text: other }] }, b)

    // Unblock from the phone's chat info, on the peer's own controls.
    await open(`/chat/${group}/info`)
    await m.tapOn({ id: `chat-info-member-${peerId}`, timeout: 30000 })
    await m.tapOn({ text: `Unblock ${peerName}`, timeout: 15000 })
    await m.tapOn({ id: 'chat-safety-confirm' })

    // The browser shows the peer's posts again, the blocked one too.
    await b.assertVisible({ text: old, timeout: 30000 })
    await b.assertVisible({ text: future, timeout: 30000 })
    await ctx.checkpoint('browser-unblocked', { expect: [{ text: old }] }, b)
    await open(`/chat/${group}`)
    await m.assertVisible({ text: old, timeout: 30000 })
    assert.equal(
      (await blocker.chatBlocks()).length,
      0,
      'Unblock must leave nobody blocked'
    )
  } finally {
    for (const provider of providers) {
      provider.engine.stop()
      await provider.engine.idle()
    }
  }
}

export default defineHarness({
  id: 'messaging/chat-blocks/report-and-block-sync',
  title:
    'Report and Block on an iPhone hides a person’s posts live on the blocker’s open browser, and Unblock brings them back',
  kind: 'e2e',
  covers: BLOCK_COVERS,
  stack: 'isolated',
  fixtures: ['chat-blocks'],
  exclusive: false,
  surfaces: {
    // The app on the phone, the same person's second client on the runner's browser.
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
  scenarios: { 'second-browser-sync': secondBrowserSync }
})
