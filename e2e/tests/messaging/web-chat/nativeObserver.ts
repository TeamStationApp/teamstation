/**
 * Web chat scenarios with a phone beside the browser, in one run: the
 * browser acts and the app on the phone, signed in as the person who
 * receives or observes, shows the result live. `arrivals-native-receiver`
 * and `deletion-native-observer` run them on an iPhone,
 * `deletion-native-observer-android` on an Android phone.
 */
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { dismissNotificationAskOn } from '../../../../src/test/notificationAsk'
import type { HarnessContext } from '../../../core/spec'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import { pageQuestionAtRest } from '../../../rigs/chat/deleteQuestion'
import type { ChatLinkFixture } from '../../../rigs/chat/messageLinkFixture'
import {
  chatAppKind,
  type ChatDevice,
  chatLinkUi
} from '../../../rigs/chat/messageLinkUi'
import { until } from '../../../rigs/chat2Maestro'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  phoneText,
  type Platform,
  shot,
  tapIfShown
} from '../phone-chat/phoneChat'
import {
  apiPreamble,
  coachSongsDm,
  COMPOSER,
  type Key,
  membersFixture,
  openWeb,
  picture,
  type Provider,
  providerSend,
  read,
  type WebChat,
  webChat,
  type WebDevice
} from './webChat'

/** `text` matched literally inside a maestro text pattern. */
function literal(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * The app on the phone, signed in as `key`, linked as that person's next
 * chat device by their provider, at `conversationId` once `enter` is
 * called.
 */
async function phoneAs(
  ctx: HarnessContext,
  chat: WebChat,
  key: Key,
  provider: Provider,
  conversationId: string,
  platform: Platform
): Promise<{ m: ChatDevice; enter: () => Promise<void> }> {
  const keysDir = join(ctx.runDir, 'chat-keys')
  const account = { actor: key, keyFile: join(keysDir, key + '.json') }
  const f: ChatLinkFixture = {
    origin: chat.origin,
    people: { [key]: chat.people[key] },
    keysDir,
    observer: account,
    sender: account,
    conversationId
  }
  const { m, enter } = await chatLinkUi(ctx, f, provider, platform)
  return { m, enter }
}

interface Room {
  conversationId: string
  canPost: boolean
  lastSeq: number
}

/**
 * The peer's preflight: both the peer and the receiver are members of each
 * room and the peer may post there. Answers the peer's own user id and
 * each room's latest sequence.
 */
async function preflight(
  m: WebDevice,
  chat: WebChat,
  receiverUserId: string,
  rooms: string[]
): Promise<{ authorUserId: string; rooms: Room[] }> {
  return await read(
    m,
    `${apiPreamble(chat)};const me=await request('GET','/auth/me'),chats=await request('GET','/chat/conversations'),result=[];for(const id of ${scriptLiteral(rooms)}){const chat=chats.find(c=>c.id===id),members=await request('GET','/chat/conversations/'+id+'/members');if(!chat?.canPost||chat.closed||chat.locked||chat.noHolder||!members.some(m=>m.userId===${scriptLiteral(receiverUserId)})||!members.some(m=>m.userId===me.id))throw Error('Current peer/receiver membership or posting eligibility missing');result.push({conversationId:id,canPost:chat.canPost,lastSeq:chat.lastSeq})}return JSON.stringify({authorUserId:me.id,rooms:result})`
  )
}

/**
 * One Send by the peer into `conversationId`: nothing else posted since
 * `priorSeq`, the composer starts empty, and exactly one post by the
 * verified author comes of it.
 */
async function peerSendsOnce(
  m: WebDevice,
  chat: WebChat,
  conversationId: string,
  priorSeq: number,
  body: string,
  authorUserId: string
): Promise<{ messageId: string; seq: number }> {
  const api = apiPreamble(chat)
  await m.openLink({ link: `${chat.origin}/chat/${conversationId}` })
  await m.assertVisible({ css: COMPOSER, timeout: 60000 })
  const before = await read<number>(
    m,
    `${api};return JSON.stringify((await request('GET','/chat/conversations')).find(c=>c.id===${scriptLiteral(conversationId)}).lastSeq)`
  )
  assert.equal(before, priorSeq, 'No other post may race this receiver stage')
  assert(
    await read<boolean>(
      m,
      `return JSON.stringify(document.querySelector(${scriptLiteral(COMPOSER)})?.value==='')`
    ),
    'Peer composer must start empty'
  )
  await m.tapOn({ css: COMPOSER })
  await m.inputText({ text: body })
  await m.tapOn({ text: 'Send' })
  const posted = await read<{
    messageId: string
    seq: number
    senderUserId: string
  }>(
    m,
    `${api};for(let n=0;n<150;n++){const posts=(await request('GET',${scriptLiteral('/chat/conversations/' + conversationId + '/messages?after=' + before)})).filter(p=>p.kind==='post');if(posts.length===1&&document.querySelector(${scriptLiteral(COMPOSER)}).value==='')return JSON.stringify({messageId:posts[0].id,seq:posts[0].seq,senderUserId:posts[0].senderUserId});if(posts.length>1)throw Error('Peer stage appended more than one post');await new Promise(r=>setTimeout(r,100))}throw Error('Normal encrypted peer stage did not settle')`
  )
  assert.equal(
    posted.senderUserId,
    authorUserId,
    'Exactly the verified normal author must send this stage'
  )
  return { messageId: posted.messageId, seq: posted.seq }
}

/**
 * The peer's stage for a native receiver, in one run: the coach's phone is
 * the receiver, ready on a stage before the songkeeper's browser sends to
 * it, and the one post the Send makes arrives on the phone with nothing
 * reopened. First the selected stage: the phone has Hawks Members open and
 * the post appears in it. Then the offscreen stage: the phone is on its
 * Chat list and the post into the coach's DM with the songkeeper shows as
 * that row's latest message, and in the DM once opened.
 */
export async function peerStageForNativeReceiver(
  ctx: HarnessContext,
  platform: Platform
): Promise<void> {
  const chat = await webChat(ctx)
  try {
    const fixture = await membersFixture(chat)
    const selected = fixture.conversationId
    const offscreen = await coachSongsDm(chat)
    assert.notEqual(selected, offscreen)
    const receiver = chat.people.Hc
    const { m: peer } = await openWeb(
      ctx,
      chat,
      'Hs',
      { width: 1440, height: 1000 },
      '/chat'
    )
    const checked = await preflight(peer, chat, receiver.userId, [
      selected,
      offscreen
    ])
    writeFileSync(
      ctx.artifact('arrival-preflight.json'),
      JSON.stringify(checked, null, 2) + '\n'
    )
    const priorSeq = (id: string): number => {
      const seq = checked.rooms.find(
        room => room.conversationId === id
      )?.lastSeq
      assert(seq != null && Number.isInteger(seq) && seq >= 0)
      return seq
    }

    // The receiver's phone, ready on the selected stage: Members open, its
    // history read.
    const { m, enter } = await phoneAs(
      ctx,
      chat,
      'Hc',
      await chat.provider('Hc'),
      selected,
      platform
    )
    await enter()
    await m.assertVisible({
      text: literal('Thanks, I will bring the water cooler.'),
      timeout: 60000
    })
    const stamp = Date.now().toString(36)
    const selectedBody = `Arrival probe ${stamp}`
    await m.assertNotVisible({ text: literal(selectedBody), timeout: 1000 })
    const stages: Array<Record<string, unknown>> = [
      {
        stage: 'selected',
        platform,
        conversationId: selected,
        priorSeq: priorSeq(selected),
        body: selectedBody,
        ready: true
      }
    ]
    await shot(ctx, m, 'receiver-selected-ready.png')
    const selectedPost = await peerSendsOnce(
      peer,
      chat,
      selected,
      priorSeq(selected),
      selectedBody,
      checked.authorUserId
    )
    await m.assertVisible({ text: literal(selectedBody), timeout: 60000 })
    stages[0].acknowledged = { ...selectedPost, shownOnReceiver: true }
    await shot(ctx, m, 'receiver-selected-arrived.png')

    // The offscreen stage: the phone on its Chat list, the DM's row shown.
    if (!(await tapIfShown(m, { text: 'Back' }, 3000)))
      await openInApp(m, ctx.app(chatAppKind(platform)), appLink('/chat'))
    const row = `chat-conversation-${offscreen}`
    await m.assertVisible({ id: row, timeout: 60000 })
    await dismissNotificationAskOn(m)
    const offscreenBody = `Offscreen arrival probe ${stamp}`
    assert(
      !(await phoneText(m)).some(text => text.includes(offscreenBody)),
      'The offscreen probe must not be on the receiver before its Send'
    )
    stages.push({
      stage: 'offscreen',
      platform,
      conversationId: offscreen,
      priorSeq: priorSeq(offscreen),
      body: offscreenBody,
      ready: true
    })
    await shot(ctx, m, 'receiver-offscreen-ready.png')
    const offscreenPost = await peerSendsOnce(
      peer,
      chat,
      offscreen,
      priorSeq(offscreen),
      offscreenBody,
      checked.authorUserId
    )
    // The row's latest message, without the list being reopened.
    await until(
      async () =>
        (await phoneText(m)).some(text => text.includes(offscreenBody))
          ? true
          : undefined,
      'the offscreen probe in the receiver’s Chat list',
      60000
    )
    await shot(ctx, m, 'receiver-offscreen-row.png')
    await m.tapOn({ id: row })
    await dismissNotificationAskOn(m)
    await m.assertVisible({ text: literal(offscreenBody), timeout: 60000 })
    stages[1].acknowledged = { ...offscreenPost, shownOnReceiver: true }
    await shot(ctx, m, 'receiver-offscreen-opened.png')
    writeFileSync(
      ctx.artifact('arrival-stages.json'),
      JSON.stringify(stages, null, 2) + '\n'
    )
  } finally {
    await chat.stop()
  }
}

/**
 * The coach's own deletion seen live by the coach's phone: a new original
 * by the coach, their own reply to it, and the original pinned from the
 * browser. The phone opens Hawks Members, reads the reply's quote of the
 * original and holds the pin list open on it. Then the browser deletes the
 * original: the wire clears it and purges the pin, the open pin list drops
 * its preview, and the phone's reply stays readable, its quote now "Message
 * deleted" with nothing of the old text. The team's posts stay.
 */
export async function deleteSeenByNativeObserver(
  ctx: HarnessContext,
  platform: Platform
): Promise<void> {
  const chat = await webChat(ctx)
  try {
    const members = await membersFixture(chat)
    const conversationId = members.conversationId
    const author = await chat.provider('Hc')
    const { m: b } = await openWeb(
      ctx,
      chat,
      'Hc',
      { width: 1440, height: 1000 },
      '/chat/' + conversationId
    )
    const row = (id: string): string => `[data-testid="chat-message-${id}"]`
    const api = `${apiPreamble(chat)};const path=${scriptLiteral('/chat/conversations/' + conversationId)};`
    const more = async (id: string): Promise<void> => {
      await b.evalBrowserScript({
        script: `document.querySelector(${scriptLiteral(row(id))}).scrollIntoView({block:'center'});return true`
      })
      await b.tapOn({ css: row(id) })
      await b.tapOn({ css: row(id) + ' [aria-label="More message actions"]' })
    }
    const authorUserId = await read<string>(
      b,
      `${api}return JSON.stringify((await request('GET','/auth/me')).id)`
    )
    assert.equal(authorUserId, chat.people.Hc.userId)

    const stamp = Date.now().toString(36)
    const originalBody = `Disposable original ${stamp}`
    const selfReplyBody = `Disposable self reply ${stamp}`
    const originalId = await providerSend(author, conversationId, originalBody)
    const selfReplyId = await providerSend(
      author,
      conversationId,
      selfReplyBody,
      originalId
    )
    const protectedMessages = [members.originalId, members.replyId]
    assert(
      !protectedMessages.includes(originalId),
      'Protected baseline post cannot be deleted'
    )
    await b.assertVisible({ css: row(originalId), timeout: 30000 })
    await more(originalId)
    await b.tapOn({ text: 'Pin' })
    const pinCount = await read<number>(
      b,
      `${api}for(let n=0;n<100;n++){const pins=await request('GET',path+'/pins');if(pins.some(p=>p.messageId===${scriptLiteral(originalId)}))return JSON.stringify(pins.length);await new Promise(r=>setTimeout(r,100))}throw Error('Personal pin not acknowledged')`
    )

    // The coach's phone, linked by their provider, holds the original.
    const { m, enter } = await phoneAs(
      ctx,
      chat,
      'Hc',
      author,
      conversationId,
      platform
    )
    await enter()
    await m.assertVisible({ text: literal(selfReplyBody), timeout: 60000 })
    await m.assertVisible({ text: literal(originalBody), timeout: 60000 })
    await m.assertVisible({
      text: `Jump to message from .*${literal(originalBody)}.*`,
      timeout: 30000
    })
    await shot(ctx, m, 'native-self-reply-readable.png')
    await m.tapOn({ text: `Pinned messages: ${pinCount}`, timeout: 30000 })
    await m.assertVisible({ text: 'Pinned messages', timeout: 10000 })
    await m.assertVisible({
      text: `.*${literal(originalBody)}.*`,
      timeout: 10000
    })
    await shot(ctx, m, 'native-pin-list-before-delete.png')
    writeFileSync(
      ctx.artifact('native-ready.json'),
      JSON.stringify(
        {
          platform,
          conversationId,
          originalId,
          selfReplyId,
          ready: true,
          presentation: 'list'
        },
        null,
        2
      ) + '\n'
    )

    const before = await read<number>(
      b,
      `${api}return JSON.stringify((await request('GET','/chat/conversations')).find(c=>c.id===${scriptLiteral(conversationId)}).lastSeq)`
    )
    await more(originalId)
    await b.tapOn({ text: 'Delete' })
    await b.assertVisible({
      text: 'This message will be removed for everyone.'
    })
    await pageQuestionAtRest(b)
    await b.tapOn({ text: 'Delete' })
    const proof = await read<object>(
      b,
      `${api}for(let n=0;n<100;n++){const changes=await request('GET',path+'/messages?after='+${before});const deletion=changes.find(p=>p.kind==='delete'&&p.senderUserId===${scriptLiteral(authorUserId)}&&p.targetIds?.includes(${scriptLiteral(originalId)}));const all=await request('GET',path+'/messages?limit=100&before='+(${before}+2));const target=all.find(p=>p.id===${scriptLiteral(originalId)});const pins=await request('GET',path+'/pins');if(deletion&&target?.clearedAt&&!pins.some(p=>p.messageId===${scriptLiteral(originalId)}))return JSON.stringify({authorizedEncryptedDeletion:true,targetCleared:true,personalPinPurged:true,deletePostId:deletion.id});await new Promise(r=>setTimeout(r,100))}throw Error('Author deletion/personal pin purge not observed')`
    )
    writeFileSync(
      ctx.artifact('purge-deleted.json'),
      JSON.stringify(proof, null, 2) + '\n'
    )
    await picture(ctx, b, 'browser-after-delete')

    // The open pin list drops the deleted original's preview, live.
    await m.assertNotVisible({
      text: `.*${literal(originalBody)}.*`,
      timeout: 30000
    })
    await shot(ctx, m, 'native-pin-list-live-purge.png')
    // Closed by a tap beside the sheet, if it is still up.
    const listUp: boolean = await m
      .assertVisible({ text: 'Pinned messages', timeout: 2000 })
      .then(
        () => true,
        () => false
      )
    if (listUp) await m.tapOnPoint({ point: '5%,15%' })
    await m.assertVisible({ id: `chat-message-${selfReplyId}`, timeout: 15000 })
    await m.assertVisible({ text: literal(selfReplyBody), timeout: 15000 })
    await m.assertVisible({
      text: 'Jump to message from .*Message deleted.*',
      timeout: 30000
    })
    assert(
      !(await phoneText(m)).some(text => text.includes(originalBody)),
      'The reply must not keep its deleted original’s text'
    )
    await shot(ctx, m, 'native-deleted-original-quote.png')
    for (const id of protectedMessages)
      await b.assertVisible({ css: row(id), timeout: 10000 })
  } finally {
    await chat.stop()
  }
}
