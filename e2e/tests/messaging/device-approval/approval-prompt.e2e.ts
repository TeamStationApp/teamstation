import assert from 'node:assert/strict'

import { browserName } from '../../../../src/app/chat/thisDevice'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import type { ChatDevice } from '../../../rigs/chat/messageLinkUi'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  type ApprovalWorld,
  approvalWorld,
  approvedChat,
  type Provider,
  readPage,
  unapprovedBrowser,
  withProviders
} from './approvalChat'

const tap = async (m: ChatDevice, text: string): Promise<void> => {
  await m.tapOn({ text, timeout: 15000 })
}
const visible = async (m: ChatDevice, text: string): Promise<void> => {
  await m.assertVisible({ text, timeout: 15000 })
}

interface Asked {
  /** The approver's own approved browser, on Notifications. */
  a: ChatDevice
  /** The approver's new browser, waiting for approval. */
  b: ChatDevice
  /** How the new browser names itself, as the prompt shows it. */
  device: string
}

/**
 * The approver's approved browser waits on Notifications while a new
 * browser of theirs opens Chat and asks to read it; the approved one shows
 * the live prompt naming the new device.
 */
async function askFromNewBrowser(
  ctx: HarnessContext,
  w: ApprovalWorld,
  approver: Provider
): Promise<Asked> {
  const { m: a } = await approvedChat(ctx, w, approver)
  await a.openLink({ link: w.f.origin + '/notifications' })
  const { m: b, web } = await unapprovedBrowser(ctx, w, approver)
  const device = browserName(await web.page.evaluate(() => navigator.userAgent))
  assert(device.startsWith('Chrome on '), device)
  await b.openLink({ link: w.f.origin + '/chat' })
  await visible(b, 'Waiting for approval…')
  await visible(a, `${device} asks to read your chats`)
  return { a, b, device }
}

const links = `return await (await fetch('/api/v1/chat/links')).json();`

/**
 * Later leaves the request on Notifications; its detail declines it, which
 * closes the prompt and reaches the requesting browser, and reopening Chat
 * there asks nothing new.
 */
async function declineFromDetail(
  ctx: HarnessContext,
  { a, b, device }: Asked
): Promise<void> {
  await ctx.checkpoint(
    'live-approval',
    { expect: [{ text: `${device} asks to read your chats` }] },
    a
  )
  await tap(a, 'Later')
  await visible(a, 'Approve chat device')
  await ctx.checkpoint(
    'notifications',
    { expect: [{ text: 'Approve chat device' }] },
    a
  )
  await tap(a, 'Approve chat device')
  await visible(a, `Approve ${device}`)
  await ctx.checkpoint(
    'notification-detail',
    { expect: [{ text: `Approve ${device}` }] },
    a
  )
  // The Notifications list row beneath keeps its own Decline with the same
  // label, in a scene with no pointer events (StackNavigator's SceneFrame);
  // tap the detail's, on the top scene.
  await a.tapOn({
    css: `[data-scene-role="top"] [aria-label=${JSON.stringify('Decline ' + device)}]`,
    timeout: 15000
  })
  await visible(a, 'Declined')
  await visible(b, 'Ask again')
  await b.openLink({ link: ctx.stack.origin + '/notifications' })
  await b.openLink({ link: ctx.stack.origin + '/chat' })
  await visible(b, 'That request was declined.*')
  assert.equal(
    (await readPage<unknown[]>(a, links)).length,
    0,
    'Reopening Chat must not silently create another request'
  )
  await ctx.checkpoint(
    'link-result',
    { expect: [{ text: 'That request was declined.*' }] },
    b
  )
}

/** E5: a decline from the notification detail closes the prompt and reaches the requesting device. */
async function declineReachesRequester(ctx: HarnessContext): Promise<void> {
  const w = await approvalWorld(ctx)
  await withProviders(w, async approver => {
    await declineFromDetail(ctx, await askFromNewBrowser(ctx, w, approver))
  })
}

/** E5: approving from the modal installs the keys and is Approved in notification history. */
async function approveInstallsKeys(ctx: HarnessContext): Promise<void> {
  const w = await approvalWorld(ctx)
  await withProviders(w, async approver => {
    const asked = await askFromNewBrowser(ctx, w, approver)
    const { a, b, device } = asked
    await declineFromDetail(ctx, asked)
    await tap(b, 'Ask again')
    await visible(a, `${device} asks to read your chats`)
    const pending = await readPage<Array<{ id: string }>>(a, links)
    assert.equal(pending.length, 1)
    await tap(a, `Approve ${device}`)
    await visible(b, 'New message')
    await a.openLink({ link: w.f.origin + '/notifications' })
    await tap(a, 'History')
    await visible(a, 'Approved')
    const notice = await readPage<{ id: string; status: string } | null>(
      a,
      `const page = await (await fetch('/api/v1/me/notifications?history=1')).json();
      return page.items.find(item => item.requestId === ${scriptLiteral(pending[0].id)}) ?? null;`
    )
    assert(notice != null, 'The approval must be in notification history')
    assert.equal(notice.status, 'accepted')
    await readPage(
      a,
      `const rows = [...document.querySelectorAll('[role="button"]')].filter(n => n.textContent.includes('Approve chat device'));
      rows.at(-1)?.scrollIntoView();
      return true;`
    )
    await ctx.checkpoint(
      'approved-history',
      { expect: [{ text: 'Approved' }] },
      a
    )
    await a.openLink({ link: w.f.origin + '/notifications/' + notice.id })
    await visible(a, 'Approved')
  })
}

export default defineHarness({
  id: 'messaging/device-approval/approval-prompt',
  title:
    'A new browser asks to read the chats, and an approved one declines or approves it',
  kind: 'e2e',
  covers: [
    'src/app/chat/DeviceApprovalPrompt.tsx',
    'src/app/chat/deviceApprovals.ts',
    'src/app/chat/LinkDeviceScreen.tsx',
    'src/app/chat/ChatDevicesScreen.tsx',
    'src/app/chat/thisDevice.ts',
    'src/app/chat/engine/links.ts',
    'src/server/routes/chatKeys.ts'
  ],
  stack: 'isolated',
  fixtures: ['device-approval'],
  exclusive: false,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: [] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'decline-reaches-requester': declineReachesRequester,
    'approve-installs-keys': approveInstallsKeys
  }
})
