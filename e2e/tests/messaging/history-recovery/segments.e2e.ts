import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { baseline } from '../../../core/baselines'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  type ChatFaultRelay,
  chatFaultRelay,
  UNTIL_CLEAR
} from '../../../rigs/chat/chatFaultRelay'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  approve,
  firstSegment,
  parkedBeforeChatAge,
  posts,
  type Profile,
  type Recovery,
  recoveryWorld,
  secondSegment,
  SEGMENT,
  whileReturning
} from './recoveryBrowsers'

/** The send banner a server without history recovery shows, once. */
const BASELINE_LIMIT =
  'This server requires the current chat key before you can send.'

const { first, second, third, during } = SEGMENT

/** First enrollment sends fresh; the returning holder restores history with no manual approval. */
async function automaticRecovery(ctx: HarnessContext): Promise<void> {
  const r = await recoveryWorld(ctx)
  const { client, dm, old, holderOne } = await firstSegment(r)
  await r.close(old)
  await r.close(holderOne)
  const recovering = await secondSegment(r, dm.id)
  // An authorized holder returns, for automatic recovery.
  const holder = await r.attach('Hs', 'first-holder')
  await r.open(holder, dm.id)
  await r.message(holder, second)
  await r.message(recovering, first)
  await r.unlocked(recovering)
  assert(!(await r.body(holder)).includes('OLD SAFETY WORDS'))
  await r.send(recovering, during)
  await r.message(holder, during)
  await r.shot(recovering, 'automatic-history.png')
  // Restart retains all messages.
  await r.close(recovering)
  const restarted = await r.attach('Hk', 'second-holder')
  await r.open(restarted, dm.id)
  for (const text of [first, second, during]) await r.message(restarted, text)
  assert.deepEqual(
    await r.counts(restarted, [first, second, during]),
    [1, 1, 1]
  )
  const epochs = await client.chatEpochs(dm.id, 0)
  assert.deepEqual(
    epochs.epochs.map(epoch => epoch.epoch),
    [1, 2]
  )
  assert.deepEqual(
    epochs.epochs.map(epoch => epoch.chainBreak),
    [false, true]
  )
  assert.equal(await posts(client, dm.id), 3)
}

/**
 * Partial history stays locked while sending continues; the first-segment
 * holder completes recovery with no other epoch or duplicate message.
 */
async function partialThenComplete(ctx: HarnessContext): Promise<void> {
  const r = await recoveryWorld(ctx)
  const { client, dm, old, holderOne } = await firstSegment(r)
  await r.close(old)
  await r.close(holderOne)
  const holderTwo = await secondSegment(r, dm.id)
  await r.close(holderTwo)
  // The recipient resets and makes a third segment.
  const recipient = await r.attach('Ha', 'recipient-reset')
  await r.reset(recipient)
  await r.open(recipient, dm.id)
  await r.send(recipient, third)
  assert(!(await r.body(recipient)).includes(first))
  assert(!(await r.body(recipient)).includes(second))
  // Only the second-segment holder returns.
  const secondBack = await r.attach('Hk', 'second-holder')
  await r.open(secondBack, dm.id)
  await r.message(secondBack, second)
  await r.message(secondBack, third)
  await approve(r, secondBack)
  await r.message(recipient, second)
  assert(!(await r.body(recipient)).includes(first))
  await recipient.m.assertVisible({ text: 'Locked message', timeout: 30000 })
  await recipient.m.assertVisible({
    text: 'Some older messages have been recovered.',
    timeout: 30000
  })
  await r.send(recipient, during)
  await r.shot(recipient, 'partial-history.png')
  await r.close(secondBack)
  // The first-segment holder returns.
  const firstBack = await r.attach('Hs', 'first-holder')
  await r.open(firstBack, dm.id)
  for (const text of [first, second, third, during])
    await r.message(recipient, text)
  await r.unlocked(recipient)
  await r.shot(recipient, 'complete-history.png')
  const epochs = await client.chatEpochs(dm.id, 0)
  assert.deepEqual(
    epochs.epochs.map(epoch => epoch.epoch),
    [1, 2, 3]
  )
  assert.deepEqual(
    epochs.epochs.map(epoch => epoch.chainBreak),
    [false, true, true]
  )
  assert.equal(await posts(client, dm.id), 4)
}

/**
 * A rejoined holder with only the earlier segment's key unlocks just that
 * prefix; the segment's tip holder completes recovery with no new epoch,
 * duplicate row or approval.
 */
async function prefixHolder(ctx: HarnessContext): Promise<void> {
  const r = await recoveryWorld(ctx)
  const { client, dm, old, holderOne } = await firstSegment(r)
  await r.close(holderOne)
  await (await r.as('Hs')).leaveDm(dm.id)
  const later = 'Later history in the original encryption segment'
  await r.send(old, later)
  await r.close(old)
  await client.addDmMembers(dm.id, [r.people.Hs.userId])
  const recipient = await r.attach('Hk', 'missing-original-segment')
  await r.open(recipient, dm.id)
  await r.send(recipient, third)
  const before = await client.chatEpochs(dm.id, 0)
  assert.deepEqual(
    before.epochs.map(epoch => epoch.chainBreak),
    [false, false, true]
  )
  assert(!(await r.body(recipient)).includes(first))
  assert(!(await r.body(recipient)).includes(later))
  // The rejoined holder returns with only the earlier segment's key.
  const prefix = await r.attach('Hs', 'first-holder')
  await r.open(prefix, dm.id)
  await r.message(recipient, first)
  await r.message(recipient, third)
  assert(!(await r.body(recipient)).includes(later))
  await recipient.m.assertVisible({
    text: 'Some older messages have been recovered.',
    timeout: 30000
  })
  await recipient.m.assertVisible({ text: 'Locked message' })
  assert(!(await r.body(prefix)).includes('OLD SAFETY WORDS'))
  const outstanding = (await client.chatHistoryGrants()).requests.find(
    request =>
      request.conversationId === dm.id && request.userId === r.people.Hk.userId
  )
  assert(outstanding != null, 'A missing suffix must remain requested')
  assert.equal(outstanding.targetEpoch, 2)
  assert.equal(outstanding.coveredThroughEpoch, 1)
  await r.shot(recipient, 'prefix-only-history.png')
  await r.close(prefix)
  // The segment's tip holder returns.
  const tip = await r.attach('Ha', 'recipient-old')
  await r.open(tip, dm.id)
  for (const text of [first, later, third]) await r.message(recipient, text)
  await r.unlocked(recipient)
  assert(!(await r.body(tip)).includes('OLD SAFETY WORDS'))
  const after = await client.chatEpochs(dm.id, 0)
  assert.deepEqual(after.epochs, before.epochs)
  assert.equal(await posts(client, dm.id), 3)
  assert.deepEqual(await r.counts(recipient, [first, later, third]), [1, 1, 1])
  await r.shot(recipient, 'prefix-complete-history.png')
  r.record('prefix-results.json', {
    targetEpoch: outstanding.targetEpoch,
    prefix: outstanding.coveredThroughEpoch,
    epochs: after.epochs.map(epoch => ({
      epoch: epoch.epoch,
      chainBreak: epoch.chainBreak
    })),
    duplicateRows: false,
    manualApproval: false
  })
}

/** The bodies sent after the first segment's message, so the conversation scrolls. */
const OLDER = Array.from(
  { length: 24 },
  (_, index) =>
    `Older practice note ${index + 1}: ` +
    'Keep the earlier practice details available while the conversation continues. '
      .repeat(4)
      .trimEnd()
)

/**
 * Waits until the relay's audit shows a consumption for every gate in `ids`.
 * `unsettled` fails the wait if any of them is released first, and
 * `remaining` counts only a consumption that left that many claims.
 */
async function consumed(
  faults: ChatFaultRelay,
  ids: string[],
  options: { within?: number; unsettled?: boolean; remaining?: number } = {}
): Promise<void> {
  const deadline = Date.now() + (options.within ?? 30000)
  while (Date.now() < deadline) {
    const audit = await faults.audit()
    if (options.unsettled === true)
      assert(
        !audit.some(
          row => ids.includes(row.gateId) && row.event === 'delay-released'
        ),
        'Hold expired before the explicit release'
      )
    if (
      ids.every(id =>
        audit.some(
          row =>
            row.gateId === id &&
            row.event == null &&
            (options.remaining == null || row.remaining === options.remaining)
        )
      )
    )
      return
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  // A request whose session the fault server could not name meets no
  // person's rule: name those, so the cause is not a silent miss.
  const unnamed = (await faults.lookupFailures?.()) ?? []
  throw new Error(
    `The application's requests never reached the relay's gates ${ids.join(', ')}` +
      (unnamed.length === 0
        ? ''
        : `; the fault server named nobody for ${unnamed.length} request(s): ${unnamed.slice(-5).join('; ')}`)
  )
}

/** What the recipient's screen holds: its reader row, draft, focus, file and scroller. */
interface DraftSnapshot {
  anchor: string
  draft: string
  focused: boolean
  attachment: boolean
  y: number
  scrollTop: number
  height: number
  unread: string | null
}

/**
 * Held history delivery keeps the prepared file, draft, focus, reader anchor
 * and unread indication (legacy E5).
 */
async function draftSurvivesRecovery(ctx: HarnessContext): Promise<void> {
  const r = await recoveryWorld(ctx)
  const { client, dm, old, holderOne } = await firstSegment(r, [], OLDER)
  await r.close(old)
  await r.close(holderOne)
  const holderTwo = await secondSegment(r, dm.id)
  const all = (await client.chatMessages(dm.id)).filter(
    row => row.kind === 'post'
  )
  assert.equal(all.length, 26)
  const anchorBody = OLDER[11]
  const anchor = `[data-testid="chat-message-row-${all[12].id}"]`
  const faults = chatFaultRelay(ctx.stack.control, {
    recipient: { userId: r.people.Hk.userId, conversationId: dm.id }
  })
  const m = holderTwo.m
  const draft = 'Keep this draft while older history is recovered'
  let readerAnchor: string | undefined
  const snapshot = async (): Promise<DraftSnapshot> =>
    JSON.parse(
      await r.read(
        holderTwo,
        `
      let row=document.querySelector(${scriptLiteral(readerAnchor ?? anchor)});
      const input=document.querySelector('textarea[aria-label="Message"]');
      const history=document.querySelector('[data-testid="chat-message-history"]');
      if(!row || !input || !history) throw new Error('Required reader or draft is absent');
      const scroller=[history,...history.querySelectorAll('*')].find(node => node.contains(row) && node.scrollHeight>node.clientHeight+1 && /auto|scroll/.test(getComputedStyle(node).overflowY));
      if(!scroller) throw new Error('A genuinely scrolling history is required');
      if(${readerAnchor == null}) {
        let bar=document.querySelector('[data-testid="chat-conversation-identity"]');
        while(bar&&bar.parentElement&&!bar.parentElement.contains(history)) bar=bar.parentElement;
        const top=Math.max(scroller.getBoundingClientRect().top,bar?bar.getBoundingClientRect().bottom:0);
        row=[...history.querySelectorAll('[data-testid^="chat-message-row-"]')].filter(node=>node.getBoundingClientRect().top>=top).sort((a,b)=>a.getBoundingClientRect().top-b.getBoundingClientRect().top)[0];
      }
      if(!row) throw new Error('Visible reader anchor is absent');
      return JSON.stringify({anchor:row.getAttribute('data-testid'),draft:input.value,focused:document.activeElement===input,
        attachment:document.querySelector('[aria-label="Remove recovery-draft.txt"]')!==null,
        y:row.getBoundingClientRect().top,scrollTop:scroller.scrollTop,height:scroller.scrollHeight,
        unread:document.querySelector('[data-testid="chat-unread"]')?.textContent ?? null});`
      )
    ) as DraftSnapshot
  try {
    await faults.control([
      'recipient',
      'history-delay',
      'draft-recovery',
      '60000'
    ])
    const file = join(ctx.runDir, 'recovery-draft.txt')
    writeFileSync(
      file,
      'Synthetic attachment prepared during historical recovery.\n',
      { mode: 0o600, flag: 'wx' }
    )
    // The public Attach action creates the real file input. Only the
    // system's chooser is intercepted, so the device can set the file.
    await m.evalBrowserScript({
      script: `window.recoveryInputClick=HTMLInputElement.prototype.click;HTMLInputElement.prototype.click=function(){if(this.type==='file'){this.style.display='block';this.style.width='200px';this.style.height='30px';return}return window.recoveryInputClick.call(this)};return true`
    })
    try {
      await m.tapOn({ text: 'Attach' })
      await m.tapOn({ text: 'File' })
      await m.uploadFile({ css: 'input[type="file"]', path: file })
      await m.assertVisible({
        text: 'Remove recovery-draft.txt',
        timeout: 30000
      })
    } finally {
      await m.evalBrowserScript({
        script:
          'HTMLInputElement.prototype.click=window.recoveryInputClick;delete window.recoveryInputClick;return true'
      })
    }
    await m.tapOn({ css: 'textarea[aria-label="Message"]' })
    await m.inputText({ text: draft })
    await m.scrollUntilVisible({
      element: { css: anchor },
      direction: 'UP',
      timeout: 30000
    })
    const before = await snapshot()
    readerAnchor = `[data-testid="${before.anchor}"]`
    assert.equal(before.draft, draft)
    assert(before.focused && before.attachment)
    assert(
      before.scrollTop > 0,
      'The reader must be away from the absolute start'
    )
    // The holder returns, and the recipient's history delivery is held. The
    // hold ends before the holder has finished signing in: a request held
    // past the app's 10 s deadline shows the recipient as offline instead.
    const returning = r.attach('Hs', 'first-holder')
    await whileReturning(
      returning,
      consumed(faults, ['draft-recovery'], {
        within: 60000,
        unsettled: true,
        remaining: 0
      })
    )
    await r.shot(holderTwo, 'draft-before-recovery.png')
    // The row's place as each frame of the recovery is painted: one put back a
    // moment later was still thrown. An intersection entry's box is taken in
    // the frame's own rendering, after the page's last correction; a read from
    // a task beside it can see a layout that no frame has shown.
    await r.read(
      holderTwo,
      `
      const row=document.querySelector(${scriptLiteral(readerAnchor)});
      const places=window.recoveryPlaces=[];
      const frame=()=>{if(window.recoveryPlaces!==places)return;
        const painted=new IntersectionObserver(entries=>{places.push(row.isConnected?entries[0].boundingClientRect.top:null);painted.disconnect()});
        painted.observe(row);requestAnimationFrame(frame)};
      requestAnimationFrame(frame);return true`
    )
    await faults.control(['clear'])
    await r.message(holderTwo, anchorBody)
    // Let real layout measurements settle after the placeholder height changes.
    await new Promise(resolve => setTimeout(resolve, 500))
    const after = await snapshot()
    await r.shot(holderTwo, 'draft-after-recovery.png')
    const places = JSON.parse(
      await r.read(
        holderTwo,
        'const places=window.recoveryPlaces;window.recoveryPlaces=undefined;return JSON.stringify(places)'
      )
    ) as Array<number | null>
    r.record('draft-preservation.json', { before, after, places })
    assert.equal(after.draft, draft)
    assert(after.focused && after.attachment)
    assert(after.height > before.height, 'Recovery must resize historical rows')
    assert(
      Math.abs(after.y - before.y) <= 2,
      'Recovery moved the visible reader anchor'
    )
    assert(places.length > 0, 'The recovery must be watched frame by frame')
    const thrown = places.filter(
      y => y == null || Math.abs(y - before.y) > 2
    ).length
    assert.equal(
      thrown,
      0,
      `The reader was off their row in ${thrown} of ${places.length} frames`
    )
    assert.equal(
      after.unread,
      before.unread,
      'Old history caused a new unread indication'
    )
    const holder = await returning
    await r.open(holder, dm.id)
    await r.message(holder, second)
  } catch (error) {
    // The body's own failure is the one reported; the harness deletes any
    // rule this clear could not.
    await faults.control(['clear']).catch(() => undefined)
    throw error
  }
  await faults.control(['clear'])
  assert.equal(await posts(client, dm.id), all.length)
  assert.equal((await client.chatEpochs(dm.id, 0)).epochs.length, 2)
}

/** The second segment's holder reads the DM again, its history fetch failing until cleared. */
async function outageThenRecovery(
  ctx: HarnessContext,
  r: Recovery,
  dmId: string,
  holderTwo: Profile
): Promise<void> {
  const faults = chatFaultRelay(ctx.stack.control, {
    recipient: { userId: r.people.Hk.userId, conversationId: dmId }
  })
  try {
    await faults.control(['recipient', 'history-outage', 'history-retry'])
    await r.open(holderTwo, dmId)
    await holderTwo.m.assertVisible({
      text: 'Older messages could not be recovered yet.',
      timeout: 30000
    })
    assert(
      (await faults.audit()).some(
        row =>
          row.gateId === 'history-retry' &&
          row.remaining < 100 &&
          row.event == null
      ),
      'The history outage must have failed an actual history fetch'
    )
    await r.shot(holderTwo, 'history-fetch-error.png')
    await holderTwo.m.tapOn({ text: 'Try again' })
    await faults.control(['clear'])
    await r.send(holderTwo, during)
    await r.close(holderTwo)
  } catch (error) {
    // The body's own failure is the one reported; the harness deletes any
    // rule this clear could not.
    await faults.control(['clear']).catch(() => undefined)
    throw error
  }
  await faults.control(['clear'])
}

/** A history outage shows its retry, and a current send still succeeds (legacy E7). */
async function retryAfterOutage(ctx: HarnessContext): Promise<void> {
  const r = await recoveryWorld(ctx)
  const { client, dm, old, holderOne } = await firstSegment(r)
  await r.close(old)
  await r.close(holderOne)
  const holderTwo = await secondSegment(r, dm.id)
  await outageThenRecovery(ctx, r, dm.id, holderTwo)
  // An authorized holder returns, for automatic recovery.
  const holder = await r.attach('Hs', 'first-holder')
  await r.open(holder, dm.id)
  await r.message(holder, second)
  const recovering = await r.attach('Hk', 'second-holder')
  await r.open(recovering, dm.id)
  await r.message(recovering, first)
  await r.unlocked(recovering)
  assert(!(await r.body(holder)).includes('OLD SAFETY WORDS'))
  await r.message(holder, during)
  await r.shot(recovering, 'automatic-history.png')
  // Restart retains all messages.
  await r.close(recovering)
  const restarted = await r.attach('Hk', 'second-holder')
  await r.open(restarted, dm.id)
  for (const text of [first, second, during]) await r.message(restarted, text)
  assert.deepEqual(
    await r.counts(restarted, [first, second, during]),
    [1, 1, 1]
  )
  const epochs = await client.chatEpochs(dm.id, 0)
  assert.deepEqual(
    epochs.epochs.map(epoch => epoch.epoch),
    [1, 2]
  )
  assert.deepEqual(
    epochs.epochs.map(epoch => epoch.chainBreak),
    [false, true]
  )
  assert.equal(await posts(client, dm.id), 3)
}

/**
 * Two simultaneous fresh publications make one epoch, and concurrent recovery
 * keeps every message once, with no plaintext logged (legacy E12).
 */
async function concurrentFreshPublications(ctx: HarnessContext): Promise<void> {
  const r = await recoveryWorld(ctx)
  const { client, dm, old, holderOne } = await firstSegment(r, ['Hc'])
  await r.close(old)
  await r.close(holderOne)
  const faults = chatFaultRelay(ctx.stack.control, {
    one: { userId: r.people.Hk.userId, conversationId: dm.id },
    two: { userId: r.people.Hc.userId, conversationId: dm.id }
  })
  const control = ctx.stack.control!
  if (control.apiLog == null)
    throw new BlockedError("the stack's control has no api-log route")
  const raceOne = 'First simultaneous fresh message'
  const raceTwo = 'Second simultaneous fresh message'
  const duringOne = 'Current message during first recovery delivery'
  const duringTwo = 'Current message during second recovery delivery'
  const texts = [first, raceOne, raceTwo, duringOne, duringTwo]
  try {
    const one = await r.attach('Hk', 'racing-one')
    const two = await r.attach('Hc', 'racing-two')
    for (const p of [one, two]) {
      await r.open(p, dm.id)
      await p.m.assertVisible({ text: 'Locked message', timeout: 30000 })
    }
    // Both actual fresh epoch publications are held, then released together.
    for (const actor of ['one', 'two'])
      await faults.control([actor, 'epoch-delay', 'epoch-' + actor, '60000'])
    const publication = Promise.all([
      r.send(one, raceOne),
      r.send(two, raceTwo)
    ])
    publication.catch(() => {})
    await consumed(faults, ['epoch-one', 'epoch-two'])
    assert.equal((await client.chatEpochs(dm.id, 0)).epochs.length, 1)
    await faults.control(['clear'])
    await publication
    for (const p of [one, two]) {
      await r.message(p, raceOne)
      await r.message(p, raceTwo)
      assert(!(await r.body(p)).includes(first))
    }
    const won = await client.chatEpochs(dm.id, 0)
    assert.deepEqual(
      won.epochs.map(row => row.chainBreak),
      [false, true]
    )
    assert.equal(await posts(client, dm.id), 3)
    await r.shot(one, 'concurrent-fresh-messages.png')
    // The holder returns while both show the locked history: its arrival
    // starts both recovery deliveries, which are held, then both current
    // sends. They hold until the clear below, not on a timer, so a slow stack
    // cannot release them before the barrier is checked. The hold does not
    // wait for the holder's sign-in: the app gives up on a request after 10 s,
    // and on its one repeat, then leaves the rest to "Try again".
    for (const actor of ['one', 'two'])
      await faults.control([
        actor,
        'history-delay',
        'history-' + actor,
        UNTIL_CLEAR
      ])
    const returning = r.attach('Hs', 'first-holder')
    await whileReturning(
      returning,
      consumed(faults, ['history-one', 'history-two'], { within: 60000 })
    )
    for (const actor of ['one', 'two'])
      await faults.control([
        actor,
        'pending-success',
        'send-' + actor,
        UNTIL_CLEAR
      ])
    const sends = Promise.all([r.send(one, duringOne), r.send(two, duringTwo)])
    sends.catch(() => {})
    await consumed(faults, ['send-one', 'send-two'])
    for (const gate of ['history-one', 'history-two', 'send-one', 'send-two'])
      assert(
        await faults.held(gate),
        'Recovery and send barriers must still be held together'
      )
    await faults.control(['clear'])
    await sends
    const holder = await returning
    await r.open(holder, dm.id)
    for (const p of [one, two, holder])
      for (const text of texts) await r.message(p, text)
    assert.deepEqual((await client.chatEpochs(dm.id, 0)).epochs, won.epochs)
    assert.equal(await posts(client, dm.id), 5)
    for (const p of [one, two])
      assert.deepEqual(await r.counts(p, texts), [1, 1, 1, 1, 1])
    const logged = (await control.apiLog(0)).map(line => line.text).join('\n')
    const recorded = JSON.stringify(await control.call('GET', 'recording'))
    for (const text of texts) {
      assert(
        !logged.includes(text),
        'Server log must not include message plaintext'
      )
      assert(
        !recorded.includes(text),
        'Fault recording must remain metadata only'
      )
    }
    await r.shot(one, 'concurrent-recovered-history.png')
    r.record('race-results.json', {
      simultaneousPublications: 2,
      freshEpochs: 1,
      posts: 5,
      duplicateRows: false,
      historyRecovered: true,
      plaintextLogged: false
    })
  } catch (error) {
    // The body's own failure is the one reported; the harness deletes any
    // rule this clear could not.
    await faults.control(['clear']).catch(() => undefined)
    throw error
  }
  await faults.control(['clear'])
}

/**
 * Legacy E9 on the stack's builds. On the pinned baseline API (no history
 * recovery) the history is written; a member without its key sees the
 * server's limit once, cannot send, and the API gets no recovery-only
 * request. On the stack's own API (recovery on) a fresh start makes the
 * second segment; with `chatHistoryRecoveryEnabled` off, recovery and
 * sending with a held key still work, and another fresh start is refused,
 * in the composer and at the API.
 */
async function legacyServerLimits(ctx: HarnessContext): Promise<void> {
  parkedBeforeChatAge()
  const builds = ctx.stack.builds
  await builds.build('baseline', {
    ref: baseline('chat-history-before-recovery'),
    api: true
  })
  await builds.serve({ api: 'baseline' })
  const r = await recoveryWorld(ctx)
  const { client, dm, old, holderOne } = await firstSegment(r, ['Hc'])
  await r.close(old)
  await r.close(holderOne)
  const before = await client.chatEpochs(dm.id, 0)
  assert.equal(before.historyRecoveryVersion, undefined)
  const recipient = await r.attach('Hk', 'legacy-server-recipient')
  await r.open(recipient, dm.id)
  await recipient.m.assertVisible({ text: BASELINE_LIMIT, timeout: 30000 })
  await recipient.m.assertVisible({
    text: 'History is locked — it unlocks when another member opens TeamStation',
    timeout: 10000
  })
  assert.equal(
    (await r.body(recipient)).split(BASELINE_LIMIT).length - 1,
    1,
    'the server’s limit is shown once'
  )
  assert.equal(await r.writable(recipient), false)
  const paths = JSON.parse(
    await r.read(
      recipient,
      'return JSON.stringify(performance.getEntriesByType("resource").map(row => row.name))'
    )
  ) as string[]
  assert(paths.some(path => path.includes('/epochs')))
  assert(
    !paths.some(
      path => path.includes('scope=history') || path.includes('boxesAfter=')
    ),
    'a server without recovery never gets a recovery-only request'
  )
  assert.deepEqual((await client.chatEpochs(dm.id, 0)).epochs, before.epochs)
  await r.shot(recipient, 'baseline-server-limitation.png')
  await r.close(recipient)

  // The stack's own API, with recovery on: a fresh start.
  await builds.serve({ api: 'current' })
  const enabled = await r.attach('Hk', 'legacy-server-recipient')
  await r.open(enabled, dm.id)
  await r.send(enabled, second)
  assert(!(await r.body(enabled)).includes(first))
  const boundary = await client.chatEpochs(dm.id, 0)
  assert.equal(boundary.historyRecoveryVersion, 1)
  assert.equal(boundary.freshEpochsEnabled, true)
  assert.deepEqual(
    boundary.epochs.map(epoch => epoch.chainBreak),
    [false, true]
  )
  await r.close(enabled)

  // The same API with fresh starts off.
  await builds.serve({
    api: 'current',
    config: { chatHistoryRecoveryEnabled: false }
  })
  const disabled = await client.chatEpochs(dm.id, 0)
  assert.equal(disabled.historyRecoveryVersion, 1)
  assert.equal(disabled.freshEpochsEnabled, false)
  const recovering = await r.attach('Hk', 'legacy-server-recipient')
  await r.open(recovering, dm.id)
  await r.message(recovering, second)
  await r.send(recovering, during)
  const holder = await r.attach('Hs', 'first-holder')
  await r.open(holder, dm.id)
  for (const text of [first, second, during]) await r.message(holder, text)
  await r.message(recovering, first)
  const heldReply = 'Reply with a retained key while fresh starts are disabled'
  await r.send(holder, heldReply)
  await r.message(recovering, heldReply)
  await r.shot(recovering, 'disabled-fresh-recovered-history.png')
  await r.close(holder)
  await r.close(recovering)
  const missing = await r.attach('Hc', 'disabled-fresh-recipient')
  await r.open(missing, dm.id)
  await missing.m.assertVisible({
    text: 'New messages need the current chat key while fresh messaging is unavailable.',
    timeout: 30000
  })
  assert.equal(await r.writable(missing), false)
  assert(!(await r.body(missing)).includes(first))
  // A caller going round the disabled composer still meets the server's gate.
  const refused = JSON.parse(
    await r.read(
      missing,
      `return (async () => { const response = await fetch(${scriptLiteral(`${r.api}/chat/conversations/${dm.id}/epochs`)}, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'fresh', epoch: 3, previousKeyBox: null, signature: ${scriptLiteral(Buffer.alloc(64).toString('base64url'))}, boxes: [] }) }); return JSON.stringify({ status: response.status, body: await response.json() }) })()`
    )
  ) as { status: number; body: { details?: { reason?: string } } }
  assert.equal(refused.status, 409)
  assert.equal(refused.body.details?.reason, 'freshDisabled')
  assert.deepEqual((await client.chatEpochs(dm.id, 0)).epochs, boundary.epochs)
  assert.equal(await posts(client, dm.id), 4)
  await r.shot(missing, 'disabled-fresh-blocked.png')
  r.record('server-compatibility-results.json', {
    baseline: baseline('chat-history-before-recovery'),
    unsupportedRecoveryRequests: 0,
    recoverySurvivesDisable: true,
    heldKeySends: true,
    missingKeySendBlocked: true,
    freshPublicationRejected: true,
    epochs: boundary.epochs.length,
    posts: 4
  })
}

export default defineHarness({
  id: 'messaging/history-recovery/segments',
  title:
    'History split over encryption segments comes back from each holder, in part and then whole',
  kind: 'e2e',
  covers: [
    'src/app/chat/engine/**',
    'src/app/chat/historyStatus.ts',
    'src/app/chat/LinkDeviceScreen.tsx',
    'src/app/chat/ChatInfoScreen.tsx',
    'src/app/chat/ConversationScreen.tsx',
    'src/server/routes/chatEpochs.ts',
    'src/server/routes/chatKeys.ts',
    'src/server/chat/**',
    'src/server/index.ts'
  ],
  stack: 'isolated',
  fixtures: ['chat-recovery'],
  // A scenario serves another API on the stack (`stack-builds`).
  exclusive: true,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: ['stack-builds'],
  apps: [],
  secrets: [],
  costUsd: 0,
  // A cold stack build may take BUILD_TIMEOUT_MS (25 min); the sweep's ceiling, 3 × minutes, covers it and the scenario.
  minutes: 12,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'automatic-recovery': automaticRecovery,
    'partial-then-complete': partialThenComplete,
    'prefix-holder': prefixHolder,
    'draft-survives-recovery': draftSurvivesRecovery,
    'retry-after-outage': retryAfterOutage,
    'concurrent-fresh-publications': concurrentFreshPublications,
    // A baseline server's limit is explicit and gets no recovery-only
    // request; disabling fresh starts keeps recovery and held-key sending
    // and refuses another fresh start (legacy E9).
    'legacy-server-limits': legacyServerLimits
  }
})
