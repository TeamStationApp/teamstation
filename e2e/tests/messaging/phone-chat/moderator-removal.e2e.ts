import assert from 'node:assert/strict'

import { dismissNotificationAskOn } from '../../../../src/test/notificationAsk'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { pageQuestionAtRest } from '../../../rigs/chat/deleteQuestion'
import { providerFor } from '../../../rigs/chat/messageLinkFixture'
import { chatLinkUi } from '../../../rigs/chat/messageLinkUi'
import { until } from '../../../rigs/chat2Maestro'
import {
  openOnPhone,
  pageShows,
  phoneChatFixture,
  preparePhone,
  shot,
  signInPhone
} from './phoneChat'

const HELLO = 'hello 🎉'

/**
 * Taps the first button on the page, of those a person can see, whose
 * words end with `words` (a button's words follow its icon).
 */
async function press(web: WebSession, m: any, words: string): Promise<void> {
  const nth = await until(
    async () => {
      // Page code: no syntax the test transpiler rewrites into a helper.
      const at = await web.page.evaluate(
        ending =>
          Array.from(document.querySelectorAll('[role="button"]')).findIndex(
            node =>
              node.textContent != null &&
              node.textContent.endsWith(ending) &&
              node.getBoundingClientRect().width > 0
          ),
        words
      )
      return at >= 0 ? at : undefined
    },
    words,
    30000
  )
  await m.tapOn({ css: '[role="button"]', nth })
}

/**
 * P4, on an iPhone: the coach's web page deletes for everyone a parent's
 * message in Members, and the phone, another parent's, shows "Removed by a
 * moderator" in its place.
 */
async function deleteForEveryone(ctx: HarnessContext): Promise<void> {
  const f = await phoneChatFixture(ctx, 'coach')
  const { m, appId } = await preparePhone(ctx, 'ios')
  const coachDevice = await providerFor(f, f.as('coach'))
  const firstDevice = await providerFor(f, f.as('first'))
  let coach: Awaited<ReturnType<typeof chatLinkUi>>
  let helloId: string
  try {
    const hello = await firstDevice.engine.sendText(f.members, HELLO)
    assert(hello != null, 'N’s message must be sent')
    helloId = hello.id
    coach = await chatLinkUi(ctx, f, coachDevice, 'web')
    await coach.enter()
    assert(coach.web != null)
    await pageShows(coach.web, HELLO, '“hello 🎉” on Hc’s page')
  } finally {
    // The coach's page is the moderator from here.
    firstDevice.engine.stop()
    coachDevice.engine.stop()
  }
  const web = coach.web

  await signInPhone(m, f.people.second)
  await openOnPhone(m, appId, `/chat/${encodeURIComponent(f.members)}`, {
    id: 'chat-composer'
  })
  await dismissNotificationAskOn(m)
  await m.assertVisible({ text: HELLO, timeout: 60000 })

  // A desktop page offers a message's actions from its hover control.
  const row = `[data-testid="chat-message-${helloId}"]`
  await coach.m.hoverOn({ css: row })
  await coach.m.tapOn({ css: `${row} [aria-label="More message actions"]` })
  // Delete, then its confirmation that it removes it for everyone.
  await press(web, coach.m, 'Delete')
  await pageShows(
    web,
    'This message will be removed for everyone.',
    'the removal confirmation'
  )
  await pageQuestionAtRest(coach.m)
  await press(web, coach.m, 'Delete')
  await pageShows(web, 'Removed by a moderator', 'the removal on Hc’s page')
  await shot(ctx, coach.m, 'p4-1-hc-web-removed.png')

  await m.assertVisible({ text: 'Removed by a moderator', timeout: 60000 })
  await m.assertNotVisible({ text: HELLO, timeout: 30000 })
  await shot(ctx, m, 'p4-2-phone-removed.png')
}

export default defineHarness({
  id: 'messaging/phone-chat/moderator-removal',
  title:
    'A coach deletes a parent’s Members message for everyone from the web, and an iPhone shows it removed by a moderator',
  kind: 'e2e',
  covers: [
    'src/app/chat/MessageMenu.tsx',
    'src/app/chat/ConversationScreen.tsx',
    'src/server/chat/**'
  ],
  stack: 'isolated',
  fixtures: ['phone-chat'],
  exclusive: false,
  surfaces: {
    // The app on the iPhone, the coach on the runner's browser.
    'web-chromium': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }],
      browser: { role: 'browser', needs: [] }
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'delete-for-everyone': deleteForEveryone }
})
