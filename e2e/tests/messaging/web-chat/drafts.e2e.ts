import { writeFileSync } from 'node:fs'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  CHAT_COVERS,
  chatRowById,
  dismissNotificationAskOn,
  historyFixture,
  MEMBERS_ROW,
  membersFixture,
  openWeb,
  picture,
  read,
  WEB_SURFACE,
  webChat,
  type WebDevice
} from './webChat'

/**
 * Empties the focused composer with a real Backspace. The page selects the
 * text, as the select-all shortcut differs with the browser's machine.
 */
async function clearComposer(m: WebDevice): Promise<void> {
  await m.evalBrowserScript({
    script: `const input=document.activeElement;if(input?.getAttribute('data-testid')!=='chat-composer')throw new Error('The composer is not focused');input.select();return true`
  })
  await m.pressKey({ key: 'Backspace' })
  await m.evalBrowserScript({
    script: `for(let n=0;n<100;n++){const input=document.activeElement;if(input?.getAttribute('data-testid')==='chat-composer'&&input.value==='')return true;await new Promise(r=>setTimeout(r,50))}throw new Error('The composer was not cleared')`
  })
}

/**
 * A two-line draft in the same document and the same composer, across a
 * portrait-landscape-portrait turn over the 960-pixel breakpoint, and after
 * Back and reopening the conversation.
 */
async function draftAcrossBreakpoint(ctx: HarnessContext): Promise<void> {
  const chat = await webChat(ctx)
  try {
    const fixture = await membersFixture(chat)
    const { m } = await openWeb(
      ctx,
      chat,
      'Hc',
      { width: 390, height: 1440 },
      '/chat/' + fixture.conversationId
    )

    await m.openLink({
      link: chat.origin + '/chat/' + fixture.conversationId
    })
    await m.assertVisible({
      text: fixture.originalBody,
      timeout: 60000
    })
    await m.tapOn({ css: '[data-testid="chat-composer"]' })
    await m.inputText({ text: 'An unsent practice note' })
    await m.pressKey({ key: 'Shift+Enter' })
    await m.inputText({ text: 'Bring a glove' })
    await m.evalBrowserScript({
      script:
        'window.chatUiResizeDocument=Date.now();window.chatUiResizeField=document.querySelector("[data-testid=chat-composer]");return true'
    })
    for (const orientation of ['LANDSCAPE', 'PORTRAIT']) {
      await m.setOrientation({ orientation })
      await m.evalBrowserScript({
        script: `
        await new Promise(resolve=>setTimeout(resolve,400));
        const input=document.querySelector('[data-testid="chat-composer"]');
        if(!window.chatUiResizeDocument || input==null || input.value!=='An unsent practice note\\nBring a glove')throw new Error('Responsive resize discarded the document or draft');
        const list=document.querySelector('[data-testid="chat-list-pane"]');
        if((getComputedStyle(list).display!=='none')!==(innerWidth>=960))throw new Error('Pane breakpoint wrong');
        return JSON.stringify({orientation:${scriptLiteral(orientation)},width:innerWidth,sameDocument:true,sameComposer:true,draftPreserved:true});
      `
      })
    }
    await m.tapOn({ text: 'Back' })
    await m.tapOn({ css: MEMBERS_ROW })
    // The row pushes the conversation on the app's own time, and the
    // notification ask can come up over it once chat's gates are done.
    await m.assertVisible({
      css: '[data-testid="chat-composer"]',
      timeout: 60000
    })
    await dismissNotificationAskOn(m)
    await m.evalBrowserScript({
      script: `const input=document.querySelector('[data-testid="chat-composer"]');if(input.value!=='An unsent practice note\\nBring a glove')throw new Error('Back/reopen lost draft');input.focus();return JSON.stringify({backReopenDraft:true});`
    })
    await clearComposer(m)
  } finally {
    await chat.stop()
  }
}

/**
 * The whole draft (multiline text, the message it replies to and a
 * prepared file) and a reading position up in the history survive a live
 * turn over the breakpoint and Back; cancelling the reply keeps the rest.
 */
async function fullDraftAndReadingPosition(ctx: HarnessContext): Promise<void> {
  const chat = await webChat(ctx)
  try {
    await membersFixture(chat)
    const history = await historyFixture(chat)
    const conversation = history.conversationId
    const { m } = await openWeb(
      ctx,
      chat,
      'Hc',
      { width: 390, height: 1440 },
      '/chat/' + conversation
    )
    const marker = 'Reading position probe ' + Date.now().toString(36)
    const body =
      marker +
      '\n' +
      Array.from({ length: 65 }, (_, i) => `Practice notes line ${i + 1}`).join(
        '\n'
      )
    const draft = 'An unsent practice note\nBring a glove'
    const typeLines = async (value: string): Promise<void> => {
      for (const [i, line] of value.split('\n').entries()) {
        if (i > 0) await m.pressKey({ key: 'Shift+Enter' })
        await m.inputText({ text: line })
      }
    }

    await m.openLink({ link: chat.origin + '/chat/' + conversation })
    await m.assertVisible({ text: 'Message', timeout: 60000 })
    await m.tapOn({ css: '[data-testid="chat-composer"]' })
    await clearComposer(m)
    await typeLines(body)
    await m.tapOn({ text: 'Send' })
    await m.evalBrowserScript({
      script: `for(let n=0;n<200;n++){const row=[...document.querySelectorAll('[data-testid^="chat-message-msg_"]')].find(x=>x.getAttribute('data-testid')!=='chat-message-pane'&&x.innerText.includes(${scriptLiteral(marker)}));if(row){window.chatUiResizeRow=row;return true}await new Promise(r=>setTimeout(r,50))}throw new Error('Reading probe was not posted')`
    })
    await m.evalBrowserScript({
      script: `const row=window.chatUiResizeRow;row.scrollIntoView({block:'center'});row.dispatchEvent(new PointerEvent('pointerenter',{bubbles:false}));return true`
    })
    await m.tapOn({
      css: '[data-testid^="chat-message-msg_"] [aria-label="Reply"]'
    })
    await m.assertVisible({ text: 'Replying to You' })
    await m.tapOn({ css: '[data-testid="chat-composer"]' })
    await typeLines(draft)
    await m.evalBrowserScript({
      script: `const target=document.querySelector('[data-testid="chat-drop-target"]');const transfer=new DataTransfer();transfer.items.add(new File(['Practice notes'],'notes.txt',{type:'text/plain'}));target.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));return true`
    })
    await m.assertVisible({ text: 'Remove notes.txt' })
    await m.evalBrowserScript({
      script: `const pane=[...document.querySelectorAll('[data-testid="chat-message-pane"]')].find(p=>getComputedStyle(p).visibility!=='hidden'&&p.getClientRects().length>0);const scroll=pane&&[...pane.querySelectorAll('div')].find(x=>['auto','scroll'].includes(getComputedStyle(x).overflowY)&&x.scrollHeight>x.clientHeight+80);if(!scroll||scroll.scrollHeight<=scroll.clientHeight+80)throw new Error('Fixture does not provide a reading position');scroll.dispatchEvent(new WheelEvent('wheel',{bubbles:true,deltaY:-80}));scroll.scrollTop=40;scroll.dispatchEvent(new Event('scroll',{bubbles:true}));await new Promise(r=>setTimeout(r,250));window.chatUiResizeDocument=Date.now();window.chatUiResizeField=document.querySelector('[data-testid="chat-composer"]');window.chatUiResizeScroller=scroll;window.chatUiResizeOffset=scroll.scrollTop;if(Math.abs(scroll.scrollTop-40)>2)throw new Error('Reading position was not set');return JSON.stringify({reply:true,file:true,readingOffset:scroll.scrollTop})`
    })
    // Crossing the wide breakpoint remounts the conversation with a new
    // composer and scroller (develop f6d21316d): the draft and document are
    // checked by their text, and the reading position by staying up in the
    // history rather than on the latest message.
    // The reply's and the file's controls are inside the window, where a
    // reader can press them; otherwise it says where each pane drew.
    const onScreen = (when: string): string =>
      `{const rect=n=>{const r=n.getBoundingClientRect();return [Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height)]};const outside=()=>[...document.querySelectorAll('[aria-label="Cancel reply"],[aria-label="Remove notes.txt"]')].filter(n=>{const r=n.getBoundingClientRect();return r.width>0&&(r.right>innerWidth+1||r.left<-1||r.bottom>innerHeight+1||r.top<-1)});const moves=[];let out=outside();for(let i=0;i<30&&out.length>0;i++){moves.push(Math.round(out[0].getBoundingClientRect().x));await new Promise(r=>setTimeout(r,100));out=outside()}if(out.length>0)throw new Error(${scriptLiteral(when)}+': draft controls outside the '+innerWidth+'x'+innerHeight+' window: '+JSON.stringify({controls:out.map(n=>[n.getAttribute('aria-label'),rect(n)]),xOverThreeSeconds:moves,scrollWidth:document.documentElement.scrollWidth,list:[...document.querySelectorAll('[data-testid="chat-list-pane"]')].map(rect),messages:[...document.querySelectorAll('[data-testid="chat-message-pane"]')].map(rect),composers:[...document.querySelectorAll('[data-testid="chat-composer"]')].map(rect)}))}`
    for (const orientation of ['LANDSCAPE', 'PORTRAIT']) {
      await m.setOrientation({ orientation })
      await m.evalBrowserScript({
        script: `await new Promise(r=>setTimeout(r,500));${onScreen(`after ${orientation}`)};const input=document.querySelector('[data-testid="chat-composer"]');if(!window.chatUiResizeDocument||input==null||input.value!==${scriptLiteral(draft)})throw new Error('Draft or document lost');if(!document.querySelector('[aria-label="Cancel reply"]')||!document.querySelector('[aria-label="Remove notes.txt"]'))throw new Error('Reply/file context lost');const readingPane=[...document.querySelectorAll('[data-testid="chat-message-pane"]')].find(p=>getComputedStyle(p).visibility!=='hidden'&&p.getClientRects().length>0);const reading=readingPane&&[...readingPane.querySelectorAll('div')].find(x=>/auto|scroll/.test(getComputedStyle(x).overflowY)&&x.scrollHeight>x.clientHeight+80);if(!reading||reading.scrollTop+reading.clientHeight>=reading.scrollHeight-2)throw new Error('Reading position lost');return JSON.stringify({width:innerWidth,draftReplyFilePositionPreserved:true})`
      })
    }
    await m.tapOn({ text: 'Back' })
    // Back slides the conversation out; a row opened before it has gone is
    // closed again as the slide ends, which a droplet draws slowly enough to
    // see.
    await m.evalBrowserScript({
      script: `for(let i=0;i<100;i++){if(!document.querySelector('[data-testid="chat-composer"]'))return true;await new Promise(r=>setTimeout(r,100))}throw new Error('Back left the conversation open')`
    })
    await m.evalBrowserScript({
      // By its id: the row's name is its title and then the latest message.
      script: `const row=document.querySelector('[data-testid="chat-list-pane"]').querySelector(${scriptLiteral(chatRowById(conversation))});if(!row)throw new Error('Synthetic DM row unavailable');row.click();return true`
    })
    await m.assertVisible({ text: 'Remove notes.txt' })
    await dismissNotificationAskOn(m)
    await m.evalBrowserScript({
      script: `${onScreen('after Back and reopening')};if(document.querySelector('[data-testid="chat-composer"]').value!==${scriptLiteral(draft)}||!document.querySelector('[aria-label="Cancel reply"]'))throw new Error('Back/reopen lost full draft');const readingPane=[...document.querySelectorAll('[data-testid="chat-message-pane"]')].find(p=>getComputedStyle(p).visibility!=='hidden'&&p.getClientRects().length>0);const reading=readingPane&&[...readingPane.querySelectorAll('div')].find(x=>/auto|scroll/.test(getComputedStyle(x).overflowY)&&x.scrollHeight>x.clientHeight+80);if(!reading||reading.scrollTop+reading.clientHeight>=reading.scrollHeight-2)throw new Error('Back/reopen lost reading position');return JSON.stringify({backReopenFullDraft:true})`
    })
    await picture(ctx, m, 'web-full-draft-resize-after')
    // Cancelling the reply leaves the rest of the draft: its text and file.
    // What the page holds either side of the tap, every copy counted, as
    // the wide layout's hidden pane may hold a second composer.
    const composers = `JSON.stringify({path:location.pathname,composers:[...document.querySelectorAll('[data-testid="chat-composer"]')].map(n=>({draft:n.value===${scriptLiteral(draft)},length:n.value.length,shown:n.getClientRects().length>0&&getComputedStyle(n).visibility!=='hidden'})),replies:[...document.querySelectorAll('[aria-label="Cancel reply"]')].map(n=>n.getClientRects().length>0),files:[...document.querySelectorAll('[aria-label="Remove notes.txt"]')].map(n=>n.getClientRects().length>0)})`
    const beforeCancel = [
      await read(m, `return ${composers}`),
      // What a tap at the button's centre would land on.
      await m.evalBrowserScript({
        script: `const b=document.querySelector('[aria-label="Cancel reply"]'),r=b.getBoundingClientRect(),top=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return JSON.stringify({rect:[r.x,r.y,r.width,r.height],viewport:[innerWidth,innerHeight],top:top?.closest('[aria-label]')?.getAttribute('aria-label')??top?.tagName,inside:b.contains(top)})`
      })
    ]
    await m.tapOn({ css: '[aria-label="Cancel reply"]' })
    writeFileSync(
      ctx.artifact('cancel-reply-composers.json'),
      JSON.stringify({
        before: beforeCancel,
        after: await read(
          m,
          `await new Promise(r=>setTimeout(r,500));return ${composers}`
        )
      })
    )
    await m.evalBrowserScript({
      script: `await new Promise(r=>setTimeout(r,500));const state={text:document.querySelector('[data-testid="chat-composer"]')?.value===${scriptLiteral(draft)},reply:document.querySelector('[aria-label="Cancel reply"]')!=null,file:document.querySelector('[aria-label="Remove notes.txt"]')!=null};if(!state.text||state.reply||!state.file)throw new Error('Cancel reply left '+JSON.stringify(state));return JSON.stringify({cancelReplyKeptDraft:state})`
    })
    await m.tapOn({ css: '[aria-label="Remove notes.txt"]' })
    await m.tapOn({ css: '[data-testid="chat-composer"]' })
    await clearComposer(m)
  } finally {
    await chat.stop()
  }
}

export default defineHarness({
  id: 'messaging/web-chat/drafts',
  title:
    'A chat draft, its reply, its file and the reading position survive a resize and Back',
  kind: 'e2e',
  covers: [
    ...CHAT_COVERS,
    'src/app/chat/Composer.tsx',
    'src/app/chat/chatComposeModel.ts',
    'src/app/chat/ChatHistoryList.tsx',
    'src/app/chat/chatLayoutModel.ts'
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
    'draft-across-breakpoint': draftAcrossBreakpoint,
    'full-draft-and-reading-position': fullDraftAndReadingPosition
  }
})
