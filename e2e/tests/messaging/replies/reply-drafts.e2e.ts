import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  CHAT_COVERS,
  membersFixture,
  openWeb,
  read,
  WEB_SURFACE,
  webChat
} from '../web-chat/webChat'
import { type CaseResult, replyPage } from './replyPage'

/** The browser the harness opened is the one driven, at the width asked. */
async function actualBrowser(
  web: WebSession,
  size: { width: number; height: number }
): Promise<void> {
  const ua = (
    (await web.m.evalBrowserScript({
      script: 'return navigator.userAgent'
    })) as {
      data: unknown
    }
  ).data
  const version = /Chrome\/(\d+)\./.exec(
    await web.page.browser().version()
  )?.[1]
  assert(
    typeof ua === 'string' &&
      version != null &&
      ua.includes('Chrome/' + version + '.'),
    'The actual awaited Chrome is required'
  )
  const viewport = await read<{ width: number; height: number }>(
    web.m,
    'return JSON.stringify({width:innerWidth,height:innerHeight});'
  )
  assert.equal(
    viewport.width,
    size.width,
    'The requested viewport width must actually be active'
  )
}

const SIZE = { width: 1440, height: 1000 }

/**
 * In a new direct conversation started from New message: cancelling a
 * reply keeps the draft and its file; a blocked send keeps all three and a
 * retry makes exactly one post; a reply to a reply quotes only that reply;
 * deleting one's own original turns its quotes into Message deleted and
 * purges its pin.
 */
async function draftsRetryNestingAndDeletion(
  ctx: HarnessContext
): Promise<void> {
  const chat = await webChat(ctx)
  const results: CaseResult[] = []
  try {
    const members = await membersFixture(chat)
    // A three-adult room, which the destructive cases must stay out of.
    const coach = await chat.provider('Hc')
    await chat.provider('Ha')
    const shared = await coach.client.createDm([
      chat.people.Ha.userId,
      chat.people.Hs.userId
    ])
    const { web, m } = await openWeb(ctx, chat, 'Hc', SIZE, '/chat')
    await actualBrowser(web, SIZE)
    const page = replyPage(ctx, chat)
    try {
      await page.small(
        m,
        results,
        chat.people.Hs.userId,
        shared.id,
        members.conversationId
      )
      assert(
        results.every(result => result.pass),
        'One or more actual reply checks failed'
      )
    } finally {
      await m.clearNetworkMocks().catch(() => undefined)
    }
  } finally {
    writeFileSync(
      ctx.artifact('reply-results.json'),
      `${JSON.stringify({ cases: results }, null, 2)}\n`
    )
    await chat.stop()
  }
}

export default defineHarness({
  id: 'messaging/replies/reply-drafts',
  title:
    'A chat reply’s draft survives cancel and a failed send, nests no quote, and a deleted original is withheld',
  kind: 'e2e',
  covers: [
    ...CHAT_COVERS,
    'src/app/chat/ReplyQuote.tsx',
    'src/app/chat/Composer.tsx',
    'src/app/chat/chatComposeModel.ts',
    'src/app/chat/NewDmScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['web-chat'],
  exclusive: false,
  surfaces: WEB_SURFACE,
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'drafts-retry-nesting-and-deletion': draftsRetryNestingAndDeletion
  }
})
