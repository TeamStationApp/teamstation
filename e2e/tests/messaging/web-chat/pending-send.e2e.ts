import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

import { REQUEST_DEADLINE_MS } from '../../../../src/common/api'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  CHAT_COVERS,
  coachSongsDm,
  dismissNotificationAskOn,
  membersFixture,
  openWeb,
  picture,
  WEB_SURFACE,
  webChat
} from './webChat'

/**
 * How long the stack holds the conversation's send on its way to the API:
 * the app gives a send up once `REQUEST_DEADLINE_MS` pass with no answer. The
 * scenario releases the failing send itself, inside the same time.
 */
const HOLD_MS = REQUEST_DEADLINE_MS - 2000

/** The status the held send fails with. */
const FAIL_STATUS = 503

const SEND_FAILED = 'That did not send. Try again.'

interface RecordedEvent {
  event: number
  type: string
  ruleId?: string
  outcome?: string
  status?: number | null
}

/**
 * A send still on its way when the reader leaves the conversation and comes
 * back: the returning composer refuses a second submission, and a newer
 * draft typed meanwhile survives the old send's end.
 *
 * - `success`: the stack holds the conversation's requests on their way to
 *   the API until the reader has returned and typed; the send makes exactly
 *   one post.
 * - `failure`: a request rule holds the conversation's POST and, once
 *   released, fails it with a 503; the failure shows, the newer draft stays
 *   and no post is written.
 */
async function pendingSend(
  ctx: HarnessContext,
  narrow: boolean,
  outcome: 'success' | 'failure'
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
    // While a send is held, which the app soon gives up, nothing is waited for
    // that the first chats opened have settled: the notification ask, and the
    // rows of the list being in view.
    const select = async (
      id: string,
      back: boolean,
      held = false
    ): Promise<void> => {
      if (narrow && back) await m.tapOn({ text: 'Back' })
      const css =
        '[data-testid=' + JSON.stringify('chat-conversation-' + id) + ']'
      if (!held)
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
      if (!held) await dismissNotificationAskOn(m)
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
    const composerValue = async (): Promise<unknown> =>
      value(
        await m.evalBrowserScript({
          // A string result comes back raw: as JSON text, `value` reads the
          // draft back exactly.
          script: `return JSON.stringify(document.querySelector('[data-testid="chat-composer"]')?.value ?? null)`
        })
      )
    const recorded = async (
      after: number,
      type: string,
      ruleId: string
    ): Promise<RecordedEvent | undefined> =>
      (
        (await control.call(
          'GET',
          'recording?after=' +
            after +
            '&conversation=' +
            encodeURIComponent(conversation) +
            '&type=' +
            type
        )) as { events: RecordedEvent[] }
      ).events.find(event => event.ruleId === ruleId)
    const awaitRecorded = async (
      after: number,
      type: string,
      ruleId: string
    ): Promise<RecordedEvent> => {
      const deadline = Date.now() + 10000
      for (;;) {
        const event = await recorded(after, type, ruleId)
        if (event != null) return event
        assert(
          Date.now() < deadline,
          `The fault server recorded no ${type} for rule ${ruleId}`
        )
        await delay(50)
      }
    }
    let ruleId: string | undefined
    try {
      await m.openLink({ link: chat.origin + '/chat' })
      await select(conversation, false)
      await select(other, true)
      await select(conversation, true)
      const marker = `Submitted ${outcome} ${Date.now()}`
      const next = `New unsent ${outcome} ${Date.now()}`
      await input(marker)
      // The other conversation's composer may still be on its way out.
      const back = `for(let n=0;n<200;n++){if([...document.querySelectorAll('[data-testid="chat-composer"]')].map(field=>field.value).join()===${scriptLiteral(marker)}&&document.querySelector('[aria-label="Send"]'))break;await new Promise(resolve=>setTimeout(resolve,20))}`
      const before = Number(
        value(
          await m.evalBrowserScript({
            script: `const response=await fetch(${scriptLiteral(chat.api + '/chat/conversations')},{credentials:'include'});const rows=await response.json();return rows.find(row=>row.id===${scriptLiteral(conversation)}).lastSeq`
          })
        )
      )
      const postsBefore = await posts()
      if (outcome === 'failure') {
        const { lastEvent } = (await control.call('GET', 'recording')) as {
          lastEvent: number
        }
        const { rule } = (await control.call('PUT', 'rules', {
          conversation,
          class: 'send',
          action: 'hold-then-fail',
          holdMs: REQUEST_DEADLINE_MS,
          times: 1,
          status: FAIL_STATUS
        })) as { rule: { id: string } }
        ruleId = rule.id
        await m.tapOn({ text: 'Send' })
        await awaitRecorded(lastEvent, 'rule-matched', rule.id)
        const heldAt = Date.now()
        await select(other, true, true)
        await select(conversation, true, true)
        await m.evalBrowserScript({
          script: `${back}const send=document.querySelector('[aria-label="Send"]');const input=document.querySelector('[data-testid="chat-composer"]');if(send.getAttribute('aria-disabled')!=='true')throw new Error('Returning pending composer permitted another submission');input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));send.click();return true`
        })
        await input(next)
        assert.equal(
          await posts(),
          postsBefore,
          'Conversation return and newer typing must occur before the held send fails'
        )
        await control.call('POST', 'rules/' + rule.id + '/release')
        assert(
          Date.now() - heldAt < HOLD_MS,
          'The failing send must be released before the app gives it up'
        )
        const settled = await awaitRecorded(lastEvent, 'rule-settled', rule.id)
        assert.equal(settled.outcome, 'failed', 'The held send must fail')
        assert.equal(settled.status, FAIL_STATUS)
        await m.assertVisible({ text: SEND_FAILED, timeout: 30000 })
        assert.equal(
          await composerValue(),
          next,
          'The failed send must keep the newer draft'
        )
        assert.equal(
          await posts(),
          postsBefore,
          'A failed send must write no post'
        )
        await picture(
          ctx,
          m,
          'pending-send-failure-' + (narrow ? 'narrow' : 'wide')
        )
        await select(other, true)
        await select(conversation, true)
        assert.equal(
          await composerValue(),
          next,
          'The newer draft must survive later navigation'
        )
        assert.equal(
          await posts(),
          postsBefore,
          'No post may appear after later navigation'
        )
        await input('')
        return
      }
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
      await select(other, true, true)
      await select(conversation, true, true)
      assert(
        Date.now() - consumedAt < HOLD_MS,
        `The reader must be back while the send is held: it took ${Date.now() - consumedAt} ms`
      )
      await m.evalBrowserScript({
        script: `${back}const send=document.querySelector('[aria-label="Send"]');const input=document.querySelector('[data-testid="chat-composer"]');if(send.getAttribute('aria-disabled')!=='true')throw new Error('Returning pending composer permitted another submission');input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));send.click();return true`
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
      if (ruleId != null) await control.call('DELETE', 'rules/' + ruleId)
      else await control.call('PUT', 'delay', null)
    }
  } finally {
    await chat.stop()
  }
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
      await pendingSend(ctx, false, 'success')
    },
    'pending-send-success-narrow': async ctx => {
      await pendingSend(ctx, true, 'success')
    },
    'pending-send-failure-wide': async ctx => {
      await pendingSend(ctx, false, 'failure')
    },
    'pending-send-failure-narrow': async ctx => {
      await pendingSend(ctx, true, 'failure')
    }
  }
})
