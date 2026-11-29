import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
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
  picture,
  WEB_SURFACE,
  webChat,
  type WebDevice
} from './webChat'

/** How long the stack holds the reader's own post on its way to the API. */
const OWN_HOLD_MS = 15000

/**
 * The single arrival announcer: a peer's post into another conversation
 * replaces exactly one alert child each time; a muted conversation, the
 * reader's own post while another room is selected, and a post into the
 * visible conversation say nothing. Then the keyboard's Delete
 * confirmation: focus on Cancel, Tab and Shift+Tab wrap, a metadata update
 * keeps the focus, Enter, Escape and Cancel each close it back onto the
 * message's trigger, and deleting the latest post purges its preview.
 */
async function arrivalsAndDeleteConfirmation(
  ctx: HarnessContext,
  narrow: boolean
): Promise<void> {
  const control = ctx.stack.control
  assert(control != null, 'the stack has no control routes')
  const chat = await webChat(ctx)
  try {
    const fixture = await membersFixture(chat)
    const test = await coachSongsDm(chat)
    const size = narrow
      ? { width: 390, height: 844 }
      : { width: 1440, height: 1000 }
    const { m: primary } = await openWeb(ctx, chat, 'Hc', size, '/chat')
    const { m: peer } = await openWeb(ctx, chat, 'Hs', size, '/chat')
    const selected = fixture.conversationId
    const incoming = test
    assert.notEqual(selected, incoming)
    const read = async <T>(m: WebDevice, script: string): Promise<T> => {
      const response = (await m.evalBrowserScript({ script })) as {
        data: unknown
      }
      return (
        typeof response.data === 'string'
          ? JSON.parse(response.data)
          : response.data
      ) as T
    }
    const api = `async function request(method,path,body){const r=await fetch(${scriptLiteral(chat.api)}+path,{method,credentials:'include',headers:body==null?{}:{'Content-Type':'application/json'},...(body==null?{}:{body:JSON.stringify(body)})});if(!r.ok)throw Error(method+' '+path+' '+r.status);return r.json()}`
    const roomState = async (
      m: WebDevice
    ): Promise<{ lastSeq: number; preferences: { muted: boolean } }> =>
      await read(
        m,
        `${api};return JSON.stringify((await request('GET','/chat/conversations')).find(c=>c.id===${scriptLiteral(incoming)}))`
      )
    const mute = async (muted: boolean): Promise<void> => {
      await read(
        primary,
        `${api};await request('PATCH',${scriptLiteral('/chat/conversations/' + incoming + '/preferences')},{muted:${muted}});return true`
      )
      await new Promise(resolve => setTimeout(resolve, 600))
    }
    const composer = '[data-testid="chat-composer"]'
    const send = async (m: WebDevice, text: string): Promise<string> => {
      const before = await roomState(m)
      assert(
        await read<boolean>(
          m,
          `return JSON.stringify(document.querySelector(${scriptLiteral(composer)})?.value==='')`
        ),
        'Owned composer must start empty'
      )
      await m.tapOn({ css: composer })
      await m.inputText({ text })
      await m.tapOn({ text: 'Send' })
      return await read(
        m,
        `${api};for(let n=0;n<150;n++){const c=(await request('GET','/chat/conversations')).find(c=>c.id===${scriptLiteral(incoming)});const input=document.querySelector(${scriptLiteral(composer)});if(c.lastSeq>${before.lastSeq}&&input?.value===''){const posts=(await request('GET',${scriptLiteral('/chat/conversations/' + incoming + '/messages?after=' + before.lastSeq)})).filter(p=>p.kind==='post');if(posts.length!==1)throw Error('Send must acknowledge exactly one new post');return JSON.stringify(posts[0].id)}await new Promise(r=>setTimeout(r,100))}throw Error('Normal encrypted send did not settle')`
      )
    }
    const observe = async (): Promise<void> => {
      await read(
        primary,
        `window.review2MO?.disconnect();const live=[...document.querySelectorAll('[aria-live="polite"]')];if(live.length!==1)throw Error('Exactly one arrival host required');window.review2Live=live[0];window.review2Updates=[];window.review2MO=new MutationObserver(ms=>{if(ms.some(m=>m.type==='childList'))window.review2Updates.push(window.review2Live.textContent)});window.review2MO.observe(window.review2Live,{childList:true,subtree:true});return true`
      )
    }
    const hostGeometry = async (): Promise<unknown> =>
      await read(
        primary,
        `const live=window.review2Live,list=document.querySelector('[data-testid="chat-list-pane"]'),messages=document.querySelector('[data-testid="chat-message-pane"]'),input=document.querySelector(${scriptLiteral(composer)});const hidden=[];for(let n=live;n;n=n.parentElement)if(getComputedStyle(n).display==='none'||n.getAttribute('aria-hidden')==='true')hidden.push(n.tagName);if(hidden.length||!live.checkVisibility()||!input?.checkVisibility())throw Error('Live host and selected composer must remain exposed');if(${narrow}&&getComputedStyle(list).display!=='none')throw Error('Narrow selected pane must hide its list');return JSON.stringify({width:innerWidth,height:innerHeight,soleExposedHost:true,selectedComposerVisible:true,listDisplay:getComputedStyle(list).display,messagePaneVisible:messages?.checkVisibility(),hostHiddenAncestors:hidden})`
      )
    const quiet = async (name: string): Promise<void> => {
      await new Promise(resolve => setTimeout(resolve, 2200))
      assert.equal(
        await read(
          primary,
          'return JSON.stringify(window.review2Updates.length)'
        ),
        0,
        name
      )
    }
    const capture = async (name: string): Promise<void> => {
      await picture(ctx, primary, `${narrow ? 'narrow' : 'wide'}-${name}`)
    }
    let originalMuted: boolean | undefined
    const prefix = '/api/v1/chat/conversations/' + incoming + '/messages'
    const ownPosts = async (): Promise<number> =>
      Number(
        (
          await control.sql(
            "select count(*)::int as n from chat_messages where conversation_id = $1 and kind = 'post' and sender_user_id = $2",
            [incoming, chat.people.Hc.userId]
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
      // Fixture membership is supplied privately; no shared-reader room is altered.
      await read(
        primary,
        `${api};const me=await request('GET','/auth/me');const members={};for(const id of ${scriptLiteral([selected, incoming])})members[id]=(await request('GET','/chat/conversations/'+id+'/members')).map(m=>m.userId);const forbidden=${scriptLiteral('')};if(Object.values(members).some(ids=>ids.includes(forbidden)))throw Error('Independent browser room includes reserved native actor');if(members[${scriptLiteral(incoming)}].length!==2)throw Error('Peer fixture must be an ordinary two-adult DM');return JSON.stringify({actor:me.id,members})`
      )
      originalMuted = (await roomState(primary)).preferences.muted
      {
        await primary.openLink({ link: `${chat.origin}/chat/${selected}` })
        await primary.assertVisible({ css: composer, timeout: 60000 })
        await peer.openLink({ link: `${chat.origin}/chat/${incoming}` })
        await peer.assertVisible({ css: composer, timeout: 60000 })
        await mute(false)
        await observe()
        await hostGeometry()
        const repeated = 'Repeated arrival ' + Date.now()
        const peerIds: string[] = []
        for (let iteration = 0; iteration < 2; iteration++) {
          await read(
            primary,
            'window.review2PreviousChild=window.review2Live.firstChild;return true'
          )
          peerIds.push(await send(peer, repeated))
          await read(
            primary,
            `for(let n=0;n<150;n++){if(window.review2Updates.length===${iteration + 1}){await new Promise(r=>setTimeout(r,300));if(window.review2Updates.length!==${iteration + 1}||window.review2Live.firstChild===window.review2PreviousChild)throw Error('Peer arrival must replace exactly one alert child');return JSON.stringify({repeat:${iteration + 1},updates:window.review2Updates.length,text:window.review2Live.textContent})}await new Promise(r=>setTimeout(r,100))}throw Error('Peer alert missing')`
          )
        }
        await hostGeometry()
        await capture('arrival-host-selected-after')
        await mute(true)
        await observe()
        const mutedId = await send(peer, 'Muted delivery ' + Date.now())
        await quiet('Muted peer post must not announce')
        await mute(false)
        await observe()
        // Hold only this normal own POST while selecting a different room.
        await primary.openLink({ link: `${chat.origin}/chat/${incoming}` })
        await primary.assertVisible({ css: composer, timeout: 60000 })
        const beforeSelf = await roomState(primary)
        const postsBefore = await ownPosts()
        const sentBefore = await forwardedPosts()
        await primary.tapOn({ css: composer })
        await primary.inputText({
          text: 'Disposable self arrival ' + Date.now()
        })
        await control.call('PUT', 'delay', { prefix, ms: OWN_HOLD_MS })
        await primary.tapOn({ text: 'Send' })
        const consumptionDeadline = Date.now() + 8000
        let consumedAt: number | undefined
        while (consumedAt == null && Date.now() < consumptionDeadline) {
          if ((await forwardedPosts()) > sentBefore) consumedAt = Date.now()
          else await delay(20)
        }
        assert(
          consumedAt != null,
          'Own normal encrypted send must reach its held route'
        )
        if (narrow) await primary.tapOn({ text: 'Back' })
        await primary.evalBrowserScript({
          script: `const row=document.querySelector('[data-testid="chat-conversation-${selected}"]');row.scrollIntoView({block:'center'});return true`
        })
        await primary.tapOn({
          css: `[data-testid="chat-conversation-${selected}"]`
        })
        await primary.assertVisible({ css: composer, timeout: 60000 })
        await dismissNotificationAskOn(primary)
        await observe()
        // The different selected room is visible before the own post is
        // forwarded: nothing of it is on the server yet.
        assert.equal(
          await ownPosts(),
          postsBefore,
          'Different selected room must be visible before the own post is forwarded'
        )
        await delay(Math.max(0, consumedAt + OWN_HOLD_MS - Date.now()))
        await control.call('PUT', 'delay', null)
        const ownId = await read<string>(
          primary,
          `${api};for(let n=0;n<300;n++){const posts=(await request('GET',${scriptLiteral('/chat/conversations/' + incoming + '/messages?after=' + beforeSelf.lastSeq)})).filter(p=>p.kind==='post');if(posts.length===1)return JSON.stringify(posts[0].id);if(posts.length>1)throw Error('Own arrival produced multiple posts');await new Promise(r=>setTimeout(r,100))}throw Error('Own encrypted send missing')`
        )
        assert(ownId.startsWith('msg_'))
        assert.equal(
          (await forwardedPosts()) - sentBefore,
          1,
          'Own normal encrypted send must be forwarded exactly once'
        )
        await quiet('Own offscreen post must not announce')
        await primary.openLink({ link: `${chat.origin}/chat/${incoming}` })
        await primary.assertVisible({ css: composer, timeout: 60000 })
        await observe()
        const selectedId = await send(
          peer,
          'Selected conversation arrival ' + Date.now()
        )
        await primary.evalBrowserScript({
          script: `for(let n=0;n<100;n++){const row=document.querySelector(${scriptLiteral(`[data-testid="chat-message-${selectedId}"]`)});if(row){row.scrollIntoView({block:'center'});return true}await new Promise(r=>setTimeout(r,100))}throw Error('Selected received row absent')`
        })
        await primary.assertVisible({
          css: `[data-testid="chat-message-${selectedId}"]`,
          timeout: 30000
        })
        await quiet('Visible selected conversation must not announce')
        writeFileSync(
          ctx.artifact(`${narrow ? 'narrow' : 'wide'}-arrivals.json`),
          JSON.stringify({
            repeatedPeerIds: peerIds,
            mutedId,
            ownId,
            selectedId
          })
        )
      }
      await primary.openLink({ link: `${chat.origin}/chat/${incoming}` })
      await primary.assertVisible({ css: composer, timeout: 60000 })
      const beforeDelete = (await roomState(primary)).lastSeq
      const previewBody = 'Disposable preview ' + Date.now()
      const deleteId = await send(primary, previewBody)
      const row = `[data-testid="chat-message-${deleteId}"]`
      const trigger = row + ' [aria-label="More message actions"]'
      const focusIs = async (label: string): Promise<boolean> =>
        await read(
          primary,
          `return JSON.stringify(document.activeElement?.getAttribute('role')==='button'&&document.activeElement?.textContent.trim()===${scriptLiteral(label)})`
        )
      const openConfirmation = async (): Promise<void> => {
        await primary.evalBrowserScript({
          script: `const row=document.querySelector(${scriptLiteral(row)});row.scrollIntoView({block:'center'});row.dispatchEvent(new PointerEvent('pointerenter',{bubbles:false}));return true`
        })
        await primary.tapOn({ css: `[data-testid="chat-bubble-${deleteId}"]` })
        await primary.evalBrowserScript({
          script: `document.removeEventListener('focusin',window.review2FocusListener);window.review2FocusTrail=[];window.review2FocusListener=e=>window.review2FocusTrail.push({label:e.target.getAttribute('aria-label'),row:e.target.closest('[data-testid^="chat-message-msg_"]')?.getAttribute('data-testid'),tag:e.target.tagName});document.addEventListener('focusin',window.review2FocusListener);return true`
        })
        for (let n = 0; n < 40; n++) {
          if (
            await read<boolean>(
              primary,
              `return JSON.stringify(document.activeElement===document.querySelector(${scriptLiteral(trigger)}))`
            )
          )
            break
          await primary.pressKey({ key: 'Shift+Tab' })
        }
        await read(
          primary,
          `const t=document.querySelector(${scriptLiteral(trigger)}),a=document.activeElement;return JSON.stringify({trail:window.review2FocusTrail,keyboardEntryFocus:{tag:a?.tagName,label:a?.getAttribute('aria-label'),text:a?.textContent?.slice(0,80)},triggerPresent:t!=null,triggerTabIndex:t?.tabIndex,triggerVisible:t?.checkVisibility(),isTrigger:a===t,allFocusable:[...document.querySelectorAll('[tabindex="0"],button,textarea')].slice(-12).map(x=>({tag:x.tagName,label:x.getAttribute('aria-label'),text:x.textContent?.slice(0,30)}))})`
        )
        assert(
          await read<boolean>(
            primary,
            `return JSON.stringify(document.activeElement===document.querySelector(${scriptLiteral(trigger)}))`
          ),
          'Physical keyboard must focus the original More trigger before opening'
        )
        await primary.pressKey({ key: 'Enter' })
        for (let n = 0; n < 16 && !(await focusIs('Delete')); n++)
          await primary.pressKey({ key: 'Tab' })
        assert(
          await focusIs('Delete'),
          'Keyboard must reach original Delete action'
        )
        await primary.pressKey({ key: 'Enter' })
        await primary.assertVisible({
          text: 'This message will be removed for everyone.'
        })
        assert(
          await focusIs('Cancel'),
          'Mounted confirmation must focus Cancel'
        )
      }
      const restored = async (): Promise<void> => {
        assert(
          await read<boolean>(
            primary,
            `await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));return JSON.stringify(document.activeElement===document.querySelector(${scriptLiteral(trigger)}))`
          ),
          'Closing confirmation must restore the original message trigger'
        )
        assert(
          await read<boolean>(
            primary,
            'return JSON.stringify(!document.querySelector("[aria-label^=\\"Message actions for\\"]"))'
          ),
          'Confirmation must close'
        )
      }
      await openConfirmation()
      await primary.pressKey({ key: 'Tab' })
      assert(await focusIs('Delete'), 'Tab must wrap from Cancel to Delete')
      await primary.pressKey({ key: 'Shift+Tab' })
      assert(await focusIs('Cancel'), 'Shift Tab must return to Cancel')
      await mute(!originalMuted)
      assert(
        await focusIs('Cancel'),
        'Metadata update must preserve confirmation focus'
      )
      await capture('delete-confirmation-focused-after')
      await primary.pressKey({ key: 'Enter' })
      await restored()
      await openConfirmation()
      await primary.pressKey({ key: 'Escape' })
      await restored()
      await openConfirmation()
      await primary.tapOn({ text: 'Cancel' })
      await restored()
      // Only the new owned post is deleted; earlier retained originals remain intact.
      await openConfirmation()
      await primary.pressKey({ key: 'Tab' })
      await primary.pressKey({ key: 'Enter' })
      await read(
        primary,
        `${api};for(let n=0;n<100;n++){const posts=await request('GET',${scriptLiteral('/chat/conversations/' + incoming + '/messages?after=' + beforeDelete)});const post=posts.find(p=>p.id===${scriptLiteral(deleteId)});if(post?.clearedAt){return JSON.stringify({newOwnedDelete:true,deletedId:post.id})}await new Promise(r=>setTimeout(r,100))}throw Error('New owned deletion unavailable')`
      )
      if (narrow) await primary.tapOn({ text: 'Back' })
      const listRow = `[data-testid="chat-conversation-${incoming}"]`
      await primary.evalBrowserScript({
        script: `const row=document.querySelector(${scriptLiteral(listRow)});if(!row)throw Error('Preview row missing');row.scrollIntoView({block:'center'});return true`
      })
      await primary.assertVisible({ css: listRow })
      await read(
        primary,
        `for(let n=0;n<100;n++){const row=document.querySelector(${scriptLiteral(listRow)});if(row?.textContent.includes('Message deleted')){if(row.textContent.includes(${scriptLiteral(previewBody)}))throw Error('Deleted latest preview retained plaintext');return JSON.stringify({latestDeletedPreviewPurged:true,deleteId:${scriptLiteral(deleteId)}})}await new Promise(r=>setTimeout(r,100))}throw Error('Latest deleted preview did not refresh')`
      )
      await capture('deleted-latest-preview-after')
    } finally {
      await read(
        primary,
        "window.review2MO?.disconnect();document.removeEventListener('focusin',window.review2FocusListener);return true"
      ).catch(() => {})
      await control.call('PUT', 'delay', null)
      if (originalMuted != null) await mute(originalMuted)
    }
  } finally {
    await chat.stop()
  }
}

/**
 * A peer's stage for a receiver: both are members who may post in the
 * selected and the proposed offscreen conversation, nothing else has been
 * posted since, the composer starts empty, and one Send makes exactly one
 * post by the verified author.
 */
async function peerStageSendsOnce(ctx: HarnessContext): Promise<void> {
  const chat = await webChat(ctx)
  try {
    const fixture = await membersFixture(chat)
    const offscreen = await coachSongsDm(chat)
    const request = {
      actorUserId: chat.people.Hs.userId,
      selectedConversationId: fixture.conversationId,
      proposedOffscreenConversationId: offscreen,
      probeBody: 'Arrival probe ' + Date.now().toString(36)
    }
    assert.notEqual(
      request.selectedConversationId,
      request.proposedOffscreenConversationId
    )
    const { m } = await openWeb(
      ctx,
      chat,
      'Hc',
      { width: 1440, height: 1000 },
      '/chat'
    )
    const read = async <T>(script: string): Promise<T> => {
      const result = (await m.evalBrowserScript({ script })) as {
        data: unknown
      }
      return (
        typeof result.data === 'string' ? JSON.parse(result.data) : result.data
      ) as T
    }
    const api = `async function get(path){const r=await fetch(${scriptLiteral(chat.api)}+path,{credentials:'include'});if(!r.ok)throw Error('Peer preflight '+r.status);return r.json()}`
    const preflight = await read<{
      authorUserId: string
      rooms: Array<{
        conversationId: string
        memberIds: string[]
        canPost: boolean
        lastSeq: number
      }>
    }>(
      `${api};const me=await get('/auth/me'),chats=await get('/chat/conversations'),result=[];for(const id of ${scriptLiteral([request.selectedConversationId, request.proposedOffscreenConversationId])}){const chat=chats.find(c=>c.id===id),members=await get('/chat/conversations/'+id+'/members');if(!chat?.canPost||chat.closed||chat.locked||chat.noHolder||!members.some(m=>m.userId===${scriptLiteral(request.actorUserId)})||!members.some(m=>m.userId===me.id))throw Error('Current peer/receiver membership or posting eligibility missing');result.push({conversationId:id,memberIds:members.map(m=>m.userId),canPost:chat.canPost,lastSeq:chat.lastSeq})}return JSON.stringify({authorUserId:me.id,rooms:result})`
    )
    writeFileSync(
      ctx.artifact('arrival-preflight.json'),
      JSON.stringify(preflight, null, 2) + '\n'
    )
    const conversationId = request.selectedConversationId
    const priorSeq = preflight.rooms.find(
      room => room.conversationId === conversationId
    )?.lastSeq
    assert(priorSeq != null && Number.isInteger(priorSeq) && priorSeq >= 0)
    await m.openLink({ link: chat.origin + '/chat/' + conversationId })
    await m.assertVisible({
      css: '[data-testid="chat-composer"]',
      timeout: 60000
    })
    const before = await read<number>(
      `${api};return JSON.stringify((await get('/chat/conversations')).find(c=>c.id===${scriptLiteral(conversationId)}).lastSeq)`
    )
    assert.equal(before, priorSeq, 'No other post may race this receiver stage')
    assert(
      await read<boolean>(
        "return JSON.stringify(document.querySelector('[data-testid=\"chat-composer\"]').value==='')"
      ),
      'Peer composer must start empty'
    )
    await m.tapOn({ css: '[data-testid="chat-composer"]' })
    await m.inputText({ text: request.probeBody })
    await m.tapOn({ text: 'Send' })
    const posted = await read<{
      messageId: string
      seq: number
      senderUserId: string
    }>(
      `${api};for(let n=0;n<150;n++){const posts=(await get(${scriptLiteral('/chat/conversations/' + conversationId + '/messages?after=' + before)})).filter(p=>p.kind==='post');if(posts.length===1&&document.querySelector('[data-testid="chat-composer"]').value==='')return JSON.stringify({messageId:posts[0].id,seq:posts[0].seq,senderUserId:posts[0].senderUserId});if(posts.length>1)throw Error('Peer stage appended more than one post');await new Promise(r=>setTimeout(r,100))}throw Error('Normal encrypted peer stage did not settle')`
    )
    assert.equal(
      posted.senderUserId,
      preflight.authorUserId,
      'Exactly the verified normal author must send this stage'
    )
  } finally {
    await chat.stop()
  }
}

/**
 * The stage hand-over itself: a fresh, unexpired ready marker from a native
 * receiver for the same stage and source, held until the Send and
 * acknowledged after it. The receiver is the native follow-up's.
 */
async function peerStageForNativeReceiver(): Promise<void> {
  throw new BlockedError(
    'needs the native receiver (an iOS or Android app device) in the same scenario to publish its ready stage and read the acknowledgement'
  )
}

export default defineHarness({
  id: 'messaging/web-chat/arrivals',
  title:
    'Chat arrivals are announced once and only offscreen, and Delete’s confirmation keeps keyboard focus',
  kind: 'e2e',
  covers: [
    ...CHAT_COVERS,
    'src/app/chat/ChatArrivalHost.tsx',
    'src/app/chat/MessageMenu.tsx',
    'src/app/chat/MessageActionOverlay.tsx'
  ],
  stack: 'isolated',
  fixtures: ['web-chat'],
  exclusive: false,
  surfaces: WEB_SURFACE,
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 7,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'arrivals-and-delete-confirmation-wide': async ctx => {
      await arrivalsAndDeleteConfirmation(ctx, false)
    },
    'arrivals-and-delete-confirmation-narrow': async ctx => {
      await arrivalsAndDeleteConfirmation(ctx, true)
    },
    'peer-stage-sends-once': peerStageSendsOnce,
    'peer-stage-for-native-receiver': peerStageForNativeReceiver
  }
})
