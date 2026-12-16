import assert from 'node:assert/strict'

import {
  CHAT_KINDS_HEADER,
  NEWER_CHAT_KINDS
} from '../../../../src/common/chatKinds'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  assertFixtureBody,
  CHAT_COVERS,
  chatRowById,
  coachSongsDm,
  conversationActions,
  dismissNotificationAskOn,
  type Key,
  MEMBERS_ROW,
  membersFixture,
  openWeb,
  picture,
  rowMenu,
  WEB_SURFACE,
  webChat
} from './webChat'

/** The chat kinds header the app sends, so the list holds the division chats a header-less 1.x build is not given. */
const CHAT_KINDS = `{${scriptLiteral(CHAT_KINDS_HEADER)}:${scriptLiteral(NEWER_CHAT_KINDS.join(','))}}`

/**
 * The list's scope pills and its panes at a wide or a narrow width, and a
 * row's menu: Pin, Mute and Mark unread, the last surviving the open pane
 * until the composer reads the conversation. At a narrow width an open
 * conversation is pushed over the list, whose pane is then display: none,
 * so the row's menu is used from the list after Back, and the row is
 * opened again for the open-pane and composer checks.
 */
async function scopePillsAndRowMenu(
  ctx: HarnessContext,
  narrow: boolean
): Promise<void> {
  const chat = await webChat(ctx)
  try {
    const fixture = await membersFixture(chat)
    const key: Key = narrow ? 'Hs' : 'Hc'
    const { m } = await openWeb(
      ctx,
      chat,
      key,
      narrow ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
      '/chat'
    )

    await m.evalBrowserScript({
      script: `const r=await fetch(${scriptLiteral(chat.api + '/chat/conversations/' + fixture.conversationId + '/preferences')},{method:'PATCH',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({pinned:false,muted:false,manualUnread:false})});if(!r.ok)throw new Error('Fixture preferences unavailable');return true`
    })
    await m.openLink({ link: chat.origin + '/chat' })
    await m.assertVisible({ text: 'Team Members', timeout: 60000 })
    await m.evalBrowserScript({
      script: `const pane=document.querySelector('[data-testid="chat-list-pane"]');const scroll=[...pane.querySelectorAll('div')].find(x=>['auto','scroll'].includes(getComputedStyle(x).overflowY));if(scroll){scroll.scrollTop=scroll.scrollHeight;await new Promise(r=>setTimeout(r,400));if(!document.body.innerText.includes('Division All Staff'))throw new Error('All Staff scope pill missing after list scroll');scroll.scrollTop=0;await new Promise(r=>setTimeout(r,400))}return true`
    })
    await m.evalBrowserScript({
      script: `
      const list=document.querySelector('[data-testid="chat-list-pane"]');
      const messages=document.querySelector('[data-testid="chat-message-pane"]');
      if(!list || !messages)throw new Error('Workspace panes missing');
      if(getComputedStyle(list).display==='none')throw new Error('Chat list hidden');
      if(${narrow} && getComputedStyle(messages).visibility!=='hidden')throw new Error('Narrow message pane should be hidden on list route');
      if(!${narrow} && getComputedStyle(messages).visibility==='hidden')throw new Error('Wide message pane missing');
      if(!document.body.innerText.includes('Team Members'))throw new Error('Structured pills missing');
      return JSON.stringify({viewport:innerWidth,paneLayout:${narrow}?'narrow':'wide',scopePills:true});
    `
    })
    const actions = conversationActions(fixture.conversationId)
    await m.tapOn({ css: MEMBERS_ROW })
    await m.assertVisible({
      text: 'Practice update: please bring water and arrive at 5:30.',
      timeout: 60000
    })
    await dismissNotificationAskOn(m)
    if (narrow) await m.tapOn({ text: 'Back' })
    await m.assertVisible({ css: actions, timeout: 30000 })
    await m.tapOn({ css: actions })
    await m.assertVisible({ text: 'Mark unread' })
    await m.assertVisible({ text: 'Mute' })
    await m.assertVisible({ text: 'Pin' })
    await picture(
      ctx,
      m,
      narrow ? 'narrow-conversation-menu-after' : 'wide-conversation-menu-after'
    )
    await m.tapOn({ text: 'Pin' })
    await m.assertVisible({ text: 'Pinned', timeout: 30000 })
    await picture(
      ctx,
      m,
      narrow ? 'narrow-chat-list-after' : 'wide-chat-list-after'
    )
    await m.tapOn({ css: actions })
    await m.assertVisible({ text: 'Unpin' })
    await m.tapOn({ text: 'Unpin' })
    await m.tapOn({ css: actions })
    await m.tapOn({ text: 'Mute' })
    if (!narrow) await m.assertVisible({ text: 'Muted', timeout: 30000 })
    await m.tapOn({ css: actions })
    await m.assertVisible({ text: 'Unmute' })
    await m.tapOn({ text: 'Unmute' })
    await m.tapOn({ css: actions })
    await m.tapOn({ text: 'Mark unread' })
    await m.evalBrowserScript({
      script: `
      await new Promise(resolve=>setTimeout(resolve,1000));
      const response=await fetch(${scriptLiteral(chat.api + '/chat/conversations')},{credentials:'include',headers:${CHAT_KINDS}});
      const chat=(await response.json()).find(item=>item.id===${scriptLiteral(fixture.conversationId)});
      if(!chat.preferences.manualUnread)throw new Error('Selected pane immediately cleared Mark unread');
      const row=document.querySelector(${scriptLiteral('[data-testid="chat-conversation-' + fixture.conversationId + '"]')});
      if(!row?.querySelector('[aria-label="Marked unread"]'))throw new Error('Manual unread indicator is not visible on the selected conversation row');
      return JSON.stringify({manualUnreadOnOpenPane:true,mutingAndPinning:true});
    `
    })
    if (!narrow) await picture(ctx, m, 'wide-conversation-unread-after')
    else {
      // Narrow, Mark unread is made on the list; opening the conversation
      // afterwards is a fresh visit, which reads it (the open pane's mark
      // carries a newer revision only when it is made with the pane open).
      await m.tapOn({ css: MEMBERS_ROW })
      await m.assertVisible({
        css: '[data-testid="chat-composer"]',
        timeout: 60000
      })
    }
    await m.tapOn({ css: '[data-testid="chat-composer"]' })
    await m.evalBrowserScript({
      script: `
      await new Promise(resolve=>setTimeout(resolve,500));
      const response=await fetch(${scriptLiteral(chat.api + '/chat/conversations')},{credentials:'include',headers:${CHAT_KINDS}});
      const chat=(await response.json()).find(item=>item.id===${scriptLiteral(fixture.conversationId)});
      if(chat.preferences.manualUnread)throw new Error('Explicit composer read did not clear manual unread');
      return JSON.stringify({explicitReadCleared:true});
    `
    })
  } finally {
    await chat.stop()
  }
}

/**
 * The list's four bands, pinned and then unpinned, direct conversations
 * before groups, each by its latest post and never by unread, at the
 * width given; at 320 a scope pill stays readable beside its title.
 */
async function fourBands(ctx: HarnessContext, width: number): Promise<void> {
  const narrow = width < 960
  assert(Number.isFinite(width) && width >= 320)
  const chat = await webChat(ctx)
  const key: Key = narrow ? 'Hs' : 'Hc'
  // One direct conversation already, so the list makes the second; Harper
  // has a chat device to be picked.
  await coachSongsDm(chat)
  await chat.provider('Ha')
  const fixture = await membersFixture(chat)
  const { m } = await openWeb(
    ctx,
    chat,
    key,
    { width, height: narrow ? 844 : 1000 },
    '/chat'
  )
  const listScript = `const response=await fetch(${scriptLiteral(chat.api + '/chat/conversations')},{credentials:'include',headers:${CHAT_KINDS}});if(!response.ok)throw new Error('Fixture list unavailable');const chats=await response.json();for(const chat of chats)if(chat.kind==='dm')chat.title=chat.people.filter(x=>!x.left).map(x=>x.shortName).join(', ')||'Just you';`
  const getData = (response: unknown): unknown => {
    const value = (response as { data: unknown }).data
    return typeof value === 'string' ? JSON.parse(value) : value
  }
  let targets: Array<{ id: string; title: string; pinned: boolean }> = []
  async function setPin(room: { id: string }, desired: boolean): Promise<void> {
    // At a narrow width an open conversation is pushed over the list, whose
    // pane is then display: none: the row's button is reached on the list.
    await m.openLink({
      link: chat.origin + (narrow ? '/chat' : '/chat/' + room.id)
    })
    await m.evalBrowserScript({
      script: `for(let n=0;n<240;n++){const row=document.querySelector(${scriptLiteral(chatRowById(room.id))});if(row){row.scrollIntoView({block:'center'});return true}await new Promise(r=>setTimeout(r,250))}throw new Error('Conversation row missing from the list')`
    })
    // Its own row's button: another "Conversation actions" can be on the
    // page and hidden.
    await m.assertVisible({ css: conversationActions(room.id), timeout: 60000 })
    await m.tapOn({ css: conversationActions(room.id) })
    await m.assertVisible({ text: 'Mark unread' })
    const current = getData(
      await m.evalBrowserScript({
        script: `${listScript}return Boolean(chats.find(x=>x.id===${scriptLiteral(room.id)})?.preferences.pinned)`
      })
    )
    if (current !== desired) await m.tapOn({ text: desired ? 'Pin' : 'Unpin' })
    else await m.pressKey({ key: 'Escape' })
    await m.evalBrowserScript({
      script: `for(let n=0;n<100;n++){${listScript}if(Boolean(chats.find(x=>x.id===${scriptLiteral(room.id)})?.preferences.pinned)===${desired}){await new Promise(r=>setTimeout(r,250));return true}await new Promise(r=>setTimeout(r,50))}throw new Error('Conversation pin did not persist')`
    })
  }
  try {
    await m.openLink({ link: chat.origin + '/chat' })
    await m.assertVisible({
      css: '[data-testid="chat-conversation-list"]',
      timeout: 60000
    })
    const availableDms = getData(
      await m.evalBrowserScript({
        script: `${listScript}return chats.filter(x=>x.kind==='dm').length`
      })
    )
    if (Number(availableDms) < 2) {
      await m.openLink({ link: chat.origin + '/chat/new' })
      await m.tapOn({ text: 'Name', timeout: 30000 })
      await m.inputText({ text: 'Harper' })
      await m.tapOn({ text: 'Pick Harper H', timeout: 30000 })
      await m.tapOn({ text: 'Start conversation' })
      await m.assertVisible({ text: 'Message', timeout: 60000 })
      await dismissNotificationAskOn(m)
    }
    targets = getData(
      await m.evalBrowserScript({
        script: `${listScript}const dms=chats.filter(x=>x.kind==='dm');const groups=chats.filter(x=>x.kind!=='dm');if(dms.length<2||groups.length<2)throw new Error('Four-band fixtures unavailable');return JSON.stringify([dms[0],groups.find(x=>x.id===${scriptLiteral(fixture.conversationId)})??groups[0],dms[1],groups.find(x=>x.id!==${scriptLiteral(fixture.conversationId)})??groups[1]].map(x=>({id:x.id,title:x.title,pinned:x.preferences.pinned})))`
      })
    ) as typeof targets
    for (let i = 0; i < targets.length; i++) await setPin(targets[i], i < 2)
    await m.openLink({ link: chat.origin + '/chat' })
    await m.assertVisible({ text: 'Pinned', timeout: 60000 })
    const orderingScript = `${listScript}
      const compare=(a,b)=>{const at=a.lastPostAt==null?null:Date.parse(a.lastPostAt);const bt=b.lastPostAt==null?null:Date.parse(b.lastPostAt);if(at!==bt)return at==null?1:bt==null?-1:bt-at;return a.id<b.id?-1:a.id>b.id?1:0};
      const expected=[true,false].flatMap(pin=>['dm','group'].flatMap(kind=>chats.filter(x=>Boolean(x.preferences.pinned)===pin&&(x.kind==='dm'?'dm':'group')===kind).sort(compare)));
      const pane=document.querySelector('[data-testid="chat-list-pane"]');if(!pane)throw new Error('List pane missing');
      const nodes=[...pane.querySelectorAll('[data-testid^="chat-conversation-"]:not([data-testid="chat-conversation-list"])')];
      const ids=nodes.map(node=>node.getAttribute('data-testid').slice('chat-conversation-'.length));
      if(new Set(ids).size!==ids.length)throw new Error('Duplicate row identity');
      if(JSON.stringify(ids)!==JSON.stringify(expected.filter(x=>ids.includes(x.id)).map(x=>x.id)))throw new Error('Rendered exact-ID order differs from pin/kind/post/id order');
      const bounds=pane.getBoundingClientRect();
      const visible=nodes.filter(node=>{const r=node.getBoundingClientRect();return r.width>0&&r.height>0&&r.top>=bounds.top&&r.bottom<=bounds.bottom}).map(node=>{const id=node.getAttribute('data-testid').slice('chat-conversation-'.length);const chat=chats.find(x=>x.id===id);return{id,band:(chat.preferences.pinned?'pinned-':'regular-')+(chat.kind==='dm'?'dm':'group')}});
      return JSON.stringify({renderedRows:ids.length,visibleRows:visible.length,visible,postRecencyOrder:true,unreadExcluded:true,viewport:innerWidth,height:innerHeight})`
    await m.evalBrowserScript({ script: orderingScript })
    if (width === 320)
      await m.evalBrowserScript({
        script: `const pill=[...document.querySelector('[data-testid="chat-list-pane"]').querySelectorAll('*')].find(x=>x.children.length===0&&x.textContent==='Division Announcements');if(!pill)throw new Error('Constrained scope row missing');const title=pill.parentElement.parentElement.children[0];const a=title.getBoundingClientRect(),b=pill.getBoundingClientRect();if(a.width<60)throw new Error('Organization title reduced to a sliver');if(a.top<b.bottom&&b.top<a.bottom&&a.left<b.right&&b.left<a.right)throw new Error('Title and scope pill overlap');return JSON.stringify({width:innerWidth,organizationTitleWidth:a.width,readableTitleAndScope:true,pillWraps:b.top>=a.bottom})`
      })
    if (!narrow) {
      await m.tapOn({
        css:
          '[data-testid=' +
          JSON.stringify('chat-conversation-' + targets[1].id) +
          ']'
      })
      await m.assertVisible({
        css: '[data-testid="chat-composer"]',
        timeout: 60000
      })
      await dismissNotificationAskOn(m)
      // The list's own scroller, the rows' nearest auto/scroll ancestor. At
      // 1440x1000 the fixture's seven rows can fit without overflow: then
      // top and bottom are one view, which must hold all four bands.
      const scrollScript = `const pane=document.querySelector('[data-testid="chat-list-pane"]');const row=pane?.querySelector('[data-testid^="chat-conversation-"]:not([data-testid="chat-conversation-list"])');let scroll=row?.parentElement;while(scroll&&scroll!==pane&&!/auto|scroll/.test(getComputedStyle(scroll).overflowY))scroll=scroll.parentElement;if(!scroll||scroll===pane)throw new Error('Actual sidebar scroll container unavailable');`
      await m.evalBrowserScript({
        script:
          scrollScript +
          'scroll.dispatchEvent(new WheelEvent("wheel",{bubbles:true,deltaY:-scroll.scrollHeight}));scroll.scrollTop=0;return true'
      })
      const top = getData(
        await m.evalBrowserScript({ script: orderingScript })
      ) as { visible: Array<{ id: string; band: string }> }
      assert(
        top.visible.some(row => row.band === 'pinned-dm') &&
          top.visible.some(row => row.band === 'pinned-group'),
        'Top image must actually show a complete pinned DM and group'
      )
      await picture(ctx, m, 'wide-four-bands-top-after')
      await m.evalBrowserScript({
        script:
          scrollScript +
          'scroll.dispatchEvent(new WheelEvent("wheel",{bubbles:true,deltaY:scroll.scrollHeight}));scroll.scrollTop=scroll.scrollHeight;await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));return JSON.stringify({scrollTop:scroll.scrollTop,scrollHeight:scroll.scrollHeight,clientHeight:scroll.clientHeight})'
      })
      const bottom = getData(
        await m.evalBrowserScript({ script: orderingScript })
      ) as { visible: Array<{ id: string; band: string }> }
      assert(
        bottom.visible.some(row => row.band === 'regular-dm') &&
          bottom.visible.some(row => row.band === 'regular-group'),
        'Bottom image must actually show a complete unpinned DM and group'
      )
      await picture(ctx, m, 'wide-four-bands-bottom-after')
      const observed = [
        ...new Set([...top.visible, ...bottom.visible].map(row => row.band))
      ]
      assert(
        observed.length === 4,
        'All four bands require actual visible rows across normal scrolling'
      )
      await m.evalBrowserScript({
        script:
          scrollScript +
          'scroll.dispatchEvent(new WheelEvent("wheel",{bubbles:true,deltaY:-scroll.scrollHeight}));scroll.scrollTop=0;return true'
      })
    }
    await picture(
      ctx,
      m,
      width === 320
        ? 'narrow-chat-list-320-after'
        : narrow
          ? 'narrow-chat-list-after'
          : 'wide-chat-list-after'
    )
    if (narrow) {
      await m.setOrientation({ orientation: 'LANDSCAPE' })
      await m.setOrientation({ orientation: 'PORTRAIT' })
    }
  } finally {
    try {
      for (const room of targets) await setPin(room, room.pinned)
    } finally {
      await chat.stop()
    }
  }
}

/**
 * A coarse pointer: a touch that moves more than ten pixels cancels the
 * row's hold and its navigation, a long press opens the row's menu, and a
 * half-second hold on a bubble opens exactly one message menu.
 */
async function coarseTouch(ctx: HarnessContext): Promise<void> {
  const chat = await webChat(ctx)
  try {
    const fixture = await membersFixture(chat)
    const { m } = await openWeb(
      ctx,
      chat,
      'Hs',
      { width: 390, height: 844 },
      '/chat'
    )

    await m.openLink({ link: chat.origin + '/chat' })
    await m.evalBrowserScript({
      script: `const original=window.matchMedia.bind(window);window.matchMedia=q=>q.includes('pointer')&&q.includes('fine')?new Proxy(original(q),{get(t,k){if(k==='matches')return false;const v=Reflect.get(t,k);return typeof v==='function'?v.bind(t):v}}):original(q);return true`
    })
    await m.assertVisible({ text: 'Team Members', timeout: 60000 })
    await m.evalBrowserScript({
      script: `const row=document.querySelector(${scriptLiteral(MEMBERS_ROW)});if(!row)throw new Error('Hawks Members row unavailable');row.scrollIntoView({block:'center'});await new Promise(r=>setTimeout(r,250));const rect=row.getBoundingClientRect(),x=rect.left+rect.width/2,y=rect.top+rect.height/2;function event(type,dx,end=false){const touch=new Touch({identifier:1,target:row,clientX:x+dx,clientY:y,pageX:x+dx+scrollX,pageY:y+scrollY,screenX:x+dx,screenY:y});row.dispatchEvent(new TouchEvent(type,{bubbles:true,cancelable:true,touches:end?[]:[touch],targetTouches:end?[]:[touch],changedTouches:[touch]}));}event('touchstart',0);await new Promise(r=>setTimeout(r,250));event('touchmove',11);await new Promise(r=>setTimeout(r,350));event('touchend',11,true);row.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));row.dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:x+11,clientY:y}));await new Promise(r=>setTimeout(r,200));if(document.querySelector('[aria-label="Conversation actions"]:not([role="button"])'))throw new Error('Moved touch opened conversation menu');if(getComputedStyle(document.querySelector('[data-testid="chat-list-pane"]')).display==='none'||document.querySelector('[data-testid="chat-composer"]'))throw new Error('Moved touch opened row');return JSON.stringify({rawBrowserTouchMovementCancelled:true,noMenu:true,noRowNavigation:true})`
    })
    await rowMenu(m, fixture.conversationId, true)
    await m.longPressOn({ css: MEMBERS_ROW })
    await m.assertVisible({ text: 'Mark unread' })
    await m.pressKey({ key: 'Escape' })
    await m.tapOn({ css: MEMBERS_ROW })
    await assertFixtureBody(m, fixture.originalId, fixture.originalBody)
    await dismissNotificationAskOn(m)
    // A scroll during the hold cancels it: the list measures its rows and
    // settles a moment after the conversation is pushed, so the press waits
    // until the history has stopped moving.
    await m.evalBrowserScript({
      script: `const bubble=document.querySelector(${scriptLiteral('[data-testid="chat-bubble-' + fixture.originalId + '"]')});bubble.scrollIntoView({block:'center'});let still=bubble.parentElement;while(still&&!/auto|scroll/.test(getComputedStyle(still).overflowY))still=still.parentElement;still=still||document.scrollingElement;let last=-1,stable=0;while(stable<5){await new Promise(r=>setTimeout(r,100));stable=still.scrollTop===last?stable+1:0;last=still.scrollTop}const r=bubble.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,t=new Touch({identifier:2,target:bubble,clientX:x,clientY:y,pageX:x+scrollX,pageY:y+scrollY,screenX:x,screenY:y});bubble.dispatchEvent(new TouchEvent('touchstart',{bubbles:true,cancelable:true,touches:[t],targetTouches:[t],changedTouches:[t]}));await new Promise(r=>setTimeout(r,550));bubble.dispatchEvent(new TouchEvent('touchend',{bubbles:true,cancelable:true,touches:[],targetTouches:[],changedTouches:[t]}));bubble.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));return true`
    })
    await m.assertVisible({ text: 'Copy' })
    await m.assertVisible({ text: 'Reply' })
    await m.pressKey({ key: 'Escape' })
  } finally {
    await chat.stop()
  }
}

export default defineHarness({
  id: 'messaging/web-chat/conversation-list',
  title:
    'The chat list’s scope pills, bands, row menu and touch handling in the browser',
  kind: 'e2e',
  covers: [
    ...CHAT_COVERS,
    'src/app/chat/ConversationMenu.tsx',
    'src/app/chat/chatModel.ts',
    'src/app/chat/chatWebInteractions.ts',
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
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'scope-pills-and-row-menu-wide': async ctx => {
      await scopePillsAndRowMenu(ctx, false)
    },
    'scope-pills-and-row-menu-narrow': async ctx => {
      await scopePillsAndRowMenu(ctx, true)
    },
    'four-bands-wide': async ctx => {
      await fourBands(ctx, 1440)
    },
    'four-bands-narrow': async ctx => {
      await fourBands(ctx, 390)
    },
    'four-bands-320': async ctx => {
      await fourBands(ctx, 320)
    },
    'coarse-touch-row-and-hold': coarseTouch
  }
})
