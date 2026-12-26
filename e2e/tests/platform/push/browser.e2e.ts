import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { stableGolden } from '../../../rigs/platform/groupPages'
import {
  type CapturedPush,
  capturedPushes,
  pushBody,
  pushesTo
} from '../../../rigs/push/captured'
import {
  ALL_ON,
  chatClientFor,
  clientFor,
  pause,
  registerElsewhere,
  registrations,
  registrationWhere,
  switchesOf,
  until
} from '../../../rigs/push/pushWorld'
import {
  ALLOW,
  answerAsk,
  ASK_TITLE,
  ASK_WEB_BLOCKED,
  askAfter,
  askGone,
  askText,
  BLOCKED,
  checked,
  flip,
  follows,
  keptFor,
  LEAGUE_MANAGEMENT,
  MESSAGES,
  open,
  openAccount,
  ours,
  pageText,
  pathOf,
  PHONE,
  pushBrowser,
  pushService,
  RSVP_EVENTS,
  rsvpInApp,
  sections,
  setNotifications,
  shown,
  signedIn,
  SWITCHES,
  tab,
  TALL,
  WITHIN_MS
} from '../../../rigs/push/webPush'

/**
 * Notifications in the finished web app, in browsers of the run's own,
 * against the stack's web build and API, whose push capture takes every
 * push the server sends (`e2e/rigs/push/captured.ts`). Each scenario seeds
 * its own `push-team` world: `sender` writes from a chat client of the
 * test's own, `coach` is the browser's person, and `fresh`, `refusing` and
 * `rsvper` have never been asked. A push the capture took is handed to the
 * page's service worker as the browser's push service would hand it, and a
 * tap on a notification is the `notificationclick` the browser would fire
 * (`e2e/rigs/push/webPush.ts`). Only notifications tagged `chat:` or
 * `event:` are TeamStation's.
 *
 * The page's notification permission (granted, denied, or not decided) is
 * `ctx.browser`'s emulation: every scenario blocks until the harness can
 * set it ("lane 0: ctx.browser notification permission queued for the
 * next shared PR").
 */

async function pushTeam(ctx: HarnessContext): Promise<FixtureManifest> {
  return await ctx.fixture('push-team')
}

/** The pushes since `since` to `registration`, once at least `count` came. */
async function pushesFor(
  ctx: HarnessContext,
  since: number,
  registration: string,
  what: string,
  count = 1,
  timeoutMs = 60000,
  pick: (push: CapturedPush) => boolean = () => true
): Promise<CapturedPush[]> {
  return await until(
    what,
    async () => {
      const found = pushesTo(
        await capturedPushes(ctx, since),
        registration
      ).filter(pick)
      return found.length >= count ? found : undefined
    },
    timeoutMs
  )
}

/** An event card's day ("Thursday, December 3") and its times ("5:54 AM – 8:54 AM"). */
const EVENT_WHEN = [
  /^[A-Z][a-z]+day, [A-Z][a-z]+ \d{1,2}$/,
  /\d{1,2}:\d{2}\s?[AP]M/
]

const kindOf = (push: CapturedPush): string => String(pushBody(push).t)

/**
 * Opens Chat on `web` and waits for its list: that loads the signed-in
 * person's chat keys into this browser, without which its service worker
 * cannot open a chat wake and shows nothing for it.
 */
async function chatKeysLoaded(
  ctx: HarnessContext,
  web: Awaited<ReturnType<typeof pushBrowser>>
): Promise<void> {
  await open(ctx, web, '/chat')
  await until(
    'the chat list',
    async () =>
      await web.page.evaluate(
        () =>
          document.querySelector('[data-testid="chat-conversation-list"]') !=
          null
      ),
    60000
  )
}

/**
 * The coach's browser, notifications allowed, signed in, set up for chat
 * (its keys made, so the chats' keys are boxed for it), with the messages
 * switch on and its own registration holding it.
 */
async function coachForChat(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<{
  web: Awaited<ReturnType<typeof pushBrowser>>
  registration: string
}> {
  const coach = world.accounts.coach
  const web = await pushBrowser(ctx, 'granted', TALL)
  await signedIn(ctx, web, 'coach', 'granted')
  await chatKeysLoaded(ctx, web)
  await openAccount(ctx, web)
  await flip(web, MESSAGES)
  await follows(web, MESSAGES, true)
  const row = await registrationWhere(
    ctx,
    coach.userId,
    'web',
    'the coach’s registration with messages on',
    found => found.messages
  )
  return { web, registration: row.id }
}

export default defineHarness({
  id: 'platform/push/browser',
  title:
    "A browser's notification switches are its own, the ask is asked once, a DM, a mention and an RSVPed event's reminder notify it and nothing else does, and a tap opens what it is about",
  kind: 'e2e',
  covers: [
    'e2e/rigs/push/**',
    'scripts/serviceWorkerBuild.mjs',
    'src/app/platform/notificationSwitches*',
    'src/app/platform/notificationSettings*',
    'src/app/platform/pushDevice*',
    'src/app/platform/pushState.ts',
    'src/app/push/**',
    'src/app/screens/AccountScreen.tsx',
    'src/app/web/sw.ts',
    'src/common/push.ts',
    'src/server/dev/fixtures/pushTeam.ts',
    'src/server/push/**',
    'src/server/routes/push.ts'
  ],
  stack: 'isolated',
  fixtures: ['push-team'],
  // The run's push queue has a fixed Valkey prefix: one at a time.
  exclusive: true,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: ['push-capture'],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 40,
  guards: [],
  faults: ['api-garbage', 'socket-drop'],
  manual: false,
  scenarios: {
    /** N1 1–6: a switch turned on in one browser stays off in another of the same person's. */
    'switches-per-device': async ctx => {
      const world = await pushTeam(ctx)
      const a = await pushBrowser(ctx, 'prompt', TALL)
      await signedIn(ctx, a, 'sender', 'prompt')
      await openAccount(ctx, a)
      const b = await pushBrowser(ctx, 'prompt', TALL)
      await signedIn(ctx, b, 'sender', 'prompt')
      await openAccount(ctx, b)
      // Notifications sits after Chat and before API keys.
      const order = await sections(a)
      expect(order.indexOf('NOTIFICATIONS')).equals(order.indexOf('CHAT') + 1)
      expect(order.indexOf('API KEYS')).greaterThan(
        order.indexOf('NOTIFICATIONS')
      )
      // Three switches, all off in a browser never asked.
      for (const web of [a, b])
        for (const label of SWITCHES)
          expect(await checked(web, label), label).equals(false)

      await flip(a, MESSAGES)
      expect(await follows(a, MESSAGES, true)).lessThan(WITHIN_MS)
      // B is another device: it keeps its own, now and after a reload.
      await pause(WITHIN_MS)
      expect(await checked(b, MESSAGES)).equals(false)
      await openAccount(ctx, b)
      await ctx.checkpoint(
        'device-b-independent',
        {
          expect: [{ text: 'NOTIFICATIONS' }, { text: MESSAGES }],
          readBack: async () => {
            for (const label of SWITCHES)
              expect(await checked(b, label), label).equals(false)
          },
          golden: await stableGolden(b, world.nonce)
        },
        b.m
      )
      // A keeps its own across a reload.
      await openAccount(ctx, a)
      await ctx.checkpoint(
        'device-a-kept',
        {
          readBack: async () => {
            expect(await checked(a, MESSAGES)).equals(true)
            expect(await checked(a, RSVP_EVENTS)).equals(false)
            expect(await checked(a, LEAGUE_MANAGEMENT)).equals(false)
            // Nothing is kept for the account: there is no account-wide table.
            const { rows } = await ctx.stack.control!.sql(
              "select to_regclass('public.user_notification_settings')::text as found"
            )
            expect(rows[0].found).equals(null)
          }
        },
        a.m
      )
    },

    /** N1.7: the Chat tab asks someone never asked; Not Now is kept and never asks again. */
    'ask-not-now-kept': async ctx => {
      const world = await pushTeam(ctx)
      const fresh = world.accounts.fresh
      const web = await pushBrowser(ctx, 'prompt', PHONE)
      await signedIn(ctx, web, 'fresh', 'prompt')
      expect(await askAfter(web, 2000), 'not on Home').equals(false)
      await tab(web, 'chat')
      const said = await askText(web)
      expect(await pathOf(web)).equals('/chat')
      expect(said).contains(ASK_TITLE).and.contains('Continue')
      expect(said).contains('Not Now')
      await web.m.waitForAnimationToEnd()
      await ctx.checkpoint('ask-over-chat', {
        expect: [
          { id: 'notification-ask' },
          { id: 'notification-ask-continue' },
          { id: 'notification-ask-not-now' }
        ],
        golden: await stableGolden(web, world.nonce)
      })
      await answerAsk(web, 'not-now')
      await askGone(web)
      const kept = await keptFor(web, fresh.userId)
      expect(kept.asked).not.equals(null)
      expect(kept.switches).equals(null)
      await tab(web, 'home')
      await tab(web, 'chat')
      expect(await askAfter(web, 5000), 'asked again').equals(false)
      await open(ctx, web, '/')
      await tab(web, 'home')
      await tab(web, 'chat')
      await ctx.checkpoint('never-asked-again', {
        expect: [{ id: 'notification-ask', absent: true, timeout: 5000 }],
        readBack: async () => {
          expect(await askAfter(web, 5000), 'asked after a reload').equals(
            false
          )
        }
      })
    },

    /** N2 1–5: refused, the switch stays on and says so; allowed, it registers once. */
    'refused-keeps-switch': async ctx => {
      const world = await pushTeam(ctx)
      const coach = world.accounts.coach
      const web = await pushBrowser(ctx, 'denied', TALL)
      await signedIn(ctx, web, 'coach', 'denied')
      await openAccount(ctx, web)
      await flip(web, RSVP_EVENTS)
      await follows(web, RSVP_EVENTS, true)
      await until('the blocked line', async () =>
        (await pageText(web)).includes(BLOCKED)
      )
      await ctx.checkpoint('account-blocked', {
        expect: [{ text: BLOCKED }, { text: ALLOW, absent: true }],
        readBack: async () => {
          expect(await checked(web, RSVP_EVENTS)).equals(true)
          expect(await registrations(ctx, coach.userId, 'web')).deep.equals([])
        },
        golden: await stableGolden(web, world.nonce)
      })

      // Asked again later: the browser offers to ask, and the person allows.
      await setNotifications(ctx, web, 'prompt')
      await openAccount(ctx, web)
      await until('the allow button', async () =>
        (await pageText(web)).includes(ALLOW)
      )
      await setNotifications(ctx, web, 'granted')
      await web.m.tapOn({ text: `^${ALLOW}$` })
      const row = await registrationWhere(
        ctx,
        coach.userId,
        'web',
        'a registration for this browser'
      )
      await until(
        'the blocked line to go',
        async () => !(await pageText(web)).includes(BLOCKED)
      )
      await ctx.checkpoint('allowed-registered', {
        expect: [{ text: BLOCKED, absent: true }],
        readBack: async () => {
          expect(row.platform).equals('web')
          // Registered with this browser's own switches.
          expect(switchesOf(row)).deep.equals([false, true, false])
          expect(await registrations(ctx, coach.userId, 'web')).length(1)
        }
      })
    },

    /** N2.6: refused at the browser, Continue turns every switch on and says where to allow them. */
    'ask-refused-hint': async ctx => {
      const world = await pushTeam(ctx)
      const refusing = world.accounts.refusing
      const web = await pushBrowser(ctx, 'denied', PHONE)
      await signedIn(ctx, web, 'refusing', 'denied')
      await tab(web, 'chat')
      expect(await askText(web)).contains(ASK_TITLE)
      await answerAsk(web, 'continue')
      const hint = await until(
        'the hint',
        async () =>
          await web.page.evaluate(() => {
            const hint = document.querySelector<HTMLElement>(
              '[data-testid="notification-ask-hint"]'
            )
            return hint == null ? undefined : hint.innerText
          })
      )
      await ctx.checkpoint('ask-hint', {
        expect: [{ id: 'notification-ask-hint' }, { text: ASK_WEB_BLOCKED }],
        readBack: async () => {
          expect(hint).equals(ASK_WEB_BLOCKED)
          const kept = await keptFor(web, refusing.userId)
          expect(kept.switches).equals(ALL_ON)
          expect(kept.asked).not.equals(null)
        },
        golden: await stableGolden(web, world.nonce)
      })
      await answerAsk(web, 'done')
      await askGone(web)
    },

    /** N3 1–6: a DM and a mention notify the browser; a plain message, a reaction and a switch off do not. */
    'dm-mention-notify': async ctx => {
      const world = await pushTeam(ctx)
      const coach = world.accounts.coach
      const { web, registration } = await coachForChat(ctx, world)
      const service = await pushService(ctx, web)
      const { engine } = await chatClientFor(ctx, world.accounts.sender)
      try {
        const dm = world.ids.dm
        const group = world.ids.members
        await engine.refresh()
        const stamp = Date.now().toString(36)
        const dmText = `Bring the cones, ${stamp}`
        const mentionText = `@${coach.displayName} has the scorebook, ${stamp}`
        const since = Date.now()
        await engine.open(dm)
        const sentDm = await engine.sendText(dm, dmText)
        await engine.open(group)
        await engine.sendText(group, mentionText, { mentions: [coach.userId] })
        await engine.sendText(group, `Practice moved inside, ${stamp}`)
        const sent = await pushesFor(
          ctx,
          since,
          registration,
          'three wakes for the coach',
          3
        )
        await pause(3000)
        const all = pushesTo(await capturedPushes(ctx, since), registration)
        expect(all).length(3)
        const wakes = all.map(pushBody)
        for (const wake of wakes) {
          expect(wake.t).equals('chat')
          expect(wake.u).equals(coach.userId)
        }
        for (const push of sent) await service.deliver(push)
        await until('two notifications', async () =>
          ours(await shown(web)).length >= 2 ? true : undefined
        )
        await pause(1500)
        const dmWake = wakes.find(wake => wake.dm === true)
        const groupWake = wakes.find(wake => wake.dm !== true)
        await ctx.checkpoint('dm-and-mention-shown', {
          readBack: async () => {
            const notes = await shown(web)
            const chat = notes.filter(note => note.tag.startsWith('chat:'))
            expect(chat).length(2)
            expect(ours(notes)).length(2)
            expect(chat).deep.include({
              title: dmWake?.from,
              body: dmText,
              tag: `chat:${dm}`
            })
            expect(groupWake?.title).equals(`${world.ids.teamName} Members`)
            expect(chat).deep.include({
              title: `${String(groupWake?.from)} in ${String(groupWake?.title)}`,
              body: mentionText,
              tag: `chat:${group}`
            })
          }
        })

        // A reaction wakes nobody.
        const reacted = Date.now()
        await engine.react(dm, sentDm!.id, '👍')
        await pause(3000)
        expect(
          pushesTo(await capturedPushes(ctx, reacted), registration)
        ).deep.equals([])

        // Off: the coach is told of nothing.
        await flip(web, MESSAGES)
        await follows(web, MESSAGES, false)
        await registrationWhere(
          ctx,
          coach.userId,
          'web',
          'the registration with messages off',
          row => !row.messages
        )
        const off = Date.now()
        await engine.sendText(dm, `Are you there? ${stamp}`)
        await engine.sendText(group, `@${coach.displayName} again, ${stamp}`, {
          mentions: [coach.userId]
        })
        await pause(3000)
        await ctx.checkpoint('switch-off-silent', {
          expect: [{ text: MESSAGES }],
          readBack: async () => {
            expect(await checked(web, MESSAGES)).equals(false)
            expect(
              pushesTo(await capturedPushes(ctx, off), registration)
            ).deep.equals([])
          }
        })
      } finally {
        engine.stop()
      }
    },

    /** N3 8–9: a DM on screen wakes nobody and shows nothing; one read elsewhere closes its notification. */
    'seen-and-read-clear': async ctx => {
      const world = await pushTeam(ctx)
      const coach = world.accounts.coach
      const dm = world.ids.dm
      const { web, registration } = await coachForChat(ctx, world)
      const service = await pushService(ctx, web)
      const { engine } = await chatClientFor(ctx, world.accounts.sender)
      try {
        await engine.refresh()
        await engine.open(dm)
        const stamp = Date.now().toString(36)
        const first = Date.now()
        await engine.sendText(dm, `Bring the cones, ${stamp}`)
        const [firstWake] = await pushesFor(
          ctx,
          first,
          registration,
          'the first DM’s wake'
        )

        // Seen: the browser shows the DM, focused and visible.
        await open(ctx, web, `/chat/${dm}`)
        await until('the DM on screen', async () =>
          (await pageText(web)).includes(`Bring the cones, ${stamp}`)
        )
        const seenFrom = Date.now()
        const seenText = `Seen as it came, ${stamp}`
        await engine.sendText(dm, seenText)
        await until('the DM in the coach’s browser', async () =>
          (await pageText(web)).includes(seenText)
        )
        // Past the stack's 2 s hold, and the sender's next turn.
        await pause(6000)
        expect(
          pushesTo(await capturedPushes(ctx, seenFrom), registration).filter(
            push => kindOf(push) === 'chat'
          ),
          'a wake for a DM read as it came'
        ).deep.equals([])
        await service.deliver(firstWake)
        await pause(2000)
        await ctx.checkpoint('seen-shows-nothing', {
          expect: [{ text: seenText }],
          readBack: async () => {
            expect(
              (await shown(web)).filter(note => note.tag === `chat:${dm}`)
            ).deep.equals([])
          }
        })

        // Read elsewhere: a DM shown here is closed by the read push the
        // server sends this browser once the coach reads it on another device.
        await openAccount(ctx, web)
        const shownFrom = Date.now()
        const elsewhereText = `Read on another device, ${stamp}`
        await engine.sendText(dm, elsewhereText)
        const [wake] = await pushesFor(
          ctx,
          shownFrom,
          registration,
          'the wake for the coach’s browser',
          1,
          60000,
          push => kindOf(push) === 'chat'
        )
        await service.deliver(wake)
        await until('the DM shown', async () =>
          (await shown(web)).find(
            note => note.tag === `chat:${dm}` && note.body === elsewhereText
          )
        )
        const seq = Number(pushBody(wake).seq)
        const otherDevice = await clientFor(ctx, coach)
        await otherDevice.markChatRead(dm, seq)
        const [read] = await pushesFor(
          ctx,
          shownFrom,
          registration,
          'the read push for the coach’s browser',
          1,
          60000,
          push => kindOf(push) === 'read'
        )
        expect(pushBody(read)).deep.equals({
          t: 'read',
          u: coach.userId,
          c: dm,
          seq
        })
        await service.deliver(read)
        await ctx.checkpoint('read-elsewhere-closed', {
          readBack: async () => {
            await until('the DM notification to close', async () =>
              (await shown(web)).every(note => note.tag !== `chat:${dm}`)
            )
          }
        })
      } finally {
        engine.stop()
      }
    },

    /**
     * N4 1–8: the reminder of an RSVPed event, from the stack's own sweep,
     * and taps that open it and a DM without asking; then, allowed already,
     * an RSVP in the app turns every switch on quietly.
     */
    'reminder-and-taps': async ctx => {
      const world = await pushTeam(ctx)
      const coach = world.accounts.coach
      const event = world.ids.event
      const dm = world.ids.dm
      const coachClient = await clientFor(ctx, world.accounts.coach)
      // The coach's device that would hear of DMs and RSVPed events; this
      // browser, never asked, shows what is handed to it.
      const elsewhere = await registerElsewhere(coachClient, {
        messages: true,
        rsvpEvents: true
      })
      const scorekeeper = await registerElsewhere(
        await clientFor(ctx, world.accounts.scorekeeper),
        { messages: false, rsvpEvents: true }
      )
      const web = await pushBrowser(ctx, 'granted', PHONE)
      await signedIn(ctx, web, 'coach', 'granted')
      const service = await pushService(ctx, web)
      const since = Date.now()
      await coachClient.saveRsvp(event, coach.userId, 'yes')
      // The primary's sweep queues the reminder within five minutes.
      const [reminder] = await pushesFor(
        ctx,
        since,
        elsewhere,
        'the reminder',
        1,
        7 * 60_000,
        push => kindOf(push) === 'event'
      )
      const payload = pushBody(reminder)
      expect(payload).include({
        t: 'event',
        u: coach.userId,
        title: 'Batting cage',
        url: `teamstation://games/${event}`,
        tag: `event:${event}`
      })
      expect(payload.body).matches(/^Starts at \d{1,2}:\d{2}\s?[AP]M$/)
      expect(
        pushesTo(await capturedPushes(ctx, since), scorekeeper),
        'no reminder for who did not answer'
      ).deep.equals([])
      await service.deliver(reminder)
      await until('the reminder shown', async () =>
        (await shown(web)).find(note => note.tag === `event:${event}`)
      )
      await ctx.checkpoint('reminder-shown', {
        readBack: async () => {
          expect(
            (await shown(web)).find(note => note.tag === `event:${event}`)
          ).deep.equals({
            title: 'Batting cage',
            body: payload.body,
            tag: `event:${event}`
          })
        }
      })
      await service.tap(`event:${event}`)
      await until(
        'the event page',
        async () => (await pathOf(web)) === `/games/${event}`
      )

      // The DM's wake is opened with this browser's own chat keys.
      await chatKeysLoaded(ctx, web)
      const { engine } = await chatClientFor(ctx, world.accounts.sender)
      try {
        await engine.refresh()
        await engine.open(dm)
        const dmFrom = Date.now()
        const text = `Open this DM from its notification, ${dmFrom}`
        const post = await engine.sendText(dm, text)
        expect(post, 'the DM was sent').not.equals(undefined)
        const [wake] = await pushesFor(
          ctx,
          dmFrom,
          elsewhere,
          'the DM’s wake',
          1,
          60000,
          push => {
            const body = pushBody(push)
            return body.t === 'chat' && body.c === dm && body.seq === post!.seq
          }
        )
        await service.deliver(wake)
        let notes: Awaited<ReturnType<typeof shown>> = []
        await until('the DM notification', async () => {
          notes = await shown(web)
          return notes.find(
            note => note.tag === `chat:${dm}` && note.body === text
          )
        }).catch((error: unknown) => {
          throw new Error(
            `${(error as Error).message}; shown: ${JSON.stringify(notes)}`
          )
        })
        await service.tap(`chat:${dm}`)
        await until(
          'the conversation',
          async () => (await pathOf(web)) === `/chat/${dm}`
        )
      } finally {
        engine.stop()
      }
      // A notification's tap goes to its address, which never asks.
      await ctx.checkpoint('taps-never-ask', {
        expect: [{ id: 'notification-ask', absent: true, timeout: 3000 }],
        readBack: async () => {
          expect(await askAfter(web, 3000)).equals(false)
          expect((await keptFor(web, coach.userId)).asked).equals(null)
        }
      })

      // Allowed already, an RSVP answered in the app turns all three
      // switches on quietly and tells this browser's registration.
      await open(ctx, web, `/games/${event}`)
      await rsvpInApp(web, coach.userId, 1)
      expect(await askAfter(web, 3000), 'no question when allowed').equals(
        false
      )
      await ctx.checkpoint('rsvp-quietly-on', {
        expect: [{ id: 'notification-ask', absent: true }],
        readBack: async () => {
          const kept = await until('the coach’s switches all on', async () => {
            const now = await keptFor(web, coach.userId)
            return now.asked != null && now.switches === ALL_ON
              ? now
              : undefined
          })
          expect(kept.switches).equals(ALL_ON)
          const row = await registrationWhere(
            ctx,
            coach.userId,
            'web',
            'this browser’s registration with all three on',
            found => found.id !== elsewhere && switchesOf(found).every(Boolean)
          )
          expect(row.id).not.equals(elsewhere)
        }
      })
    },

    /** N4.9: not decided yet, an RSVP asks once the sheet has closed; Continue registers. */
    'rsvp-ask': async ctx => {
      const world = await pushTeam(ctx)
      const rsvper = world.accounts.rsvper
      const event = world.ids.event
      const web = await pushBrowser(ctx, 'prompt', PHONE)
      await signedIn(ctx, web, 'rsvper', 'prompt')
      await open(ctx, web, `/games/${event}`)
      await rsvpInApp(web, rsvper.userId, 0)
      expect(await askText(web)).contains(ASK_TITLE)
      expect(await pathOf(web)).equals(`/games/${event}`)
      await ctx.checkpoint('ask-over-event', {
        expect: [
          { id: 'notification-ask' },
          { id: 'notification-ask-continue' }
        ],
        // The event's day and time follow the clock the world was seeded at.
        golden: await stableGolden(web, world.nonce, [], EVENT_WHEN)
      })
      // The browser's own question, answered Allow.
      await setNotifications(ctx, web, 'granted')
      await answerAsk(web, 'continue')
      const row = await registrationWhere(
        ctx,
        rsvper.userId,
        'web',
        'the rsvper’s registration with all three on',
        found => switchesOf(found).every(Boolean)
      )
      await askGone(web)
      await ctx.checkpoint('continued-registered', {
        expect: [{ id: 'notification-ask', absent: true }],
        readBack: async () => {
          expect(row.platform).equals('web')
          const kept = await keptFor(web, rsvper.userId)
          expect(kept.switches).equals(ALL_ON)
          expect(kept.asked).not.equals(null)
        }
      })
      await rsvpInApp(web, rsvper.userId, 2)
      expect(await askAfter(web, 3000), 'asked again').equals(false)
    },

    /** N1b: League management off and on in Account changes only its own column. */
    'league-management-switch': async ctx => {
      const world = await pushTeam(ctx)
      const coach = world.accounts.coach
      const web = await pushBrowser(ctx, 'granted', TALL)
      await signedIn(ctx, web, 'coach', 'granted')
      await openAccount(ctx, web)
      for (const label of SWITCHES) {
        if (await checked(web, label)) continue
        await flip(web, label)
        await follows(web, label, true)
      }
      const on = await registrationWhere(
        ctx,
        coach.userId,
        'web',
        'the coach’s registration with all three on',
        found => switchesOf(found).every(Boolean)
      )
      await flip(web, LEAGUE_MANAGEMENT)
      await follows(web, LEAGUE_MANAGEMENT, false)
      const off = await registrationWhere(
        ctx,
        coach.userId,
        'web',
        'League management off on the registration',
        found => !found.league_management
      )
      await ctx.checkpoint('league-management-off', {
        readBack: async () => {
          expect([off.messages, off.rsvp_events]).deep.equals([true, true])
          expect(off.id).equals(on.id)
          expect(await checked(web, MESSAGES)).equals(true)
          expect(await checked(web, RSVP_EVENTS)).equals(true)
          expect(await checked(web, LEAGUE_MANAGEMENT)).equals(false)
        }
      })
      await flip(web, LEAGUE_MANAGEMENT)
      await follows(web, LEAGUE_MANAGEMENT, true)
      const again = await registrationWhere(
        ctx,
        coach.userId,
        'web',
        'League management on again on the registration',
        found => found.league_management
      )
      await ctx.checkpoint('league-management-on-again', {
        readBack: async () => {
          expect([again.messages, again.rsvp_events]).deep.equals([true, true])
          expect(again.id).equals(off.id)
        }
      })
    }
  }
})
