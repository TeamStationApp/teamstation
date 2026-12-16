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
  dismissNotificationAskOn,
  membersFixture,
  openWeb,
  picture,
  providerSend,
  rowMenu,
  WEB_SURFACE,
  webChat
} from './webChat'

/** The chat kinds header the app sends, so the list holds the division chats a header-less 1.x build is not given. */
const CHAT_KINDS = `{${scriptLiteral(CHAT_KINDS_HEADER)}:${scriptLiteral(NEWER_CHAT_KINDS.join(','))}}`

/**
 * A desktop pointer over the coach's own message: its named controls, the
 * anchored menu, Copy text with the body alone, Reply, and a personal pin
 * with its badge, its list and a verified jump to the pinned message.
 */
async function desktopMessageMenu(ctx: HarnessContext): Promise<void> {
  const chat = await webChat(ctx)
  try {
    const fixture = await membersFixture(chat)
    const { m } = await openWeb(
      ctx,
      chat,
      'Hc',
      { width: 1440, height: 1000 },
      '/chat/' + fixture.conversationId
    )
    const id = fixture.originalId
    const target = fixture.originalBody
    const row = `[data-testid="chat-message-${id}"]`
    const pinnedByTest = new Set<string>()
    const setPin = async (
      messageId: string,
      action: 'Pin' | 'Unpin'
    ): Promise<void> => {
      const message = `[data-testid="chat-message-${messageId}"]`
      await m.evalBrowserScript({
        script: `const row=document.querySelector(${scriptLiteral(message)});row.scrollIntoView({block:'center'});row.dispatchEvent(new PointerEvent('pointerenter'));return true`
      })
      await m.tapOn({ css: message + ' [aria-label="More message actions"]' })
      await m.tapOn({ text: action })
      if (action === 'Pin') pinnedByTest.add(messageId)
      else pinnedByTest.delete(messageId)
    }

    await m.openLink({
      link: chat.origin + '/chat/' + fixture.conversationId
    })
    await assertFixtureBody(m, id, target)
    await m.evalBrowserScript({
      script: `document.querySelector(${scriptLiteral(row)}).dispatchEvent(new PointerEvent('pointerenter',{bubbles:false}));return true`
    })
    await m.assertVisible({ text: 'More message actions' })
    await picture(ctx, m, 'desktop-message-hover-after')
    await m.tapOn({ css: row + ' [aria-label="More message actions"]' })
    await m.assertVisible({ text: 'Copy text' })
    await m.assertVisible({ text: 'Pin' })
    await m.assertVisible({ text: 'Delete' })
    await picture(ctx, m, 'desktop-message-menu-after')
    await m.tapOn({ text: 'Copy text' })
    await m.grantPermissions({
      permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'],
      origin: chat.origin
    })
    await m.evalBrowserScript({
      script: `if(await navigator.clipboard.readText()!==${scriptLiteral(target)})throw new Error('Copy included extra content or failed');return JSON.stringify({copiedOwnBodyOnly:true});`
    })
    await m.tapOn({ css: row + ' [aria-label="Reply"]' })
    await m.assertVisible({ text: 'Replying to You' })
    await picture(ctx, m, 'desktop-replies-after')
    await m.tapOn({ css: '[aria-label="Cancel reply"]' })
    await setPin(id, 'Pin')
    await m.assertVisible({
      css: '[data-testid="chat-pinned-summary"][aria-label="Pinned messages: 1"]',
      timeout: 30000
    })
    await picture(ctx, m, 'desktop-message-pins-after')
    // One pin jumps directly. The original and its fixture reply open the list.
    await m.tapOn({ css: '[data-testid="chat-pinned-summary"]' })
    await m.assertVisible({ css: row })
    const { data: replyId } = (await m.evalBrowserScript({
      script: `const quotes=[...document.querySelectorAll('[aria-label^="Jump to message from "]')];const quote=quotes.find(node=>node.textContent.includes(${scriptLiteral(Array.from(target).slice(0, 200).join(''))}));return quote?.closest('[data-testid^="chat-message-msg_"]')?.getAttribute('data-testid')?.slice('chat-message-'.length)`
    })) as { data?: string }
    assert(
      replyId?.startsWith('msg_') === true && replyId !== id,
      'Expected a separate fixture reply'
    )
    await setPin(replyId, 'Pin')
    await m.assertVisible({
      css: '[data-testid="chat-pinned-summary"][aria-label="Pinned messages: 2"]'
    })
    await m.tapOn({ css: '[data-testid="chat-pinned-summary"]' })
    await m.assertVisible({ css: `[data-testid="chat-pin-${replyId}"]` })
    await picture(ctx, m, 'desktop-pinned-messages-after')
    await m.tapOn({ css: `[data-testid="chat-pin-${id}"]` })
    await assertFixtureBody(m, id, target)
    await m.evalBrowserScript({
      script: `const row=document.querySelector(${scriptLiteral(row)});if(!row)throw new Error('Pin jump original missing');return JSON.stringify({pinBadgeHeaderList:true,originalJump:true});`
    })
    await setPin(replyId, 'Unpin')
    await setPin(id, 'Unpin')
  } finally {
    await chat.stop()
  }
}

/**
 * At 390 pixels with a coarse pointer, holding another member's message
 * offers exactly Copy, Reply, Pin and the six reactions; each works, and a
 * long press on the list row opens the conversation's menu.
 */
async function coarsePointerHold(ctx: HarnessContext): Promise<void> {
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
    const conversation = fixture.conversationId
    const row = chatRowById(conversation)
    const id = fixture.originalId
    const target = fixture.originalBody
    const bubble = `[data-testid="chat-bubble-${id}"]`
    const hold = async (): Promise<void> => {
      await m.evalBrowserScript({
        script: `const bubble=document.querySelector(${scriptLiteral(bubble)});if(!bubble)throw new Error('Target bubble missing');bubble.scrollIntoView({block:'center'});await new Promise(resolve=>setTimeout(resolve,350));return true`
      })
      await m.longPressOn({ css: bubble })
    }

    await m.openLink({ link: chat.origin + '/chat' })
    await m.evalBrowserScript({
      script: `const original=window.matchMedia.bind(window);window.matchMedia=query=>query.includes('pointer')&&query.includes('fine')?new Proxy(original(query),{get(target,key){if(key==='matches')return false;const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value}}):original(query);return true`
    })
    await rowMenu(m, fixture.conversationId, true)
    await m.tapOn({ css: row, timeout: 60000 })
    await m.assertVisible({ css: bubble, timeout: 60000 })
    await assertFixtureBody(m, id, target)
    await dismissNotificationAskOn(m)
    await hold()
    await m.assertVisible({ text: 'Copy' })
    await m.assertVisible({ text: 'Reply' })
    await m.assertVisible({ text: 'Pin' })
    for (const emoji of ['❤️', '👍', '👎', '😂', '😮', '😢'])
      await m.assertVisible({ text: 'React with ' + emoji })
    await picture(ctx, m, 'mobile-web-message-actions-after')
    await m.tapOn({ text: 'Copy' })
    await m.grantPermissions({
      permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'],
      origin: chat.origin
    })
    await m.evalBrowserScript({
      script: `if(await navigator.clipboard.readText()!==${scriptLiteral(target)})throw new Error('Touch Copy changed own body');return JSON.stringify({coarsePointerCopyExact:true});`
    })
    await hold()
    await m.tapOn({ text: 'Reply' })
    await m.assertVisible({ text: 'Replying to Hank C' })
    await m.tapOn({ css: '[aria-label="Cancel reply"]' })
    await hold()
    await m.tapOn({ text: '^Pin$' })
    await m.assertVisible({ text: 'Pinned messages: 1', timeout: 30000 })
    await hold()
    await m.tapOn({ text: '^Unpin$' })
    const pins = chat.api + '/chat/conversations/' + conversation + '/pins'
    await m.evalBrowserScript({
      script: `for(let attempt=0;attempt<50;attempt++){const r=await fetch(${scriptLiteral(pins)},{credentials:'include'});if(!r.ok)throw Error('Personal pin list unavailable');if(!(await r.json()).some(pin=>pin.messageId===${scriptLiteral(id)}))return true;await new Promise(resolve=>setTimeout(resolve,100))}throw Error('The fixture original remained pinned')`
    })
    await m.openLink({ link: chat.origin + '/chat' })
    await m.assertVisible({ css: row, timeout: 30000 })
    await m.longPressOn({ css: row })
    await m.assertVisible({ text: 'Mark unread' })
    await picture(ctx, m, 'narrow-conversation-menu-after')
    await m.pressKey({ key: 'Escape' })
    await m.evalBrowserScript({
      script: `for(let attempt=0;attempt<40;attempt++){if(!document.querySelector('[aria-label="Conversation actions"]:not([role="button"])'))return true;await new Promise(resolve=>setTimeout(resolve,50))}throw new Error('Conversation actions did not dismiss')`
    })
  } finally {
    await chat.stop()
  }
}

/**
 * A reader of the division's announcements may copy, pin and react to a
 * post, never reply to or delete it, and has no composer to drop a file on.
 */
async function readerRestrictions(ctx: HarnessContext): Promise<void> {
  const chat = await webChat(ctx)
  try {
    await membersFixture(chat)
    await providerSend(
      await chat.provider('S'),
      chat.announcements,
      'Practice notes: the field opens at five.'
    )
    const { m } = await openWeb(
      ctx,
      chat,
      'Hs',
      { width: 390, height: 844 },
      '/chat'
    )

    await m.openLink({ link: chat.origin + '/chat' })
    await m.assertVisible({
      css: '[data-testid="chat-conversation-list"]',
      timeout: 60000
    })
    const found = (await m.evalBrowserScript({
      script: `const r=await fetch(${scriptLiteral(chat.api + '/chat/conversations')},{credentials:'include',headers:${CHAT_KINDS}});const chat=(await r.json()).find(x=>x.kind==='divisionAnnouncements'&&!x.canPost&&x.lastSeq>0);if(!chat)throw new Error('Existing reader fixture unavailable');return JSON.stringify(chat.id)`
    })) as { data: string }
    const id = JSON.parse(found.data) as string
    await m.openLink({ link: chat.origin + '/chat/' + id })
    await m.assertVisible({ text: 'Practice notes', timeout: 60000 })
    await m.evalBrowserScript({
      script: `const original=window.matchMedia.bind(window);window.matchMedia=q=>q.includes('pointer')&&q.includes('fine')?new Proxy(original(q),{get(t,k){if(k==='matches')return false;const v=Reflect.get(t,k);return typeof v==='function'?v.bind(t):v}}):original(q);return true`
    })
    // The conversation's own menu is its row's (develop 2bc27808d removed
    // the header's): the reader's channel, which is the one open.
    await rowMenu(m, id)
    // Entering the channel can bring up the notification ask some seconds
    // later, over the post the reader presses: answered Not Now, as the
    // desktop scenario does.
    await dismissNotificationAskOn(m)
    await m.evalBrowserScript({
      script: `const row=[...document.querySelectorAll('[data-testid^="chat-message-msg_"]')].find(x=>x.getAttribute('data-testid')!=='chat-message-pane'&&x.innerText.includes('Practice notes'));if(!row)throw new Error('Reader post missing');row.setAttribute('data-reader-target','true');row.scrollIntoView({block:'center'});await new Promise(r=>setTimeout(r,350));return true`
    })
    await m.longPressOn({ css: '[data-reader-target="true"] [tabindex="0"]' })
    await m.assertVisible({ text: 'Copy' })
    await m.assertVisible({ text: 'Pin' })
    await m.evalBrowserScript({
      script: `const panel=[...document.querySelectorAll('[aria-label]')].find(x=>x.getAttribute('aria-label').startsWith('Message from '));if(!panel)throw new Error('Reader menu missing');const labels=[...panel.querySelectorAll('[role="button"]')].map(x=>x.getAttribute('aria-label')||x.innerText);if(labels.includes('Reply')||labels.includes('Delete')||!labels.some(x=>x==='React with 👍'))throw new Error('Reader permissions wrong');return JSON.stringify({readerCopyPinReact:true,replyDeleteAbsent:true})`
    })
    await m.tapOn({ text: 'Pin' })
    await m.assertVisible({ text: 'Pinned messages: 1' })
    await m.longPressOn({ css: '[data-reader-target="true"] [tabindex="0"]' })
    await m.tapOn({ text: 'Unpin' })
    await m.evalBrowserScript({
      script: `const pane=document.querySelector('[data-testid="chat-drop-target"]');const data=new DataTransfer();data.items.add(new File(['Practice notes'],'blocked.txt',{type:'text/plain'}));const event=new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:data});pane.dispatchEvent(event);await new Promise(r=>setTimeout(r,150));if(!event.defaultPrevented||document.querySelector('[aria-label="Remove blocked.txt"]')||document.querySelector('[data-testid="chat-composer"]'))throw new Error('Reader drop/composer not blocked');return JSON.stringify({readerDropPrevented:true,noPreparedFile:true,noComposer:true})`
    })
    await picture(ctx, m, 'mobile-web-reader-actions-after')
  } finally {
    await chat.stop()
  }
}

export default defineHarness({
  id: 'messaging/web-chat/message-actions',
  title:
    'A chat message’s menu, copy, reply and personal pins with a mouse, a touch and as a reader',
  kind: 'e2e',
  covers: [
    ...CHAT_COVERS,
    'src/app/chat/MessageActions.tsx',
    'src/app/chat/MessageMenu.tsx',
    'src/app/chat/MessageActionOverlay.tsx',
    'src/app/chat/ChatAnchoredMenu.tsx',
    'src/app/chat/PinnedMessageSummary.tsx',
    'src/app/chat/PinnedMessages.tsx',
    'src/app/chat/chatPinsModel.ts',
    'src/app/chat/chatClipboard.ts'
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
    'desktop-message-menu': desktopMessageMenu,
    'coarse-pointer-hold': coarsePointerHold,
    'reader-restrictions': readerRestrictions
  }
})
