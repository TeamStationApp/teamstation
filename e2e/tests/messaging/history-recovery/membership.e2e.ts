import assert from 'node:assert/strict'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  approve,
  firstSegment,
  posts,
  type Profile,
  type Recovery,
  recoveryWorld,
  secondSegment,
  SEGMENT
} from './recoveryBrowsers'

const { first, second, third } = SEGMENT

/** The composer is gone for `reason`: no writable field and no live Send. */
async function blocked(
  r: Recovery,
  p: Profile,
  reason: string,
  shot: string
): Promise<void> {
  await p.m.assertVisible({ text: reason, timeout: 30000 })
  // The composer takes a moment to leave: up to a second is given to it.
  const state = await r.read(
    p,
    `const read=()=>({writable:!!document.querySelector('textarea[aria-label="Message"]:not([readonly]):not([disabled])'),send:!!document.querySelector('[aria-label="Send"]:not([aria-disabled="true"])')});let state=read();for(const until=Date.now()+1000;(state.writable||state.send)&&Date.now()<until;state=read())await new Promise(r=>setTimeout(r,50));return JSON.stringify(state)`
  )
  assert.deepEqual(JSON.parse(state), { writable: false, send: false })
  await r.shot(p, shot)
}

/**
 * A readable message's Reply works beside locked placeholders; an unlinked,
 * a read-only, a closed and a removed client cannot compose.
 */
async function restrictedComposers(ctx: HarnessContext): Promise<void> {
  const r = await recoveryWorld(ctx)
  await (await r.as('L')).setSafesport(r.ids.league, true)
  const { dm, old, holderOne } = await firstSegment(r, ['P'])
  await r.close(old)
  await r.close(holderOne)
  const holderTwo = await secondSegment(r, dm.id)
  const recipientApi = await r.as('Hk')
  const all = (await recipientApi.chatMessages(dm.id)).filter(
    row => row.kind === 'post'
  )
  const current = all.at(-1)
  assert(current != null)
  const row = `[data-testid="chat-message-row-${current.id}"]`
  await r.read(
    holderTwo,
    `const row=document.querySelector(${scriptLiteral(row)});if(!row)throw Error('Readable message required');row.dispatchEvent(new PointerEvent('pointerenter',{bubbles:false}));return true`
  )
  await holderTwo.m.tapOn({ css: `${row} [aria-label="Reply"]` })
  await holderTwo.m.assertVisible({ text: 'Cancel reply', timeout: 10000 })
  await holderTwo.m.tapOn({ text: 'Cancel reply' })
  await holderTwo.m.assertVisible({ text: 'Locked message' })
  await r.shot(holderTwo, 'readable-actions-with-locked-history.png')
  const unlinked = await r.attach('Hk', 'unlinked-recipient')
  await blocked(r, unlinked, 'Link this device', 'unlinked-blocked.png')
  await r.close(unlinked)
  const readOnly = (await (await r.as('B')).chatConversations()).find(
    chat =>
      chat.kind === 'divisionAnnouncements' && !chat.canPost && !chat.closed
  )
  assert(readOnly != null, 'A genuinely read-only audience is required')
  const reader = await r.attach('B', 'read-only-recipient')
  await r.open(reader, readOnly.id)
  await blocked(
    r,
    reader,
    'Only division staff post here. You can react.',
    'read-only-blocked.png'
  )
  await r.close(reader)
  await (await r.as('Ha')).leaveDm(dm.id)
  const closed = await (await r.as('Hs')).leaveDm(dm.id)
  assert(closed.closed, 'Removing the last included adult must close this DM')
  await r.open(holderTwo, dm.id)
  await blocked(
    r,
    holderTwo,
    'This chat is closed. You can read it, but not post.',
    'closed-blocked.png'
  )
  await r.message(holderTwo, second)
  await holderTwo.m.assertVisible({ text: 'Locked message' })
  const closedMetadata = (await recipientApi.chatConversations()).find(
    chat => chat.id === dm.id
  )
  assert(closedMetadata?.closed === true && !closedMetadata.canPost)
  assert.equal(await posts(recipientApi, dm.id), all.length)
  assert.equal((await recipientApi.chatEpochs(dm.id, 0)).epochs.length, 2)
  await recipientApi.leaveDm(dm.id)
  await holderTwo.m.openLink({ link: r.origin + '/chat/' + dm.id })
  await blocked(
    r,
    holderTwo,
    'Chat could not be opened.',
    'removed-blocked.png'
  )
  await assert.rejects(async () => await recipientApi.chatMessages(dm.id), {
    code: 'notFound'
  })
  r.record('restricted-results.json', {
    surface: 'web',
    unlinked: true,
    readOnly: true,
    closed: true,
    removed: true,
    readableReplyAction: true,
    epochs: 2,
    posts: all.length
  })
}

/**
 * Removal cancels pending recovery; a reset revokes the old device; the
 * replacement's history needs approval; the remaining holders keep every
 * message.
 */
async function removalAndReset(ctx: HarnessContext): Promise<void> {
  const r = await recoveryWorld(ctx)
  const { client, dm, old, holderOne } = await firstSegment(r)
  await r.close(old)
  await r.close(holderOne)
  const holderTwo = await secondSegment(r, dm.id)
  const recipientApi = await r.as('Hk')
  const originalDevice = (await recipientApi.chatDevices()).find(
    row => row.revokedAt == null
  )
  assert(originalDevice != null)
  const pending = (await client.chatHistoryGrants()).requests.find(
    row => row.conversationId === dm.id && row.userId === r.people.Hk.userId
  )
  assert(pending != null, 'Recovery must be pending before removal')
  await recipientApi.leaveDm(dm.id)
  await holderTwo.m.openLink({ link: r.origin + '/chat/' + dm.id })
  await holderTwo.m.assertVisible({
    text: 'Chat could not be opened.',
    timeout: 30000
  })
  await assert.rejects(async () => await recipientApi.chatEpochs(dm.id, 0), {
    code: 'notFound'
  })
  const retained = await r.attach('Ha', 'recipient-old')
  await r.open(retained, dm.id)
  for (const text of [first, second]) await r.message(retained, text)
  assert(
    !(await client.chatHistoryGrants()).requests.some(
      row => row.conversationId === dm.id && row.userId === r.people.Hk.userId
    ),
    'A removed recipient must have no fulfillable history request'
  )
  assert(!(await r.body(holderTwo)).includes(first))
  await r.shot(holderTwo, 'removed-during-recovery.png')
  await r.close(retained)
  await r.close(holderTwo)
  await client.addDmMembers(dm.id, [r.people.Hk.userId])

  // The rejoined recipient resets before any holder returns.
  const replacement = await r.attach('Hk', 'replacement-identity')
  await r.reset(replacement)
  await r.open(replacement, dm.id)
  await r.send(replacement, third)
  for (const text of [first, second])
    assert(!(await r.body(replacement)).includes(text))
  const devicesAfterReset = await recipientApi.chatDevices()
  assert(
    devicesAfterReset.find(row => row.id === originalDevice.id)?.revokedAt !=
      null
  )
  assert(devicesAfterReset.find(row => row.revokedAt == null) != null)
  const replacementRequest = (await client.chatHistoryGrants()).requests.find(
    row => row.conversationId === dm.id && row.userId === r.people.Hk.userId
  )
  assert(replacementRequest != null)
  assert.notEqual(replacementRequest.identityId, pending.identityId)

  const returning = await r.attach('Ha', 'recipient-old')
  await r.open(returning, dm.id)
  for (const text of [first, second, third]) await r.message(returning, text)
  for (const text of [first, second])
    assert(!(await r.body(replacement)).includes(text))
  await replacement.m.assertVisible({ text: 'Locked message' })
  await r.shot(replacement, 'reset-awaiting-approval.png')
  await approve(r, returning)
  for (const text of [first, second, third]) await r.message(replacement, text)
  const revoked = await r.attach('Hk', 'second-holder')
  await revoked.m.assertVisible({ text: 'Link this device', timeout: 30000 })
  assert(!(await r.body(revoked)).includes(first))
  await r.shot(revoked, 'revoked-device-blocked.png')
  const otherHolder = await r.attach('Hs', 'first-holder')
  await r.open(otherHolder, dm.id)
  for (const text of [first, second, third]) await r.message(otherHolder, text)
  const epochs = await client.chatEpochs(dm.id, 0)
  assert.deepEqual(
    epochs.epochs.map(row => row.chainBreak),
    [false, true, true]
  )
  assert.equal(await posts(client, dm.id), 3)
  r.record('authorization-results.json', {
    removedRequestId: pending.id,
    oldIdentityId: pending.identityId,
    currentIdentityId: replacementRequest.identityId,
    removedReadDenied: true,
    oldDeviceRevoked: true,
    replacementRequiredApproval: true,
    retainedHoldersReadable: true,
    posts: 3
  })
}

/**
 * A member added after the chain break holds no older key and is never
 * asked to approve; the closed segment's holder approves, and the recipient
 * recovers.
 */
async function nonHolderNotAsked(ctx: HarnessContext): Promise<void> {
  const r = await recoveryWorld(ctx)
  const { client, dm, old, holderOne } = await firstSegment(r)
  await r.close(old)
  await r.close(holderOne)
  const holderApi = await r.as('Hs')
  // The recipient resets and breaks the chain.
  const recipient = await r.attach('Ha', 'recipient-reset')
  await r.reset(recipient)
  await r.open(recipient, dm.id)
  await r.send(recipient, third)
  assert(!(await r.body(recipient)).includes(first))
  const broken = await client.chatEpochs(dm.id, 0)
  const breakEpoch = broken.epochs.at(-1)
  assert(breakEpoch?.chainBreak === true, 'The reset must break the chain')
  assert(
    !(await holderApi.chatGrants()).some(
      row =>
        row.conversationId === dm.id &&
        row.userId === r.people.Ha.userId &&
        row.identityReset
    ),
    'No current-segment reset request may remain open'
  )
  const history = (await holderApi.chatHistoryGrants()).requests.find(
    row => row.conversationId === dm.id && row.userId === r.people.Ha.userId
  )
  assert(history != null, 'The reset identity must request its history')
  assert.equal(history.requiresApproval, true)

  // A member who can only hold post-break keys joins.
  await client.addDmMembers(dm.id, [r.people.Hc.userId])
  const memberApi = await r.as('Hc')
  const permitted = (await memberApi.chatHistoryGrants()).requests.find(
    row => row.id === history.id
  )
  assert(
    permitted?.canApprove === true,
    'The new member is permitted to approve'
  )
  const member = await r.attach('Hc', 'non-holder')
  await r.open(member, dm.id)
  const filledBy = Date.now() + 60000
  for (;;) {
    const keys = await memberApi.myChatKeys()
    const epochs = await memberApi.chatEpochs(dm.id, 0)
    if (
      keys.identity != null &&
      epochs.boxes.some(
        row =>
          row.epoch === epochs.latest && row.identityId === keys.identity?.id
      )
    ) {
      assert(
        !epochs.boxes.some(
          row =>
            row.identityId === keys.identity?.id && row.epoch < breakEpoch.epoch
        ),
        'The new member must hold no key from before the chain break'
      )
      break
    }
    assert(Date.now() < filledBy, 'The new member was never granted')
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  await r.message(member, third)
  // The member's own session sees the history request.
  const listed = await r.read(
    member,
    `return (async () => { const response = await fetch(location.origin + '/api/v1/chat/grants?scope=history&cursor=0&limit=100', {credentials:'include'}); const body = await response.json(); return JSON.stringify(body.requests.map(row => row.id)) })()`
  )
  assert(
    (JSON.parse(listed) as string[]).includes(history.id),
    "The member's own session must see the history request"
  )
  await r.open(member, dm.id)
  await r.message(member, third)
  assert(!(await r.body(member)).includes(first))

  /** Whether any part of the approval shows on this screen. */
  const asked = async (p: Profile): Promise<string[]> => {
    const state = JSON.parse(
      await r.read(
        p,
        "return JSON.stringify({text:document.body.innerText,review:[...document.querySelectorAll('[role=\"button\"]')].some(node=>node.textContent==='Review')})"
      )
    ) as { text: string; review: boolean }
    return [
      ...(state.text.includes('reset their chat keys') ? ['row'] : []),
      ...(state.review ? ['Review'] : []),
      ...(state.text.includes('Waiting for approval') ? ['card'] : []),
      ...(state.text.includes('older keys') ? ['older keys'] : [])
    ]
  }
  const steady = async (p: Profile): Promise<void> => {
    const deadline = Date.now() + 15000
    let last = ''
    let same = 0
    while (Date.now() < deadline) {
      const text = await r.body(p)
      same = text === last && !text.includes('Loading…') ? same + 1 : 0
      last = text
      if (same >= 3) return
      await new Promise(resolve => setTimeout(resolve, 300))
    }
    throw new Error('The screen did not settle')
  }

  // The non-holder must not be asked.
  const settleUntil = Date.now() + 10000
  while (Date.now() < settleUntil) {
    assert.deepEqual(
      await asked(member),
      [],
      'A member without the older keys must not be asked to approve'
    )
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  await steady(member)
  await r.shot(member, 'non-holder-conversation-after.png')
  await member.m.openLink({ link: r.origin + '/chat/' + dm.id + '/info' })
  await member.m.assertVisible({
    css: '[data-testid="chat-info-members"]',
    timeout: 30000
  })
  await steady(member)
  assert.deepEqual(await asked(member), [])
  await r.shot(member, 'non-holder-info-after.png')

  // The closed segment's holder returns.
  const holder = await r.attach('Hs', 'first-holder')
  await r.open(holder, dm.id)
  await r.message(holder, first)
  await r.message(holder, third)
  await holder.m.tapOn({ text: 'Review', timeout: 30000 })
  await holder.m.assertVisible({ text: 'OLD SAFETY WORDS', timeout: 30000 })
  const enabled = await r.read(
    holder,
    "const node=[...document.querySelectorAll('[role=\"button\"]')].find(node=>(node.getAttribute('aria-label')??'').startsWith('Approve '));return node==null?'missing':String(node.getAttribute('aria-disabled'))"
  )
  assert.notEqual(enabled, 'missing')
  assert.notEqual(enabled, 'true', 'The holder can approve')
  assert(!(await r.body(holder)).includes('older keys'))
  await steady(holder)
  await r.shot(holder, 'holder-info-after.png')
  await holder.m.tapOn({ text: 'Approve', timeout: 30000 })
  await r.message(recipient, first)
  await r.message(recipient, third)
  assert(!(await r.body(recipient)).includes('Locked message'))
  // The request is closed by now: nothing new may appear after recovery.
  await r.open(member, dm.id)
  await r.message(member, third)
  assert.deepEqual(await asked(member), [])
  await member.m.openLink({ link: r.origin + '/chat/' + dm.id + '/info' })
  await member.m.assertVisible({
    css: '[data-testid="chat-info-members"]',
    timeout: 30000
  })
  await steady(member)
  assert.deepEqual(await asked(member), [])
}

export default defineHarness({
  id: 'messaging/history-recovery/membership',
  title:
    'Who may compose, request and approve history recovery follows the conversation’s membership',
  kind: 'e2e',
  covers: [
    'src/app/chat/engine/**',
    'src/app/chat/historyStatus.ts',
    'src/app/chat/LinkDeviceScreen.tsx',
    'src/app/chat/ChatInfoScreen.tsx',
    'src/app/chat/ConversationScreen.tsx',
    'src/server/routes/chatEpochs.ts',
    'src/server/routes/chatKeys.ts',
    'src/server/chat/**'
  ],
  stack: 'isolated',
  fixtures: ['chat-recovery'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'restricted-composers': restrictedComposers,
    'removal-and-reset': removalAndReset,
    'non-holder-not-asked': nonHolderNotAsked
  }
})
