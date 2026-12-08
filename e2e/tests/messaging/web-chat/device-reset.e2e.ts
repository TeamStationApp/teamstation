import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  CHAT_COVERS,
  linkCode,
  openRoom,
  openWeb,
  providerSend,
  tapIfShown,
  WEB_SURFACE,
  type WebChat,
  webChat,
  type WebDevice
} from './webChat'

interface Locked {
  conversation: string
  originalId: string
  originalBody: string
}

/**
 * A chat the division administrator and the league administrator may both
 * post in that is no direct conversation, and the administrator's original
 * in it, sealed to both of them.
 */
async function lockedOriginal(chat: WebChat): Promise<Locked> {
  const admin = await chat.provider('S')
  const peer = await chat.provider('L')
  let conversation: string | undefined
  const deadline = Date.now() + 90000
  while (conversation == null && Date.now() < deadline) {
    const mine = await admin.client.chatConversations()
    const theirs = await peer.client.chatConversations()
    conversation = mine.find(
      row =>
        row.kind !== 'dm' &&
        row.canPost &&
        theirs.some(their => their.id === row.id && their.canPost)
    )?.id
    if (conversation == null) await delay(250)
  }
  assert(conversation != null, 'A shared S and L chat is required')
  await openRoom(peer, conversation)
  const originalBody = 'Locked original notes ' + Date.now().toString(36)
  const originalId = await providerSend(admin, conversation, originalBody)
  return { conversation, originalId, originalBody }
}

/**
 * The administrator's browser, approved by their earlier device: a reply to
 * their own original and a personal pin of it, both saved.
 */
async function prepare(
  ctx: HarnessContext,
  chat: WebChat,
  locked: Locked
): Promise<{ originalEpoch: number }> {
  const { conversation, originalId, originalBody } = locked
  const { m, web } = await openWeb(
    ctx,
    chat,
    'S',
    { width: 1440, height: 1000 },
    '/chat/' + conversation
  )
  await m.openLink({ link: chat.origin + '/chat/' + conversation })
  await m.assertVisible({
    text: originalBody,
    timeout: 60000
  })
  const selector = `[data-testid="chat-message-${originalId}"]`
  await m.evalBrowserScript({
    script: `const row=document.querySelector(${scriptLiteral(selector)});if(!row)throw new Error('Pre-reset S original missing');row.scrollIntoView({block:'center'});row.dispatchEvent(new PointerEvent('pointerenter',{bubbles:false}));await new Promise(r=>setTimeout(r,250));return true`
  })
  await m.tapOn({ css: selector + ' [aria-label="Reply"]' })
  await m.assertVisible({ text: 'Replying to You' })
  const body = 'Locked history self quote ' + Date.now().toString(36)
  await m.tapOn({ css: '[data-testid="chat-composer"]' })
  await m.inputText({ text: body })
  await m.pressKey({ key: 'Enter' })
  await m.evalBrowserScript({
    script: `for(let n=0;n<100;n++){const row=[...document.querySelectorAll('[data-testid^="chat-message-msg_"]')].find(x=>x.getAttribute('data-testid')!=='chat-message-pane'&&x.innerText.includes(${scriptLiteral(body)}));if(row&&document.querySelector('[data-testid="chat-composer"]').value===''){window.chatUiLockedSelfReply=row.getAttribute('data-testid').slice('chat-message-'.length);return true}await new Promise(r=>setTimeout(r,50))}throw new Error('Pre-reset self quote not delivered')`
  })
  await m.evalBrowserScript({
    script: `document.querySelector(${scriptLiteral(selector)}).scrollIntoView({block:'center'});return true`
  })
  await m.tapOn({ css: selector + ' [aria-label="More message actions"]' })
  await m.tapOn({ text: 'Pin' })
  await m.assertVisible({ text: 'Pinned messages: 1', timeout: 30000 })
  const result = (await m.evalBrowserScript({
    script: `const raw=await(await fetch(${scriptLiteral(chat.api + '/chat/conversations/' + conversation + '/messages')},{credentials:'include'})).json();const pins=await(await fetch(${scriptLiteral(chat.api + '/chat/conversations/' + conversation + '/pins')},{credentials:'include'})).json();const original=raw.find(x=>x.id===${scriptLiteral(originalId)});if(!original||!pins.some(x=>x.messageId===original.id))throw new Error('Pre-reset pin/envelope not saved');return JSON.stringify({conversationId:${scriptLiteral(conversation)},originalId:original.id,originalBody:${scriptLiteral(originalBody)},originalEpoch:original.epoch,selfReplyId:window.chatUiLockedSelfReply,selfReplyBody:${scriptLiteral(body)},pinnedBeforeReset:true,normalUi:true})`
  })) as { data: unknown }
  const prepared = JSON.parse(
    typeof result.data === 'string' ? result.data : JSON.stringify(result.data)
  ) as { originalEpoch: number }
  writeFileSync(
    ctx.artifact('locked-provider.json'),
    JSON.stringify(prepared, null, 2)
  )
  await web.close()
  return prepared
}

/**
 * A fresh browser of the administrator's, which no device approves: it
 * resets chat on itself, becomes the linked current device, and the
 * personal pin survives.
 */
async function reset(
  ctx: HarnessContext,
  chat: WebChat,
  locked: Locked
): Promise<WebDevice> {
  const { conversation, originalId } = locked
  const { m } = await openWeb(
    ctx,
    chat,
    'S',
    { width: 1440, height: 1000 },
    '/chat/' + conversation,
    { link: false }
  )
  await m.openLink({ link: chat.origin + '/chat/' + conversation })
  await m.assertVisible({ text: 'Link this device', timeout: 60000 })
  await m.tapOn({ text: 'I can’t reach my other devices' })
  await m.assertVisible({ text: 'Reset chat on this device' })
  await m.tapOn({ text: 'Reset chat on this device' })
  await m.evalBrowserScript({
    script: `for(let n=0;n<100;n++){const r=await fetch(${scriptLiteral(chat.api + '/chat/devices')},{credentials:'include'});if(r.ok&&(await r.json()).some(x=>x.current&&x.linked&&x.revokedAt==null)){await new Promise(r=>setTimeout(r,250));return true}await new Promise(r=>setTimeout(r,100))}throw new Error('Normal reset did not link its current device')`
  })
  await m.openLink({ link: chat.origin + '/chat/devices' })
  await m.assertVisible({ text: 'Your devices', timeout: 60000 })
  await m.evalBrowserScript({
    script: `const pins=await(await fetch(${scriptLiteral(chat.api + '/chat/conversations/' + conversation + '/pins')},{credentials:'include'})).json();if(!pins.some(x=>x.messageId===${scriptLiteral(originalId)}))throw new Error('Normal reset removed personal pin');return true`
  })
  return m
}

/** Resetting chat on a new device keeps the person's own pin. */
async function resetKeepsPersonalPin(ctx: HarnessContext): Promise<void> {
  const chat = await webChat(ctx)
  try {
    const locked = await lockedOriginal(chat)
    await prepare(ctx, chat, locked)
    await reset(ctx, chat, locked)
  } finally {
    await chat.stop()
  }
}

/**
 * After the administrator's reset, the league administrator still reads
 * the original, and their reply to it is sealed in a newer epoch.
 */
async function replyAfterResetUsesNewEpoch(ctx: HarnessContext): Promise<void> {
  const chat = await webChat(ctx)
  try {
    const locked = await lockedOriginal(chat)
    await prepare(ctx, chat, locked)
    await reset(ctx, chat, locked)
    const { conversation, originalId, originalBody } = locked
    const { m } = await openWeb(
      ctx,
      chat,
      'L',
      { width: 1440, height: 1000 },
      '/chat/' + conversation
    )
    const body = 'Current reply probe ' + Date.now().toString(36)
    await m.openLink({ link: chat.origin + '/chat/' + conversation })
    await m.assertVisible({
      text: originalBody,
      timeout: 60000
    })
    await m.evalBrowserScript({
      script: `const rows=await(await fetch(${scriptLiteral(chat.api + '/chat/conversations/' + conversation + '/messages')},{credentials:'include'})).json();const original=rows.find(x=>x.id===${scriptLiteral(originalId)});if(!original||original.clearedAt!=null)throw new Error('Pre-reset original envelope unavailable');window.chatUiLockedOriginalEpoch=original.epoch;const row=document.querySelector(${scriptLiteral('[data-testid="chat-message-' + originalId + '"]')});if(!row||!row.innerText.includes(${scriptLiteral(originalBody)}))throw new Error('L cannot read the original normally');row.scrollIntoView({block:'center'});row.dispatchEvent(new PointerEvent('pointerenter',{bubbles:false}));await new Promise(r=>setTimeout(r,250));return JSON.stringify({oldEpoch:original.epoch,retainedAuthorReadsOriginal:true})`
    })
    await m.tapOn({
      css: `[data-testid="chat-message-${originalId}"] [aria-label="Reply"]`
    })
    await m.assertVisible({ text: 'Cancel reply' })
    await m.tapOn({ css: '[data-testid="chat-composer"]' })
    await m.inputText({ text: body })
    await m.pressKey({ key: 'Enter' })
    const result = (await m.evalBrowserScript({
      script: `for(let n=0;n<200;n++){const row=[...document.querySelectorAll('[data-testid^="chat-message-msg_"]')].find(x=>x.getAttribute('data-testid')!=='chat-message-pane'&&x.innerText.includes(${scriptLiteral(body)}));if(row&&document.querySelector('[data-testid="chat-composer"]').value===''){const id=row.getAttribute('data-testid').slice('chat-message-'.length);const raw=await(await fetch(${scriptLiteral(chat.api + '/chat/conversations/' + conversation + '/messages')},{credentials:'include'})).json();const posted=raw.find(x=>x.id===id);if(!posted||posted.epoch<=window.chatUiLockedOriginalEpoch)throw new Error('Current reply did not rotate beyond old epoch');return JSON.stringify({conversationId:${scriptLiteral(conversation)},originalId:${scriptLiteral(originalId)},originalEpoch:window.chatUiLockedOriginalEpoch,replyId:id,replyBody:${scriptLiteral(body)},replyEpoch:posted.epoch,normalReply:true,historyApprovalClicked:false})}await new Promise(r=>setTimeout(r,50))}throw new Error('L current reply not acknowledged')`
    })) as { data: unknown }
    const metadata =
      typeof result.data === 'string' ? JSON.parse(result.data) : result.data
    writeFileSync(
      ctx.artifact('locked-reply.json'),
      JSON.stringify(metadata, null, 2)
    )
  } finally {
    await chat.stop()
  }
}

/**
 * The reset device approves another new device of the same person through
 * Chat devices, by the six-digit code that device shows, and no history.
 */
async function approveNewDeviceByCode(ctx: HarnessContext): Promise<void> {
  const chat = await webChat(ctx)
  try {
    const locked = await lockedOriginal(chat)
    await prepare(ctx, chat, locked)
    const m = await reset(ctx, chat, locked)
    const asking = await openWeb(
      ctx,
      chat,
      'S',
      { width: 1440, height: 1000 },
      '/chat/' + locked.conversation,
      { link: false }
    )
    let code: string | undefined
    for (let tries = 0; tries < 200 && code == null; tries++) {
      code = await linkCode(asking.web)
      if (code == null) await delay(300)
    }
    assert(code != null, 'The new device must show its six-digit code')
    const request = { code, deviceId: undefined as string | undefined }
    assert(
      /^\d{6}$/.test(request.code),
      'A private six-digit request is required'
    )
    // A new sign-in can present the same pending request as a modal.
    // Dismiss it without deciding, then match the exact code on Devices.
    await tapIfShown(m, { text: 'Later' }, 1000)
    await m.openLink({ link: chat.origin + '/chat/devices' })
    await m.assertVisible({ text: 'Waiting for approval', timeout: 60000 })
    await m.evalBrowserScript({
      script: `const code=document.querySelector('[aria-label='+JSON.stringify(${scriptLiteral('Code ' + request.code)})+']');if(!code)throw new Error('Native/provider six-digit codes do not match');let card=code.parentElement;while(card&&!card.querySelector('[aria-label^="Approve "]'))card=card.parentElement;const button=card?.querySelector('[aria-label^="Approve "]');if(!button)throw new Error('Matching normal link approval unavailable');button.setAttribute('data-chat-link-approve','true');return true`
    })
    await m.evalBrowserScript({
      script: `window.chatUiOpenLinks=(await(await fetch(${scriptLiteral(chat.api + '/chat/links')},{credentials:'include'})).json()).map(x=>({id:x.id,deviceId:x.newDevice.id}));return true`
    })
    await m.tapOn({ css: '[data-chat-link-approve="true"]' })
    // The approval encrypts and posts after the tap; leaving the page before
    // the server has it would close the browser on an unapproved request.
    await m.evalBrowserScript({
      script: `const before=window.chatUiOpenLinks;for(let n=0;n<200;n++){const open=(await(await fetch(${scriptLiteral(chat.api + '/chat/links')},{credentials:'include'})).json()).map(x=>x.id);const done=before.filter(x=>!open.includes(x.id));if(done.length>0){const devices=await(await fetch(${scriptLiteral(chat.api + '/chat/devices')},{credentials:'include'})).json();if(done.every(x=>devices.some(d=>d.id===x.deviceId&&d.linked&&d.revokedAt==null)))return true}await new Promise(r=>setTimeout(r,100))}throw new Error('Approved link request did not reach the server')`
    })
    if (request.deviceId != null)
      await m.evalBrowserScript({
        script: `for(let n=0;n<100;n++){const r=await fetch(${scriptLiteral(chat.api + '/chat/devices')},{credentials:'include'});const device=(await r.json()).find(x=>x.id===${scriptLiteral(request.deviceId)});if(device?.linked&&device.revokedAt==null)return true;await new Promise(r=>setTimeout(r,100))}throw new Error('Matching native device did not become linked')`
      })
  } finally {
    await chat.stop()
  }
}

export default defineHarness({
  id: 'messaging/web-chat/device-reset',
  title:
    'Resetting chat on a new browser keeps personal pins, rotates the epoch and can approve the next device',
  kind: 'e2e',
  covers: [
    ...CHAT_COVERS,
    'src/app/chat/LinkDeviceScreen.tsx',
    'src/app/chat/ChatDevicesScreen.tsx',
    'src/app/chat/deviceApprovals.ts',
    'src/app/chat/engine/links.ts',
    'src/app/chat/engine/rotate.ts'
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
    'reset-keeps-personal-pin': resetKeepsPersonalPin,
    'reply-after-reset-uses-new-epoch': replyAfterResetUsesNewEpoch,
    'approve-new-device-by-code': approveNewDeviceByCode
  }
})
