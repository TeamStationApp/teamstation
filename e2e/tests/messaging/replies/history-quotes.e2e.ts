import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  CHAT_COVERS,
  coachSongsDm,
  historyFixture,
  membersFixture,
  openWeb,
  providerSend,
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
 * A reply whose original lies beyond the first page: a failed history
 * request says so and keeps the reading position; then the jump brings the
 * old original into view, the long self quote resolves to its 200-code-point
 * excerpt in one bold inset, and a file's reply quotes the file's name.
 */
async function historyFailureJumpAndQuotes(ctx: HarnessContext): Promise<void> {
  const chat = await webChat(ctx)
  const results: CaseResult[] = []
  try {
    await membersFixture(chat)
    const fixture = await historyFixture(chat)
    const { web, m } = await openWeb(ctx, chat, 'Hc', SIZE, '/chat')
    await actualBrowser(web, SIZE)
    const page = replyPage(ctx, chat)
    try {
      await page.shared(m, results, () => fixture)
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

/**
 * An empty earlier page ends the history with feedback and no invented
 * original, keeping the position; a slow earlier page cancelled by
 * selecting another conversation leaves nothing in the new one.
 */
async function pagingExhaustionAndSwitch(ctx: HarnessContext): Promise<void> {
  const chat = await webChat(ctx)
  const results: CaseResult[] = []
  try {
    await membersFixture(chat)
    const fixture = await historyFixture(chat)
    const small = await coachSongsDm(chat)
    const coach = await chat.provider('Hc')
    await providerSend(coach, small, 'Earlier original for incoming reply')
    const peerLabel = (await coach.client.dmCandidates()).find(
      row => row.userId === chat.people.Hs.userId
    )?.shortName
    assert(peerLabel != null)
    const { web, m } = await openWeb(ctx, chat, 'Hc', SIZE, '/chat')
    await actualBrowser(web, SIZE)
    const page = replyPage(ctx, chat)
    try {
      await page.paging(
        m,
        results,
        () => fixture,
        () => ({ conversationId: small, peerLabel })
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

/**
 * Loading earlier pages until the old original is there, a reply to it
 * makes exactly one post, which renders with its quote once the reader
 * goes to the latest message.
 */
async function replyToPagedOriginal(ctx: HarnessContext): Promise<void> {
  const chat = await webChat(ctx)
  try {
    await membersFixture(chat)
    const original = await historyFixture(chat)
    const { web, m } = await openWeb(
      ctx,
      chat,
      'Hc',
      SIZE,
      '/chat/' + original.conversationId
    )
    await actualBrowser(web, SIZE)
    const selector = `[data-testid="chat-message-${original.originalId}"]`
    const api = `const path=${scriptLiteral(chat.api + '/chat/conversations/' + original.conversationId)};async function get(url){const r=await fetch(url,{credentials:'include'});if(!r.ok)throw new Error('Owned history metadata unavailable');return r.json()}`

    await m.openLink({ link: `${chat.origin}/chat/${original.conversationId}` })
    await m.assertVisible({
      css: '[data-testid="chat-composer"]',
      timeout: 60000
    })
    const looks: unknown[] = []
    for (let count = 0; count < 20; count += 1) {
      const result = (await m.evalBrowserScript({
        script: `for(let n=0;n<120;n++){if(document.querySelector(${scriptLiteral(selector)}))return 'found';const earlier=[...document.querySelectorAll('[role="button"]')].find(n=>n.getAttribute('aria-label')==='Load earlier messages'||n.textContent.trim()==='Load earlier messages');if(earlier){const pane=document.querySelector('[data-testid="chat-message-pane"]'),scroll=[...pane.querySelectorAll('div')].find(n=>getComputedStyle(n).overflowY==='auto');scroll.dispatchEvent(new WheelEvent('wheel',{bubbles:true,deltaY:-1}));earlier.scrollIntoView({block:'center'});earlier.setAttribute('data-chat-current-earlier','true');await new Promise(r=>setTimeout(r,300));return 'page'}await new Promise(r=>setTimeout(r,100))}return 'waiting'`
      })) as { data?: unknown }
      looks.push(result.data)
      if (result.data === 'found') break
      // Neither the original nor a way to earlier history yet: the history
      // is still loading, on a droplet for longer than one look's 12 s.
      if (result.data === 'waiting') continue
      await m.tapOn({ css: '[data-chat-current-earlier="true"]' })
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    await m.evalBrowserScript({
      script: `const node=document.querySelector(${scriptLiteral(selector)});if(!node){const shown=[...document.querySelectorAll('[data-testid^="chat-message-"]')].map(n=>n.getAttribute('data-testid'));throw new Error('Protected original did not load: looks '+${scriptLiteral(JSON.stringify(looks))}+', '+shown.length+' messages shown, first '+shown.slice(0,3).join(' ')+', pane says '+String((document.querySelector('[data-testid="chat-message-pane"]')||document.body).innerText).replace(/\\s+/g,' ').slice(0,300))}const pane=document.querySelector('[data-testid="chat-message-pane"]'),scroll=[...pane.querySelectorAll('div')].find(n=>getComputedStyle(n).overflowY==='auto');scroll.dispatchEvent(new WheelEvent('wheel',{bubbles:true,deltaY:1}));node.scrollIntoView({block:'center'});node.dispatchEvent(new PointerEvent('pointerenter',{bubbles:false}));return true`
    })
    await m.tapOn({ css: selector + ' [aria-label="Reply"]' })
    await m.assertVisible({ text: 'Cancel reply' })
    const before = (await m.evalBrowserScript({
      script: `${api}return (await get(${scriptLiteral(chat.api + '/chat/conversations')})).find(c=>c.id===${scriptLiteral(original.conversationId)}).lastSeq`
    })) as { data?: unknown }
    const seq = Number(before.data)
    assert(Number.isInteger(seq), 'Current sequence required')
    const body = `Current history reply ${Date.now()}`
    await m.tapOn({ css: '[data-testid="chat-composer"]' })
    await m.inputText({ text: body })
    await m.tapOn({ text: 'Send' })
    const posted = (await m.evalBrowserScript({
      script: `${api}for(let n=0;n<100;n++){const rows=await get(path+'/messages?after='+${seq}),posts=rows.filter(r=>r.kind==='post');if(posts.length){if(posts.length!==1)throw new Error('Current reply must create exactly one post');return JSON.stringify({replyId:posts[0].id,replyBody:${scriptLiteral(body)},targetOriginalUnchanged:true,normalUi:true})}await new Promise(r=>setTimeout(r,100))}throw new Error('Current history reply was not acknowledged')`
    })) as { data?: unknown }
    assert.equal(typeof posted.data, 'string')
    const current = JSON.parse(posted.data as string) as {
      replyId: string
      replyBody: string
    }
    // The history is virtualized (develop 865902df3): the reply, at the far
    // end of a long history, renders once the reader goes to the latest.
    await m.evalBrowserScript({
      script: `const latest=[...document.querySelectorAll('[aria-label="Go to latest message"]')].find(x=>x.getClientRects().length>0);if(latest)latest.click();return true`
    })
    await m.evalBrowserScript({
      script: `for(let n=0;n<100;n++){const row=document.querySelector('[data-testid="chat-message-'+${scriptLiteral(current.replyId)}+'"]');if(row&&row.textContent.includes(${scriptLiteral(body)})&&row.querySelector('[aria-label^="Jump to message from "],[aria-label="Jump to the earlier message this replies to"]')&&document.querySelector('[data-testid="chat-composer"]').value==='')return true;await new Promise(r=>setTimeout(r,100))}throw new Error('Current reply plaintext/quote did not render')`
    })
    writeFileSync(
      ctx.artifact('current-history-reply.json'),
      JSON.stringify(
        { ...original, ...current, previousReplyId: original.replyId },
        null,
        2
      )
    )
  } finally {
    await chat.stop()
  }
}

export default defineHarness({
  id: 'messaging/replies/history-quotes',
  title:
    'A chat reply’s quote resolves an original beyond the loaded history, or says why it cannot',
  kind: 'e2e',
  covers: [
    ...CHAT_COVERS,
    'src/app/chat/ReplyQuote.tsx',
    'src/app/chat/ChatHistoryList.tsx',
    'src/app/chat/chatAttentionHistory.ts',
    'src/app/chat/engine/reply.ts'
  ],
  stack: 'isolated',
  fixtures: ['web-chat'],
  exclusive: false,
  surfaces: WEB_SURFACE,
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
    'history-failure-jump-and-quotes': historyFailureJumpAndQuotes,
    'paging-exhaustion-and-switch': pagingExhaustionAndSwitch,
    'reply-to-paged-original': replyToPagedOriginal
  }
})
