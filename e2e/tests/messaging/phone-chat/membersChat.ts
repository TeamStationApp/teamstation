/**
 * The Members chat scenarios on a phone, P1 and P2, with the other person
 * on a browser page: `members-chat.e2e.ts` runs them on an iPhone and
 * `members-chat-android.e2e.ts` on an Android phone.
 */
import assert from 'node:assert/strict'

import { dismissNotificationAskOn } from '../../../../src/test/notificationAsk'
import type { HarnessContext } from '../../../core/spec'
import { providerFor } from '../../../rigs/chat/messageLinkFixture'
import { chatLinkUi } from '../../../rigs/chat/messageLinkUi'
import { until } from '../../../rigs/chat2Maestro'
import {
  chatTab,
  firstDeviceOf,
  membersRow,
  pageAs,
  pageShows,
  phoneChatFixture,
  phoneText,
  type Platform,
  preparePhone,
  shot,
  signInPhone
} from './phoneChat'

// Sentence case, as a phone keyboard capitalizes the first typed letter.
export const HELLO = 'Hello 🎉'

/**
 * P1: a parent new to chat signs the app in, opens Hawks Members from the
 * Chat tab, and sends a message once the coach's open page has granted them
 * the history. The bubble is on the phone, and on the coach's page.
 */
export async function firstMessage(
  ctx: HarnessContext,
  platform: Platform
): Promise<void> {
  const f = await phoneChatFixture(ctx, 'coach')
  const { m, appId } = await preparePhone(ctx, platform)
  // The coach's page is their first chat device, open on Members.
  const coach = await chatLinkUi(ctx, f, firstDeviceOf(f, 'coach'), 'web')
  await coach.enter()
  const page = coach.web
  assert(page != null)
  // The open chat's header names its audience ("Team Members").
  await pageShows(page, /members/i, 'Hc’s chat')

  await signInPhone(m, f.people.first)
  await chatTab(m, appId, membersRow(f))
  // Entering messaging asks about notifications; these steps are not
  // about them.
  await dismissNotificationAskOn(m)
  await m.tapOn({ text: membersRow(f) })
  await dismissNotificationAskOn(m)
  // Hc's open page grants N the history; then the composer opens.
  await m.assertNotVisible({
    text: 'Waiting for history to unlock…',
    timeout: 60000
  })
  // The composer by its id: "Message" alone also finds "Message deleted".
  await m.assertVisible({ id: 'chat-composer', enabled: true, timeout: 60000 })
  await m.tapOn({ id: 'chat-composer' })
  await m.inputText({ text: HELLO })
  // Android's keyboard covers Send; iOS's leaves it showing.
  if (platform === 'android') await m.hideKeyboard()
  await m.tapOn({ text: 'Send' })
  await m.assertVisible({ text: HELLO, timeout: 30000 })
  await shot(ctx, m, 'p1-1-phone-sent.png')

  await pageShows(page, HELLO, '“Hello 🎉” on Hc’s page')
  await shot(ctx, coach.m, 'p1-2-hc-web.png')
}

/**
 * P2: a parent who already chats on a browser signs the app in; the phone
 * shows six digits, their own browser's devices page shows the same six,
 * and once that browser approves, the phone opens Members with its history,
 * granted by that web device.
 */
export async function linkDevice(
  ctx: HarnessContext,
  platform: Platform
): Promise<void> {
  const f = pageAs(await phoneChatFixture(ctx), 'second')
  const { m, appId } = await preparePhone(ctx, platform)
  // B's first chat device, and the coach's and N's, which put N's message
  // in Members' history before B's browser links.
  const coachDevice = await providerFor(f, f.as('coach'))
  const parentDevice = await providerFor(f, f.as('second'))
  const firstDevice = await providerFor(f, f.as('first'))
  let parent: Awaited<ReturnType<typeof chatLinkUi>>
  try {
    assert((await firstDevice.engine.sendText(f.members, HELLO)) != null)
    parent = await chatLinkUi(ctx, f, parentDevice, 'web')
    await parent.enter()
    assert(parent.web != null)
    await pageShows(parent.web, HELLO, 'the history on B’s page', 60000)
  } finally {
    // Only B's browser is left to grant: the phone's history is its.
    firstDevice.engine.stop()
    parentDevice.engine.stop()
    coachDevice.engine.stop()
  }
  const web = parent.web

  await signInPhone(m, f.people.second)
  await chatTab(m, appId, 'Link this device')
  await shot(ctx, m, 'p2-1-phone-code.png')
  const shown = (await phoneText(m))
    .map(text => /(\d{3}) ?(\d{3})/.exec(text))
    .find(found => found != null)
  assert(shown != null, 'No six digits on the phone')
  const phoneCode = `${shown[1]}${shown[2]}`

  await parent.m.openLink({ link: `${f.origin}/chat/devices` })
  const label = await until(
    async () =>
      // Page code: no syntax the test transpiler rewrites into a helper.
      (await web.page.evaluate(() => {
        const node = document.querySelector('[aria-label^="Code "]')
        return node == null ? null : node.getAttribute('aria-label')
      })) ?? undefined,
    'the request on B’s page',
    30000
  )
  const webCode = /(\d{6})$/.exec(label)?.[1]
  await shot(ctx, parent.m, 'p2-2-b-web-request.png')
  console.log(`P2 six digits: phone ${phoneCode}, web ${webCode ?? '?'}`)
  assert.equal(webCode, phoneCode, 'The six digits differ')
  // The Approve a person can reach: another copy can sit beneath a panel.
  const approve = '[aria-label^="Approve "]'
  const nth = await until(
    async () => {
      const at = await web.page.evaluate(selector => {
        const nodes = Array.from(document.querySelectorAll(selector))
        return nodes.findIndex(node => {
          const box = node.getBoundingClientRect()
          const top = document.elementFromPoint(
            box.x + box.width / 2,
            box.y + box.height / 2
          )
          return box.width > 0 && top != null && node.contains(top)
        })
      }, approve)
      return at >= 0 ? at : undefined
    },
    'Approve',
    30000
  )
  await parent.m.tapOn({ css: approve, nth })

  await m.assertVisible({ text: membersRow(f), timeout: 60000 })
  // Approved, the device is through chat's gates: the ask comes up.
  await dismissNotificationAskOn(m)
  await m.tapOn({ text: membersRow(f) })
  await dismissNotificationAskOn(m)
  await m.assertVisible({ text: HELLO, timeout: 60000 })
  await shot(ctx, m, 'p2-3-phone-history.png')
}
