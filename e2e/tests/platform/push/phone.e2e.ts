import { expect } from 'chai'

import { navTabId } from '../../../../src/app/components/tabBarModel'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import type { CapturedPush } from '../../../rigs/push/captured'
import {
  allSwitchesOn,
  answerAsk,
  answerSystemAsk,
  appIdOf,
  ASK_CONTINUE,
  ASK_NOT_NOW,
  ASK_TITLE,
  askAfter,
  bannerShown,
  BLOCKED,
  bodyOf,
  chatTab,
  CLOCK_SLACK_MS,
  deliverToPhone,
  dismissLogBox,
  escapeRegex,
  EVENT_SCREEN,
  EVENT_TITLE,
  freshInstall,
  holding,
  inFront,
  LEAGUE_MANAGEMENT,
  liveRegistrationCount,
  messageOf,
  MESSAGES,
  nextPush,
  nothingShown,
  type NotifiedPhone,
  notifiedPhone,
  onScreen,
  openAccount,
  openAppLink,
  type PhonePlatform,
  platformOf,
  pushesMatching,
  type PushPhone,
  registerStandIn,
  REMINDER_WAIT_MS,
  reminderFor,
  REPLIES_OPEN,
  RSVP_EVENTS,
  rsvpInApp,
  SETTINGS_APP,
  showNotification,
  signInOnPhone,
  signOut,
  stampNow,
  systemAskShown,
  tapNotification,
  toggleSwitch,
  wakeFor
} from '../../../rigs/push/phonePush'
import {
  chatClientFor,
  clientFor,
  pause,
  switchesOf,
  until
} from '../../../rigs/push/pushWorld'

/**
 * Notifications in the caller's build on a real phone (N5 on Android, N6 on
 * an iPhone), against the stack, whose push capture takes every push the
 * server sends. Each scenario seeds its own `push-team` world: `sender`
 * writes from a chat client of the test's own, `coach` is the phone's
 * person, and `rsvper`, `refusing` and `fresh` are people the app has not
 * asked about notifications yet. A push reaches the phone only through
 * `deliverToPhone` (`e2e/rigs/push/phonePush.ts`), which blocks until the
 * push capture can deliver.
 */

/**
 * What the banner of a DM says on iOS: its text, opened by the notification
 * extension, or the server's own body where the extension did not run.
 */
const dmBanner = (text: string, from: string | undefined): string =>
  `.*(${escapeRegex(text)}|New message from ${escapeRegex(from ?? '')}).*`

/** Runs `steps` with the sender's chat client, and stops it after. */
async function asSender<T>(
  ctx: HarnessContext,
  phone: Pick<NotifiedPhone, 'sender'>,
  steps: (
    engine: Awaited<ReturnType<typeof chatClientFor>>['engine']
  ) => Promise<T>
): Promise<T> {
  const { engine } = await chatClientFor(ctx, phone.sender)
  try {
    return await steps(engine)
  } finally {
    engine.stop()
  }
}

/** The DM's wake as the server sends it to this platform. */
function expectDmWake(
  platform: PhonePlatform,
  push: CapturedPush,
  from: string
): void {
  const wake = bodyOf(push)
  expect(wake.dm, 'a DM wake says it is a DM').equals(true)
  expect(wake.from, 'a DM wake names who wrote').equals(from)
  if (platform === 'ios') {
    const aps = (messageOf(push).payload as Record<string, any> | undefined)
      ?.aps as Record<string, unknown> | undefined
    expect(
      aps?.['mutable-content'],
      'a DM is an alert the notification extension may rewrite'
    ).equals(1)
  }
}

/** Brings the phone's home screen up, the app in the background. */
async function home(m: PushPhone): Promise<void> {
  await m.pressKey({ key: 'home' })
  await pause(2000)
}

export default defineHarness({
  id: 'platform/push/phone',
  title:
    'The app asks about notifications at the right moments; a DM, a mention and an RSVPed event’s reminder notify the phone and a tap opens what each is about; a seen, read, signed-out or refused phone shows nothing',
  kind: 'e2e',
  covers: [
    'android/app/src/*/java/app/teamstation/app/push/**',
    'e2e/rigs/push/**',
    'ios/TeamStation/Push/**',
    'ios/TeamStationNotifications/**',
    'src/app/platform/notificationSwitches*',
    'src/app/platform/pushDevice*',
    'src/app/platform/pushState.ts',
    'src/app/push/**',
    'src/server/push/**',
    'src/server/routes/push.ts'
  ],
  stack: 'isolated',
  fixtures: ['push-team'],
  // The run's push queue has a fixed Valkey prefix: one at a time.
  exclusive: true,
  surfaces: {
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone', 'push'], simulator: 'never' }
      ]
    },
    'ios-app': {
      devices: [
        { role: 'phone', needs: ['ios-phone', 'push'], simulator: 'never' }
      ]
    }
  },
  services: ['push-capture'],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 25,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    /**
     * The app's ask (Paul, 2026-11-17), on a fresh install: an RSVP asks
     * once its sheet has closed, and Continue turns all three switches on,
     * the system asks and a registration follows; allowed already, the Chat
     * tab turns them on for someone else with no question; not decided, the
     * Chat tab asks, and Not Now is never asked again.
     */
    'ask-flow': async ctx => {
      const world = await ctx.fixture('push-team')
      const platform = platformOf(ctx)
      const appId = appIdOf(ctx)
      const m = ctx.attached('phone') as PushPhone
      const { rsvper, refusing, fresh } = world.accounts
      const event = world.ids.event

      // a. An RSVP answered in the app asks, once its sheet has closed.
      await freshInstall(ctx, m, appId)
      await signInOnPhone(ctx, m, platform, 'rsvper')
      await openAppLink(m, platform, `games/${event}`, EVENT_SCREEN)
      expect(
        await askAfter(m, 3000),
        'an event opened by its link asks'
      ).equals(false)
      await rsvpInApp(m, platform, rsvper.userId, 0)
      await m.extendedWaitUntil({
        visible: { id: ASK_CONTINUE },
        timeout: 30000
      })
      await dismissLogBox(m, platform)
      await pause(1000)
      await ctx.checkpoint('ask-modal', {
        expect: [
          { id: ASK_CONTINUE },
          { text: ASK_TITLE },
          { text: 'Not Now' }
        ],
        golden: {}
      })
      await answerAsk(m, platform, 'continue')
      await answerSystemAsk(m, platform, 'allow', REPLIES_OPEN)
      const row = await allSwitchesOn(ctx, rsvper.userId, platform)
      await rsvpInApp(m, platform, rsvper.userId, 2)
      await ctx.checkpoint('continue-registers', {
        expect: [{ id: REPLIES_OPEN }, { id: ASK_CONTINUE, absent: true }],
        readBack: async () => {
          expect(switchesOf(row), 'Continue turns all three on').deep.equals([
            true,
            true,
            true
          ])
          expect(await askAfter(m, 1000), 'asked again').equals(false)
        }
      })

      // b. Allowed already, the Chat tab turns all three on for someone else
      // with no question.
      await signOut(m, platform)
      await signInOnPhone(ctx, m, platform, 'refusing')
      await chatTab(m)
      // This phone set up for chat, the ask's moment comes.
      expect(
        await askAfter(m, 15000),
        'an allowed phone showed the ask'
      ).equals(false)
      // An iPhone signed out on this install has let go of its APNs token,
      // and may not hand a new one back until the app starts again: started
      // again, it registers with the switches it keeps.
      const quiet = await allSwitchesOn(
        ctx,
        refusing.userId,
        platform,
        platform === 'ios' ? 20000 : 60000
      ).catch(async (error: unknown) => {
        if (platform !== 'ios') throw error
        await m.killApp({ appId })
        await m.launchApp({ appId, stopApp: true })
        return await allSwitchesOn(ctx, refusing.userId, platform)
      })
      expect(switchesOf(quiet), 'the Chat tab turns all three on').deep.equals([
        true,
        true,
        true
      ])

      // c. Not decided, the Chat tab asks someone never asked; Not Now is
      // kept.
      await freshInstall(ctx, m, appId)
      await signInOnPhone(ctx, m, platform, 'fresh')
      await chatTab(m)
      await m.extendedWaitUntil({
        visible: { id: ASK_NOT_NOW },
        timeout: 90000
      })
      await m.assertVisible({ text: ASK_TITLE })
      await answerAsk(m, platform, 'not-now')
      await pause(2000)
      expect(
        await systemAskShown(m, platform),
        'Not Now asks the system'
      ).equals(false)
      expect(await onScreen(m, ASK_CONTINUE), 'Not Now left the ask up').equals(
        false
      )
      await m.tapOn({ id: navTabId('home') })
      await chatTab(m)
      expect(await askAfter(m, 5000), `${fresh.role} was asked again`).equals(
        false
      )
      await ctx.checkpoint('not-now-kept', {
        expect: [{ text: 'New message' }, { id: ASK_CONTINUE, absent: true }]
      })
    },

    /**
     * Signed in as the coach, chat set up, all three switches on: a DM
     * notifies the phone with the app open and in the background, a mention
     * (a normal-priority or background wake) notifies it and a plain group
     * message does not, and a reminder for the event the coach said yes to
     * notifies it; a tap on each opens what it is about.
     */
    'dm-mention-reminder-taps': async ctx => {
      const phone = await notifiedPhone(ctx, { photograph: true })
      const { world, m, platform, coach, sender, registration, since } = phone
      const { dm, members, event } = world.ids
      // Saved after the phone registered; the stack's primary sweeps
      // reminders every five minutes.
      const coachApi = await clientFor(ctx, coach)
      await coachApi.saveRsvp(event, coach.userId, 'yes')
      await asSender(ctx, phone, async engine => {
        const stamp = stampNow()
        const dmText = `Bring the cones, ${stamp}`
        await engine.open(dm)
        await engine.sendText(dm, dmText)
        const dmPush = await nextPush(
          ctx,
          since,
          registration.id,
          'the DM’s wake',
          wakeFor(dm)
        )
        expectDmWake(platform, dmPush, sender.displayName)
        const from = bodyOf(dmPush).from
        const dmNotice = platform === 'ios' ? dmBanner(dmText, from) : dmText

        // The app open, on Account: the DM shows over it.
        await showNotification(ctx, m, dmPush, dmText)
        await ctx.checkpoint('dm-notification', {
          expect: platform === 'android' ? [{ text: holding(dmText) }] : [],
          golden: {}
        })
        await tapNotification(ctx, m, dmNotice, holding(dmText))
        // In the background.
        await home(m)
        await showNotification(ctx, m, dmPush, dmText)
        await tapNotification(ctx, m, dmNotice, holding(dmText))

        // A mention, sent as a normal-priority (Android) or background (iOS)
        // wake, to the backgrounded app.
        await home(m)
        const mentionText = `@${coach.displayName} has the scorebook, ${stamp}`
        await engine.open(members)
        await engine.sendText(members, mentionText, {
          mentions: [coach.userId]
        })
        const mention = await nextPush(
          ctx,
          since,
          registration.id,
          'the mention’s wake',
          wakeFor(members)
        )
        const mentionWake = bodyOf(mention)
        if (platform === 'android')
          expect(
            messageOf(mention).priority,
            'a group wake is sent at normal priority'
          ).equals('normal')
        else
          expect(
            messageOf(mention).pushType,
            'a group wake without iosFiltering is a background push'
          ).equals('background')
        const mentionTitle = `${mentionWake.from ?? ''} in ${mentionWake.title ?? ''}`
        await showNotification(ctx, m, mention, mentionTitle)
        await tapNotification(ctx, m, mentionTitle, holding(mentionText))

        // A plain group message posts nothing.
        await home(m)
        const plainText = `Practice moved inside, ${stamp}`
        await engine.sendText(members, plainText)
        const plain = await nextPush(
          ctx,
          since,
          registration.id,
          'the plain message’s wake',
          wakeFor(members, mentionWake.seq)
        )
        await nothingShown(ctx, m, [plain], [holding(plainText)])

        // The reminder for the event the coach said yes to.
        const reminder = await nextPush(
          ctx,
          since,
          registration.id,
          'the reminder',
          reminderFor(event),
          REMINDER_WAIT_MS
        )
        const reminded = bodyOf(reminder)
        await home(m)
        await showNotification(ctx, m, reminder, EVENT_TITLE)
        if (platform === 'android')
          await m.assertVisible({ text: holding(reminded.body ?? '') })
        await tapNotification(ctx, m, EVENT_TITLE, holding(EVENT_TITLE))
        await pause(1500)
        await ctx.checkpoint('reminder-opens-event', {
          expect: [{ text: holding(EVENT_TITLE) }],
          golden: {}
        })
      })
    },

    /**
     * A DM for an app with no process: on iOS, swiped away, a DM alert still
     * comes, and a tap on its banner launches the app cold, straight into
     * the conversation; on Android a process that is gone posts it, and a
     * tap opens the conversation.
     */
    'cold-launch-tap': async ctx => {
      const phone = await notifiedPhone(ctx)
      const { world, m, appId, platform, sender, registration, since } = phone
      const { dm } = world.ids
      await asSender(ctx, phone, async engine => {
        const stamp = stampNow()
        await engine.open(dm)
        let lastSeq = -1
        if (platform === 'ios') {
          // Swiped away: an alert still comes.
          await home(m)
          await m.killApp({ appId })
          const lateText = `Bus leaves at 4, ${stamp}`
          await engine.sendText(dm, lateText)
          const late = await nextPush(
            ctx,
            since,
            registration.id,
            'the DM’s wake',
            wakeFor(dm)
          )
          expectDmWake(platform, late, sender.displayName)
          lastSeq = bodyOf(late).seq ?? lastSeq
          expect(
            await bannerShown(
              ctx,
              m,
              late,
              dmBanner(lateText, bodyOf(late).from)
            ),
            'a DM alert comes to a swiped-away app'
          ).equals(true)
          // The banner above goes first.
          await pause(10000)
        }
        await home(m)
        await m.killApp({ appId })
        const coldText = `Gate code is 4410, ${stamp}`
        await engine.sendText(dm, coldText)
        const cold = await nextPush(
          ctx,
          since,
          registration.id,
          'the cold DM’s wake',
          wakeFor(dm, lastSeq)
        )
        expectDmWake(platform, cold, sender.displayName)
        await showNotification(ctx, m, cold, coldText)
        await tapNotification(
          ctx,
          m,
          platform === 'ios' ? dmBanner(coldText, bodyOf(cold).from) : coldText,
          holding(coldText)
        )
        await pause(1500)
        await ctx.checkpoint('cold-opens-conversation', {
          expect: [{ text: holding(coldText) }],
          golden: {}
        })
      })
    },

    /**
     * Seen: with the DM on screen, a DM that comes is read within the hold
     * and wakes nobody, and a wake for that conversation shows nothing.
     * Read elsewhere: a DM shown on the phone goes once the coach reads it on
     * another device, by the read push the server sends the phone.
     */
    'seen-and-read-clear': async ctx => {
      const phone = await notifiedPhone(ctx)
      const { world, m, platform, coach, sender, registration, since } = phone
      const { dm } = world.ids
      await asSender(ctx, phone, async engine => {
        const stamp = stampNow()
        const dmText = `Bring the cones, ${stamp}`
        await engine.open(dm)
        await engine.sendText(dm, dmText)
        const dmPush = await nextPush(
          ctx,
          since,
          registration.id,
          'the DM’s wake',
          wakeFor(dm)
        )
        expectDmWake(platform, dmPush, sender.displayName)
        const dmSeq = bodyOf(dmPush).seq ?? -1

        // The DM on screen; a DM that comes is read within the hold.
        await openAppLink(m, platform, `chat/${dm}`, holding(dmText))
        await m.extendedWaitUntil({
          visible: { text: holding(dmText) },
          timeout: 60000
        })
        const seenText = `Seen as it came, ${stamp}`
        await engine.sendText(dm, seenText)
        await m.extendedWaitUntil({
          visible: { text: holding(seenText) },
          timeout: 30000
        })
        // Past the stack's 2 s hold, and the sender's next turn.
        await pause(6000)
        await ctx.checkpoint('seen-wakes-nobody', {
          expect: [{ text: holding(seenText) }],
          readBack: async () => {
            const woke = await pushesMatching(
              ctx,
              since,
              registration.id,
              wakeFor(dm, dmSeq)
            )
            expect(woke, 'a DM read on screen woke the phone').deep.equals([])
          }
        })
        // A wake for the conversation on screen shows nothing.
        await nothingShown(
          ctx,
          m,
          [dmPush],
          [
            platform === 'ios'
              ? dmBanner(dmText, bodyOf(dmPush).from)
              : holding(dmText)
          ]
        )

        // Read on another device: the DM shown here goes.
        await home(m)
        const elsewhereText = `Read on another device, ${stamp}`
        await engine.sendText(dm, elsewhereText)
        const elsewhere = await nextPush(
          ctx,
          since,
          registration.id,
          'the DM’s wake',
          wakeFor(dm, dmSeq)
        )
        const elsewhereSeq = bodyOf(elsewhere).seq
        const notice =
          platform === 'ios'
            ? dmBanner(elsewhereText, bodyOf(elsewhere).from)
            : holding(elsewhereText)
        await deliverToPhone(ctx, m, elsewhere)
        await m.openNotifications()
        await m.extendedWaitUntil({ visible: { text: notice }, timeout: 30000 })
        const otherDevice = await clientFor(ctx, coach)
        await otherDevice.markChatRead(dm, elsewhereSeq ?? 0)
        const read = await nextPush(
          ctx,
          since,
          registration.id,
          'the read push',
          body =>
            body.t === 'read' && body.c === dm && body.seq === elsewhereSeq
        )
        if (platform === 'android')
          expect(
            messageOf(read).priority,
            'the read push is sent at normal priority'
          ).equals('normal')
        else
          expect(
            messageOf(read).pushType,
            'the read push is a background push'
          ).equals('background')
        await deliverToPhone(ctx, m, read)
        await m.extendedWaitUntil({
          notVisible: { text: notice },
          timeout: 30000
        })
        await m.pressKey({ key: platform === 'android' ? 'back' : 'home' })
      })
    },

    /**
     * Signing out lets go of the phone: the server holds no live
     * registration for it, and a DM or a reminder that reaches it anyway
     * shows nothing.
     */
    'signed-out-silent': async ctx => {
      const phone = await notifiedPhone(ctx)
      const { world, m, platform, coach, registration, since } = phone
      const { dm, event } = world.ids
      const coachApi = await clientFor(ctx, coach)
      await coachApi.saveRsvp(event, coach.userId, 'yes')
      const stamp = stampNow()
      const dmText = `Bring the cones, ${stamp}`
      const dmPush = await asSender(ctx, phone, async engine => {
        await engine.open(dm)
        await engine.sendText(dm, dmText)
        return await nextPush(
          ctx,
          since,
          registration.id,
          'the DM’s wake',
          wakeFor(dm)
        )
      })
      // Captured while the phone was signed in: the reminder goes only to a
      // live registration.
      const reminder = await nextPush(
        ctx,
        since,
        registration.id,
        'the reminder',
        reminderFor(event),
        REMINDER_WAIT_MS
      )
      await signOut(m, platform)
      await until('no live registration for the phone', async () =>
        (await liveRegistrationCount(ctx, coach.userId, platform)) === 0
          ? true
          : undefined
      )
      await ctx.checkpoint('signed-out', {
        expect: [{ text: 'Use a password instead' }],
        readBack: async () => {
          expect(
            await liveRegistrationCount(ctx, coach.userId, platform),
            'a signed-out phone is woken'
          ).equals(0)
        }
      })
      await home(m)
      await nothingShown(
        ctx,
        m,
        [dmPush, reminder],
        [
          platform === 'ios'
            ? dmBanner(dmText, bodyOf(dmPush).from)
            : holding(dmText),
          holding(EVENT_TITLE)
        ]
      )
    },

    /**
     * A fresh install keeps nothing of an old one's switches: all off, and
     * nothing asked at sign-in. Turned on here and refused, the switch stays
     * on with the blocked line, the phone is not asked again, and a DM or a
     * reminder that reaches it shows nothing.
     */
    'refused-blocked': async ctx => {
      const since = Date.now() - CLOCK_SLACK_MS
      const world = await ctx.fixture('push-team')
      const platform = platformOf(ctx)
      const appId = appIdOf(ctx)
      const m = ctx.attached('phone') as PushPhone
      const { coach, sender } = world.accounts
      const { dm, event } = world.ids
      // A refused phone registers nothing, so the pushes it is handed are
      // the ones the server sends a phone of the same kind of the coach's.
      const coachApi = await clientFor(ctx, coach)
      const standIn = await registerStandIn(coachApi, platform)
      await coachApi.saveRsvp(event, coach.userId, 'yes')

      await freshInstall(ctx, m, appId)
      await signInOnPhone(ctx, m, platform, 'coach')
      await openAccount(m, platform)
      expect(
        await systemAskShown(m, platform),
        'the phone asked at sign-in'
      ).equals(false)
      await m.assertNotVisible({ text: BLOCKED })
      await toggleSwitch(m, platform, MESSAGES)
      await answerSystemAsk(m, platform, 'deny', MESSAGES)
      await m.extendedWaitUntil({ visible: { text: BLOCKED }, timeout: 30000 })
      await ctx.checkpoint('blocked-line', {
        expect: [{ text: MESSAGES }, { text: BLOCKED }],
        golden: {}
      })
      // Refused once, the phone is not asked again.
      await toggleSwitch(m, platform, RSVP_EVENTS)
      await pause(2000)
      expect(
        await systemAskShown(m, platform),
        'a refused phone was asked again'
      ).equals(false)
      await ctx.checkpoint('still-blocked', {
        expect: [
          { text: RSVP_EVENTS },
          { text: LEAGUE_MANAGEMENT },
          { text: BLOCKED }
        ]
      })

      const stamp = stampNow()
      const dmText = `Bring the cones, ${stamp}`
      const { engine } = await chatClientFor(ctx, sender)
      try {
        await engine.open(dm)
        await engine.sendText(dm, dmText)
      } finally {
        engine.stop()
      }
      const dmPush = await nextPush(
        ctx,
        since,
        standIn,
        'the DM’s wake',
        wakeFor(dm)
      )
      await home(m)
      await nothingShown(
        ctx,
        m,
        [dmPush],
        [
          platform === 'ios'
            ? dmBanner(dmText, bodyOf(dmPush).from)
            : holding(dmText)
        ]
      )
      const reminder = await nextPush(
        ctx,
        since,
        standIn,
        'the reminder',
        reminderFor(event),
        REMINDER_WAIT_MS
      )
      await nothingShown(ctx, m, [reminder], [holding(EVENT_TITLE)])
    },

    /**
     * Refused at the system: the coach, who changed the switches in Account
     * on this install, is never asked by the app, so an RSVP changes
     * nothing; the person signed in after, never asked here, is asked at an
     * RSVP, and Continue opens this app's notification settings; back in the
     * app, Account shows the blocked line.
     */
    'ask-refused-opens-settings': async ctx => {
      const world = await ctx.fixture('push-team')
      const platform = platformOf(ctx)
      const appId = appIdOf(ctx)
      const m = ctx.attached('phone') as PushPhone
      const { coach, rsvper } = world.accounts
      const event = world.ids.event

      await freshInstall(ctx, m, appId)
      await signInOnPhone(ctx, m, platform, 'coach')
      await openAccount(m, platform)
      await toggleSwitch(m, platform, MESSAGES)
      await answerSystemAsk(m, platform, 'deny', MESSAGES)
      await m.extendedWaitUntil({ visible: { text: BLOCKED }, timeout: 30000 })

      // Account's choice stands: an RSVP asks nothing.
      await openAppLink(m, platform, `games/${event}`, EVENT_SCREEN)
      await rsvpInApp(m, platform, coach.userId, 0)
      expect(
        await askAfter(m, 5000),
        'the coach, who chose in Account, was asked'
      ).equals(false)

      await signOut(m, platform)
      await signInOnPhone(ctx, m, platform, 'rsvper')
      await openAppLink(m, platform, `games/${event}`, EVENT_SCREEN)
      await rsvpInApp(m, platform, rsvper.userId, 0)
      await m.extendedWaitUntil({
        visible: { id: ASK_CONTINUE },
        timeout: 30000
      })
      await ctx.checkpoint('refused-ask', {
        expect: [{ id: ASK_CONTINUE }, { text: ASK_TITLE }]
      })
      // Settings not running before, so its coming up is Continue's.
      if (platform === 'ios')
        await m.stopApp({ appId: SETTINGS_APP.ios }).catch((error: unknown) => {
          ctx.degrade(`Settings not stopped first: ${String(error)}`)
        })
      await answerAsk(m, platform, 'continue')
      await until(
        'the Settings app in front',
        async () =>
          (await inFront(m)) === SETTINGS_APP[platform] ? true : undefined,
        30000
      )
      // Back by the app's own link: a launch could grant the permission.
      await openAccount(m, platform)
      await ctx.checkpoint('blocked-after-settings', {
        expect: [{ text: MESSAGES }, { text: BLOCKED }]
      })
    }
  }
})
