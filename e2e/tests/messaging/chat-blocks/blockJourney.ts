import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import type { TeamStationClient } from '../../../../src/common/api'
import { asUserId } from '../../../../src/common/userId'
import type { SeedTablePerson } from '../../../../src/test/chatSeedTable'
import type { MaestroDevice } from '../../../core/maestro'
import type { HarnessContext } from '../../../core/spec'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import {
  authenticatedActor,
  type ChatLinkFixture,
  providerFor
} from '../../../rigs/chat/messageLinkFixture'
import {
  chatAppKind,
  type ChatDevice,
  chatLinkUi
} from '../../../rigs/chat/messageLinkUi'
import { flattenPublicHierarchy } from '../../../rigs/chat2Maestro'

/** A one-pixel PNG, the hidden attachment. */
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6lK8AAAAASUVORK5CYII=',
  'base64'
)

/** The `chat-blocks` world, with the blocker as the chat's observer. */
export async function blocksFixture(
  ctx: HarnessContext
): Promise<{ f: ChatLinkFixture; teammateKey: string }> {
  const world = await ctx.fixture('chat-blocks')
  const keysDir = join(ctx.runDir, 'chat-keys')
  mkdirSync(keysDir, { recursive: true, mode: 0o700 })
  const people: Record<string, SeedTablePerson> = {}
  for (const actor of ['blocker', 'peer', 'teammate']) {
    const account = world.accounts[actor]
    assert(account != null, `the chat-blocks world has no ${actor}`)
    people[actor] = {
      userId: asUserId(account.userId),
      name: account.displayName,
      email: account.email,
      password: account.password
    }
  }
  const group = world.ids.group
  assert(group != null, 'the chat-blocks world has no Members chat')
  return {
    f: {
      origin: ctx.stack.origin,
      people,
      keysDir,
      observer: { actor: 'blocker', keyFile: join(keysDir, 'blocker.json') },
      sender: { actor: 'peer', keyFile: join(keysDir, 'peer.json') },
      conversationId: group
    },
    teammateKey: join(keysDir, 'teammate.json')
  }
}

/** Taps `text` when it is on screen within `ms`; a screen without it is the ordinary case. */
async function tapIfShown(
  m: ChatDevice,
  text: string,
  ms: number
): Promise<void> {
  try {
    await m.assertVisible({ text, timeout: ms })
  } catch {
    return
  }
  await m.tapOn({ text })
}

/**
 * Taps the safety sheet's confirm button once the sheet has settled, then
 * waits for the sheet to close. While the action is under way the sheet
 * stays up with its Cancel disabled (`busy`); a sheet still up with Cancel
 * enabled never got the tap (one during its entrance is lost), so it is
 * tapped again.
 */
async function confirmSafety(m: ChatDevice): Promise<void> {
  const deadline = Date.now() + 45000
  await m.waitForAnimationToEnd({ timeout: 3000 })
  await m.tapOn({ id: 'chat-safety-confirm', timeout: 15000 })
  for (;;) {
    try {
      await m.assertNotVisible({ id: 'chat-safety-confirm', timeout: 3000 })
      return
    } catch (error) {
      if (Date.now() >= deadline) throw error
    }
    const idle = await m
      .assertVisible({ id: 'chat-safety-cancel', enabled: true, timeout: 500 })
      .then(
        () => true,
        () => false
      )
    if (idle) await m.tapOn({ id: 'chat-safety-confirm' })
  }
}

/** Polls until `text` is off the device's screen, for up to 15 s. */
export async function hidden(device: ChatDevice, text: string): Promise<void> {
  const deadline = Date.now() + 15000
  for (;;) {
    try {
      await device.assertNotVisible({ text })
      return
    } catch (error) {
      if (Date.now() >= deadline) throw error
      await delay(100)
    }
  }
}

/**
 * The blocker cancels a block, then reports and blocks the peer from one
 * of the peer's posts: the peer's history, attachment and later posts are
 * hidden here (and, in a browser run, on the blocker's second browser;
 * a phone beside a browser is report-and-block-sync), the teammate's post
 * stays, the attachment is refused, and the peer can neither start nor
 * write in a direct conversation. It survives a reload; Account's Blocked
 * people unblocks, and the person's own controls block and unblock again.
 * Answers the blocker's API client, for the spec's own last check.
 */
export async function blockJourney(
  ctx: HarnessContext
): Promise<TeamStationClient> {
  const platform =
    ctx.surface === 'ios-app'
      ? 'ios'
      : ctx.surface === 'android-app'
        ? 'android'
        : 'web'
  const native = platform !== 'web'
  const { f, teammateKey } = await blocksFixture(ctx)
  const group = f.conversationId
  const blockerId = f.people.blocker.userId
  const peerId = f.people.peer.userId
  const providers: Array<Awaited<ReturnType<typeof providerFor>>> = []
  let recording: ChatDevice | undefined
  try {
    // The blocker's own chat device approves the UI's; the peer and the
    // teammate post from theirs.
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
    const peerClient = (await authenticatedActor(f, f.sender, 'provider'))
      .client
    await blocker.setChatBlock(peerId, false)

    const main = await chatLinkUi(ctx, f, blockerDevice, platform)
    await main.enter()
    const second = native
      ? undefined
      : await chatLinkUi(ctx, f, blockerDevice, 'web')
    await second?.enter()
    const m = main.m

    // Posts made once the blocker's devices exist, so each can read them.
    await peer.engine.open(group)
    await peer.engine.fillGrants()
    await teammate.engine.open(group)
    const stamp = Date.now().toString(36)
    const old = `Blocking fixture old ${stamp}`
    const future = `Blocking fixture future ${stamp}`
    const other = `Visible teammate ${stamp}`
    const fileName = `Hidden attachment ${stamp}.png`
    const oldPost = await peer.engine.attach(
      group,
      [
        {
          fileName,
          contentType: 'image/png',
          width: 1,
          height: 1,
          bytes: PIXEL
        }
      ],
      old
    )
    assert(oldPost != null, 'The peer’s post must be sent')
    const peerName = (await blocker.chatMembers(group)).find(
      member => member.userId === peerId
    )?.shortName
    assert(peerName != null, 'The peer must be in the Members chat')
    await teammate.engine.sendText(group, other)
    const dm = await peerClient.createDm([blockerId])
    await peer.engine.refresh()
    await peer.engine.open(dm.id)
    await peer.engine.sendText(dm.id, `Existing DM ${stamp}`)

    const appId = native ? ctx.app(chatAppKind(platform)) : ''
    const open = async (path: string): Promise<void> => {
      if (native) await openInApp(m, appId, appLink(path))
      else await m.openLink({ link: f.origin + path })
    }
    const visible = async (text: string): Promise<void> => {
      await m.assertVisible({ text, timeout: 30000 })
    }
    const tap = async (text: string): Promise<void> => {
      await m.tapOn({
        text: platform === 'android' ? `^${text}$` : text,
        timeout: 15000
      })
    }
    const shot = async (name: string, text: string): Promise<void> => {
      await m.waitForAnimationToEnd({ timeout: 3000 })
      await ctx.checkpoint(name, { expect: [{ text }] }, m)
    }
    const menu = async (): Promise<void> => {
      if (native) await m.hideKeyboard()
      await tapIfShown(m, 'Go to latest message', 2000)
      if (native) {
        await m.longPressOn({ text: old, timeout: 15000 })
        return
      }
      const row = `[data-testid="chat-message-${oldPost.id}"]`
      // A pointer over the row shows its actions, as a person's does.
      await m.hoverOn({ css: row, timeout: 15000 })
      await m.tapOn({
        css: `${row} [aria-label="More message actions"]`,
        timeout: 15000
      })
    }

    await open(`/chat/${group}`)
    await visible(old)
    if (second != null) {
      await second.m.openLink({ link: `${f.origin}/chat/${group}` })
      await second.m.assertVisible({ text: old, timeout: 30000 })
    }
    await visible(old)
    await visible(other)
    await visible(fileName)
    await menu()
    await visible('Report and Block')
    await shot('message-actions', 'Report and Block')
    await tap('Block')
    await visible('.*They will not be notified.*')
    await m.tapOn({ id: 'chat-safety-cancel' })
    await visible(old)
    if (native) {
      try {
        await m.startRecording({ path: ctx.artifact('report-and-block.mp4') })
        recording = m
      } catch (error) {
        ctx.degrade(`no screen recording on this phone: ${String(error)}`)
      }
    }
    await menu()
    await tap('Report and Block')
    await visible('.*Nothing else in this chat is shared.*')
    await confirmSafety(m)
    await hidden(m, old)
    await visible(other)
    await hidden(m, fileName)
    await assert.rejects(blocker.chatAttachment(oldPost.attachments[0].id))
    if (second != null) {
      await hidden(second.m, old)
      await second.m.assertVisible({ text: other, timeout: 15000 })
    }
    assert(
      (await blocker.chatBlocks()).some(row => row.userIds.includes(peerId))
    )
    await peer.engine.sendText(group, future)
    await hidden(m, future)
    await assert.rejects(peerClient.createDm([blockerId]), /unavailable/i)
    await assert.rejects(
      peer.engine.sendText(dm.id, 'Refused direct message'),
      /unavailable/i
    )
    await shot('blocked-history', other)
    if (native) {
      if (recording != null) {
        recording = undefined
        await m.stopRecording({})
      }
      await m.stopApp({ appId })
      // The relaunch states the age range as an adult's, as the app's own
      // declared-age bound does.
      await (m as MaestroDevice).launchApp(
        platform === 'ios'
          ? { appId, environment: { TS_DECLARED_AGE_LOWER: '18' } }
          : { appId }
      )
      await m.assertVisible({ text: 'Account, .*', timeout: 60000 })
    }
    await open(`/chat/${group}`)
    await visible(other)
    await hidden(m, old)
    await open('/account')
    if (native) {
      await m.scrollUntilVisible({
        element: { text: 'Blocked people.*' },
        direction: 'DOWN',
        centerElement: true,
        timeout: 20000
      })
      // The floating tab bar covers the page's foot: a row still under it
      // takes the tap as a tab's (its centre is Schedule's), so it is moved
      // clear of the bar first.
      const clearance = async (): Promise<boolean> => {
        const nodes = flattenPublicHierarchy(await m.hierarchy())
        const row = nodes.find(node =>
          (node.text ?? '').startsWith('Blocked people')
        )?.bounds
        const bar = nodes.find(node => node.text === 'Tab Bar')?.bounds
        return row != null && (bar == null || row.y + row.height <= bar.y)
      }
      if (!(await clearance())) {
        await m.swipe({ start: '50%,60%', end: '50%,35%', duration: 300 })
        await m.waitForAnimationToEnd({ timeout: 3000 })
      }
      assert(
        await clearance(),
        'The Blocked people row must scroll clear of the tab bar'
      )
    }
    await visible('Blocked people')
    await tap('Blocked people')
    await visible(peerName)
    await shot('account', peerName)
    await tap(`Unblock ${peerName}`)
    await confirmSafety(m)
    await visible('You have not blocked anyone.')
    await tap('Done')
    await open(`/chat/${group}`)
    await visible(old)
    await visible(future)
    await open(`/chat/${dm.id}/info`)
    await m.tapOn({ id: `chat-info-member-${peerId}` })
    await visible(`Block ${peerName}`)
    await shot('chat-person', `Block ${peerName}`)
    await tap(`Block ${peerName}`)
    await confirmSafety(m)
    await visible(`Unblock ${peerName}`)
    assert((await blocker.chatBlocks()).length > 0)
    await tap(`Unblock ${peerName}`)
    await confirmSafety(m)
    return blocker
  } finally {
    await recording?.stopRecording({})
    for (const provider of providers) {
      provider.engine.stop()
      await provider.engine.idle()
    }
  }
}

/** What the blocking journey proves, for each spec's `covers`. */
export const BLOCK_COVERS = [
  'src/app/chat/BlockedPeople.tsx',
  'src/app/chat/ChatBlockConfirmation.tsx',
  'src/app/chat/chatBlocksView*',
  'src/app/chat/ChatInfoScreen.tsx',
  'src/app/screens/AccountScreen.tsx',
  'src/server/chat/blocks.ts',
  'src/server/routes/chat.ts'
]
