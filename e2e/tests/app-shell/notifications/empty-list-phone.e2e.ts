import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { idsWith } from '../../../rigs/app-shell/longListsLogic'
import {
  all,
  openPath,
  openPhone,
  pause,
  tap,
  visible
} from '../../../rigs/app-shell/longListsPhone'
import {
  NOTICE_ROW,
  notificationsOn
} from '../../../rigs/app-shell/notificationsPhone'

/**
 * On a phone, a list with nothing in it opened from one that is scrolled a
 * little: the page ends at its top with its title drawn once. Then a reminder
 * is dismissed. How the page eases there, and how the card closes, are judged
 * from the recording, `empty-list`. In a browser every frame is measured by
 * `app-shell/notifications/inbox-motion#change-while-scrolled`.
 */
async function sentWhileScrolled(ctx: HarnessContext): Promise<void> {
  await ctx.fixture('pending-history')
  const phone = await openPhone(ctx)
  const { m } = phone
  await ctx.signIn('small', m)
  await m.assertVisible({ text: 'Account, .*', timeout: 60000 })
  await openPath(phone, 'notifications')
  await visible(m, 'Pending')
  await m.assertVisible({ id: `${NOTICE_ROW}.*`, timeout: 30000 })
  const { title, pills, press, change, scrollTitleAway } = notificationsOn(m)
  const rows = async (): Promise<string[]> => idsWith(await all(m), NOTICE_ROW)

  await recordScreen(m, ctx.runDir, 'empty-list', async () => {
    expect(await title(), 'at rest').equals('page')
    const top = await pills()
    await change('History')
    const place = await scrollTitleAway()
    expect(top - place, 'the page scrolled').greaterThan(20)

    await press('Sent')
    await visible(m, 'No sent invitations are waiting for approval.')
    expect(await title(), 'Sent, at rest').equals('page')
    expect(await pills(), 'the page at its top').closeTo(top, 1)
    expect(await rows(), 'nothing sent').deep.equals([])

    await press('Pending')
    await m.assertVisible({ id: `${NOTICE_ROW}.*`, timeout: 30000 })
    await pause(1000)
    const before = await rows()
    await tap(m, 'Dismiss')
    await pause(1500)
    expect(await title(), 'a reminder dismissed').equals('page')
    expect(await rows(), 'reminders come first').not.includes(before[0])
  })
  await ctx.checkpoint('reminder-dismissed', { expect: [{ text: 'Pending' }] })
}

export default defineHarness({
  id: 'app-shell/notifications/empty-list-phone',
  title: 'Notifications eases to its top on a phone when the list is empty',
  kind: 'e2e',
  covers: [
    'src/app/screens/NotificationsScreen.tsx',
    'src/app/components/useHeldPage.ts',
    'src/app/components/MovingCardList.tsx'
  ],
  stack: 'isolated',
  fixtures: ['pending-history'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'sent-while-scrolled': sentWhileScrolled }
})
