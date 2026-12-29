import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'

import { browserName } from '../../../../src/app/chat/thisDevice'
import {
  type Box,
  checkMotion,
  type MotionReport,
  type MotionSamples,
  seriesOf
} from '../../../core/motion'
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
  const device = browserName(await web.web.evaluate(() => navigator.userAgent))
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
    await a.waitForAnimationToEnd()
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
const FAILED = 'That did not go through.'
const PROMPT = '[data-testid="chat-device-approval-prompt"]'
const TOP = '[data-scene-role="top"]'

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

/** The six digits a browser that waits for approval shows. */
async function codeOf(m: ChatDevice): Promise<string> {
  return await until('the six digits', async () =>
    (
      await readPage<string | null>(
        m,
        `const code = document.querySelector('[aria-label^="Six-digit code "]');
        return code == null ? null : code.getAttribute('aria-label');`
      )
    )?.replace(/\D/g, '')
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

/** The boxes of each track that says `label`, frame by frame. */
const tracksOf = (
  samples: MotionSamples,
  label: string
): Array<Array<Box | undefined>> =>
  [...seriesOf(samples)]
    .filter(([id]) => samples.tracks[id].label === label)
    .map(([, boxes]) => boxes)

/** Whether `values` go from the first to the last through others between. */
function eases(values: number[]): boolean {
  const from = values[0]
  const to = values[values.length - 1]
  const low = Math.min(from, to) + 0.5
  const high = Math.max(from, to) - 0.5
  return values.some(value => value > low && value < high)
}

const drawnBoxes = (boxes: Array<Box | undefined>): Box[] =>
  boxes.filter(box => box !== undefined)

/** How much of a line's height shows, 0 where it is not drawn. */
const heightShown = (box: Box | undefined): number =>
  box === undefined ? 0 : box[3] * box[5]

/**
 * What a press on Approve or Decline did that a device's card may not:
 * Decline holds its place across, the error grows in and collapses with the
 * buttons moving along, and nothing is said to be loading.
 */
function cardFaults(
  samples: MotionSamples,
  error?: 'comes' | 'goes'
): string[] {
  const faults: string[] = []
  const declines = tracksOf(samples, 'Decline')
  const lefts = declines.flatMap(boxes => drawnBoxes(boxes).map(box => box[0]))
  // A held width is in whole pixels, so Decline may move by part of one.
  const across = Math.max(...lefts) - Math.min(...lefts)
  if (lefts.length === 0 || across > 0.5)
    faults.push(`Decline moved ${across} px sideways`)
  if (
    tracksOf(samples, 'Loading…').some(boxes =>
      drawnBoxes(boxes).some(box => box[4] > 0 && box[5] > 0)
    )
  )
    faults.push('Loading… was drawn')
  if (error === undefined) return faults
  const errors = tracksOf(samples, FAILED)
  if (errors.length === 0) faults.push('the error was not drawn')
  for (const boxes of errors) {
    const heights = boxes.map(heightShown)
    if (!eases(heights)) faults.push(`the error ${error} in one frame`)
    // The buttons as it moves: later they may go with the card.
    const at = heights.map(height => height > 0)
    const from = Math.max(0, error === 'comes' ? at.indexOf(true) - 1 : 0)
    const to = error === 'comes' ? boxes.length : at.lastIndexOf(true) + 1
    // A request above the one pressed stays where it is.
    const moved = declines
      .map(buttons => drawnBoxes(buttons.slice(from, to)).map(box => box[1]))
      .filter(tops => Math.max(...tops) - Math.min(...tops) > 0.5)
    if (moved.length === 0 || !moved.every(eases))
      faults.push(`the buttons did not move along as the error ${error}`)
  }
  return faults
}

/** What the live prompt did, as `first` gave way to `second`, that it may not. */
function nextFaults(
  samples: MotionSamples,
  first: string,
  second: string
): string[] {
  const faults: string[] = []
  const strengths = (code: string): number[][] =>
    tracksOf(samples, `Code ${code}`).map(boxes =>
      boxes.map(box => (box === undefined ? 0 : box[4]))
    )
  const partly = (value: number): boolean => value > 0.02 && value < 0.98
  // The page under the prompt draws both codes too, at full strength.
  const out = strengths(first).find(
    values => values[0] > 0.98 && values[values.length - 1] < 0.02
  )
  const into = strengths(second).find(
    values => values[0] < 0.02 && values[values.length - 1] > 0.98
  )
  if (out?.some(partly) !== true)
    faults.push('the first request did not fade out')
  if (into?.some(partly) !== true)
    faults.push('the second request did not fade in')
  if (out?.some((value, i) => value > 0.02 && (into?.[i] ?? 0) > 0.02) !== true)
    faults.push('no frame draws both requests')
  for (const [what, label, read] of [
    ['height', 'chat-device-approval-prompt', (box: Box) => box[3]],
    ['Later', 'Later', (box: Box) => box[1]]
  ] as const) {
    const values = tracksOf(samples, label).flatMap(boxes =>
      drawnBoxes(boxes).map(read)
    )
    if (values.length === 0 || !eases(values))
      faults.push(`the dialog's ${what} moved in one frame`)
  }
  return faults
}

/**
 * A refusal on Notifications closes once a chat device is declined, then
 * approved, on its card, and that card holds still while it is answered:
 * there, on its notice, in the live prompt and on Chat devices. Everything is
 * pictured and sampled first and judged at the end, so a run that fails still
 * leaves every picture.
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
    ): Promise<{ report: MotionReport; samples: MotionSamples }> => {
      const report = await checkMotion(page, label, act, {
        dir: ctx.artifact('motion'),
        stripAlways: true,
        // Its pictures are stills: this page cannot be filmed.
        film: false
      })
      const { samples } = JSON.parse(readFileSync(report.report, 'utf8')) as {
        samples: MotionSamples
      }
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
      return { report, samples }
    }
    /** Holds a press on a device's card to how the card may move. */
    const judgeCard = (
      label: string,
      { report, samples }: { report: MotionReport; samples: MotionSamples },
      error?: 'comes' | 'goes'
    ): void => {
      for (const fault of cardFaults(samples, error))
        judge(`${label}: ${fault}`, false)
      for (const flag of report.flags) {
        const jumped =
          ['snap', 'backwards', 'distort'].includes(flag.kind) &&
          flag.elements.some(name => ['Approve', 'Decline'].includes(name))
        // On Chat devices a decided request's card still goes in one frame:
        // https://github.com/TeamStationApp/teamstation/issues/859
        const known = label === 'devices-taken' && flag.kind === 'pop-out'
        const said = flag.elements.some(
          name =>
            [FAILED, 'Loading…'].includes(name) ||
            (name.startsWith('Code ') && !known)
        )
        if (jumped || said)
          judge(`${label}: ${flag.kind}, ${flag.detail}`, false)
      }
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
    const take = async (
      how: 'Approve' | 'Decline',
      error?: 'goes'
    ): Promise<void> => {
      const label = how === 'Approve' ? 'approve-taken' : 'decline-taken'
      const waiting = await readPage<Array<{ id: string }>>(a, links)
      assert.equal(waiting.length, 1)
      const [{ id }] = waiting
      const checked = await check(label, async () => {
        await a.tapOn({ css: button(card(id), how), timeout: 15000 })
        await until('the card to go', async () => !(await has(a, card(id))))
      })
      judgeCard(label, checked, error)
      await visible(b, how === 'Approve' ? 'New message' : 'Ask again')
      await a.takeScreenshot({
        path: ctx.artifact(how === 'Approve' ? 'approve.png' : 'decline.png')
      })
      judge(
        `${label}: the reason still stands`,
        !(await has(a, '[data-testid="notifications-error"]'))
      )
      judge(`${label}: the request left the list`, await has(a, card(request)))
      for (const flag of checked.report.flags)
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
    /** Has the device's Decline under `within` refused, by the server. */
    const failDecline = async (
      label: string,
      within: string
    ): Promise<void> => {
      await a.mockNetwork({
        url: '*/api/v1/chat/links/*/decline',
        method: 'POST',
        response: refusal(500, 'internal', FAILED)
      })
      const css = button(within, 'Decline')
      const checked = await check(label, async () => {
        await a.tapOn({ css, timeout: 15000 })
        await until('the error', async () => await has(a, within, FAILED))
      })
      await a.clearNetworkMocks()
      judgeCard(label, checked, 'comes')
      await a.takeScreenshot({ path: ctx.artifact(`${label}.png`) })
    }
    const onlyLink = async (): Promise<string> => {
      const waiting = await readPage<Array<{ id: string }>>(a, links)
      assert.equal(waiting.length, 1)
      return waiting[0].id
    }
    await failDecline('decline-refused', card(await onlyLink()))
    judge(
      'decline-refused: the reason closed',
      await has(a, '[data-testid="notifications-error"]', DECIDED)
    )
    await take('Decline', 'goes')
    await tap(b, 'Ask again')
    await later(a)
    // 1. A single notice.
    await a.tapOn({
      css: `${card(await onlyLink())} [aria-label="Approve chat device"]`,
      timeout: 15000
    })
    await until('the notice', async () => await has(a, button(TOP, 'Decline')))
    await failDecline('notice-refused', TOP)
    const noticed = await check('notice-taken', async () => {
      await a.tapOn({ css: button(TOP, 'Decline'), timeout: 15000 })
      await until(
        'the notice to say so',
        async () => await has(a, TOP, 'Declined')
      )
    })
    judgeCard('notice-taken', noticed, 'goes')
    await visible(b, 'Ask again')

    // 2. The live prompt, with two requests waiting.
    await tap(b, 'Ask again')
    await visible(b, 'Waiting for approval…')
    const first = await codeOf(b)
    await clearSignInLimits(ctx)
    const { m: c } = await unapprovedBrowser(ctx, w, approver)
    await c.openLink({ link: w.f.origin + '/chat' })
    const second = await codeOf(c)
    await a.openLink({ link: w.f.origin + '/chat/devices' })
    const digits = (code: string): string => `[aria-label="Code ${code}"]`
    await until(
      'the older request in the prompt',
      async () => await has(a, `${PROMPT} ${digits(first)}`)
    )
    await a.waitForAnimationToEnd()
    await failDecline('prompt-refused', PROMPT)
    const next = await check('prompt-next', async () => {
      await a.tapOn({ text: '^Later$', timeout: 10000 })
      await until(
        'the next request',
        async () => await has(a, `${PROMPT} ${digits(second)}`)
      )
    })
    for (const fault of nextFaults(next.samples, first, second))
      judge(`prompt-next: ${fault}`, false)
    for (const flag of next.report.flags)
      if (
        ['snap', 'swap', 'pop-in', 'pop-out'].includes(flag.kind) &&
        flag.elements.some(
          name =>
            name.startsWith('Code ') ||
            ['Approve', 'Decline', 'Later'].includes(name)
        )
      )
        judge(`prompt-next: ${flag.kind}, ${flag.detail}`, false)
    await later(a)

    // 3. Chat devices.
    // The card: its digits stand in the two views that fade them.
    const row = `div:has(> div > div > ${digits(second)})`
    await failDecline('devices-refused', row)
    const taken = await check('devices-taken', async () => {
      await a.tapOn({ css: button(row, 'Decline'), timeout: 15000 })
      await until('the request to go', async () => !(await has(a, row)))
    })
    judgeCard('devices-taken', taken, 'goes')
    await visible(c, 'Ask again')
    await a.openLink({ link: w.f.origin + '/notifications' })
    await later(a)
    await until('the request', async () => await has(a, card(request)))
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
