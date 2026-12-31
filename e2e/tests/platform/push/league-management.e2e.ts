import { readFileSync } from 'node:fs'

import { expect } from 'chai'

import { pageFor, REQUEST_HOLD_GAP } from '../../../core/masonGap'
import {
  checkMotion,
  type MotionReport,
  type MotionSamples
} from '../../../core/motion'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import type { HTTPRequest } from '../../../core/web'
import { exists } from '../../../core/webReads'
import { stableGolden } from '../../../rigs/platform/groupPages'
import {
  type CapturedPush,
  capturedPushes,
  pushBody,
  pushesTo
} from '../../../rigs/push/captured'
import {
  clientFor,
  pause,
  registerElsewhere,
  registrationWhere,
  until
} from '../../../rigs/push/pushWorld'
import {
  answerAsk,
  ASK_TITLE,
  askAfter,
  askGone,
  askText,
  checked,
  flip,
  follows,
  keptFor,
  LEAGUE_MANAGEMENT,
  open,
  openAccount,
  pageText,
  pathOf,
  PHONE,
  pushBrowser,
  setNotifications,
  signedIn,
  TALL
} from '../../../rigs/push/webPush'

/** A notification's time stamp ("Dec 3, 2026, 9:23 AM"): the clock it was made at. */
const STAMPED = [/^[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2}\s?[AP]M$/]

/** A game's day and time in the umpire schedule ("Dec 5, 2:00 am"): days from the seed. */
const SCHEDULED = [/^[A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2}\s?[ap]m$/i]

/** `text` as a pattern that matches it literally. */
const escaped = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Umpire Management Notifications in the finished web app (N5–N7 of the
 * notifications plan), in a browser of the run's own against the stack,
 * whose push capture takes every push the server sends. Each scenario seeds
 * its own league: `umpire-notices` (admin L, umpire B and guardian G1, games
 * in Pacific one and four days out) or `umpire-digest` (the same, with L's
 * digest on and the digest sweep run at D 10:01, D 10:20 and D+1 10:01 as
 * the primary would, D being Pacific's day at the seed, so a test needs no
 * clock of its own and runs at any hour). Every scenario
 * blocks until the harness can set the page's notification permission
 * ("lane 0: ctx.browser notification permission queued for the next shared
 * PR").
 */

const MISSING_SLOTS = 'Send notifications for missing slots'
const SIGN_UPS = 'Receive notifications when umpires sign up'
const WITHDRAWALS = 'Receive notifications when umpires withdraw'
const DAYS = '[data-testid="umpire-notifications-days"]'
const DAYS_CELL = 'grid-cell-umpire-notifications-days'
const DAYS_INPUT = 'grid-cell-input-umpire-notifications-days'

type Notice = 'umpireSignUp' | 'umpireWithdraw'

/**
 * `call`'s answer, or its failure said as the step `what` that failed: the
 * API's own words alone ("Not found") name no call. Keeps the status.
 */
async function step<T>(what: string, call: Promise<T>): Promise<T> {
  try {
    return await call
  } catch (error) {
    const status = (error as { status?: unknown } | null)?.status
    const failed = new Error(
      `${what}: ${error instanceof Error ? error.message : String(error)}${
        typeof status === 'number' ? ` (HTTP ${status})` : ''
      }`,
      { cause: error }
    )
    throw Object.assign(failed, { status })
  }
}

/** `who`'s notices of `type`, oldest first. */
async function noticesOf(
  ctx: HarnessContext,
  type: Notice,
  who: string
): Promise<Array<{ id: string; metadata: unknown }>> {
  const { rows } = await ctx.stack.control!.sql(
    `select id, metadata from notification_events
      where source_type = $1 and $2 = any(recorded_recipients)
      order by created_at, id`,
    [type, who]
  )
  return rows as Array<{ id: string; metadata: unknown }>
}

/** The league notices' pushes among `pushes`, or those for the notice `id`. */
function leaguePushes(pushes: CapturedPush[], id?: string): CapturedPush[] {
  return pushes.filter(push =>
    String(pushBody(push).tag).startsWith(
      id == null ? 'event:league:' : `event:league:${id}`
    )
  )
}

/** Exactly one push to `registration` for the notice `id`, and still one a moment later. */
async function onePush(
  ctx: HarnessContext,
  since: number,
  registration: string,
  id: string
): Promise<CapturedPush> {
  const read = async (): Promise<CapturedPush[]> =>
    leaguePushes(pushesTo(await capturedPushes(ctx, since), registration), id)
  try {
    await until(
      `a push for ${id}`,
      async () => ((await read()).length > 0 ? true : undefined),
      60000
    )
  } catch (error) {
    const all = await capturedPushes(ctx, since)
    const to = pushesTo(all, registration)
    throw new Error(
      `${String(error)}: the stack captured ${all.length} push(es) since the scenario began, ${to.length} to ${registration}`
    )
  }
  await pause(2000)
  const found = await read()
  expect(found, `pushes for ${id}`).length(1)
  return found[0]
}

/** What the row of notice `id` reads, or nothing while it is not listed. */
async function rowText(
  web: Awaited<ReturnType<typeof pushBrowser>>,
  id: string
): Promise<string> {
  return await web.web.evaluate((row: string) => {
    const node = document.querySelector<HTMLElement>(`[data-testid="${row}"]`)
    return node == null ? '' : node.innerText
  }, `notification-row-${id}`)
}

/**
 * L's Notifications, on `mode`, once `words` are on it, or in the row of
 * notice `id`: two notices can read the same.
 */
async function notifications(
  ctx: HarnessContext,
  web: Awaited<ReturnType<typeof pushBrowser>>,
  mode: 'Pending' | 'History',
  words: string,
  id?: string
): Promise<void> {
  await open(ctx, web, '/notifications')
  if (mode === 'History') await web.m.tapOn({ text: '^History$' })
  await until(
    id == null ? `${words} in ${mode}` : `${words} in ${mode}, as ${id}`,
    async () =>
      (id == null ? await pageText(web) : await rowText(web, id)).includes(
        words
      ),
    60000
  )
  // A list fades in, and a golden marks only what is drawn: a mark made in
  // its first frames would miss the dates and names to mask.
  await until(
    `${words} drawn in full`,
    async () => await drawnInFull(web, words),
    10000
  )
}

/** Whether a line with `words` is on the page with no fade left over it. */
async function drawnInFull(
  web: Awaited<ReturnType<typeof pushBrowser>>,
  words: string
): Promise<boolean> {
  return await web.web.evaluate(
    said =>
      Array.from(document.querySelectorAll('body *')).some(node => {
        if (node.children.length > 0) return false
        if (!String(node.textContent).includes(said)) return false
        for (let at: Element | null = node; at !== null; at = at.parentElement)
          if (Number(getComputedStyle(at).opacity) < 1) return false
        return true
      }),
    words
  )
}

/** What a save this spec refuses says. */
const REFUSED = 'The server is busy. Try again.'
/** What a number of days outside 1 to 30 is told. */
const RANGE = 'Choose 1 to 30 days'

/** Refuses the page's saves of its umpire notifications while `act` runs. */
async function refusingSaves(
  web: WebSession,
  act: () => Promise<void>
): Promise<void> {
  const intercept = (request: HTTPRequest): void => {
    if (request.isInterceptResolutionHandled()) return
    const save =
      request.method() === 'PUT' &&
      new URL(request.url()).pathname.endsWith('/umpire-notifications')
    const taken = save
      ? request.respond({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ code: 'unavailable', message: REFUSED })
        })
      : request.continue()
    // A request the page gave up is nobody's to answer.
    taken.catch(() => undefined)
  }
  const page = pageFor(web, REQUEST_HOLD_GAP)
  await page.setRequestInterception(true)
  page.on('request', intercept)
  try {
    await act()
  } finally {
    page.off('request', intercept)
    await page.setRequestInterception(false)
  }
}

/** Waits until the page does, or does not, say this as an error. */
async function alerts(
  web: WebSession,
  words: string,
  there: boolean
): Promise<void> {
  await web.page.waitForFunction(
    (said: string, wanted: boolean) =>
      [...document.querySelectorAll('[role="alert"]')].some(
        node => node.textContent === said
      ) === wanted,
    { timeout: 15000 },
    words,
    there
  )
}

const DAYS_NAME = 'Number of days prior to send notification'
/** The sizes Days is opened at: the smallest phone, where it had least room. */
const DAYS_SIZES = [
  { size: PHONE, at: '' },
  { size: { width: 320, height: 640 }, at: '-narrow' },
  { size: { width: 1280, height: 800 }, at: '-desktop' }
]

/** What moved or changed size in a report's frames, of the Days row and those under it. */
function moved(report: MotionReport): string[] {
  const { samples } = JSON.parse(readFileSync(report.report, 'utf8')) as {
    samples: MotionSamples
  }
  return [
    'umpire-notifications-days',
    DAYS_NAME,
    DAYS_CELL,
    DAYS_INPUT,
    'umpire-notifications-signUps',
    'umpire-notifications-withdrawals'
  ].flatMap(label => {
    const ids = Object.keys(samples.tracks).filter(
      id => samples.tracks[id].label === label
    )
    const boxes = samples.frames.flatMap(frame =>
      ids.flatMap(id => {
        const box = frame.boxes?.[id]
        return box === undefined ? [] : [box]
      })
    )
    if (boxes.length === 0) return [`${report.label}: ${label} never drawn`]
    return [0, 1, 2, 3].flatMap(side => {
      const values = boxes.map(box => box[side])
      const by = Math.max(...values) - Math.min(...values)
      return by < 1 ? [] : [`${report.label}: ${label} changed by ${by}`]
    })
  })
}

/**
 * What the umpire notifications screen refuses, under the motion check, with
 * motion on and with Reduce Motion: a save's line under the card, and the
 * words in the Days row, each come and gone. Days itself opens and shuts in
 * its place, moving nothing, at each size.
 */
async function refusalMotion(
  ctx: HarnessContext,
  path: string,
  ready: () => Promise<unknown>
): Promise<void> {
  const reports: MotionReport[] = []
  const shifted: string[] = []
  const settings = DAYS_SIZES.flatMap(each =>
    [false, true].map(reduced => ({ ...each, reduced }))
  )
  for (const { size, at, reduced } of settings) {
    await ready()
    const web = await ctx.browser(size, {
      reducedMotion: reduced,
      // Without it none of the page's requests are the spec's to answer.
      observeNetwork: true
    })
    await web.m.openLink({ link: ctx.stack.origin + '/' })
    await ctx.signIn('admin', web.m)
    await open(ctx, web, path)
    await until('the settings held', async () => await checked(web, SIGN_UPS))
    await web.m.waitForAnimationToEnd()
    const change = async (
      name: string,
      act: () => Promise<void>,
      still = false
    ): Promise<void> => {
      const report = await checkMotion(
        web.page,
        `${name}${at}${reduced ? '-reduced' : ''}`,
        act,
        {
          dir: ctx.artifact('motion'),
          reducedMotion: reduced,
          ignore: [
            // The shell's mark, for a notification that comes meanwhile.
            'notification-pending-dot',
            'Notifications',
            /^Account, /,
            /notifications waiting$/i,
            // With Reduce Motion the row's own box, which draws nothing, is
            // at its new height at once; what is in it fades.
            ...(reduced && !still ? ['umpire-notifications-days'] : [])
          ]
        }
      )
      reports.push(report)
      if (still) shifted.push(...moved(report))
    }
    if (size === PHONE) {
      await refusingSaves(web, async () => {
        await change('umpire-save-refused', async () => {
          await flip(web, SIGN_UPS)
          await alerts(web, REFUSED, true)
        })
      })
      await change('umpire-save-refusal-gone', async () => {
        await flip(web, SIGN_UPS)
        await alerts(web, REFUSED, false)
      })
    }
    const fieldGone = async (): Promise<void> => {
      await web.page.waitForFunction(
        (id: string) =>
          document.querySelector(`[data-testid="${id}"]`) === null,
        { timeout: 15000 },
        DAYS_INPUT
      )
    }
    await change(
      'umpire-days-opened',
      async () => {
        await web.m.tapOn({ id: DAYS_CELL })
        await web.page.waitForSelector(`[data-testid="${DAYS_INPUT}"]`)
      },
      true
    )
    await change(
      'umpire-days-shut',
      async () => {
        await web.m.inputText({ text: '12' })
        await web.m.pressKey({ key: 'Escape' })
        await fieldGone()
      },
      true
    )
    await web.m.tapOn({ id: DAYS_CELL })
    await web.m.tapOn({ id: DAYS_INPUT, timeout: 10000 })
    await web.page.evaluate((id: string) => {
      const input = document.querySelector(`[data-testid="${id}"]`)
      if (input instanceof HTMLInputElement) input.select()
    }, DAYS_INPUT)
    await web.m.inputText({ text: '31' })
    await web.m.waitForAnimationToEnd()
    await change('umpire-days-refused', async () => {
      await web.m.pressKey({ key: 'Enter' })
      await alerts(web, RANGE, true)
    })
    // Its name keeps the least width a setting's name does.
    expect(
      await web.page.evaluate((words: string) => {
        const name = [...document.querySelectorAll('div')].find(
          node => node.childElementCount === 0 && node.textContent === words
        )
        return name === undefined ? 0 : name.getBoundingClientRect().width
      }, DAYS_NAME),
      `the name of Days${at}`
    ).greaterThanOrEqual(120)
    await web.m.takeScreenshot(
      ctx.artifact(`umpire-days-refused${at}${reduced ? '-reduced' : ''}.png`)
    )
    await change('umpire-days-refusal-gone', async () => {
      await web.m.inputText({ text: '3' })
      await alerts(web, RANGE, false)
    })
    await web.m.pressKey({ key: 'Escape' })
  }
  await ctx.checkpoint('umpire-refusal-motion', {
    readBack: async () => {
      expect(
        reports.flatMap(report =>
          report.flags.map(flag => `${report.label}: ${flag.detail}`)
        ),
        'motion flags'
      ).deep.equals([])
      expect(shifted, 'moved by Days opening or shutting').deep.equals([])
      expect(
        reports.filter(report => !report.changed).map(report => report.label),
        'changes never seen'
      ).deep.equals([])
    }
  })
}

export default defineHarness({
  id: 'platform/push/league-management',
  title:
    "A league admin opts in to Umpire Management Notifications with the ask, gets one missing-umpires digest a day that opens the schedule on its first game, and hears of umpires' sign-ups and withdrawals, pushed only while League management is on",
  kind: 'e2e',
  covers: [
    'e2e/rigs/push/**',
    'src/app/push/**',
    'src/app/screens/NotificationsScreen.tsx',
    'src/app/umpires/UmpireNotificationsScreen.tsx',
    'src/app/web/sw.ts',
    'src/server/dev/fixtures/umpireNotices.ts',
    'src/server/notifications/**',
    'src/server/push/**',
    'src/server/routes/notifications.ts',
    'src/server/routes/umpires.ts',
    'src/server/umpires/notices.ts'
  ],
  stack: 'isolated',
  fixtures: ['umpire-notices', 'umpire-digest'],
  // The run's push queue has a fixed Valkey prefix: one at a time.
  exclusive: true,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: ['push-capture'],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 20,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    /** N5: L opts in with the ask, and Days refuses 31. */
    'umpire-opt-in-ask': async ctx => {
      const world = await ctx.fixture('umpire-notices')
      const admin = world.accounts.admin
      const league = world.ids.league
      const lClient = await clientFor(ctx, admin)
      const settings = async (): Promise<
        Awaited<ReturnType<typeof lClient.umpireNotifications>>
      > => await lClient.umpireNotifications(league)
      const web = await pushBrowser(ctx, 'prompt', PHONE)
      await signedIn(ctx, web, 'admin', 'prompt')
      await open(ctx, web, `/groups/league/${league}/settings`)
      expect((await keptFor(web, admin.userId)).asked).equals(null)
      await web.m.scrollUntilVisible({
        element: { id: 'umpire-send-me-notifications' },
        direction: 'DOWN',
        timeout: 60000
      })
      // The card's last row, under Enable Team Credits.
      expect(
        await web.web.evaluate(() => {
          const credits = document.querySelector(
            '[aria-label="Enable Team Credits"]'
          )
          const send = document.querySelector(
            '[data-testid="umpire-send-me-notifications"]'
          )
          if (credits == null || send == null) return false
          return (
            (credits.compareDocumentPosition(send) &
              Node.DOCUMENT_POSITION_FOLLOWING) !==
              0 &&
            // eslint-disable-next-line @typescript-eslint/prefer-optional-chain -- sucrase turns ?. into a helper the page lacks
            send.parentElement != null &&
            send.parentElement.lastElementChild === send
          )
        })
      ).equals(true)
      await web.m.tapOn({ id: 'umpire-send-me-notifications' })
      await until(
        'Umpire Management Notifications',
        async () =>
          (await pathOf(web)) ===
            `/groups/league/${league}/umpire-notifications` &&
          (await pageText(web)).includes('Umpire Management Notifications') &&
          (await exists(web, `[data-testid="${DAYS_CELL}"]`)),
        60000
      )
      const gated = async (): Promise<string | null> =>
        await web.web.evaluate((css: string) => {
          const cell = document.querySelector(css)
          return cell == null ? null : cell.getAttribute('aria-disabled')
        }, DAYS)
      const days = async (): Promise<string | null> =>
        await web.web.evaluate((id: string) => {
          const cell = document.querySelector(`[data-testid="${id}"]`)
          return cell == null ? null : cell.textContent
        }, DAYS_CELL)
      // Days reads 7, greyed out until missing slots is on.
      await ctx.checkpoint('umpire-notifications-screen', {
        expect: [
          { text: 'Umpire Management Notifications' },
          { text: MISSING_SLOTS },
          { text: SIGN_UPS },
          { text: WITHDRAWALS }
        ],
        readBack: async () => {
          expect(await days()).equals('7')
          expect(await gated()).equals('true')
          for (const label of [MISSING_SLOTS, SIGN_UPS, WITHDRAWALS])
            expect(await checked(web, label), label).equals(false)
        },
        golden: await stableGolden(web, world.nonce)
      })
      await flip(web, MISSING_SLOTS)
      const said = await askText(web)
      expect(said).contains(ASK_TITLE).and.contains('Continue')
      // The browser's own question, answered Allow.
      await setNotifications(ctx, web, 'granted')
      await answerAsk(web, 'continue')
      await askGone(web)
      await until(
        'missingSlots saved',
        async () => (await settings()).missingSlots
      )
      await until('Days active', async () => (await gated()) !== 'true')
      // The browser's first ask turns all three switches on.
      const registered = await registrationWhere(
        ctx,
        admin.userId,
        'web',
        'L’s registration with League management on',
        found => found.league_management
      )
      expect([registered.messages, registered.rsvp_events]).deep.equals([
        true,
        true
      ])

      // 31 is refused and saves nothing; 1 saves.
      const typeDays = async (value: string): Promise<void> => {
        const editing = await exists(web, `[data-testid="${DAYS_INPUT}"]`)
        if (!editing) await web.m.tapOn({ id: DAYS_CELL })
        await web.m.tapOn({ id: DAYS_INPUT, timeout: 10000 })
        // Typing replaces the field's whole text: erasing a count of
        // characters left a digit of the refused 31 behind.
        await web.web.evaluate((id: string) => {
          const input = document.querySelector(`[data-testid="${id}"]`)
          if (input instanceof HTMLInputElement) input.select()
        }, DAYS_INPUT)
        await web.m.inputText({ text: value })
        await until(
          `the field to read ${value}`,
          async () =>
            (await web.web.evaluate((id: string) => {
              const input = document.querySelector(`[data-testid="${id}"]`)
              return input instanceof HTMLInputElement ? input.value : null
            }, DAYS_INPUT)) === value
        )
        await web.m.pressKey({ key: 'Enter' })
      }
      await typeDays('31')
      await until('the refusal', async () =>
        (await pageText(web)).includes('Choose 1 to 30 days')
      )
      await pause(1000)
      expect((await settings()).daysBefore).equals(7)
      await typeDays('1')
      await until('daysBefore 1', async () =>
        (await settings()).daysBefore === 1 ? true : undefined
      )
      await until(
        'Days active at 1',
        async () =>
          (await gated()) !== 'true' &&
          (await days()) === '1' &&
          !(await exists(web, `[data-testid="${DAYS_INPUT}"]`))
      )
      await ctx.checkpoint('umpire-notifications-days', {
        expect: [{ id: DAYS_CELL, text: '1' }],
        readBack: async () => {
          expect(await settings()).deep.equals({
            missingSlots: true,
            daysBefore: 1,
            signUps: false,
            withdrawals: false
          })
        },
        golden: await stableGolden(web, world.nonce)
      })
      await refusalMotion(
        ctx,
        `/groups/league/${league}/umpire-notifications`,
        async () =>
          await lClient.setUmpireNotifications(league, { signUps: true })
      )
    },

    /**
     * N6: the day's digest is recorded once and pushed once, a rerun that
     * day adds nothing, the next day's replaces it, and a tap opens the
     * umpire schedule on its first game.
     */
    'digest-opens-schedule': async ctx => {
      const since = Date.now()
      const world = await ctx.fixture('umpire-digest')
      const admin = world.accounts.admin
      const { league, near1, noon, today, registration } = world.ids
      const tomorrow = new Date(Date.parse(`${today}T12:00:00Z`) + 86_400_000)
        .toISOString()
        .slice(0, 10)
      const [first, next] = world.ids.digests.split(',')
      // Counted for this world's league alone: a sweep reads every league on
      // the stack, and another world's (umpire-opt-in-ask's) may have
      // missing slots on too, which the fixture holds back.
      expect(
        world.ids.sweeps,
        `D 10:01, D 10:20, D+1 10:01 (${world.ids.today}; other leagues' digests held back: ${world.ids.heldBack})`
      ).equals('1,0,1')
      const digestsOn = async (
        day: string
      ): Promise<Array<{ id: string; metadata: any }>> =>
        (
          await ctx.stack.control!.sql(
            `select id, metadata from notification_events
              where source_type = 'umpireMissingSlots' and source_id = $1 and revision = $2`,
            [`${league}:${admin.userId}`, Number(day.replaceAll('-', ''))]
          )
        ).rows as Array<{ id: string; metadata: any }>
      const onD = await digestsOn(today)
      expect(onD.map(row => row.id)).deep.equals([first])
      const digest = onD[0].metadata
      expect(digest.title).equals('2 games still need umpires')
      const lines = String(digest.description).split('\n')
      expect(lines).length(2)
      for (const row of lines) expect(row).matches(/\(1 day out\)$/)
      expect(digest.gameId).equals(near1)
      expect(digest.description).not.contains('4 days out')
      const pushed = pushBody(await onePush(ctx, since, registration, first))
      expect(pushed).include({
        t: 'event',
        u: admin.userId,
        title: world.ids.leagueName,
        body: '2 games still need umpires',
        url: `teamstation://umpires/${league}?view=league&game=${near1}`,
        tag: `event:league:${first}`
      })
      const onNext = await digestsOn(tomorrow)
      expect(onNext.map(row => row.id)).deep.equals([next])
      const second = onNext[0].metadata
      expect(second.title).equals('2 games still need umpires')
      expect(second.gameId).equals(near1)
      const nextLines = String(second.description).split('\n')
      expect(nextLines).length(2)
      for (const row of nextLines) expect(row).matches(/\(today\)$/)
      expect(
        pushBody(await onePush(ctx, since, registration, next)).body
      ).equals('2 games still need umpires')
      const settled = await ctx.stack.control!.sql(
        'select dismissed_at from notification_receipts where event_id = $1 and user_id = $2',
        [first, admin.userId]
      )
      expect(settled.rows[0]?.dismissed_at).not.equals(null)

      const web = await pushBrowser(ctx, 'granted', PHONE)
      await signedIn(ctx, web, 'admin', 'granted')
      await notifications(ctx, web, 'Pending', second.title)
      await ctx.checkpoint('digest-pending', {
        expect: [
          { id: `notification-row-${next}` },
          { id: `notification-row-${first}`, absent: true },
          // The description is one element, its lines inside it.
          ...nextLines.map(text => ({
            text: `[\\s\\S]*${escaped(text)}[\\s\\S]*`
          }))
        ],
        golden: await stableGolden(web, world.nonce, [], STAMPED)
      })
      // A tap opens the league's umpire schedule on the first game listed.
      await web.m.tapOn({
        css: `[data-testid="notification-row-${next}"] [role="button"]`
      })
      await until(
        'the umpire schedule',
        async () => {
          const url = new URL(await web.web.url())
          return (
            url.pathname === `/umpires/${league}` &&
            url.searchParams.get('view') === 'league' &&
            url.searchParams.get('game') === near1
          )
        },
        60000
      )
      /** Whether the middle of `id`'s row shows that row, not off screen or under the header. */
      const showing = async (id: string): Promise<boolean> =>
        await web.web.evaluate((testId: string) => {
          const node = document.querySelector(`[data-testid="${testId}"]`)
          if (node == null) return false
          const box = node.getBoundingClientRect()
          const y = box.top + box.height / 2
          if (y < 0 || y >= window.innerHeight) return false
          const hit = document.elementFromPoint(box.left + 8, y)
          return hit != null && node.contains(hit)
        }, `umpire-game-${id}`)
      await until(
        'the 18:00 game on screen, the 12:00 one scrolled away',
        async () => (await showing(near1)) && !(await showing(noon)),
        60000
      )
      await web.m.waitForAnimationToEnd({ timeout: 5000 })
      const lClient = await clientFor(ctx, admin)
      await ctx.checkpoint('digest-opens-first-game', {
        expect: [{ id: `umpire-game-${near1}` }],
        readBack: async () => {
          expect(await showing(near1), 'the 18:00 game showing').equals(true)
          expect(await showing(noon), 'the 12:00 game showing').equals(false)
          // It opens on the digest's first game, not where `around=next`
          // opens, on the 12:00 game before it.
          const onGame = await lClient.umpireSchedulePage(
            league,
            'view=schedule',
            { around: near1 }
          )
          const onNextGame = await lClient.umpireSchedulePage(
            league,
            'view=schedule',
            { around: 'next' }
          )
          expect(onGame.anchorId).equals(near1)
          expect(onNextGame.anchorId).equals(noon)
        },
        golden: await stableGolden(web, world.nonce, [], SCHEDULED)
      })
    },

    /**
     * N7: sign-ups and withdrawals notify L; an admin's removal notifies no
     * admin; League management off stops only the push.
     */
    'signups-withdrawals': async ctx => {
      const world = await ctx.fixture('umpire-notices')
      const { admin, umpire, guardian } = world.accounts
      const { league, near1, near2, slot } = world.ids
      const lClient = await clientFor(ctx, admin)
      const bClient = await clientFor(ctx, umpire)
      const a2Client = await clientFor(ctx, guardian)
      const web = await pushBrowser(ctx, 'granted', TALL)
      await signedIn(ctx, web, 'admin', 'granted')
      // L's browser hears of league management.
      await openAccount(ctx, web)
      if (!(await checked(web, LEAGUE_MANAGEMENT))) {
        await flip(web, LEAGUE_MANAGEMENT)
        await follows(web, LEAGUE_MANAGEMENT, true)
      }
      const lDevice = await registrationWhere(
        ctx,
        admin.userId,
        'web',
        'L’s registration with League management on',
        found => found.league_management
      )
      await open(ctx, web, `/groups/league/${league}/umpire-notifications`)
      await until(
        'the switches',
        async () => (await pageText(web)).includes(SIGN_UPS),
        60000
      )
      await flip(web, SIGN_UPS)
      await until(
        'signUps saved',
        async () => (await lClient.umpireNotifications(league)).signUps
      )
      await flip(web, WITHDRAWALS)
      await until(
        'withdrawals saved',
        async () => (await lClient.umpireNotifications(league)).withdrawals
      )
      // Asked before, and allowed: no sheet.
      expect(await askAfter(web, 2000)).equals(false)

      // G1 is nobody's admin here until L makes them one; then, as A2, they
      // hear of withdrawals alone, on a device with League management on.
      expect(
        await a2Client.umpireNotifications(league).then(
          () => 200,
          (error: unknown) => (error as { status?: number }).status ?? error
        ),
        'G1 is not yet an admin'
      ).equals(403)
      await step(
        'L makes G1 an admin of the league',
        lClient.addRole('league', league, guardian.userId, 'admin')
      )
      const a2Device = await step(
        'A2 registers a device with League management on',
        registerElsewhere(a2Client, {
          messages: false,
          rsvpEvents: false,
          leagueManagement: true
        })
      )
      expect(
        await step(
          'A2 turns withdrawals on',
          a2Client.setUmpireNotifications(league, { withdrawals: true })
        )
      ).include({ withdrawals: true, signUps: false })

      const since = Date.now()
      /**
       * The one new notice of `type` since `before`, with its single push to
       * L or, `pushed` false, none: A2's push of the same notice says the
       * sender has dealt with it.
       */
      const arrives = async (
        type: Notice,
        before: number,
        pushed: boolean
      ): Promise<{ id: string; title: string }> => {
        const found = await until(`a new ${type}`, async () => {
          const rows = await noticesOf(ctx, type, admin.userId)
          return rows.length > before ? rows : undefined
        })
        expect(found, type).length(before + 1)
        const row = found[found.length - 1]
        // The row keeps the umpire's id, never a name: L's inbox names them.
        expect(JSON.stringify(row.metadata)).not.includes(
          umpire.displayName.split(' ')[0]
        )
        const notice = {
          id: row.id,
          title: (
            await step(
              `L reads the ${type} notice ${row.id}`,
              lClient.notification(row.id)
            )
          ).title
        }
        if (pushed) {
          const push = pushBody(
            await onePush(ctx, since, lDevice.id, notice.id)
          )
          expect(push.body).equals(notice.title)
        } else {
          // L and A2, both the league's admins, read B's name alike, so the
          // notice is one push request to both, which the sender sends to
          // all their devices at once: once A2's has come, L's would have.
          await onePush(ctx, since, a2Device, notice.id)
          expect(
            leaguePushes(
              pushesTo(await capturedPushes(ctx, since), lDevice.id),
              notice.id
            )
          ).length(0)
        }
        return notice
      }

      await step(
        'B signs up for near1',
        bClient.assignUmpire(near1, { slot, userId: umpire.userId })
      )
      const signedUp = await arrives('umpireSignUp', 0, true)
      expect(signedUp.title).contains(' signed up as Plate for ')
      await step('B withdraws from near1', bClient.removeUmpire(near1, slot))
      const withdrew = await arrives('umpireWithdraw', 0, true)
      expect(withdrew.title).contains(' withdrew from Plate for ')
      const { title: withdrewTitle } = withdrew
      const { title: signedUpTitle } = signedUp
      // A2 heard of the umpire's own withdrawal, in the app and pushed, and
      // not of the sign-up.
      expect(
        (await noticesOf(ctx, 'umpireWithdraw', guardian.userId)).map(
          row => row.id
        )
      ).deep.equals([withdrew.id])
      expect(await noticesOf(ctx, 'umpireSignUp', guardian.userId)).length(0)
      await onePush(ctx, since, a2Device, withdrew.id)
      expect(
        leaguePushes(pushesTo(await capturedPushes(ctx, since), a2Device))
      ).length(1)
      await notifications(ctx, web, 'History', withdrew.title)
      await ctx.checkpoint('umpire-history', {
        expect: [{ text: withdrewTitle }, { text: signedUpTitle }],
        golden: await stableGolden(web, world.nonce, [], STAMPED)
      })

      // An assignment of B's that L did not make, which L removes.
      await ctx.stack.control!.sql(
        `insert into umpire_assignments (game_id, slot, user_id, assigned_by, credit_team_id)
         values ($1, $2, $3, $3, null)`,
        [near2, slot, umpire.userId]
      )
      const lBefore = leaguePushes(
        pushesTo(await capturedPushes(ctx, since), lDevice.id)
      ).length
      const a2Before = leaguePushes(
        pushesTo(await capturedPushes(ctx, since), a2Device)
      ).length
      const withdrawals = async (): Promise<string> =>
        String(
          (
            await ctx.stack.control!.sql(
              "select count(*)::text as count from notification_events where source_type = 'umpireWithdraw'"
            )
          ).rows[0].count
        )
      const withdrawalsBefore = await withdrawals()
      await step('L removes B from near2', lClient.removeUmpire(near2, slot))
      // A notice is written in the removal's own transaction and its push is
      // queued only from one: once the removal has answered, none written
      // means none pushed.
      await ctx.checkpoint('admin-removal-silent', {
        readBack: async () => {
          expect(await noticesOf(ctx, 'umpireWithdraw', admin.userId)).length(1)
          expect(await noticesOf(ctx, 'umpireSignUp', admin.userId)).length(1)
          const after = await capturedPushes(ctx, since)
          expect(leaguePushes(pushesTo(after, lDevice.id))).length(lBefore)
          // A2, opted in to withdrawals and not the one removing it, hears
          // nothing either: an admin's removal is no withdrawal.
          expect(
            (await noticesOf(ctx, 'umpireWithdraw', guardian.userId)).map(
              row => row.id
            )
          ).deep.equals([withdrew.id])
          expect(leaguePushes(pushesTo(after, a2Device))).length(a2Before)
          expect(await withdrawals()).equals(withdrawalsBefore)
        }
      })

      // League management off in Account: the notice, and no push.
      await openAccount(ctx, web)
      expect(await checked(web, LEAGUE_MANAGEMENT)).equals(true)
      await flip(web, LEAGUE_MANAGEMENT)
      await follows(web, LEAGUE_MANAGEMENT, false)
      await registrationWhere(
        ctx,
        admin.userId,
        'web',
        'League management off on L’s registration',
        found => found.id === lDevice.id && !found.league_management
      )
      // A2 hears of sign-ups from here, so the quiet notice's push has a
      // device to reach that is not L's.
      expect(
        await step(
          'A2 turns sign-ups on',
          a2Client.setUmpireNotifications(league, { signUps: true })
        )
      ).include({ withdrawals: true, signUps: true })
      await step(
        'B signs up for near1 again',
        bClient.assignUmpire(near1, { slot, userId: umpire.userId })
      )
      const quiet = await arrives('umpireSignUp', 1, false)
      // The first sign-up's notice, listed too, reads the same: only its id
      // tells the new one from it.
      await notifications(ctx, web, 'History', quiet.title, quiet.id)
      await ctx.checkpoint('quiet-notice-listed', {
        expect: [{ id: `notification-row-${quiet.id}` }]
      })
    }
  }
})
