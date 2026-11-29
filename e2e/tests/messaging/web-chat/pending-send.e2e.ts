import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  CHAT_COVERS,
  coachSongsDm,
  dismissNotificationAskOn,
  membersFixture,
  openWeb,
  WEB_SURFACE,
  webChat
} from './webChat'

/** How long the stack holds the conversation's send on its way to the API. */
const HOLD_MS = 30000

/**
 * A send still on its way when the reader leaves the conversation and comes
 * back: the returning composer refuses a second submission, a newer draft
 * typed meanwhile survives the old send's completion, and the send makes
 * exactly one post. The stack holds the conversation's requests on their
 * way to the API until the reader has returned and typed.
 */
async function pendingSendSuccess(
  ctx: HarnessContext,
  narrow: boolean
): Promise<void> {
  const control = ctx.stack.control
  assert(control != null, 'the stack has no control routes')
  const chat = await webChat(ctx)
  try {
    const fixture = await membersFixture(chat)
    const conversation = await coachSongsDm(chat)
    const other = fixture.conversationId
    assert.notEqual(conversation, other)
    const { m } = await openWeb(
      ctx,
      chat,
      narrow ? 'Hs' : 'Hc',
      narrow ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
      '/chat'
    )
    const value = (reply: unknown): unknown => {
      const data = (reply as { data: unknown }).data
      return typeof data === 'string' ? JSON.parse(data) : data
    }
    const input = async (text: string): Promise<void> => {
      await m.evalBrowserScript({
        script: `const input=document.querySelector('[data-testid="chat-composer"]');if(!input)throw new Error('Composer missing');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,${scriptLiteral(text)});input.dispatchEvent(new Event('input',{bubbles:true}));return true`
      })
    }
    const select = async (id: string, back: boolean): Promise<void> => {
      if (narrow && back) await m.tapOn({ text: 'Back' })
      const css =
        '[data-testid=' + JSON.stringify('chat-conversation-' + id) + ']'
      await m.scrollUntilVisible({
        element: { css },
        direction: 'DOWN',
        timeout: 20000
      })
      await m.tapOn({ css })
      await m.assertVisible({
        css: '[data-testid="chat-composer"]',
        timeout: 30000
      })
      await dismissNotificationAskOn(m)
    }
    const prefix = '/api/v1/chat/conversations/' + conversation + '/messages'
    const posts = async (): Promise<number> =>
      Number(
        (
          await control.sql(
            "select count(*)::int as n from chat_messages where conversation_id = $1 and kind = 'post'",
            [conversation]
          )
        ).rows[0]?.n
      )
    const forwardedPosts = async (): Promise<number> =>
      (
        (await control.call(
          'GET',
          'requests?since=0&path=' + encodeURIComponent(prefix)
        )) as { requests: Array<{ method: string; path: string }> }
      ).requests.filter(
        request => request.method === 'POST' && request.path === prefix
      ).length
    try {
      await m.openLink({ link: chat.origin + '/chat' })
      await select(conversation, false)
      await select(other, true)
      await select(conversation, true)
      const outcome = 'success'
      const marker = `Submitted ${outcome} ${Date.now()}`
      const next = `New unsent ${outcome} ${Date.now()}`
      await input(marker)
      const before = Number(
        value(
          await m.evalBrowserScript({
            script: `const response=await fetch(${scriptLiteral(chat.api + '/chat/conversations')},{credentials:'include'});const rows=await response.json();return rows.find(row=>row.id===${scriptLiteral(conversation)}).lastSeq`
          })
        )
      )
      const postsBefore = await posts()
      const sentBefore = await forwardedPosts()
      await control.call('PUT', 'delay', { prefix, ms: HOLD_MS })
      await m.tapOn({ text: 'Send' })
      const deadline = Date.now() + 10000
      let consumedAt: number | undefined
      while (consumedAt == null && Date.now() < deadline) {
        if ((await forwardedPosts()) > sentBefore) consumedAt = Date.now()
        else await delay(20)
      }
      assert(
        consumedAt != null,
        'The normal encrypted POST must reach the held route'
      )
      await select(other, true)
      await select(conversation, true)
      await m.evalBrowserScript({
        script: `const send=document.querySelector('[aria-label="Send"]');const input=document.querySelector('[data-testid="chat-composer"]');if(send.getAttribute('aria-disabled')!=='true')throw new Error('Returning pending composer permitted another submission');input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));send.click();return true`
      })
      await input(next)
      // Released only after the ordinary composer has returned and recorded
      // the new draft: nothing has been posted yet.
      assert.equal(
        await posts(),
        postsBefore,
        'Conversation return and newer typing must occur before actual gate release'
      )
      await delay(Math.max(0, consumedAt + HOLD_MS - Date.now()))
      await control.call('PUT', 'delay', null)
      await m.evalBrowserScript({
        script: `for(let n=0;n<1000;n++){const send=document.querySelector('[aria-label="Send"]');if(send?.getAttribute('aria-disabled')!=='true'){if(document.querySelector('[data-testid="chat-composer"]').value!==${scriptLiteral(next)})throw new Error('Old completion overwrote a newer draft');return true}await new Promise(resolve=>setTimeout(resolve,25))}throw new Error('Pending request did not complete')`
      })
      await select(other, true)
      await select(conversation, true)
      await m.evalBrowserScript({
        script: `const response=await fetch(${scriptLiteral(chat.api + '/chat/conversations/' + conversation + '/messages?after=')}+${scriptLiteral(String(before))}+'&limit=100',{credentials:'include'});const rows=await response.json();const posts=rows.filter(row=>row.kind==='post');if(posts.length!==1)throw new Error('Wrong number of encrypted posts after remount: '+posts.length);if(document.querySelector('[data-testid="chat-composer"]').value!==${scriptLiteral(next)})throw new Error('New draft disappeared after later navigation');return true`
      })
      assert.equal(
        (await forwardedPosts()) - sentBefore,
        1,
        'Exactly one send must be consumed'
      )
      await input('')
    } finally {
      await control.call('PUT', 'delay', null)
    }
  } finally {
    await chat.stop()
  }
}

/**
 * The same with a send that fails after the hold: no post, and the newer
 * draft kept. The stack's hold forwards every held request, so a held
 * request that then fails is beyond it.
 */
async function pendingSendFailure(): Promise<void> {
  throw new BlockedError(
    'needs the stack to hold one conversation’s POST and then fail it (the owned relay’s failure gate); its delay route only forwards'
  )
}

export default defineHarness({
  id: 'messaging/web-chat/pending-send',
  title:
    'A chat send still pending across leaving and returning sends once and keeps the newer draft',
  kind: 'e2e',
  covers: [
    ...CHAT_COVERS,
    'src/app/chat/Composer.tsx',
    'src/app/chat/chatComposeModel.ts',
    'src/app/chat/engine/send.ts'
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
    'pending-send-success-wide': async ctx => {
      await pendingSendSuccess(ctx, false)
    },
    'pending-send-success-narrow': async ctx => {
      await pendingSendSuccess(ctx, true)
    },
    'pending-send-failure-wide': pendingSendFailure,
    'pending-send-failure-narrow': pendingSendFailure
  }
})
