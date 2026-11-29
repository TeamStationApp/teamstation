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
  dismissNotificationAskOn,
  type Key,
  membersFixture,
  openWeb,
  providerSend,
  read,
  WEB_SURFACE,
  type WebChat,
  webChat,
  type WebDevice
} from '../web-chat/webChat'
import { type CaseResult, type IncomingFixture, replyPage } from './replyPage'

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
 * The coach's earlier post and their own reply to it in the coach and
 * songkeeper's direct conversation, made by the coach's provider: the
 * target an incoming reply quotes.
 */
async function incomingFixture(chat: WebChat): Promise<IncomingFixture> {
  const conversationId = await coachSongsDm(chat)
  const coach = await chat.provider('Hc')
  const earlier = 'Earlier original for incoming reply'
  const earlierId = await providerSend(coach, conversationId, earlier)
  const targetBody = 'Receiving actor replies to the original'
  const targetId = await providerSend(
    coach,
    conversationId,
    targetBody,
    earlierId
  )
  const outgoingSenderName = (await coach.client.dmCandidates()).find(
    row => row.userId === chat.people.Hs.userId
  )?.shortName
  return {
    conversationId,
    targetId,
    targetBody,
    targetEarlierBody: earlier,
    senderUserId: chat.people.Hs.userId,
    receiverUserId: chat.people.Hc.userId,
    outgoingSenderName
  }
}

/** The songkeeper answers the coach's reply, as one encrypted post of theirs. */
async function incomingReplySender(ctx: HarnessContext): Promise<void> {
  const chat = await webChat(ctx)
  const results: CaseResult[] = []
  try {
    await membersFixture(chat)
    const fixture = await incomingFixture(chat)
    const { web, m } = await openWeb(ctx, chat, 'Hs', SIZE, '/chat')
    await actualBrowser(web, SIZE)
    await replyPage(ctx, chat).incoming(
      m,
      results,
      chat.people.Hs.userId,
      true,
      fixture,
      false
    )
    assert(
      results.every(result => result.pass),
      'One or more actual reply checks failed'
    )
  } finally {
    await chat.stop()
  }
}

/**
 * The coach reads the songkeeper's reply as quoting You and the target's
 * own body, no earlier quote nested; the coach's answer to it names the
 * songkeeper and quotes only their body.
 */
async function incomingReplyReceiverAndOutgoing(
  ctx: HarnessContext
): Promise<void> {
  const chat = await webChat(ctx)
  const results: CaseResult[] = []
  try {
    await membersFixture(chat)
    const fixture = await incomingFixture(chat)
    fixture.incomingBody = 'Incoming reply notes'
    fixture.incomingId = await providerSend(
      await chat.provider('Hs'),
      fixture.conversationId,
      fixture.incomingBody,
      fixture.targetId
    )
    fixture.outgoingSenderName = undefined
    const { web, m } = await openWeb(ctx, chat, 'Hc', SIZE, '/chat')
    await actualBrowser(web, SIZE)
    await replyPage(ctx, chat).incoming(
      m,
      results,
      chat.people.Hc.userId,
      false,
      fixture,
      true
    )
    assert(
      results.every(result => result.pass),
      'One or more actual reply checks failed'
    )
  } finally {
    writeFileSync(
      ctx.artifact('reply-results.json'),
      `${JSON.stringify({ cases: results }, null, 2)}\n`
    )
    await chat.stop()
  }
}

/**
 * A new two-adult direct conversation from New message, its original and
 * the other adult's reply, and a second ordinary room of the same pair with
 * its own post and reply, each one encrypted post per Send.
 */
async function twoAdultConversations(ctx: HarnessContext): Promise<void> {
  const chat = await webChat(ctx)
  try {
    await membersFixture(chat)
    const { m: own } = await openWeb(ctx, chat, 'Hc', SIZE, '/chat')
    const { m: peer } = await openWeb(ctx, chat, 'Hs', SIZE, '/chat')
    const actor = 'Hc'
    const peerActor = 'Hs'
    const output = ctx.artifact('adult-reply-fixture.json')
    const prepared: Record<string, unknown> = { complete: false }
    const checkpoint = (): void => {
      writeFileSync(output, JSON.stringify(prepared, null, 2))
    }
    const uid = (key: Key): string => chat.people[key].userId
    const read = async <T>(device: WebDevice, script: string): Promise<T> => {
      const result = (await device.evalBrowserScript({ script })) as {
        data: unknown
      }
      return (
        typeof result.data === 'string' ? JSON.parse(result.data) : result.data
      ) as T
    }
    const api = `async function get(path){const r=await fetch(${scriptLiteral(chat.api)}+path,{credentials:'include'});if(!r.ok)throw new Error('Normal fixture metadata unavailable');return await r.json()}`
    const send = async (
      device: WebDevice,
      id: string,
      body: string
    ): Promise<string> => {
      const before = await read<number>(
        device,
        `${api};return (await get('/chat/conversations')).find(c=>c.id===${scriptLiteral(id)}).lastSeq`
      )
      assert(
        await read<boolean>(
          device,
          'return JSON.stringify(document.querySelector("[data-testid=\\"chat-composer\\"]").value==="")'
        ),
        'Fixture preparation must not overwrite an existing draft'
      )
      await device.tapOn({ css: '[data-testid="chat-composer"]' })
      await device.inputText({ text: body })
      await device.tapOn({ text: 'Send' })
      return await read<string>(
        device,
        `${api};for(let n=0;n<150;n++){const posts=(await get('/chat/conversations/'+${scriptLiteral(id)}+'/messages?after='+${before})).filter(p=>p.kind==='post');if(posts.length){if(posts.length!==1)throw new Error('Normal fixture Send must create exactlyone post');const row=document.querySelector('[data-testid="chat-message-'+posts[0].id+'"]');if(row&&row.textContent.includes(${scriptLiteral(body)})&&document.querySelector('[data-testid="chat-composer"]').value==='')return JSON.stringify(posts[0].id)}await new Promise(r=>setTimeout(r,100))}throw new Error('Normal fixture post not acknowledged')`
      )
    }

    await own.openLink({ link: chat.origin + '/chat' })
    await own.assertVisible({ text: 'New message', timeout: 60000 })
    const before = await read<string[]>(
      own,
      `${api};return JSON.stringify((await get('/chat/conversations')).map(c=>c.id))`
    )
    const candidate = await read<{ shortName: string } | null>(
      own,
      `${api};return JSON.stringify((await get('/chat/dm-candidates?q=')).find(p=>p.userId===${scriptLiteral(uid(peerActor))})??null)`
    )
    assert(
      candidate != null,
      'Assigned adult must be a normal eligible candidate'
    )
    await own.tapOn({ text: 'New message' })
    await own.tapOn({
      css:
        '[role="button"][aria-label=' +
        JSON.stringify('Pick ' + candidate.shortName) +
        ']'
    })
    await own.tapOn({ text: 'Start conversation' })
    await own.assertVisible({
      css: '[data-testid="chat-composer"]',
      timeout: 60000
    })
    await dismissNotificationAskOn(own)
    const conversationId = await read<string>(
      own,
      'return JSON.stringify(location.pathname.split("/")[2])'
    )
    assert(
      conversationId.startsWith('cnv_') && !before.includes(conversationId),
      'A new normal DM is required'
    )
    const members = await read<string[]>(
      own,
      `${api};return JSON.stringify((await get('/chat/conversations/'+${scriptLiteral(conversationId)}+'/members')).map(m=>m.userId).sort())`
    )
    assert.deepEqual(
      members,
      [uid(actor), uid(peerActor)].sort(),
      'Exact two-adult membership required'
    )
    Object.assign(prepared, {
      conversationId,
      actorUserId: uid(actor),
      peerUserId: uid(peerActor),
      normalMembership: true
    })
    checkpoint()
    const originalBody = 'Adult fixture original ' + Date.now()
    Object.assign(prepared, { originalBody, attemptedOriginalSend: true })
    checkpoint()
    const originalId = await send(own, conversationId, originalBody)
    Object.assign(prepared, { originalId })
    checkpoint()
    await peer.openLink({ link: chat.origin + '/chat/' + conversationId })
    await peer.assertVisible({ text: originalBody, timeout: 60000 })
    await peer.evalBrowserScript({
      script: `const row=document.querySelector('[data-testid="chat-message-${originalId}"]');row.scrollIntoView({block:'center'});row.dispatchEvent(new PointerEvent('pointerenter',{bubbles:false}));return true`
    })
    await peer.tapOn({
      css: `[data-testid="chat-message-${originalId}"] [aria-label="Reply"]`
    })
    const replyBody = 'Incoming adult reply ' + Date.now()
    Object.assign(prepared, { replyBody, attemptedPeerReplySend: true })
    checkpoint()
    const replyId = await send(peer, conversationId, replyBody)
    Object.assign(prepared, { replyId })
    checkpoint()
    await own.assertVisible({ text: replyBody, timeout: 60000 })
    let other = await read<{ id: string; title: string } | null>(
      own,
      `${api};for(const chat of await get('/chat/conversations')){if(chat.id===${scriptLiteral(conversationId)}||!chat.canPost||chat.closed||chat.locked||chat.noHolder||chat.lastSeq!==0)continue;const members=await get('/chat/conversations/'+chat.id+'/members');if(members.some(m=>m.userId===${scriptLiteral(uid(peerActor))}))return JSON.stringify({id:chat.id,title:chat.title})}return null`
    )
    if (other == null) {
      await own.openLink({ link: chat.origin + '/chat/new' })
      await own.tapOn({
        css:
          '[role="button"][aria-label=' +
          JSON.stringify('Pick ' + candidate.shortName) +
          ']',
        timeout: 30000
      })
      await own.tapOn({ text: 'Start conversation' })
      await own.assertVisible({
        css: '[data-testid="chat-composer"]',
        timeout: 60000
      })
      await dismissNotificationAskOn(own)
      const id = await read<string>(
        own,
        'return JSON.stringify(location.pathname.split("/")[2])'
      )
      assert(
        id.startsWith('cnv_') && id !== conversationId && !before.includes(id),
        'A separate new ordinary scope is required'
      )
      const secondMembers = await read<string[]>(
        own,
        `${api};return JSON.stringify((await get('/chat/conversations/'+${scriptLiteral(id)}+'/members')).map(m=>m.userId).sort())`
      )
      assert.deepEqual(
        secondMembers,
        members,
        'Second normal adult room must have the same eligible pair'
      )
      other = { id, title: candidate.shortName }
    }
    await own.openLink({ link: chat.origin + '/chat/' + other.id })
    await own.assertVisible({
      css: '[data-testid="chat-composer"]',
      timeout: 60000
    })
    const navigationBody = 'Adult navigation notes ' + Date.now()
    Object.assign(prepared, {
      otherConversationId: other.id,
      otherTitle: other.title,
      otherBody: navigationBody,
      attemptedNavigationSend: true
    })
    checkpoint()
    const navigationId = await send(own, other.id, navigationBody)
    Object.assign(prepared, { otherMessageId: navigationId })
    checkpoint()
    await peer.openLink({ link: chat.origin + '/chat/' + other.id })
    await peer.assertVisible({ text: navigationBody, timeout: 60000 })
    await peer.evalBrowserScript({
      script: `const row=document.querySelector('[data-testid="chat-message-${navigationId}"]');row.scrollIntoView({block:'center'});row.dispatchEvent(new PointerEvent('pointerenter',{bubbles:false}));return true`
    })
    await peer.tapOn({
      css: `[data-testid="chat-message-${navigationId}"] [aria-label="Reply"]`
    })
    const navigationReplyBody = 'Adult navigation reply ' + Date.now()
    Object.assign(prepared, {
      otherReplyBody: navigationReplyBody,
      attemptedNavigationReplySend: true
    })
    checkpoint()
    const navigationReplyId = await send(peer, other.id, navigationReplyBody)
    await own.assertVisible({ text: navigationReplyBody, timeout: 60000 })
    writeFileSync(
      output,
      JSON.stringify(
        {
          conversationId,
          actorUserId: uid(actor),
          peerUserId: uid(peerActor),
          originalId,
          originalBody,
          replyId,
          replyBody,
          otherConversationId: other.id,
          otherTitle: other.title,
          otherMessageId: navigationId,
          otherBody: navigationBody,
          otherReplyId: navigationReplyId,
          otherReplyBody: navigationReplyBody,
          normalUi: true,
          normalMembership: true,
          encryptedPosts: true,
          complete: true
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
  id: 'messaging/replies/incoming-replies',
  title:
    'An incoming chat reply quotes the reader as You, and the answer to it names the other adult',
  kind: 'e2e',
  covers: [
    ...CHAT_COVERS,
    'src/app/chat/ReplyQuote.tsx',
    'src/app/chat/engine/reply.ts',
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
    'incoming-reply-sender': incomingReplySender,
    'incoming-reply-receiver-and-outgoing': incomingReplyReceiverAndOutgoing,
    'two-adult-conversations': twoAdultConversations
  }
})
