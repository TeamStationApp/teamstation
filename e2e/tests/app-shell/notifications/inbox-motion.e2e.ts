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
import {
  leavingFrames,
  movedWithLeaving,
  watchLeaving
} from '../../../rigs/app/leavingCard'
import { motionPage } from '../../../rigs/app/motionPage'
import { type AnswerRule, setAnswers } from '../../../rigs/app/pageAnswers'
import { openReduced } from '../../../rigs/app/reducedPage'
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
 * end, its cards' words with them. Nor is it motion when the list draws a new
 * card with the elements of one far out of sight.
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
/** The list's end while the next page is being read. */
const READING_ON = '[data-testid="notifications-shown"] [aria-label="Loading"]'

/** How a card's name starts. */
const CARD = 'notification-row-'
const row = (id: string): string => `[data-testid="${CARD}${id}"]`
const ACTIONS = '[data-testid="notification-approval"]'

/** What may change in one frame at one step, and why. */
interface Accepted {
  /** The labels it may name, or how they start. */
  elements: string[]
  /** The kinds of flag accepted on them. */
  kinds: ReadonlyArray<MotionFlag['kind']>
  why: string
}

/** Words or a dot replaced in one frame where they stand: never a move. */
const IN_PLACE = ['pop-in', 'pop-out', 'swap'] as const

const PRESSED: Accepted = {
  // On a card the button says Accept.
  elements: ['Dismiss', 'Accept', SPINNER],
  kinds: IN_PLACE,
  why: 'a busy Button swaps its label and its spinner (issue 686)'
}

const HEADER_DOT: Accepted = {
  elements: ['notification-pending-dot', 'Account, '],
  kinds: IN_PLACE,
  why: 'the header’s dot for waiting notices'
}

const LANDED = 'a page read on lands plain'

/** For a reader who stands at the very end; most often it lands out of sight. */
const LANDS_PLAIN: Accepted[] = [
  {
    elements: ['Loading', SPINNER],
    kinds: ['snap'],
    why: 'a page read on lands plain, and its rows push the end down'
  },
  {
    elements: [CARD],
    kinds: ['pop-in'],
    why: LANDED
  }
]

/**
 * What holds the list draws nothing, and its height is the list's: a flag is
 * judged by the others it names, and every card, line and button is one. The
 * space between two cards draws nothing either, and changes hands at once with
 * the room below the last: were they uneven, the cards would be flagged.
 */
const HOLDERS = ['notifications-held', 'notifications-shown', 'list-gap']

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

/**
 * Whether what flag `f` names came in the same frame as a card, inside it: the
 * words of a card the list drew with new elements.
 */
function inNewCard(samples: MotionSamples, f: MotionFlag): boolean {
  const [before, after] = f.frames
  const came = [...seriesOf(samples)].flatMap(([id, boxes]) => {
    const box = boxes[after]
    return boxes[before] === undefined && box !== undefined
      ? [{ label: samples.tracks[id].label, box }]
      : []
  })
  const cards = came.filter(({ label }) => label.startsWith(CARD))
  const named = came.filter(({ label }) => f.elements.includes(label))
  return (
    named.length > 0 &&
    named.every(({ box: [left, top, width, height] }) =>
      cards.some(
        ({ box: card }) =>
          left >= card[0] &&
          top >= card[1] &&
          left + width <= card[0] + card[2] &&
          top + height <= card[1] + card[3]
      )
    )
  )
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
      const why = (flag: MotionFlag): string | undefined => {
        const drawn = flag.elements.filter(name => !HOLDERS.includes(name))
        if (drawn.length === 0) return 'what holds the list draws nothing'
        return (
          accepted.find(
            one =>
              one.kinds.includes(flag.kind) &&
              drawn.every(name =>
                one.elements.some(start => name.startsWith(start))
              )
          )?.why ??
          (flag.kind === 'snap' && reused(samples, flag)
            ? 'a new card drawn with the elements of one out of sight'
            : flag.kind === 'pop-in' &&
                accepted.some(({ why }) => why === LANDED) &&
                inNewCard(samples, flag)
              ? `${LANDED}, its words with it`
              : undefined)
        )
      }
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

/** The world's `role`: what the server lists for them, and what they may do there. */
async function reader(
  ctx: HarnessContext,
  role: 'small' | 'paged'
): Promise<{
  pending: () => Promise<Notification[]>
  dismiss: (id: string) => Promise<void>
  decline: (id: string) => Promise<void>
  accept: (id: string) => Promise<void>
}> {
  const world = await ctx.fixture('pending-history')
  const { signInTestAccount } =
    await import('../../../../src/test/passwordFixtures')
  const origin = ctx.stack.origin.replace(/\/+$/, '')
  const token = await signInTestAccount(
    `${origin}/api/v1`,
    world.accounts[role]
  )
  const headers = { authorization: `Bearer ${token}` }
  const send = async (method: string, path: string): Promise<void> => {
    const answer = await fetch(`${origin}/api/v1${path}`, {
      method,
      headers: { ...headers, 'content-type': 'application/json' },
      body: '{}'
    })
    expect(answer.ok, `${method} ${path}: ${answer.status}`).equals(true)
  }
  return {
    pending: async () =>
      (
        (await readJson(origin, INBOX, { headers })) as {
          items: Notification[]
        }
      ).items,
    dismiss: async id => {
      await send('PUT', `/me/notifications/${id}/dismissed`)
    },
    decline: async id => {
      await send('POST', `/relationship-requests/${id}/decline`)
    },
    accept: async id => {
      await send('POST', `/relationship-requests/${id}/accept`)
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

/** Scrolls the page to its end and keeps it there while its last cards lay out. */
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

/** Files the frames `watchLeaving` recorded, and checks the card below in them. */
async function cardBelowMoved(inbox: Inbox, what: string): Promise<void> {
  const frames = await leavingFrames(inbox.session.web)
  writeFileSync(
    inbox.ctx.artifact(`${what}-samples.log`),
    [
      'ms, leaving card box height, next card top, next card top in the page',
      ...frames.map(frame =>
        frame.map(value => Math.round(value * 10) / 10).join(', ')
      )
    ].join('\n') + '\n'
  )
  movedWithLeaving(frames, what)
}

async function inboxChanges(ctx: HarnessContext): Promise<void> {
  const person = await reader(ctx, 'small')
  const listed = await person.pending()
  expect(listed).has.length(3)
  const upload = listed.find(item => item.type === RECORDING_UPLOAD)!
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
    await until(READING_ON)
    await sleep(1500)
    await check('end-refused', async () => {
      await answers([{ url: 'cursor=', how: 'refuse' }])
      await until('[data-testid="paged-list-end-failed"]')
    })
    await answers([{ url: 'cursor=', how: 'hold' }])
    const refused = await scrolled(inbox)
    await check('end-tried-again', async () => {
      await m.tapOn({ text: '^Retry$' })
      await until('[data-testid="paged-list-end-failed"]', true)
    })
    // The spinner keeps Retry's height, so nothing moves under the reader.
    expect(await scrolled(inbox), 'the page after Retry').deep.equals(refused)
    await check(
      'page-lands',
      async () => {
        await answers([])
        await until(READING_ON, true)
      },
      ...LANDS_PLAIN
    )
    const { left, height } = await scrolled(inbox)
    expect(left, 'rows landed below').above(height)

    // 6. Dismissed one by one, to the empty line.
    await tapMode('Pending')
    await until(row(upload.requestId))
    await m.waitForAnimationToEnd()
    await watchLeaving(
      session.web,
      row(upload.requestId),
      row(stays.requestId),
      6000
    )
    await dismissFirst(inbox, 'dismiss', upload.requestId, async () => {
      await until(row(upload.requestId), true)
    })
    await cardBelowMoved(inbox, 'dismiss')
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

/** A device approval that waits to be decided, made of another notice. */
const approvalLike = (notice: Notification): Notification => ({
  ...notice,
  id: 'evt_approval',
  requestId: 'clk_approval',
  type: CHAT_DEVICE_APPROVAL,
  title: 'A new device wants to use your chats',
  description: 'Demo phone asks to be linked.',
  status: 'pending',
  canAct: true
})

const APPROVAL_WORDS: Accepted = {
  elements: [
    'Loading…',
    'The server answered 503',
    'Try again',
    'settings-pill-button',
    'Open this request on a device already approved for chat.'
  ],
  kinds: IN_PLACE,
  why: 'the words inside the approval’s actions'
}

/**
 * Mason's mocks answer the approvals' read with `links`, the reader's age as
 * an adult's, and `url` with `body`. The first pattern that fits answers, so
 * the links' come before the rest.
 */
async function mockApprovals(
  m: WebSession['m'],
  links: object,
  url: string,
  body: unknown
): Promise<void> {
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
  await m.mockNetwork({ url, method: 'GET', response: json(200, body) })
}

/**
 * 7. A device approval's card above another, in the app opened afresh: this
 * browser waits 2 s before it first reads the approvals, holds no chat keys,
 * and is answered by Mason's mocks.
 */
async function approvalCard(inbox: Inbox, below: Notification): Promise<void> {
  const { ctx, session, answers, check, until } = inbox
  const { m } = session
  const approval = approvalLike(below)
  const mocks = async (links: object): Promise<void> => {
    await mockApprovals(m, links, '*/api/v1/me/notifications', {
      items: [approval, below],
      hasPending: true,
      nextCursor: null
    })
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
    APPROVAL_WORDS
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
    APPROVAL_WORDS
  )
  expect(await height(), 'shrunk to one line').below(refused - 20)
  await m.clearNetworkMocks()
}

const part = (name: string): string => `[data-testid="notice-${name}"]`

/**
 * One notice, opened by its address: its loading line gives way to it, an
 * answer is refused and then taken, and a device approval's block grows,
 * collapses with a failed read and grows open again.
 */
async function singleNotice(ctx: HarnessContext): Promise<void> {
  const person = await reader(ctx, 'paged')
  const [invitation] = await person.pending()
  expect(invitation.canAct).equals(true)
  await clearSignInLimits(ctx)
  const session = await ctx.browser(PHONE_WINDOW)
  const inbox = inboxOf(ctx, session)
  const { answers, check, says, until } = inbox
  const { m } = session
  await m.openLink({ link: `${ctx.stack.origin}/` })
  await ctx.signIn('paged', m)
  await m.assertVisible({ text: 'Account, .*', timeout: 60000 })
  await hideScrollbar(session)

  const steps = async (): Promise<void> => {
    // 1. A slow read, let go. The address changes under the app, as a Back
    // does, so the page goes on holding what it reads.
    await answers([
      { url: `/me/notifications/${invitation.requestId}$`, how: 'hold' }
    ])
    await session.web.evaluate((id: string) => {
      window.history.pushState({}, '', `/notifications/${id}`)
      window.dispatchEvent(new PopStateEvent('popstate'))
    }, invitation.requestId)
    await says('Loading invitation…')
    await m.waitForAnimationToEnd()
    await check('notice-loads', async () => {
      await answers([])
      await until(part('answers'))
    })

    // 2. An answer the server refuses, then one it takes.
    const answering = 'Somebody is answering this now.'
    await m.mockNetwork({
      url: '*/api/v1/relationship-requests/*/accept',
      method: 'POST',
      response: json(409, { code: 'conflict', message: answering })
    })
    await check(
      'answer-refused',
      async () => {
        await m.tapOn({ text: '^Accept invitation$' })
        await until(part('error'))
        await says(answering)
      },
      PRESSED
    )
    await m.clearNetworkMocks()
    await check(
      'answered',
      async () => {
        await m.tapOn({ text: '^Accept invitation$' })
        await until(part('answers'), true)
        await until(part('until'), true)
        await until(part('error'), true)
        await says('Accepted')
      },
      PRESSED
    )

    // 3. A device approval, in the app opened afresh: see `approvalCard`.
    const approval = approvalLike(invitation)
    const read = `/me/notifications/${approval.requestId}`
    const mocks = async (links: object): Promise<void> => {
      await mockApprovals(m, links, `*/api/v1${read}`, approval)
    }
    await mocks(json(503, {}))
    await m.openLink({
      link: `${ctx.stack.origin}/notifications/${approval.requestId}`
    })
    await answers([{ url: LINKS, how: 'hold' }])
    await hideScrollbar(session)
    await until(part('approval'))
    await sleep(2500)
    await check(
      'approval-refused',
      async () => {
        await answers([])
        await until(`${part('approval')} [role="button"]`)
      },
      APPROVAL_WORDS
    )
    // Its Retry reads the approvals, and then the notice, which fails.
    await m.clearNetworkMocks()
    await mocks(json(200, []))
    await answers([{ url: `${read}$`, how: 'refuse' }])
    await check(
      'notice-read-refused',
      async () => {
        await m.tapOn({ css: `${part('approval')} [role="button"]` })
        await until(part('approval'), true)
        await until(part('error'))
      },
      APPROVAL_WORDS
    )
    await answers([])
    await check('notice-read-again', async () => {
      await m.tapOn({ text: '^Retry invitation$' })
      await until(part('approval'))
      await until(part('error'), true)
    })
    await m.clearNetworkMocks()
  }
  await recordScreen(m, ctx.runDir, 'single-notice-motion', steps)
  await session.close()
}

const LONG =
  'Somebody else is answering this invitation at this very moment, so your answer was not taken. Read it again before you answer.'

/** The top of the button that says `label`. */
async function topOf({ web }: WebSession, label: string): Promise<number> {
  return await web.evaluate(
    (wanted: string) =>
      [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid="settings-pill-button"]'
        )
      ]
        .find(node => node.textContent === wanted)!
        .getBoundingClientRect().top,
    label
  )
}

/** How much showed of the button that was at `top`, in every sampled frame. */
function buttonShown(samples: MotionSamples, top: number): number[] {
  return [...seriesOf(samples)]
    .filter(
      ([id, boxes]) =>
        samples.tracks[id].label === 'settings-pill-button' &&
        boxes[0] !== undefined &&
        Math.abs(boxes[0][1] - top) < 1
    )
    .flatMap(([, boxes]) => boxes.map(box => (box === undefined ? 0 : box[5])))
}

/** The button that was at `top` was never cut off. */
function stayedWhole(samples: MotionSamples, top: number, what: string): void {
  const shown = buttonShown(samples, top)
  expect(shown.length, `${what}: frames of it`).above(30)
  expect(Math.min(...shown), `${what}: the least of it that showed`).above(0.99)
}

/**
 * One notice whose reader may no longer read it: opened slowly, taken away
 * with the next read, and back with Retry. Its buttons fade with the rest.
 * `other` is a notice to answer elsewhere, which has the page read again.
 */
async function readerRefused(
  inbox: Inbox,
  name: string,
  id: string,
  other: () => Promise<void>
): Promise<void> {
  const { answers, check, says, session, until } = inbox
  const { m, web } = session
  const read = `/me/notifications/${id}`
  await answers([{ url: `${read}$`, how: 'hold' }])
  await web.evaluate((to: string) => {
    window.history.pushState({}, '', to)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, `/notifications/${id}`)
  await says('Loading invitation…')
  await m.waitForAnimationToEnd()
  await check(`${name}-loads`, async () => {
    await answers([])
    await until(part('answers'))
  })
  const refused = 'You may no longer read this invitation.'
  await m.mockNetwork({
    url: `*/api/v1${read}`,
    method: 'GET',
    response: json(403, { code: 'forbidden', message: refused })
  })
  await check(`${name}-forbidden`, async () => {
    await other()
    await until(part('answers'), true)
    await says(refused)
  })
  await m.clearNetworkMocks()
  await check(`${name}-back`, async () => {
    await m.tapOn({ text: '^Retry invitation$' })
    await until(part('answers'))
    await until(part('error'), true)
  })
}

/**
 * An open error whose words change for longer ones and for shorter ones, on
 * the list and on one notice: what is below moves with their height, and an
 * answer refused again leaves it open, as does a read the bell asks for. An
 * answer that is taken closes the list's. The
 * last card gone, the list says that none is left once Retry closes the
 * reason. As the notice's saved line opens above its buttons, none of them is cut off.
 * Then `readerRefused`. The list's closing, its last card and `readerRefused`
 * run under Reduce Motion too.
 */
async function errorWords(ctx: HarnessContext): Promise<void> {
  const person = await reader(ctx, 'paged')
  const [asked, other, third, fourth, fifth] = await person.pending()
  expect(
    [asked, other, third, fourth, fifth].map(({ canAct }) => canAct)
  ).deep.equals([true, true, true, true, true])
  await clearSignInLimits(ctx)
  const session = await ctx.browser(PHONE_WINDOW)
  const inbox = inboxOf(ctx, session)
  const { answers, check, says, until } = inbox
  const { m, web } = session
  const refuseAccept = async (message: string): Promise<void> => {
    await m.clearNetworkMocks()
    await m.mockNetwork({
      url: '*/api/v1/relationship-requests/*/accept',
      method: 'POST',
      response: json(409, { code: 'conflict', message })
    })
  }
  const accept = `${row(asked.requestId)} [data-testid="notification-accept"]`
  /** Has Accept taken, in the page alone, with the list's error open. */
  const listErrorCloses = async (label: string): Promise<void> => {
    await m.clearNetworkMocks()
    await m.mockNetwork({
      url: '*/api/v1/relationship-requests/*/accept',
      method: 'POST',
      response: json(200, { id: asked.requestId, status: 'accepted' })
    })
    await check(
      label,
      async () => {
        await m.tapOn({ css: accept })
        await until('[data-testid="notifications-error"]', true)
      },
      PRESSED
    )
    await m.clearNetworkMocks()
  }
  /**
   * Pending's one card, answered by somebody else first: it collapses while
   * the reason opens above it, and the empty line opens in its place. Retry
   * closes the reason. `open` opens the page.
   */
  const lastCardGoes = async (
    label: string,
    open: () => Promise<unknown>
  ): Promise<void> => {
    const pendingIs = async (items: Notification[]): Promise<void> => {
      await m.mockNetwork({
        url: `*${INBOX}`,
        method: 'GET',
        response: json(200, {
          items,
          hasPending: items.length > 0,
          nextCursor: null
        })
      })
    }
    const error = '[data-testid="notifications-error"]'
    const why = 'Somebody else already declined this.'
    await m.clearNetworkMocks()
    await m.mockNetwork({
      url: '*/api/v1/relationship-requests/*/accept',
      method: 'POST',
      response: json(200, { id: asked.requestId, status: 'declined' })
    })
    await pendingIs([asked])
    await open()
    await until(row(asked.requestId))
    await until(row(fourth.requestId), true)
    await hideScrollbar(session)
    await m.waitForAnimationToEnd()
    await check(
      `${label}-goes`,
      async () => {
        await m.tapOn({ css: accept })
        await says(why)
        await until(row(asked.requestId), true)
        await says(NONE)
      },
      PRESSED,
      HEADER_DOT
    )
    await says(why)
    await m.clearNetworkMocks()
    await pendingIs([])
    await check(
      `${label}-retried`,
      async () => {
        await m.tapOn({ text: '^Retry notifications$' })
        await until(error, true)
        await says(NONE)
      },
      HEADER_DOT
    )
    await m.clearNetworkMocks()
  }
  const height = async (): Promise<number> =>
    await web.evaluate(
      () =>
        document
          .querySelector('[data-testid="error-words"]')!
          .getBoundingClientRect().height
    )
  await m.openLink({ link: `${ctx.stack.origin}/` })
  await ctx.signIn('paged', m)
  await m.assertVisible({ text: 'Account, .*', timeout: 60000 })

  const steps = async (): Promise<void> => {
    // 1. The list: a refresh that failed, then an answer refused, twice.
    await m.openLink({ link: `${ctx.stack.origin}/notifications` })
    await until(row(asked.requestId))
    await hideScrollbar(session)
    await m.waitForAnimationToEnd()
    await answers([{ url: INBOX_READ, how: 'refuse' }])
    // Answered elsewhere: the bell has the list read again.
    await person.decline(other.requestId)
    await says('The server answered 503')
    await m.waitForAnimationToEnd()
    const short = await height()
    await refuseAccept(LONG)
    await check(
      'list-longer-words',
      async () => {
        await m.tapOn({ css: accept })
        await says(LONG)
      },
      PRESSED
    )
    expect(await height(), 'grown to the longer words').above(short + 15)
    await refuseAccept('Not now.')
    await check(
      'list-shorter-words',
      async () => {
        await m.tapOn({ css: accept })
        await says('Not now.')
      },
      PRESSED
    )
    expect(await height(), 'shrunk to the shorter words').closeTo(short, 1)

    // With no failed read behind it, a refusal is all that holds it open.
    await answers([])
    await m.tapOn({ text: '^Retry notifications$' })
    await until('[data-testid="notifications-error"]', true)
    await m.tapOn({ css: accept })
    await says('Not now.')
    // The bell has the list read again, and the refusal is still to be read.
    await until(row(third.requestId))
    await person.decline(third.requestId)
    await until(row(third.requestId), true)
    await m.waitForAnimationToEnd()
    await says('Not now.')
    const listRetry = await topOf(session, 'Retry notifications')
    await refuseAccept(LONG)
    stayedWhole(
      await check(
        'list-refused-again',
        async () => {
          await m.tapOn({ css: accept })
          await says(LONG)
        },
        PRESSED
      ),
      listRetry,
      'the list’s Retry'
    )
    await listErrorCloses('list-error-ends')
    await lastCardGoes(
      'last-card',
      async () =>
        await m.openLink({ link: `${ctx.stack.origin}/notifications` })
    )

    // 2. One notice: an answer refused, then its Retry with other words.
    await refuseAccept(LONG)
    await m.openLink({
      link: `${ctx.stack.origin}/notifications/${asked.requestId}`
    })
    await until(part('answers'))
    await hideScrollbar(session)
    await m.waitForAnimationToEnd()
    await m.tapOn({ text: '^Accept invitation$' })
    await says(LONG)
    await m.waitForAnimationToEnd()
    const long = await height()
    // Refused again, for shorter words and for longer ones.
    for (const [label, words] of [
      ['notice-refused-shorter', 'Not now.'],
      ['notice-refused-longer', LONG]
    ]) {
      const retry = await topOf(session, 'Retry invitation')
      await refuseAccept(words)
      stayedWhole(
        await check(
          label,
          async () => {
            await m.tapOn({ text: '^Accept invitation$' })
            await says(words)
          },
          PRESSED
        ),
        retry,
        `${label}: Retry`
      )
    }
    const top = await topOf(session, 'Decline invitation')
    await answers([
      { url: `/me/notifications/${asked.requestId}$`, how: 'refuse' }
    ])
    const samples = await check('notice-shorter-words', async () => {
      await m.tapOn({ text: '^Retry invitation$' })
      await until(part('saved'))
      await says('The server answered 503')
    })
    expect(await height(), 'shrunk to the shorter words').below(long - 15)
    stayedWhole(samples, top, 'Decline')
    await answers([])
    await check('notice-error-ends', async () => {
      await m.tapOn({ text: '^Retry invitation$' })
      await until(part('error'), true)
      await until(part('saved'), true)
    })
    await m.clearNetworkMocks()

    // 3. The reader refused, with motion and with less of it.
    await m.openLink({ link: `${ctx.stack.origin}/notifications` })
    await until(row(asked.requestId))
    await hideScrollbar(session)
    await readerRefused(inbox, 'notice', asked.requestId, async () => {
      await person.decline(fifth.requestId)
    })
    await openReduced(m, web, ctx.stack.origin, '/notifications')
    await until(row(asked.requestId))
    await hideScrollbar(session)
    await refuseAccept('Not now.')
    await m.tapOn({ css: accept })
    await says('Not now.')
    await m.waitForAnimationToEnd()
    await listErrorCloses('reduced-list-error-ends')
    await readerRefused(inbox, 'reduced-notice', asked.requestId, async () => {
      await person.decline(fourth.requestId)
    })
    await lastCardGoes('reduced-last-card', async () => {
      await openReduced(m, web, ctx.stack.origin, '/notifications')
    })
  }
  await recordScreen(m, ctx.runDir, 'error-words-motion', steps)
  await session.close()
}

/** What one frame showed of the page while its list was changed. */
interface PlaceFrame {
  /** When it was drawn, in milliseconds. */
  time: number
  /** How far the page was scrolled. */
  at: number
  /** How far its own title reached below the header, in points. */
  below: number
  /** How opaque the header's copy of it was. */
  copy: number
  /** The least height the list was held at; 0 while it was not. */
  held: number
  /** The presses since the frame before. */
  presses: number
}

/** Every frame's place and titles from `act` until `ms` after it. */
async function placesDuring(
  { web }: WebSession,
  act: () => Promise<void>,
  ms: number
): Promise<PlaceFrame[]> {
  await web.evaluate(() => {
    const title = document.querySelector<HTMLElement>('[role="heading"]')!
    const header = document.querySelector('[data-testid="app-header"]')!
    let scroller: HTMLElement | null = title
    while (
      scroller !== null &&
      !/auto|scroll/.test(getComputedStyle(scroller).overflowY)
    )
      scroller = scroller.parentElement
    const seen: unknown[] = []
    let presses = 0
    const pressed = (): void => {
      presses++
    }
    document.addEventListener('click', pressed, true)
    Object.assign(window, { placesSeen: seen })
    const look = (): void => {
      if ((window as any).placesSeen !== seen) {
        document.removeEventListener('click', pressed, true)
        return
      }
      const list = document.querySelector('[data-testid="notifications-held"]')!
      // `auto` while nothing is held.
      const least = Number.parseFloat(getComputedStyle(list).minHeight)
      seen.push({
        time: performance.now(),
        at: scroller!.scrollTop,
        below:
          title.getBoundingClientRect().bottom -
          header.getBoundingClientRect().bottom,
        copy: Number(
          getComputedStyle(document.querySelector('#headerHandoff')!).opacity
        ),
        held: Number.isNaN(least) ? 0 : least,
        presses
      })
      presses = 0
      requestAnimationFrame(look)
    }
    look()
  })
  await act()
  await sleep(ms)
  return await web.evaluate(() => {
    const seen = (window as any).placesSeen as PlaceFrame[]
    Object.assign(window, { placesSeen: undefined })
    return seen
  })
}

/** At rest: the page let go of, and its title in one place only. */
function atRest(frames: PlaceFrame[], at: number, what: string): void {
  const last = frames.at(-1)!
  expect(frames.length, `${what}: frames`).above(30)
  expect(last.at, `${what}: its place at rest`).closeTo(at, 1)
  expect(last.held, `${what}: held at rest`).equals(0)
  if (at === 0) {
    expect(last.below, `${what}: the page’s own title`).above(0)
    expect(last.copy, `${what}: the header’s copy`).equals(0)
  } else {
    expect(last.below, `${what}: the page’s own title`).most(0)
    expect(last.copy, `${what}: the header’s copy`).above(0)
  }
}

/** The page stood still in every frame. */
function stayed(frames: PlaceFrame[], at: number, what: string): void {
  atRest(frames, at, what)
  for (const frame of frames)
    expect(frame.at, `${what}: its place`).closeTo(at, 1)
}

/** The page eased from `from` to its top, and never said its title twice. */
function easedToTop(
  frames: PlaceFrame[],
  from: number,
  reduced: boolean,
  what: string
): void {
  atRest(frames, 0, what)
  expect(frames[0].at, `${what}: its place before`).closeTo(from, 1)
  const moves = frames.slice(1).map(({ at }, index) => frames[index].at - at)
  expect(Math.min(...moves), `${what}: it never goes back down`).least(-0.5)
  // Under Reduce Motion it takes 120 ms rather than 220: fewer, longer steps.
  expect(Math.max(...moves), `${what}: its longest step`).most(
    from * (reduced ? 0.75 : 0.5)
  )
  expect(
    moves.filter(move => move > 0).length,
    `${what}: the frames it moved in`
  ).least(reduced ? 3 : 4)
  // The copy is drawn a frame after the scroll it follows, and no later.
  const twice = frames.map(({ below, copy }) => below > 20 && copy > 0.5)
  expect(
    twice.some((both, index) => both && twice[index + 1]),
    `${what}: both titles in two frames running`
  ).equals(false)
}

/**
 * A list changed on a page that is scrolled a little: one title, and no jump,
 * with the lists long, empty, refused, and pressed one straight after another.
 */
async function changesWhileScrolled(
  ctx: HarnessContext,
  reduced: boolean
): Promise<void> {
  const name = reduced ? 'reduced-motion' : 'motion'
  const session = await ctx.browser(PHONE_WINDOW)
  const { m, web } = session
  const { says, until, answers } = inboxOf(ctx, session)
  const rows = '[data-testid^="notification-row-"]'
  const error = '[data-testid="notifications-error"]'
  const nothingSent = 'No sent invitations are waiting for approval.'
  const seen: Record<string, PlaceFrame[]> = {}
  const during = async (
    what: string,
    act: () => Promise<void>
  ): Promise<PlaceFrame[]> => {
    seen[what] = await placesDuring(session, act, 1500)
    writeFileSync(
      ctx.artifact(`notifications-places-${name}.json`),
      JSON.stringify(seen)
    )
    return seen[what]
  }
  /** Notifications opened anew, with no list read before but Pending. */
  const open = async (): Promise<void> => {
    if (reduced) await openReduced(m, web, ctx.stack.origin, '/notifications')
    else await m.openLink({ link: `${ctx.stack.origin}/notifications` })
    await until(rows)
    await hideScrollbar(session)
    await m.waitForAnimationToEnd()
  }
  /** The title goes under the header; the pills stay clear of it. */
  const scrollDown = async (): Promise<number> => {
    const down = await web.evaluate(() => {
      const pill = [
        ...document.querySelectorAll<HTMLElement>('[role="button"]')
      ].find(node => node.textContent === 'History')!
      const header = document.querySelector('[data-testid="app-header"]')!
      let at: HTMLElement | null = pill
      while (at !== null && !/auto|scroll/.test(getComputedStyle(at).overflowY))
        at = at.parentElement
      at!.scrollTop +=
        pill.getBoundingClientRect().top -
        header.getBoundingClientRect().bottom -
        8
      return at!.scrollTop
    })
    expect(down, 'the page scrolled').above(20)
    await sleep(500)
    return down
  }
  /** Presses the pills one straight after another, not waiting for a list. */
  const pressFast = async (...labels: string[]): Promise<void> => {
    const points = await web.evaluate(
      (wanted: string[]) =>
        wanted.map(label => {
          const box = [
            ...document.querySelectorAll<HTMLElement>('[role="button"]')
          ]
            .find(node => node.textContent === label)!
            .getBoundingClientRect()
          return `${Math.round(box.left + box.width / 2)},${Math.round(box.top + box.height / 2)}`
        }),
      labels
    )
    for (const point of points)
      await m.tapOn({ point, retryTapIfNoChange: false })
  }

  await m.openLink({ link: `${ctx.stack.origin}/` })
  await ctx.signIn('small', m)
  await m.assertVisible({ text: 'Account, .*', timeout: 60000 })
  const steps = async (): Promise<void> => {
    // History is longer than the window: the page stays where it is.
    await open()
    let down = await scrollDown()
    stayed(
      await during('history', async () => {
        await m.tapOn({ text: '^History$' })
        await until(rows)
      }),
      down,
      'History'
    )

    // Sent has nothing in it: the page eases to its top.
    easedToTop(
      await during('sent', async () => {
        await m.tapOn({ text: '^Sent$' })
        await says(nothingSent)
      }),
      down,
      reduced,
      'Sent'
    )
    await ctx.checkpoint(
      `sent-at-its-top-${name}`,
      { expect: [{ text: 'Sent' }] },
      m
    )

    // Sent cannot be read: the page is let go of, and eases to its top.
    await open()
    down = await scrollDown()
    await answers([{ url: 'sent=1', how: 'refuse' }])
    easedToTop(
      await during('sent-refused', async () => {
        await m.tapOn({ text: '^Sent$' })
        await until(error)
      }),
      down,
      reduced,
      'Sent, refused'
    )
    await answers([])
    await m.tapOn({ text: '^Retry notifications$' })
    await until(error, true)
    await says(nothingSent)

    // All three, one after another, while Sent is still being read: the page
    // is held through them, and stays where it is.
    await open()
    down = await scrollDown()
    await answers([{ url: 'sent=1', how: 'hold' }])
    const three = await during('three-fast', async () => {
      await pressFast('History', 'Sent', 'Pending')
      await until(rows)
    })
    await answers([])
    expect(
      three.reduce((sum, { presses }) => sum + presses, 0),
      'the presses that landed'
    ).equals(3)
    stayed(three, down, 'three lists, fast')

    // Taken back at once, while both pills still ease: the second press
    // counts, and the page never goes on to History. Only Pending dismisses.
    const back = await during('there-and-back', async () => {
      await pressFast('History', 'Pending')
      await says('Dismiss')
    })
    expect(
      back.reduce((sum, { presses }) => sum + presses, 0),
      'the presses that landed'
    ).equals(2)
    stayed(back, down, 'History, taken back')
    await says('Dismiss')

    // And ending on the empty one: it eases once, to its top.
    easedToTop(
      await during('three-fast-to-sent', async () => {
        await pressFast('History', 'Pending', 'Sent')
        await says(nothingSent)
      }),
      down,
      reduced,
      'three lists, fast, to Sent'
    )
  }
  await recordScreen(
    m,
    ctx.runDir,
    `notifications-change-while-scrolled-${name}`,
    steps
  )
  await session.close()
}

async function changeWhileScrolled(ctx: HarnessContext): Promise<void> {
  await ctx.fixture('pending-history')
  await clearSignInLimits(ctx)
  await changesWhileScrolled(ctx, false)
  await changesWhileScrolled(ctx, true)
}

/**
 * Invitations accepted elsewhere, which leave the list as it is read again:
 * the first with the page at its top, the next as the reader scrolls on.
 */
async function acceptedCard(ctx: HarnessContext): Promise<void> {
  const person = await reader(ctx, 'paged')
  const [first, second, third] = await person.pending()
  await clearSignInLimits(ctx)
  const session = await ctx.browser(PHONE_WINDOW)
  const inbox = inboxOf(ctx, session)
  const { until } = inbox
  const { m, web } = session
  await m.openLink({ link: `${ctx.stack.origin}/` })
  await ctx.signIn('paged', m)
  await m.openLink({ link: `${ctx.stack.origin}/notifications` })
  await until(row(first.requestId))
  await hideScrollbar(session)
  await sleep(1500)
  await recordScreen(m, ctx.runDir, 'accepted-card', async () => {
    await watchLeaving(web, row(first.requestId), row(second.requestId), 9000)
    await person.accept(first.requestId)
    await until(row(first.requestId), true)
    await sleep(1000)
    await cardBelowMoved(inbox, 'accept')

    await watchLeaving(web, row(second.requestId), row(third.requestId), 9000)
    // On by 120 px, from the frame the page starts to get shorter.
    await web.evaluate((css: string) => {
      let at: HTMLElement | null = document.querySelector(css)
      while (at !== null && !/auto|scroll/.test(getComputedStyle(at).overflowY))
        at = at.parentElement
      const page = at!
      page.scrollTop = 40
      const { scrollHeight } = page
      const strays: number[] = []
      ;(window as unknown as { __strays: number[] }).__strays = strays
      let began = 0
      let put = page.scrollTop
      const step = (now: number): void => {
        if (Math.abs(page.scrollTop - put) > 1)
          strays.push(page.scrollTop - put)
        if (began === 0 && page.scrollHeight < scrollHeight - 1) began = now
        if (began > 0) page.scrollTop = 40 + Math.min(120, (now - began) / 2)
        put = page.scrollTop
        if (began === 0 || now - began < 1000) requestAnimationFrame(step)
      }
      requestAnimationFrame(step)
    }, row(second.requestId))
    await person.accept(second.requestId)
    await until(row(second.requestId), true)
    await sleep(1200)
    await cardBelowMoved(inbox, 'accept-scrolled')
    const { strays, top } = await web.evaluate((css: string) => {
      let at: HTMLElement | null = document.querySelector(css)
      while (at !== null && !/auto|scroll/.test(getComputedStyle(at).overflowY))
        at = at.parentElement
      return {
        strays: (window as unknown as { __strays: number[] }).__strays,
        top: at!.scrollTop
      }
    }, row(third.requestId))
    expect(strays, 'the page goes where the scroll takes it').deep.equals([])
    expect(top).closeTo(160, 1)
  })
  const left = (await person.pending()).map(item => item.requestId)
  expect(left).not.includes(first.requestId)
  expect(left).not.includes(second.requestId)
  await session.close()
}

export default defineHarness({
  id: 'app-shell/notifications/inbox-motion',
  title: 'Everything on Notifications that changes on screen eases',
  kind: 'e2e',
  covers: [
    'src/app/screens/NotificationsScreen.tsx',
    'src/app/components/EasedButton.tsx',
    'src/app/components/HeldWidth.tsx',
    'src/app/components/useHeldPage.ts',
    'src/app/components/MovingCardList.tsx',
    'src/app/components/PagedList.tsx',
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
  scenarios: {
    'accepted-card': acceptedCard,
    'change-while-scrolled': changeWhileScrolled,
    'error-words': errorWords,
    'inbox-changes': inboxChanges,
    'single-notice': singleNotice
  }
})
