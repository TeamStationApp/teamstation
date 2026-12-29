import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import { browserName } from '../../../../src/app/chat/thisDevice'
import { checkMotion, type MotionReport } from '../../../core/motion'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { picturedPage, STRIP_WINDOW } from '../../../rigs/app/motionPage'
import type { ChatDevice } from '../../../rigs/chat/messageLinkUi'
import { clearSignInLimits } from '../../../rigs/coach/coachApp'
import { scriptLiteral } from '../../../rigs/pageScript'
import { answer, apiAs, until } from '../../../rigs/people/creationWeb'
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
  approver: Provider,
  size?: { width: number; height: number }
): Promise<Asked> {
  const { m: a } = await approvedChat(ctx, w, approver, size)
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

/** Tall enough for the reason, the request and the device's card at once. */
const TALL_WINDOW = { width: 430, height: 1400 }
const DECIDED = 'This request was already decided'
const ANSWERING = 'Somebody is answering this now.'
const PROMPT = '[data-testid="chat-device-approval-prompt"]'

const refusal = (status: number, code: string, message: string): object => ({
  status,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ code, message })
})

/** Whether `css` is in the page; with `words`, whether it says them. */
async function has(m: ChatDevice, css: string, words = ''): Promise<boolean> {
  return await readPage<boolean>(
    m,
    `return [...document.querySelectorAll(${scriptLiteral(css)})].some(node => node.textContent.includes(${scriptLiteral(words)}));`
  )
}

/** Closes the live prompt that is up, or comes up, with Later. */
async function later(m: ChatDevice): Promise<void> {
  await until('the live prompt', async () => await has(m, PROMPT))
  await m.waitForAnimationToEnd()
  await m.tapOn({ text: '^Later$', timeout: 10000 })
  await until('the prompt to close', async () => !(await has(m, PROMPT)))
}

/** The `group-review` league invites the approver's team, so one request waits. */
async function inviteTeam(
  ctx: HarnessContext,
  teamId: string
): Promise<string> {
  const other = await ctx.fixture('group-review')
  const league = await apiAs(ctx, other.accounts.leagueAdmin)
  const [division] = other.ids.manyDivisions.split(',')
  const { id } = await answer<{ id: string }>(
    await league('POST', '/relationship-requests', {
      kind: 'participation',
      sender: { kind: 'division', id: division },
      teamId,
      divisionId: division,
      idempotencyKey: `refusal-closes-${other.nonce}`
    }),
    201,
    'The invitation'
  )
  return id
}

/**
 * A refusal on Notifications closes once a chat device is declined, then
 * approved, on its card. Everything is pictured and sampled first and judged
 * at the end, so a run that fails still leaves every picture.
 */
async function refusalCloses(ctx: HarnessContext): Promise<void> {
  const w = await approvalWorld(ctx)
  const request = await inviteTeam(ctx, w.teamId)
  await withProviders(w, async approver => {
    await clearSignInLimits(ctx)
    const asked = await askFromNewBrowser(ctx, w, approver, TALL_WINDOW)
    const { a, b, device } = asked
    let strips: Promise<ChatDevice> | undefined
    const page = picturedPage(
      a,
      async () =>
        await (strips ??= ctx
          .browser(STRIP_WINDOW)
          .then(session => session.m as ChatDevice))
    )
    const faults: string[] = []
    const judge = (what: string, right: boolean): void => {
      if (!right) faults.push(what)
    }
    const log: string[] = []
    const check = async (
      label: string,
      act: () => Promise<void>
    ): Promise<MotionReport> => {
      const report = await checkMotion(page, label, act, {
        dir: ctx.artifact('motion'),
        stripAlways: true
      })
      log.push(
        `${label}: ${report.frames} frames, median ${report.frameMs.median} ms, longest ${report.frameMs.max} ms, ${report.flags.length} flags${report.stripError == null ? '' : `, no strip: ${report.stripError}`}`,
        ...report.flags.map(flag => `  ${flag.kind}: ${flag.detail}`)
      )
      writeFileSync(
        ctx.artifact('approval-motion-checks.log'),
        log.join('\n') + '\n'
      )
      judge(`${label}: nothing changed`, report.changed)
      judge(
        `${label}: never at rest`,
        report.settled.before && report.settled.after
      )
      return report
    }
    const card = (id: string): string =>
      `[data-testid="notification-row-${id}"]`
    const button = (within: string, how: 'Approve' | 'Decline'): string =>
      `${within} [aria-label=${JSON.stringify(`${how} ${device}`)}]`

    /** Has the request's Accept refused, saying `words`. */
    const refuse = async (words: string): Promise<void> => {
      await a.mockNetwork({
        url: `*/api/v1/relationship-requests/${request}/accept`,
        method: 'POST',
        response: refusal(409, 'conflict', words)
      })
      await a.tapOn({
        css: `${card(request)} [data-testid="notification-accept"]`,
        timeout: 15000
      })
      await until(
        'the reason',
        async () => await has(a, '[data-testid="notifications-error"]', words)
      )
      await a.clearNetworkMocks()
    }
    /** Presses the button of the one device that waits, and sees it taken. */
    const take = async (how: 'Approve' | 'Decline'): Promise<void> => {
      const label = how === 'Approve' ? 'approve-taken' : 'decline-taken'
      const waiting = await readPage<Array<{ id: string }>>(a, links)
      assert.equal(waiting.length, 1)
      const [{ id }] = waiting
      const report = await check(label, async () => {
        await a.tapOn({ css: button(card(id), how), timeout: 15000 })
        await until('the card to go', async () => !(await has(a, card(id))))
      })
      await visible(b, how === 'Approve' ? 'New message' : 'Ask again')
      await a.takeScreenshot({
        path: ctx.artifact(how === 'Approve' ? 'approve.png' : 'decline.png')
      })
      judge(
        `${label}: the reason still stands`,
        !(await has(a, '[data-testid="notifications-error"]'))
      )
      judge(`${label}: the request left the list`, await has(a, card(request)))
      for (const flag of report.flags)
        if (
          flag.elements.some(name =>
            [
              DECIDED,
              ANSWERING,
              'Retry notifications',
              'notifications-error',
              'error-words'
            ].includes(name)
          )
        )
          judge(`${label}: ${flag.kind}, ${flag.detail}`, false)
    }

    await later(a)
    await until('the request', async () => await has(a, card(request)))
    await refuse(DECIDED)
    await take('Decline')
    await tap(b, 'Ask again')
    await later(a)
    await refuse(ANSWERING)
    await take('Approve')
    assert.deepEqual(faults, [])
  })
}

export default defineHarness({
  id: 'messaging/device-approval/approval-prompt',
  title:
    'A new browser asks to read the chats, and an approved one declines or approves it',
  kind: 'e2e',
  covers: [
    'src/app/screens/NotificationsScreen.tsx',
    'src/app/chat/DeviceApprovalPrompt.tsx',
    'src/app/chat/deviceApprovals.ts',
    'src/app/chat/LinkDeviceScreen.tsx',
    'src/app/chat/ChatDevicesScreen.tsx',
    'src/app/chat/thisDevice.ts',
    'src/app/chat/engine/links.ts',
    'src/server/routes/chatKeys.ts'
  ],
  stack: 'isolated',
  fixtures: ['device-approval', 'group-review'],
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
    'approve-installs-keys': approveInstallsKeys,
    'refusal-closes': refusalCloses
  }
})
