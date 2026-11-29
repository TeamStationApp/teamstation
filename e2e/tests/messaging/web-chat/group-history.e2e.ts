import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  CHAT_COVERS,
  dismissNotificationAskOn,
  membersFixture,
  openWeb,
  SELECT_ALL,
  tapIfShown,
  WEB_SURFACE,
  webChat
} from './webChat'

/**
 * New message, two adults picked by name, Start conversation: a room of
 * exactly three, in which the composer sends a long original, a dropped
 * file, a reply to the file, 105 later posts and a reply to the original,
 * each acknowledged as exactly one bubble.
 */
async function groupHistoryThroughComposer(ctx: HarnessContext): Promise<void> {
  const chat = await webChat(ctx)
  try {
    const fixture = await membersFixture(chat)
    const peers: string[] = []
    for (const key of ['Ha', 'Hs'] as const) {
      const provider = await chat.provider(key)
      const person = (
        await (await chat.provider('Hc')).client.dmCandidates()
      ).find(row => row.userId === provider.person.userId)
      assert(person != null, 'History peers must be eligible adult candidates')
      peers.push(person.shortName)
    }
    const { m } = await openWeb(
      ctx,
      chat,
      'Hc',
      { width: 1440, height: 1000 },
      '/chat'
    )
    const token = Date.now().toString(36)
    const originalBody = (
      'History original ' +
      token +
      ' ' +
      'Practice notes '.repeat(25)
    ).trim()
    const replyBody = 'History reply ' + token
    const attachmentReplyBody = 'History attachment reply ' + token
    const decode = (response: unknown): any => {
      const value = (response as { data: unknown }).data
      return typeof value === 'string' ? JSON.parse(value) : value
    }
    const send = async (body: string): Promise<string> => {
      await m.tapOn({ css: '[data-testid="chat-composer"]' })
      await m.pressKey({ key: SELECT_ALL })
      await m.pressKey({ key: 'Backspace' })
      await m.inputText({ text: body })
      await m.pressKey({ key: 'Enter' })
      return decode(
        await m.evalBrowserScript({
          script: `for(let n=0;n<200;n++){const rows=[...document.querySelectorAll('[data-testid^="chat-message-msg_"]')].filter(x=>x.innerText.includes(${scriptLiteral(body)}));if(rows.length===1&&document.querySelector('[data-testid="chat-composer"]').value==='')return JSON.stringify(rows[0].getAttribute('data-testid').slice('chat-message-'.length));const pane=document.querySelector('[data-testid="chat-message-pane"]');const history=[...pane.querySelectorAll('div')].find(x=>getComputedStyle(x).overflowY==='auto');if(history&&rows.length===0){history.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,deltaY:800}));history.scrollTop=history.scrollHeight;history.dispatchEvent(new Event('scroll'))}await new Promise(r=>setTimeout(r,50))}throw new Error('Fixture post was not uniquely acknowledged')`
        })
      ) as string
    }
    const reply = async (id: string, body: string): Promise<string> => {
      const selector = `[data-testid="chat-message-${id}"]`
      await m.evalBrowserScript({
        script: `const pane=document.querySelector('[data-testid="chat-message-pane"]');const history=[...pane.querySelectorAll('div')].find(x=>getComputedStyle(x).overflowY==='auto');if(!history)throw new Error('Message history scroller missing');for(let n=0;n<120;n++){history.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,deltaY:-800}));const row=document.querySelector(${scriptLiteral(selector)});if(row){row.scrollIntoView({block:'center'});row.dispatchEvent(new PointerEvent('pointerenter',{bubbles:false}));await new Promise(r=>setTimeout(r,250));return true}history.scrollTop=Math.max(0,history.scrollTop-800);history.dispatchEvent(new Event('scroll'));await new Promise(r=>setTimeout(r,250))}throw new Error('Older fixture reply target did not load')`
      })
      await m.tapOn({ css: selector + ' [aria-label="Reply"]' })
      await m.assertVisible({ text: 'Replying to You' })
      return await send(body)
    }

    await m.openLink({ link: chat.origin + '/chat' })
    await m.evalBrowserScript({
      script:
        'for(let n=0;n<240;n++){if(document.querySelector(\'[data-testid="chat-conversation-list"]\'))return true;await new Promise(r=>setTimeout(r,250))}throw new Error("Chat enrollment did not finish before fixture creation")'
    })
    await m.tapOn({ text: 'New message', timeout: 60000 })
    const people: string[] = peers
    assert.equal(
      people.length,
      2,
      'The shared native fixture needs two adult peers'
    )
    for (const name of people) {
      await tapIfShown(m, { text: 'Clear Name' }, 3000)
      await m.tapOn({ css: 'input[aria-label="Name"]', timeout: 30000 })
      await m.inputText({ text: name.split(' ')[0] })
      await m.tapOn({ text: 'Pick ' + name, timeout: 30000 })
    }
    await m.tapOn({ text: 'Start conversation' })
    await m.assertVisible({ text: 'Message', timeout: 60000 })
    await dismissNotificationAskOn(m)
    let conversationId = decode(
      await m.evalBrowserScript({
        script: `const r=await fetch(${scriptLiteral(chat.api + '/chat/conversations')},{credentials:'include'});if(!r.ok)throw new Error('Created fixture list unavailable');const wanted=${scriptLiteral(people)};const chat=(await r.json()).find(x=>x.kind==='dm'&&x.people.length===2&&wanted.every(name=>x.people.some(p=>!p.left&&p.shortName===name)));if(!chat||chat.memberCount!==3)throw new Error('Shared native fixture membership differs from three adults');return JSON.stringify(chat.id)`
      })
    ) as string
    assert.notEqual(conversationId, fixture.conversationId)
    const originalId = await send(originalBody)
    await m.evalBrowserScript({
      script: `const transfer=new DataTransfer();transfer.items.add(new File(['Practice notes'],'notes.txt',{type:'text/plain'}));document.querySelector('[data-testid="chat-drop-target"]').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));return true`
    })
    await m.assertVisible({ text: 'Remove notes.txt' })
    await m.tapOn({ text: 'Send' })
    await m.assertVisible({ text: 'Save notes.txt', timeout: 60000 })
    const attachmentId = decode(
      await m.evalBrowserScript({
        script: `const file=document.querySelector('[aria-label="Save notes.txt"]');return JSON.stringify(file.closest('[data-testid^="chat-message-msg_"]').getAttribute('data-testid').slice('chat-message-'.length))`
      })
    ) as string
    const attachmentReplyId = await reply(attachmentId, attachmentReplyBody)
    for (let i = 0; i < 105; i++) {
      await send('History filler ' + (i + 1) + ' ' + token)
    }
    const replyId = await reply(originalId, replyBody)
    conversationId = decode(
      await m.evalBrowserScript({
        script: `const r=await fetch(${scriptLiteral(chat.api + '/chat/conversations')},{credentials:'include'});const chat=(await r.json()).find(x=>x.kind==='dm'&&x.lastPostId===${scriptLiteral(replyId)});if(!chat||chat.memberCount!==3)throw new Error('Final unique reply does not identify the shared room');return JSON.stringify(chat.id)`
      })
    ) as string
    writeFileSync(
      ctx.artifact('history-fixture.json'),
      JSON.stringify(
        {
          conversationId,
          originalId,
          originalBody,
          attachmentId,
          attachmentReplyId,
          attachmentReplyBody,
          replyId,
          replyBody,
          fileName: 'notes.txt',
          fileBytes: 'Practice notes',
          fillerCount: 105,
          normalComposerEncryption: true
        },
        null,
        2
      )
    )
  } finally {
    await chat.stop()
  }
}

export default defineHarness({
  id: 'messaging/web-chat/group-history',
  title:
    'A new three-adult chat started from New message carries a long encrypted history',
  kind: 'e2e',
  covers: [
    ...CHAT_COVERS,
    'src/app/chat/NewDmScreen.tsx',
    'src/app/chat/Composer.tsx',
    'src/app/chat/ChatDropTarget.tsx',
    'src/app/chat/ReplyQuote.tsx'
  ],
  stack: 'isolated',
  fixtures: ['web-chat'],
  exclusive: false,
  surfaces: WEB_SURFACE,
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 12,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'group-history-through-composer': groupHistoryThroughComposer }
})
