import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { pageQuestionAtRest } from '../../../rigs/chat/deleteQuestion'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  CHAT_COVERS,
  dismissNotificationAskOn,
  membersFixture,
  openWeb,
  signedInClient,
  WEB_SURFACE,
  webChat
} from './webChat'

/**
 * The coach's new original, their own reply to it and a personal pin of
 * it, then Delete with its confirmation: an authorised encrypted delete
 * post, the original cleared on the wire and the pin purged, while the
 * team's protected posts stay.
 */
async function authorDeleteClearsAndPurgesPin(
  ctx: HarnessContext
): Promise<void> {
  const chat = await webChat(ctx)
  try {
    const members = await membersFixture(chat)
    const conversationId = members.conversationId
    const { m } = await openWeb(
      ctx,
      chat,
      'Hc',
      { width: 1440, height: 1000 },
      '/chat/' + conversationId
    )
    const row = (id: string): string => `[data-testid="chat-message-${id}"]`
    const api = `const api=${scriptLiteral(chat.api)},id=${scriptLiteral(conversationId)};async function get(path){const r=await fetch(api+path,{credentials:'include'});if(!r.ok)throw new Error('Owned metadata unavailable');return await r.json()}const path='/chat/conversations/'+encodeURIComponent(id);`
    const data = async <T>(script: string): Promise<T> => {
      const result = (await m.evalBrowserScript({ script })) as {
        data?: unknown
      }
      if (typeof result.data === 'string') {
        try {
          return JSON.parse(result.data) as T
        } catch {
          return result.data as T
        }
      }
      return result.data as T
    }
    const send = async (body: string): Promise<string> => {
      const before = await data<number>(
        `${api}return (await get('/chat/conversations')).find(c=>c.id===id).lastSeq`
      )
      await m.tapOn({ css: '[data-testid="chat-composer"]' })
      await m.inputText({ text: body })
      await m.tapOn({ text: 'Send' })
      return await data<string>(
        `${api}for(let n=0;n<120;n++){const rows=await get(path+'/messages?after='+${before});const posts=rows.filter(r=>r.kind==='post');if(posts.length){if(posts.length!==1)throw new Error('One normal Send must create exactlyone post');return posts[0].id}await new Promise(r=>setTimeout(r,100))}throw new Error('Owned post not acknowledged')`
      )
    }
    const more = async (id: string): Promise<void> => {
      await m.evalBrowserScript({
        script: `document.querySelector(${scriptLiteral(row(id))}).scrollIntoView({block:'center'});return true`
      })
      await m.tapOn({ css: row(id) })
      await m.tapOn({ css: row(id) + ' [aria-label="More message actions"]' })
    }
    await m.assertVisible({
      css: '[data-testid="chat-composer"]',
      timeout: 60000
    })
    const authorUserId = await data<string>(
      `${api}return (await get('/auth/me')).id`
    )
    const originalBody = `Temporary purge note ${Date.now()}`
    const originalId = await send(originalBody)
    await m.assertVisible({ css: row(originalId), timeout: 30000 })
    await m.tapOn({ css: row(originalId) })
    await m.tapOn({ css: row(originalId) + ' [aria-label="Reply"]' })
    const selfReplyBody = `Temporary reply note ${Date.now()}`
    const selfReplyId = await send(selfReplyBody)
    await more(originalId)
    await m.tapOn({ text: 'Pin' })
    await data(
      `${api}for(let n=0;n<100;n++){if((await get(path+'/pins')).some(p=>p.messageId===${scriptLiteral(originalId)}))return true;await new Promise(r=>setTimeout(r,100))}throw new Error('PersonalPin not acknowledged')`
    )
    const fixture = {
      synthetic: true,
      conversationId,
      originalId,
      originalBody,
      selfReplyId,
      selfReplyBody,
      authorUserId
    }
    writeFileSync(
      ctx.artifact('purge-fixture.json'),
      JSON.stringify(fixture, null, 2)
    )
    assert(
      fixture.synthetic &&
        fixture.conversationId === conversationId &&
        fixture.authorUserId === authorUserId,
      'Explicit same-author synthetic fixture required'
    )
    const protectedMessages = [members.originalId, members.replyId]
    assert(
      !protectedMessages.includes(fixture.originalId),
      'Protected baseline post cannot be deleted'
    )
    const before = await data<number>(
      `${api}return (await get('/chat/conversations')).find(c=>c.id===id).lastSeq`
    )
    await more(fixture.originalId)
    await m.tapOn({ text: 'Delete' })
    await m.assertVisible({
      text: 'This message will be removed for everyone.'
    })
    await pageQuestionAtRest(m)
    await m.tapOn({ text: 'Delete' })
    const proof = await data<object>(
      `${api}for(let n=0;n<100;n++){const changes=await get(path+'/messages?after='+${before});const deletion=changes.find(p=>p.kind==='delete'&&p.senderUserId===${scriptLiteral(authorUserId)}&&p.targetIds?.includes(${scriptLiteral(fixture.originalId)}));const all=await get(path+'/messages?limit=100&before='+(${before}+2));const target=all.find(p=>p.id===${scriptLiteral(fixture.originalId)});const pins=await get(path+'/pins');if(deletion&&target?.clearedAt&&!pins.some(p=>p.messageId===${scriptLiteral(fixture.originalId)}))return JSON.stringify({authorizedEncryptedDeletion:true,targetCleared:true,personalPinPurged:true,deletePostId:deletion.id});await new Promise(r=>setTimeout(r,100))}throw new Error('Author deletion/personalpin purge not observed')`
    )
    writeFileSync(
      ctx.artifact('purge-deleted.json'),
      JSON.stringify(proof, null, 2)
    )
    for (const id of protectedMessages)
      await m.assertVisible({ css: row(id), timeout: 10000 })
  } finally {
    await chat.stop()
  }
}

/**
 * In a SafeSport league, Hawks' administrator (the player's staff: since
 * #351 division staff may not name a minor) starts a conversation with a
 * player of fifteen, which asks for another adult, includes the player's
 * guardian, sends an original and their own reply and pins the original;
 * deleting it then clears it and purges the pin.
 */
async function guardedRoomDeleteAndPurge(ctx: HarnessContext): Promise<void> {
  const chat = await webChat(ctx)
  let restoreLao: (() => Promise<unknown>) | undefined
  try {
    const fixtureRoom = await membersFixture(chat)
    // The player and the guardian each have a chat device, as people who
    // use chat do.
    await chat.provider('P')
    await chat.provider('G')
    // The second-adult rule holds only in a SafeSport league: the league
    // admin turns it on for this scenario and off again after.
    const { client: leagueAdmin } = await signedInClient(
      chat.origin,
      chat.people.L
    )
    assert.equal(await leagueAdmin.setSafesport(chat.league, true), true)
    restoreLao = async () => await leagueAdmin.setSafesport(chat.league, false)
    const admin = await chat.provider('Ha')
    const candidates = await admin.client.dmCandidates()
    const player = candidates.find(
      row => row.userId === chat.people.P.userId
    )?.shortName
    assert(player != null, 'The player must be a candidate of their team admin')
    const guardian =
      chat.people.G.name.split(' ')[0] +
      ' ' +
      chat.people.G.name.split(' ')[1][0]
    const { m } = await openWeb(
      ctx,
      chat,
      'Ha',
      { width: 1440, height: 1000 },
      '/chat/new'
    )
    const originalBody = 'Disposable original notes ' + Date.now().toString(36)
    const selfReplyBody =
      'Disposable self reply notes ' + Date.now().toString(36)
    const decode = (value: unknown): any => {
      const data = (value as { data: unknown }).data
      return typeof data === 'string' ? JSON.parse(data) : data
    }

    await m.tapOn({ css: 'input[aria-label="Name"]' })
    await m.inputText({
      text: player.split(' ')[0]
    })
    await m.tapOn({
      text: 'Pick ' + player,
      timeout: 30000
    })
    await m.tapOn({ text: 'Start conversation' })
    await m.assertVisible({ text: 'Include another adult', timeout: 30000 })
    await m.tapOn({
      text: 'Include ' + guardian,
      timeout: 30000
    })
    await m.tapOn({ text: 'Start with them' })
    await m.assertVisible({
      css: '[data-testid="chat-composer"]',
      timeout: 60000
    })
    await dismissNotificationAskOn(m)
    await m.tapOn({ css: '[data-testid="chat-composer"]', timeout: 60000 })
    await m.inputText({ text: originalBody })
    await m.pressKey({ key: 'Enter' })
    const originalId = decode(
      await m.evalBrowserScript({
        script: `for(let n=0;n<100;n++){const row=[...document.querySelectorAll('[data-testid^="chat-message-msg_"]')].find(x=>x.getAttribute('data-testid')!=='chat-message-pane'&&x.innerText.includes(${scriptLiteral(originalBody)}));if(row&&document.querySelector('[data-testid="chat-composer"]').value==='')return JSON.stringify(row.getAttribute('data-testid').slice('chat-message-'.length));await new Promise(r=>setTimeout(r,50))}throw new Error('Disposable original not delivered')`
      })
    ) as string
    const row = `[data-testid="chat-message-${originalId}"]`
    await m.evalBrowserScript({
      script: `document.querySelector(${scriptLiteral(row)}).dispatchEvent(new PointerEvent('pointerenter',{bubbles:false}));return true`
    })
    await m.tapOn({ css: row + ' [aria-label="Reply"]' })
    await m.assertVisible({ text: 'Replying to You' })
    await m.tapOn({ css: '[data-testid="chat-composer"]' })
    await m.inputText({ text: selfReplyBody })
    await m.pressKey({ key: 'Enter' })
    const result = decode(
      await m.evalBrowserScript({
        script: `for(let n=0;n<100;n++){const row=[...document.querySelectorAll('[data-testid^="chat-message-msg_"]')].find(x=>x.getAttribute('data-testid')!=='chat-message-pane'&&x.innerText.includes(${scriptLiteral(selfReplyBody)}));if(row&&document.querySelector('[data-testid="chat-composer"]').value===''){const reply=row.getAttribute('data-testid').slice('chat-message-'.length);const chats=await(await fetch(${scriptLiteral(chat.api + '/chat/conversations')},{credentials:'include'})).json();const chat=chats.find(x=>x.kind==='dm'&&x.lastPostId===reply);if(!chat||chat.memberCount!==3)throw new Error('Exact three-person room not identified');return JSON.stringify({conversationId:chat.id,originalId:${scriptLiteral(originalId)},originalBody:${scriptLiteral(originalBody)},selfReplyId:reply,selfReplyBody:${scriptLiteral(selfReplyBody)},messageId:reply,bodyStub:${scriptLiteral(selfReplyBody)},pinnedBeforeDelete:false,normalUi:true})}await new Promise(r=>setTimeout(r,50))}throw new Error('Disposable self reply not delivered')`
      })
    )
    assert.notEqual(result.conversationId, fixtureRoom.conversationId)
    await m.tapOn({ css: row + ' [aria-label="More message actions"]' })
    await m.tapOn({ text: 'Pin' })
    await m.assertVisible({ text: 'Pinned messages: 1', timeout: 30000 })
    result.pinnedBeforeDelete = true
    const fixture = result as {
      conversationId: string
      originalId: string
      originalBody: string
    }
    writeFileSync(
      ctx.artifact('disposable-fixture.json'),
      JSON.stringify(result, null, 2)
    )

    await m.openLink({ link: chat.origin + '/chat/' + fixture.conversationId })
    await m.assertVisible({ text: fixture.originalBody, timeout: 60000 })
    const deleteRow = `[data-testid="chat-message-${fixture.originalId}"]`
    await m.evalBrowserScript({
      script: `const row=document.querySelector(${scriptLiteral(deleteRow)});row.scrollIntoView({block:'center'});row.dispatchEvent(new PointerEvent('pointerenter',{bubbles:false}));return true`
    })
    await m.tapOn({ css: deleteRow + ' [aria-label="More message actions"]' })
    await m.tapOn({ text: 'Delete' })
    await m.assertVisible({
      text: 'This message will be removed for everyone.'
    })
    await pageQuestionAtRest(m)
    await m.tapOn({ text: 'Delete' })
    await m.evalBrowserScript({
      script: `for(let n=0;n<100;n++){const pins=await(await fetch(${scriptLiteral(chat.api + '/chat/conversations/' + fixture.conversationId + '/pins')},{credentials:'include'})).json();const raw=await(await fetch(${scriptLiteral(chat.api + '/chat/conversations/' + fixture.conversationId + '/messages')},{credentials:'include'})).json();if(!pins.some(x=>x.messageId===${scriptLiteral(fixture.originalId)})&&raw.find(x=>x.id===${scriptLiteral(fixture.originalId)})?.clearedAt!=null)return true;await new Promise(r=>setTimeout(r,50))}throw new Error('Normal authored deletion/pinpurge not observed')`
    })
  } finally {
    await restoreLao?.()
    await chat.stop()
  }
}

export default defineHarness({
  id: 'messaging/web-chat/deletion',
  title:
    'Deleting one’s own chat message clears it everywhere and purges its personal pin',
  kind: 'e2e',
  covers: [
    ...CHAT_COVERS,
    'src/app/chat/MessageMenu.tsx',
    'src/app/chat/NewDmScreen.tsx',
    'src/app/chat/IncludeAdultSheet.tsx',
    'src/app/chat/GuardianPickerModal.tsx',
    'src/app/chat/chatPinsModel.ts'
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
    'author-delete-clears-and-purges-pin': authorDeleteClearsAndPurgesPin,
    'guarded-room-delete-and-purge': guardedRoomDeleteAndPurge
  }
})
