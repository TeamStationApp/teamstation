import { readFileSync, writeFileSync } from 'node:fs'

import { expect } from 'chai'

import {
  CHAT_DEVICE_APPROVAL,
  type Notification,
  RECORDING_UPLOAD
} from '../../../../src/common/notifications'
import {
  checkMotion,
  type MotionFlag,
  type MotionSamples,
  seriesOf
} from '../../../core/motion'
import { eventually, readJson } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { exists } from '../../../core/webReads'
import { motionPage } from '../../../rigs/app/motionPage'
import { type AnswerRule, setAnswers } from '../../../rigs/app/pageAnswers'
import { clearSignInLimits, PHONE_WINDOW } from '../../../rigs/coach/coachApp'

/**
 * Everything on Notifications that changes while a person looks at it eases:
 * every animation frame around each change is sampled (`checkMotion`), and
 * nothing may snap, pop or swap. The page itself holds, refuses and edits the
 * answers it reads (`pageAnswers`), so no other test on the stack is touched.
 *
 * Accepted, each by name and logged: a busy `Button` puts its spinner where
 * its label was in one frame (issue 686), and the words inside a device
 * approval's actions replace one another in one frame. The header's dot for
 * waiting notices is the header's own, and goes in one frame with the last of
 * them. A page read on lands plain, also where the reader stands at the list's
 * end. Nor is it motion when the list draws a new card with the elements of
 * one far out of sight.
 *
 * The page's scrollbar is hidden, so it lies over the page as in a phone's
 * browser. A desktop's takes 15 px from every page of the app the moment it
 * outgrows the window, which is not this screen's doing.
 */

const INBOX = '/api/v1/me/notifications'
/** A page of the inbox, and not its summary or one notice. */
const INBOX_READ = '/me/notifications(\\?|$)'
const LINKS = '/chat/links$'
const NONE = 'No approvals are waiting for you.'
const SPINNER = '[progressbar]'

const row = (id: string): string => `[data-testid="notification-row-${id}"]`
const ACTIONS = '[data-testid="notification-approval"]'

/** What may change in one frame at one step, and why. */
interface Accepted {
  /** The labels it may name, or how they start. */
  elements: string[]
  /** The one kind of flag accepted on them; any when absent. */
  kind?: MotionFlag['kind']
  why: string
}

const PRESSED: Accepted = {
  elements: ['Dismiss', SPINNER],
  why: 'a busy Button swaps its label and its spinner (issue 686)'
}

const HEADER_DOT: Accepted = {
  elements: ['notification-pending-dot', 'Account, '],
  why: 'the header’s dot for waiting notices'
}

/** For a reader who stands at the very end; most often it lands out of sight. */
const LANDS_PLAIN: Accepted[] = [
  {
    elements: ['notifications-end', 'Loading'],
    kind: 'snap',
    why: 'a page read on lands plain, and its rows push the end down'
  },
  {
    elements: ['notification-row-'],
    kind: 'pop-in',
    why: 'a page read on lands plain'
  }
]

interface Inbox {
  ctx: HarnessContext
  session: WebSession
  /** Whether `css` is in the page. */
  has: (css: string) => Promise<boolean>
  /** Waits until `css` is in the page, or with `gone` no longer is. */
  until: (css: string, gone?: boolean) => Promise<void>
  says: (words: string) => Promise<void>
  answers: (rules: AnswerRule[]) => Promise<void>
  /** Samples `act`, and fails on any flag but those of `accepted`. */
  check: (
    label: string,
    act: () => Promise<void>,
    ...accepted: Accepted[]
  ) => Promise<MotionSamples>
}

/**
 * Whether flag `f` names only elements wholly out of sight in the first of
 * its two frames: the list drew a new card with those of one scrolled away.
 */
function reused(samples: MotionSamples, f: MotionFlag): boolean {
  const [before, after] = f.frames
  const moved = [...seriesOf(samples)].filter(
    ([id, boxes]) =>
      f.elements.includes(samples.tracks[id].label) &&
      boxes[before] !== undefined &&
      boxes[after] !== undefined &&
      boxes[before].join() !== boxes[after].join()
  )
  return moved.length > 0 && moved.every(([, boxes]) => boxes[before]![5] === 0)
}

function inboxOf(ctx: HarnessContext, session: WebSession): Inbox {
  const { m, web } = session
  const page = motionPage(m)
  const log: string[] = []
  const has = async (css: string): Promise<boolean> =>
    await exists(session, css)
  return {
    ctx,
    session,
    has,
    until: async (css, gone = false) => {
      await eventually(async () => {
        expect(await has(css), `${css} in the page`).equals(!gone)
      }, 30000)
    },
    says: async words => {
      await web.waitFor(
        (wanted: string) => document.body.innerText.includes(wanted),
        { timeout: 30000 },
        words
      )
    },
    answers: async rules => {
      await setAnswers(web, rules)
    },
    check: async (label, act, ...accepted) => {
      const report = await checkMotion(page, label, act, {
        dir: ctx.artifact('motion'),
        strip: false
      })
      const { samples } = JSON.parse(readFileSync(report.report, 'utf8')) as {
        samples: MotionSamples
      }
      const why = (flag: MotionFlag): string | undefined =>
        accepted.find(
          one =>
            (one.kind === undefined || one.kind === flag.kind) &&
            flag.elements.every(name =>
              one.elements.some(start => name.startsWith(start))
            )
        )?.why ??
        (flag.kind === 'snap' && reused(samples, flag)
          ? 'a new card drawn with the elements of one out of sight'
          : undefined)
      const flags = report.flags.filter(flag => why(flag) === undefined)
      log.push(
        `${label}: ${report.frames} frames, median ${report.frameMs.median} ms, longest ${report.frameMs.max} ms, ${flags.length} flags`,
        ...flags.map(flag => `  FLAG ${flag.kind}: ${flag.detail}`),
        ...report.flags
          .filter(flag => why(flag) !== undefined)
          .map(flag => `  accepted, ${why(flag)}: ${flag.detail}`)
      )
      writeFileSync(
        ctx.artifact('notifications-motion-checks.log'),
        log.join('\n') + '\n'
      )
      expect(report.changed, `${label}: something changed`).equals(true)
      expect(report.settled, `${label}: came to rest`).deep.equals({
        before: true,
        after: true
      })
      expect(
        flags.map(flag => `${flag.kind}: ${flag.detail}`),
        label
      ).deep.equals([])
      return samples
    }
  }
}

async function hideScrollbar({ web }: WebSession): Promise<void> {
  await web.evaluate(() => {
    const style = document.createElement('style')
    style.textContent = '* { scrollbar-width: none !important }'
    document.head.append(style)
  })
}

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** The world's `small`: what the server lists for them, and what they may do there. */
async function reader(ctx: HarnessContext): Promise<{
  pending: () => Promise<Notification[]>
  dismiss: (id: string) => Promise<void>
}> {
  const world = await ctx.fixture('pending-history')
  const { signInTestAccount } =
    await import('../../../../src/test/passwordFixtures')
  const origin = ctx.stack.origin.replace(/\/+$/, '')
  const token = await signInTestAccount(
    `${origin}/api/v1`,
    world.accounts.small
  )
  const headers = { authorization: `Bearer ${token}` }
  return {
    pending: async () =>
      (
        (await readJson(origin, INBOX, { headers })) as {
          items: Notification[]
        }
      ).items,
    dismiss: async id => {
      const answer = await fetch(`${origin}${INBOX}/${id}/dismissed`, {
        method: 'PUT',
        headers: { ...headers, 'content-type': 'application/json' },
        body: '{}'
      })
      expect(answer.ok, `dismissing ${id}: ${answer.status}`).equals(true)
    }
  }
}

/** The page's scroller: its place, and how far it can still go. */
async function scrolled(
  inbox: Inbox
): Promise<{ left: number; height: number }> {
  return await inbox.session.web.evaluate(() => {
    let at: HTMLElement | null = document.querySelector('[role="heading"]')
    while (at !== null && !/auto|scroll/.test(getComputedStyle(at).overflowY))
      at = at.parentElement
    return {
      left: at!.scrollHeight - at!.clientHeight - at!.scrollTop,
      height: at!.clientHeight
    }
  })
}

/** Scrolls the page to its end and keeps it there while the end grows open. */
async function scrollToEnd(inbox: Inbox): Promise<void> {
  await inbox.session.web.evaluate(() => {
    let at: HTMLElement | null = document.querySelector('[role="heading"]')
    while (at !== null && !/auto|scroll/.test(getComputedStyle(at).overflowY))
      at = at.parentElement
    const page = at!
    const began = performance.now()
    const step = (): void => {
      const end = page.scrollHeight - page.clientHeight
      page.scrollTop = Math.min(end, page.scrollTop + 100)
      if (performance.now() - began < 2500) requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  })
  await sleep(2600)
}

/** The widths the pressed Dismiss had at full height, in every sampled frame. */
function dismissWidths(samples: MotionSamples, start: number): number[] {
  const near = (value: number): boolean => Math.abs(value - start) < 1
  return [...seriesOf(samples)]
    .filter(([id]) => samples.tracks[id].label === 'settings-pill-button')
    .flatMap(([, boxes]) => {
      const first = boxes.find(box => box !== undefined)
      return first !== undefined && near(first[0])
        ? boxes.flatMap(box => (box === undefined ? [] : [box[2]]))
        : []
    })
}

/** Presses the first card's Dismiss, and checks how it leaves and what its pill does. */
async function dismissFirst(
  inbox: Inbox,
  label: string,
  id: string,
  act: () => Promise<void>,
  ...accepted: Accepted[]
): Promise<void> {
  const { session, check } = inbox
  const pill = await session.web.evaluate((css: string) => {
    const pills = [
      ...document.querySelectorAll<HTMLElement>(`${css} [role="button"]`)
    ].filter(node => node.textContent === 'Dismiss')
    const box = pills[pills.length - 1].getBoundingClientRect()
    return { x: box.x, width: box.width }
  }, row(id))
  const samples = await check(
    label,
    async () => {
      await session.m.tapOn({
        css: `${row(id)} [data-testid="settings-pill-button"]:has(> div)`,
        index: -1
      })
      await act()
    },
    PRESSED,
    ...accepted
  )
  const widths = dismissWidths(samples, pill.x)
  expect(widths.length, `${label}: frames of the pressed pill`).above(0)
  for (const width of widths)
    expect(width, `${label}: the pressed pill's width`).closeTo(pill.width, 1)
}

async function inboxChanges(ctx: HarnessContext): Promise<void> {
  const person = await reader(ctx)
  const listed = await person.pending()
  expect(listed).has.length(3)
  const upload = listed.find(item => item.type === RECORDING_UPLOAD)!
  // Dismissed elsewhere: never the server's first, which a refresh takes for
  // a row above its page and keeps.
  const others = listed.filter(item => item !== upload)
  const [stays, elsewhere] = others
  await clearSignInLimits(ctx)
  const session = await ctx.browser(PHONE_WINDOW)
  const inbox = inboxOf(ctx, session)
  const { answers, check, says, until } = inbox
  const { m } = session
  const tapMode = async (mode: string): Promise<void> => {
    await m.tapOn({ text: `^${mode}$` })
  }
  await m.openLink({ link: `${ctx.stack.origin}/` })
  await ctx.signIn('small', m)
  await m.assertVisible({ text: 'Account, .*', timeout: 60000 })
  await hideScrollbar(session)

  const steps = async (): Promise<void> => {
    // 1. A slow first read, let go.
    const without: AnswerRule = {
      url: INBOX_READ,
      how: 'without',
      id: upload.requestId
    }
    await answers([{ url: INBOX_READ, how: 'hold' }])
    await m.tapOn({ text: 'Account, .*' })
    await m.tapOn({
      css: '[data-testid="header-menu-panel"] [role="button"][aria-label="Notifications"]'
    })
    await says('Loading…')
    await check('first-page', async () => {
      await answers([without])
      await until(row(stays.requestId))
    })
    expect(await inbox.has(row(upload.requestId))).equals(false)

    // 2. Pending to History and back: the pills and the list.
    await check('to-history', async () => {
      await tapMode('History')
      await until(row(stays.requestId), true)
      await until('[data-testid^="notification-row-"]')
    })
    await check('back-to-pending', async () => {
      await tapMode('Pending')
      await until(row(stays.requestId))
    })

    // 3. A failed read, and its Retry.
    await answers([{ url: 'sent=1', how: 'refuse' }, without])
    await check('read-refused', async () => {
      await tapMode('Sent')
      await until('[data-testid="notifications-error"]')
    })
    await answers([without])
    await check('read-again', async () => {
      await m.tapOn({ text: '^Retry notifications$' })
      await until('[data-testid="notifications-error"]', true)
      await says('No sent invitations are waiting for approval.')
    })

    // 4. A reminder a refresh brings to the top, as another card leaves.
    await tapMode('Pending')
    await until(row(stays.requestId))
    await answers([])
    await check('reminder-arrives', async () => {
      await person.dismiss(elsewhere.requestId)
      await until(row(upload.requestId))
      await until(row(elsewhere.requestId), true)
    })

    // 5. The end of the list, with the reader there: a page refused, tried
    // again, and landing.
    await tapMode('History')
    await until(row(stays.requestId), true)
    await until('[data-testid^="notification-row-"]')
    await m.waitForAnimationToEnd()
    await answers([{ url: 'cursor=', how: 'hold' }])
    await scrollToEnd(inbox)
    await until('[data-testid="notifications-end"]')
    await sleep(1500)
    await check('end-refused', async () => {
      await answers([{ url: 'cursor=', how: 'refuse' }])
      await until('[data-testid="paged-list-end-failed"]')
    })
    await answers([{ url: 'cursor=', how: 'hold' }])
    await check('end-tried-again', async () => {
      await m.tapOn({ text: '^Retry$' })
      await until('[data-testid="paged-list-end-failed"]', true)
    })
    await check(
      'page-lands',
      async () => {
        await answers([])
        await until('[data-testid="notifications-end"]', true)
      },
      ...LANDS_PLAIN
    )
    const { left, height } = await scrolled(inbox)
    expect(left, 'rows landed below').above(height)

    // 6. Dismissed one by one, to the empty line.
    await tapMode('Pending')
    await until(row(upload.requestId))
    await m.waitForAnimationToEnd()
    await dismissFirst(inbox, 'dismiss', upload.requestId, async () => {
      await until(row(upload.requestId), true)
    })
    await dismissFirst(
      inbox,
      'dismiss-the-last',
      stays.requestId,
      async () => {
        await until(row(stays.requestId), true)
        await says(NONE)
      },
      HEADER_DOT
    )
    expect(await person.pending()).deep.equals([])
    await ctx.checkpoint('all-dismissed', { expect: [{ text: NONE }] }, m)
    await approvalCard(inbox, stays)
  }
  await recordScreen(m, ctx.runDir, 'notifications-motion', steps)
  await session.close()
}

const json = (status: number, body: unknown): object => ({
  status,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body)
})

/**
 * 7. A device approval's card above another, in the app opened afresh: this
 * browser waits 2 s before it first reads the approvals, holds no chat keys,
 * and is answered by Mason's mocks.
 */
async function approvalCard(inbox: Inbox, below: Notification): Promise<void> {
  const { ctx, session, answers, check, until } = inbox
  const { m } = session
  const approval: Notification = {
    ...below,
    id: 'evt_approval',
    requestId: 'clk_approval',
    type: CHAT_DEVICE_APPROVAL,
    title: 'A new device wants to use your chats',
    description: 'Demo phone asks to be linked.',
    status: 'pending',
    canAct: true
  }
  // The first pattern that fits answers, so the links' come before the rest.
  const mocks = async (links: object): Promise<void> => {
    await m.mockNetwork({
      url: '*/api/v1/chat/links',
      method: 'GET',
      response: links
    })
    await m.mockNetwork({
      url: '*/api/v1/me/account/age',
      method: 'GET',
      response: json(200, {
        band: 'adult',
        birthYear: null,
        birthMonth: null,
        isAdult: true,
        ageSource: 'self',
        ageSetAt: '2026-10-06T12:00:00Z'
      })
    })
    await m.mockNetwork({
      url: '*/api/v1/me/notifications',
      method: 'GET',
      response: json(200, {
        items: [approval, below],
        hasPending: true,
        nextCursor: null
      })
    })
  }
  const words: Accepted = {
    elements: [
      'Loading…',
      'The server answered 503',
      'Try again',
      'settings-pill-button',
      'Open this request on a device already approved for chat.'
    ],
    why: 'the words inside the approval’s actions'
  }
  const height = async (): Promise<number> =>
    await session.web.evaluate(
      (css: string) =>
        document.querySelector(css)!.getBoundingClientRect().height,
      ACTIONS
    )
  await mocks(json(503, {}))
  await m.openLink({ link: `${ctx.stack.origin}/notifications` })
  // Within those 2 s: the refusal waits in the page until it is let go.
  await answers([{ url: LINKS, how: 'hold' }])
  await hideScrollbar(session)
  await until(ACTIONS)
  await until(row(below.requestId))
  await sleep(2500)
  const loading = await height()
  await check(
    'approval-refused',
    async () => {
      await answers([])
      await until(`${ACTIONS} [role="button"]`)
    },
    words
  )
  const refused = await height()
  expect(refused, 'grown to the error and its Retry').above(loading + 40)
  await m.clearNetworkMocks()
  await mocks(json(200, []))
  await check(
    'approval-answered',
    async () => {
      await m.tapOn({ css: `${ACTIONS} [role="button"]` })
      await until(`${ACTIONS} [role="button"]`, true)
    },
    words
  )
  expect(await height(), 'shrunk to one line').below(refused - 20)
  await m.clearNetworkMocks()
}

export default defineHarness({
  id: 'app-shell/notifications/inbox-motion',
  title: 'Everything on Notifications that changes on screen eases',
  kind: 'e2e',
  covers: [
    'src/app/screens/NotificationsScreen.tsx',
    'src/app/components/HeldWidth.tsx',
    'src/app/components/EasingRow.tsx',
    'src/app/components/PagedListEnd.tsx'
  ],
  stack: 'isolated',
  fixtures: ['pending-history'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'inbox-changes': inboxChanges }
})
