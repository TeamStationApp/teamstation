/**
 * The reply scenarios' page steps on a signed-in browser: a cold open of
 * the shared history, its paging and quotes, the reply drafts in a new
 * direct conversation, and incoming and outgoing replies.
 */
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import type { HarnessContext } from '../../../core/spec'
import { pageQuestionAtRest } from '../../../rigs/chat/deleteQuestion'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  chatRowById,
  dismissNotificationAskOn,
  type WebChat,
  type WebDevice
} from '../web-chat/webChat'

type Device = WebDevice

export interface Fixture {
  conversationId: string
  originalId: string
  originalBody: string
  attachmentId: string
  attachmentReplyId: string
  replyId: string
  replyBody: string
  fileName: string
  fillerCount: number
}
export interface CaseResult {
  case: string
  pass: boolean
  [key: string]: unknown
}

export interface IncomingFixture {
  conversationId: string
  targetId: string
  targetBody: string
  targetEarlierBody: string
  senderUserId: string
  receiverUserId: string
  incomingId?: string
  incomingBody?: string
  attemptedSend?: boolean
  outgoingId?: string
  outgoingBody?: string
  outgoingSenderName?: string
  attemptedOutgoingSend?: boolean
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
export function replyPage(ctx: HarnessContext, chat: WebChat) {
  async function evaluate<T>(device: Device, script: string): Promise<T> {
    const result = await device.evalBrowserScript({ script })
    return (
      typeof result.data === 'string' ? JSON.parse(result.data) : result.data
    ) as T
  }
  function row(id: string): string {
    return `[data-testid=${JSON.stringify('chat-message-' + id)}]`
  }
  function quote(id: string): string {
    return `${row(id)} [role="button"][aria-label^="Jump to "]`
  }
  async function coldOpen(device: Device, fixture: Fixture): Promise<void> {
    await device.openLink({
      link: `${chat.origin}/chat/${fixture.conversationId}?replyProbe=${Date.now()}`
    })
    await evaluate(
      device,
      `for(let n=0;n<120;n++){const row=document.querySelector(${scriptLiteral(row(fixture.replyId))});if(row){row.scrollIntoView({block:'center'});await new Promise(r=>setTimeout(r,400));return true}await new Promise(r=>setTimeout(r,250))}throw new Error('Allocated retained reply missing');`
    )
    await device.assertVisible({ css: row(fixture.replyId), timeout: 45000 })
  }
  async function state(
    device: Device,
    fixture: Fixture
  ): Promise<{
    top: number
    rowY: number | null
    original: boolean
    label: string
    errors: number
  }> {
    return await evaluate(
      device,
      `const pane=document.querySelector('[data-testid="chat-message-pane"]');const scroll=[...pane.querySelectorAll('div')].find(n=>getComputedStyle(n).overflowY==='auto');const reply=document.querySelector(${scriptLiteral(row(fixture.replyId))});return JSON.stringify({top:scroll.scrollTop,rowY:reply==null?null:reply.getBoundingClientRect().top-scroll.getBoundingClientRect().top,original:!!document.querySelector(${scriptLiteral(row(fixture.originalId))}),label:document.querySelector(${scriptLiteral(quote(fixture.replyId))})?.getAttribute('aria-label')||'',errors:(document.body.textContent.match(/Message unavailable/g)||[]).length});`
    )
  }
  async function capture(device: Device, name: string): Promise<void> {
    writeFileSync(ctx.artifact(`${name}.png`), await device.screenshot())
  }
  async function reveal(
    device: Device,
    messageId: string,
    direction: 'up' | 'down'
  ): Promise<void> {
    await evaluate(
      device,
      `const pane=document.querySelector('[data-testid="chat-message-pane"]');const history=[...pane.querySelectorAll('div')].find(x=>getComputedStyle(x).overflowY==='auto');if(!history)throw new Error('History scroller missing');const delta=${direction === 'up' ? -800 : 800};for(let n=0;n<120;n++){history.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,deltaY:delta}));const row=document.querySelector(${scriptLiteral(row(messageId))});if(row){row.scrollIntoView({block:'center'});await new Promise(r=>setTimeout(r,300));const target=document.querySelector(${scriptLiteral(row(messageId))});if(target){const box=target.getBoundingClientRect(),view=history.getBoundingClientRect();if(box.top>=view.top&&box.bottom<=view.bottom)return true}}else{history.scrollTop=Math.min(history.scrollHeight,Math.max(0,history.scrollTop+delta));history.dispatchEvent(new Event('scroll'))}await new Promise(r=>setTimeout(r,100))}throw new Error('Requested reply fixture bubble did not become visible');`
    )
  }
  async function shared(
    device: Device,
    results: CaseResult[],
    sharedFixture: () => Fixture
  ): Promise<void> {
    const fixture = sharedFixture()
    assert(
      fixture.fillerCount >= 100,
      'Shared fixture must include more than one history page'
    )
    await coldOpen(device, fixture)
    const before = await state(device, fixture)
    assert.equal(
      before.original,
      false,
      'Old original must actually be absent before paging'
    )
    assert(
      before.label === 'Jump to the earlier message this replies to',
      'Unloaded original must not expose the cached snippet'
    )
    const wire = await evaluate<Array<{ id: string; seq: number }>>(
      device,
      `const list=await (await fetch(${scriptLiteral(chat.api + '/chat/conversations')},{credentials:'include'})).json();const current=list.find(chat=>chat.id===${scriptLiteral(fixture.conversationId)});if(!current)throw new Error('Owned shared conversation unavailable');const r=await fetch(${scriptLiteral(chat.api + '/chat/conversations/' + fixture.conversationId + '/messages?limit=100&before=')}+(current.lastSeq+1),{credentials:'include'});if(!r.ok)throw new Error('Own encrypted metadata unavailable');const rows=await r.json();if(JSON.stringify(rows).includes(${scriptLiteral(fixture.originalBody)}))throw new Error('Plaintext appeared in encrypted wire');return JSON.stringify(rows.map(row=>({id:row.id,seq:row.seq})));`
    )
    assert(
      !wire.some(entry => entry.id === fixture.originalId),
      'Original must lie beyond the current raw page'
    )
    await device.blockNetwork({
      patterns: [
        `*api/v1/chat/conversations/${fixture.conversationId}/messages*before=*`
      ]
    })
    try {
      await device.tapOn({ css: quote(fixture.replyId) })
      let failed = await state(device, fixture)
      for (
        let attempt = 0;
        attempt < 20 && failed.errors <= before.errors;
        attempt += 1
      ) {
        await new Promise(resolve => setTimeout(resolve, 100))
        failed = await state(device, fixture)
      }
      assert(
        failed.errors > before.errors,
        'Failed history request must present explicit feedback'
      )
      assert.equal(
        failed.original,
        false,
        'Failed history must not invent an original'
      )
      assert(
        Math.abs(failed.top - before.top) <= 2,
        'Failed paging must leave the reading position unchanged'
      )
      results.push({
        case: 'history failure',
        pass: true,
        before: before.top,
        after: failed.top
      })
      await capture(device, 'reply-history-failure')
    } finally {
      await device.clearNetworkMocks()
    }
    await coldOpen(device, fixture)
    await device.tapOn({ css: quote(fixture.replyId) })
    await device.assertVisible({ css: row(fixture.originalId), timeout: 45000 })
    const excerpt =
      Array.from(fixture.originalBody).slice(0, 200).join('') +
      (Array.from(fixture.originalBody).length > 200 ? '…' : '')
    const visibleScript = `const original=document.querySelector(${scriptLiteral(row(fixture.originalId))});const rect=original?.getBoundingClientRect();return JSON.stringify(rect!=null&&rect.top>=0&&rect.top<innerHeight);`
    let visible = await evaluate<boolean>(device, visibleScript)
    for (let attempt = 0; attempt < 30 && !visible; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 100))
      visible = await evaluate(device, visibleScript)
    }
    if (!visible) {
      const geometry = await evaluate<object>(
        device,
        `const original=document.querySelector(${scriptLiteral(row(fixture.originalId))});const pane=document.querySelector('[data-testid="chat-message-pane"]');const scroll=[...pane.querySelectorAll('div')].find(n=>getComputedStyle(n).overflowY==='auto');const box=original.getBoundingClientRect(),viewport=scroll.getBoundingClientRect();return JSON.stringify({original:{top:box.top,bottom:box.bottom,height:box.height},viewport:{top:viewport.top,bottom:viewport.bottom,height:viewport.height},scrollTop:scroll.scrollTop,scrollHeight:scroll.scrollHeight,windowScrollY:scrollY,errors:(document.body.textContent.match(/Message unavailable/g)||[]).length});`
      )
      results.push({ case: 'old original jump', pass: false, geometry })
      await capture(device, 'reply-history-jump-failure')
    }
    assert(visible, 'Jump must bring the actual old original into view')
    results.push({ case: 'old original jump', pass: true })
    await capture(device, 'reply-old-original-jump')
    // A virtual history can unmount the reply once its distant original is
    // visible. Read each bubble while it is actually in the viewport.
    await reveal(device, fixture.replyId, 'down')
    const resolved = await evaluate<{
      label: string
      quoteCount: number
      bold: boolean
    }>(
      device,
      `const post=document.querySelector(${scriptLiteral(row(fixture.replyId))});const target=post.querySelector('[aria-label^="Jump to message from "]');const sender=[...(target?.querySelectorAll('*')||[])].find(n=>n.childElementCount===0&&n.textContent==='You');return JSON.stringify({label:target?.getAttribute('aria-label')||'',quoteCount:post.querySelectorAll('[aria-label^="Jump to message from "]').length,bold:sender!=null&&Number(getComputedStyle(sender).fontWeight)>=600});`
    )
    assert(
      resolved.label.includes(`You: ${excerpt}`),
      'Accessible quote must resolve current original and 200-code-point excerpt'
    )
    assert.equal(resolved.quoteCount, 1, 'Quote must use one inset')
    assert(resolved.bold, 'Resolved sender must be bold')
    results.push({
      case: 'authoritative long self quote',
      pass: true,
      rawPageSize: wire.length
    })
    await evaluate(
      device,
      `const pane=document.querySelector('[data-testid="chat-message-pane"]');const scroll=[...pane.querySelectorAll('div')].find(n=>getComputedStyle(n).overflowY==='auto');scroll.dispatchEvent(new WheelEvent('wheel',{bubbles:true,deltaY:1}));document.querySelector(${scriptLiteral(row(fixture.replyId))}).scrollIntoView({block:'center'});await new Promise(r=>setTimeout(r,400));const quote=document.querySelector(${scriptLiteral(quote(fixture.replyId))}),box=quote.getBoundingClientRect(),view=scroll.getBoundingClientRect();if(box.top<view.top||box.bottom>view.bottom)throw new Error('Long quote evidence must actually be visible');return true;`
    )
    await capture(device, 'reply-long-self-resolved')
    await reveal(device, fixture.attachmentReplyId, 'up')
    await evaluate(
      device,
      `const pane=document.querySelector('[data-testid="chat-message-pane"]');const scroll=[...pane.querySelectorAll('div')].find(n=>getComputedStyle(n).overflowY==='auto');scroll.dispatchEvent(new WheelEvent('wheel',{bubbles:true,deltaY:1}));document.querySelector(${scriptLiteral(row(fixture.attachmentReplyId))}).scrollIntoView({block:'center'});await new Promise(r=>setTimeout(r,400));const quote=document.querySelector(${scriptLiteral(quote(fixture.attachmentReplyId))}),box=quote.getBoundingClientRect(),view=scroll.getBoundingClientRect();if(box.top<view.top||box.bottom>view.bottom)throw new Error('Attachment quote evidence must actually be visible');return true;`
    )
    const attachment = await evaluate<{ label: string; quoteCount: number }>(
      device,
      `const row=document.querySelector(${scriptLiteral(row(fixture.attachmentReplyId))});return JSON.stringify({label:row.querySelector('[aria-label^="Jump to message from "]')?.getAttribute('aria-label')||'',quoteCount:row.querySelectorAll('[aria-label^="Jump to message from "]').length});`
    )
    assert(
      attachment.label.includes(fixture.fileName),
      'Attachment-only quote must use its decrypted filename'
    )
    assert.equal(attachment.quoteCount, 1)
    results.push({ case: 'attachment quote', pass: true })
    await capture(device, 'reply-attachment')
  }
  interface Envelope {
    id: string
    kind: string
    seq: number
    senderUserId: string
  }
  async function envelopes(device: Device, id: string): Promise<Envelope[]> {
    const url = JSON.stringify(
      chat.api + '/chat/conversations/' + id + '/messages'
    )
    return await evaluate(
      device,
      `
        const endpoint = new URL(${url}, location.href);
        const rows = [];
        let after = 0;
        for (;;) {
          endpoint.searchParams.set('after', String(after));
          const response = await fetch(endpoint, {credentials: 'include'});
          if (!response.ok) throw new Error('Own message metadata unavailable');
          const page = await response.json();
          if (page.length === 0) break;
          const last = page[page.length - 1].seq;
          if (!Number.isSafeInteger(last) || last <= after) throw new Error('Message page did not advance');
          rows.push(...page.map(({id, kind, seq, senderUserId}) => ({id, kind, seq, senderUserId})));
          after = last;
        }
        return JSON.stringify(rows);
      `
    )
  }
  async function sent(
    device: Device,
    id: string,
    before: Envelope[]
  ): Promise<string> {
    let rows: Envelope[] = []
    for (let attempt = 0; attempt < 40; attempt += 1) {
      rows = await envelopes(device, id)
      const added = rows.filter(
        entry =>
          entry.kind === 'post' && !before.some(old => old.id === entry.id)
      )
      if (added.length > 0) {
        assert.equal(added.length, 1, 'One normal Send must create one post')
        await device.assertVisible({ css: row(added[0].id), timeout: 20000 })
        return added[0].id
      }
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    throw new Error('Normal GUI Send did not produce a post')
  }
  async function send(
    device: Device,
    id: string,
    body: string
  ): Promise<string> {
    const before = await envelopes(device, id)
    await device.tapOn({ css: '[data-testid="chat-composer"]' })
    await device.inputText({ text: body })
    await device.tapOn({ css: '[aria-label="Send"]', timeout: 10000 })
    return await sent(device, id, before)
  }
  /**
   * The draft, read once what should have gone has: a chip that leaves is
   * drawn a moment longer, so up to a second is given to `leaving`, a
   * condition on the `state` read.
   */
  function composerOnce(leaving: string): string {
    return `const read=()=>({text:document.querySelector('[data-testid="chat-composer"]').value,file:!!document.querySelector('[aria-label="Remove reply-draft.txt"]'),reply:!!document.querySelector('[aria-label="Cancel reply"]')});let state=read();for(const until=Date.now()+1000;(${leaving})&&Date.now()<until;state=read())await new Promise(r=>setTimeout(r,50));return JSON.stringify(state);`
  }
  async function reply(device: Device, id: string): Promise<void> {
    await device.tapOn({ css: row(id) })
    await device.tapOn({
      css: `${row(id)} [aria-label="Reply"]`,
      timeout: 10000
    })
    await device.assertVisible({ text: 'Cancel reply', timeout: 10000 })
  }
  async function more(device: Device, id: string): Promise<void> {
    await device.tapOn({ css: row(id) })
    await device.tapOn({
      css: `${row(id)} [aria-label="More message actions"]`,
      timeout: 10000
    })
  }
  async function small(
    device: Device,
    results: CaseResult[],
    peerId: string,
    sharedId: string,
    protectedConversation: string
  ): Promise<string> {
    await device.openLink({ link: `${chat.origin}/chat` })
    await device.assertVisible({ text: 'New message', timeout: 20000 })
    const candidate = await evaluate<{
      userId: string
      shortName: string
    } | null>(
      device,
      `const r=await fetch(${scriptLiteral(chat.api + '/chat/dm-candidates?q=')},{credentials:'include'});if(!r.ok)throw new Error('Own candidate metadata unavailable');const person=(await r.json()).find(person=>person.userId===${scriptLiteral(peerId)});return JSON.stringify(person?{userId:person.userId,shortName:person.shortName}:null);`
    )
    assert(
      candidate != null,
      'Assigned adult peer must be a normal eligible candidate'
    )
    await device.tapOn({ text: 'New message' })
    await device.tapOn({
      css: `[role="button"][aria-label=${JSON.stringify('Pick ' + candidate.shortName)}]`,
      timeout: 20000
    })
    await device.tapOn({ text: 'Start conversation' })
    await device.assertVisible({
      css: '[data-testid="chat-composer"]',
      timeout: 20000
    })
    // A new DM asks about notifications once per person per browser.
    await dismissNotificationAskOn(device)
    const id = await evaluate<string>(
      device,
      `const parts=location.pathname.split('/');if(parts[1]!=='chat'||!parts[2]?.startsWith('cnv_'))throw new Error('Normal DM route missing');return JSON.stringify(parts[2]);`
    )
    assert.notEqual(
      id,
      sharedId,
      'Destructive cases must stay outside the shared history fixture'
    )
    assert.notEqual(
      id,
      protectedConversation,
      'Original baseline room is protected'
    )
    const originalBody = `Disposable reply original ${Date.now()}`
    const originalId = await send(device, id, originalBody)
    writeFileSync(
      ctx.artifact('small-fixture.json'),
      `${JSON.stringify({ conversationId: id, originalId, originalBody, peerLabel: candidate.shortName }, null, 2)}\n`
    )
    await reply(device, originalId)
    await device.tapOn({ css: '[data-testid="chat-composer"]' })
    await device.inputText({ text: 'A retained draft' })
    await evaluate(
      device,
      `const transfer=new DataTransfer();transfer.items.add(new File(['Fixture notes'],'reply-draft.txt',{type:'text/plain'}));document.querySelector('[data-testid="chat-drop-target"]').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));return true;`
    )
    await device.assertVisible({
      text: 'Remove reply-draft.txt',
      timeout: 10000
    })
    await device.tapOn({ css: '[aria-label="Cancel reply"]', timeout: 10000 })
    const retained = await evaluate<{
      text: string
      file: boolean
      reply: boolean
    }>(device, composerOnce('state.reply'))
    assert.equal(retained.text, 'A retained draft')
    assert.equal(retained.file, true)
    assert.equal(retained.reply, false)
    results.push({ case: 'reply cancel retains draft and file', pass: true })
    await reply(device, originalId)
    const before = await envelopes(device, id)
    await device.blockNetwork({
      patterns: [`*api/v1/chat/conversations/${id}/messages*`]
    })
    try {
      await device.tapOn({ css: '[aria-label="Send"]', timeout: 10000 })
      await device.assertVisible({
        text: 'That did not send. Try again.',
        timeout: 20000
      })
      const failed = await evaluate<{
        text: string
        file: boolean
        reply: boolean
      }>(
        device,
        `return JSON.stringify({text:document.querySelector('[data-testid="chat-composer"]').value,file:!!document.querySelector('[aria-label="Remove reply-draft.txt"]'),reply:!!document.querySelector('[aria-label="Cancel reply"]')});`
      )
      assert.equal(failed.text, 'A retained draft')
      assert.equal(failed.file, true)
      assert.equal(failed.reply, true)
    } finally {
      await device.clearNetworkMocks()
    }
    assert.equal(
      (await envelopes(device, id)).length,
      before.length,
      'Blocked normal request must not reach the server'
    )
    await device.tapOn({ css: '[aria-label="Send"]', timeout: 10000 })
    const replyId = await sent(device, id, before)
    const clean = await evaluate<{
      text: string
      file: boolean
      reply: boolean
    }>(device, composerOnce('state.file||state.reply'))
    assert.equal(clean.text, '')
    assert.equal(clean.file, false)
    assert.equal(clean.reply, false)
    results.push({
      case: 'failed send retention and exact single retry',
      pass: true
    })
    await reply(device, replyId)
    const nestedId = await send(device, id, 'Reply to the reply itself')
    const nested = await evaluate<{ label: string; count: number }>(
      device,
      `const target=document.querySelector(${scriptLiteral(row(nestedId))});return JSON.stringify({label:target.querySelector('[aria-label^="Jump to message from "]')?.getAttribute('aria-label')||'',count:target.querySelectorAll('[aria-label^="Jump to message from "]').length});`
    )
    assert.equal(nested.count, 1)
    assert(nested.label.includes('A retained draft'))
    assert(
      !nested.label.includes(originalBody),
      'Reply-to-reply must not nest the earlier original'
    )
    results.push({
      case: 'reply to reply uses own content without nested quote',
      pass: true
    })
    await more(device, originalId)
    await device.tapOn({ text: 'Pin' })
    const pinScript = `const r=await fetch(${scriptLiteral(chat.api + '/chat/conversations/')}+${scriptLiteral(id)}+'/pins',{credentials:'include'});if(!r.ok)throw new Error('Own pin metadata unavailable');return JSON.stringify(await r.json());`
    let pins = await evaluate<Array<{ messageId: string }>>(device, pinScript)
    for (
      let attempt = 0;
      attempt < 30 && !pins.some(pin => pin.messageId === originalId);
      attempt += 1
    ) {
      await new Promise(resolve => setTimeout(resolve, 100))
      pins = await evaluate(device, pinScript)
    }
    assert(
      pins.some(pin => pin.messageId === originalId),
      'Normal Pin must finish before its deletion test'
    )
    await more(device, originalId)
    await device.tapOn({ text: 'Delete' })
    await device.assertVisible({
      text: 'This message will be removed for everyone.',
      timeout: 10000
    })
    await pageQuestionAtRest(device)
    await device.tapOn({ text: 'Delete' })
    let deleted = ''
    for (let attempt = 0; attempt < 30; attempt += 1) {
      deleted = await evaluate(
        device,
        `return JSON.stringify(document.querySelector(${scriptLiteral(quote(replyId))})?.getAttribute('aria-label')||'');`
      )
      if (deleted.includes('Message deleted')) break
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    assert(
      deleted.includes('Message deleted'),
      'The actual deleted quote must expose its safe placeholder'
    )
    assert(
      !deleted.includes(originalBody),
      'Deleted quote must not retain a cached snippet'
    )
    // The page shows it deleted as it asks; the server's answer comes after.
    const pinned = async (): Promise<boolean> =>
      (await evaluate<Array<{ messageId: string }>>(device, pinScript)).some(
        pin => pin.messageId === originalId
      )
    for (let attempt = 0; attempt < 30 && (await pinned()); attempt += 1)
      await new Promise(resolve => setTimeout(resolve, 100))
    assert(!(await pinned()), 'Deletion must purge the personal pin')
    results.push({
      case: 'own deletion placeholder and pin purge',
      pass: true,
      conversationId: id,
      originalId,
      replyId,
      nestedId
    })
    await capture(device, 'reply-own-deleted-placeholder')
    return id
  }
  async function paging(
    device: Device,
    results: CaseResult[],
    sharedFixture: () => Fixture,
    smallFixture: () => { conversationId: string; peerLabel: string }
  ): Promise<void> {
    const fixture = sharedFixture()
    await coldOpen(device, fixture)
    const before = await state(device, fixture)
    assert.equal(before.original, false)
    await device.mockNetwork({
      url: `*api/v1/chat/conversations/${fixture.conversationId}/messages*before=*`,
      method: 'GET',
      response: {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
        body: '[]'
      }
    })
    try {
      await device.tapOn({ css: quote(fixture.replyId) })
      let exhausted = await state(device, fixture)
      for (
        let attempt = 0;
        attempt < 30 && exhausted.errors <= before.errors;
        attempt += 1
      ) {
        await new Promise(resolve => setTimeout(resolve, 100))
        exhausted = await state(device, fixture)
      }
      assert(
        exhausted.errors > before.errors,
        'Exhausted history must give explicit feedback'
      )
      assert.equal(exhausted.original, false)
      // An empty page ends history and drops the "Load earlier messages"
      // header above every row, so scrollTop falls by its height while the
      // reader stays put: compare the reply's place in the viewport instead,
      // once the failed jump's anchor restoration has had its frame.
      const kept = (): boolean =>
        before.rowY != null &&
        exhausted.rowY != null &&
        Math.abs(exhausted.rowY - before.rowY) <= 2
      for (let attempt = 0; attempt < 10 && !kept(); attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 100))
        exhausted = await state(device, fixture)
      }
      assert(
        kept(),
        `Exhausted paging must keep reading position (${before.rowY} -> ${exhausted.rowY}; scrollTop ${before.top} -> ${exhausted.top})`
      )
      assert.equal(
        exhausted.label,
        'Jump to the earlier message this replies to'
      )
      results.push({
        case: 'scoped empty-page exhaustion',
        pass: true,
        protocolMock: true
      })
      await capture(device, 'reply-history-exhausted')
    } finally {
      await device.clearNetworkMocks()
    }
    await coldOpen(device, fixture)
    const target = smallFixture()
    assert(target.peerLabel !== '', 'Private small-room peer label is required')
    // The row by its conversation's id: its name is the peer's and then the
    // latest message, so the peer's name alone no longer names it.
    const nextRow = `[data-testid="chat-list-pane"] ${chatRowById(target.conversationId)}`
    await evaluate<{ label: string }>(
      device,
      `const row=document.querySelector(${scriptLiteral(nextRow)});if(!row)throw new Error('Allocated small-room row must be visible');const label=row.getAttribute('aria-label')||'';if(label!==${scriptLiteral(target.peerLabel)}&&!label.startsWith(${scriptLiteral(target.peerLabel + ', ')}))throw new Error('Allocated small-room row must be named by its peer');return JSON.stringify({label});`
    )
    await device.setNetworkConditions({
      latency: 1500,
      downloadSpeed: -1,
      uploadSpeed: -1
    })
    try {
      await evaluate(
        device,
        `document.querySelector(${scriptLiteral(quote(fixture.replyId))}).click();return true;`
      )
      await device.tapOn({ css: nextRow })
      await new Promise(resolve => setTimeout(resolve, 1800))
      const cancelled = await evaluate<{
        selected: boolean
        oldOriginal: boolean
        feedback: boolean
      }>(
        device,
        `return JSON.stringify({selected:location.pathname.includes(${scriptLiteral(target.conversationId)}),oldOriginal:!!document.querySelector(${scriptLiteral(row(fixture.originalId))}),feedback:document.querySelector('[data-testid="chat-message-pane"]')?.textContent.includes('Message unavailable')===true});`
      )
      assert.equal(cancelled.selected, true)
      assert.equal(cancelled.oldOriginal, false)
      assert.equal(
        cancelled.feedback,
        false,
        'Cancelled old jump must not place feedback into the new conversation'
      )
      results.push({
        case: 'conversation-switch cancellation',
        pass: true,
        scopedNetworkLatency: true
      })
    } finally {
      await device.setNetworkConditions({
        offline: false,
        latency: 0,
        downloadSpeed: -1,
        uploadSpeed: -1
      })
      await device.clearNetworkMocks()
    }
  }
  async function incoming(
    device: Device,
    results: CaseResult[],
    userId: string,
    create: boolean,
    fixture: IncomingFixture,
    createOutgoing: boolean
  ): Promise<void> {
    const fixturePath = ctx.artifact(
      create ? 'incoming-sender.json' : 'incoming-receiver.json'
    )
    assert.equal(userId, create ? fixture.senderUserId : fixture.receiverUserId)
    await device.openLink({
      link: `${chat.origin}/chat/${fixture.conversationId}`
    })
    await device.assertVisible({ css: row(fixture.targetId), timeout: 45000 })
    const existing = await envelopes(device, fixture.conversationId)
    assert.equal(
      existing.find(entry => entry.id === fixture.targetId)?.senderUserId,
      fixture.receiverUserId,
      'The incoming quote must target the receiving actor’s own post'
    )
    if (create) {
      assert(
        fixture.attemptedSend !== true && fixture.incomingId == null,
        'Do not duplicate an attempted fixture Send'
      )
      await reply(device, fixture.targetId)
      fixture.incomingBody = 'Incoming reply notes'
      fixture.attemptedSend = true
      writeFileSync(fixturePath, `${JSON.stringify(fixture, null, 2)}\n`)
      fixture.incomingId = await send(
        device,
        fixture.conversationId,
        fixture.incomingBody
      )
      writeFileSync(fixturePath, `${JSON.stringify(fixture, null, 2)}\n`)
      assert.equal(
        (await envelopes(device, fixture.conversationId)).find(
          entry => entry.id === fixture.incomingId
        )?.senderUserId,
        fixture.senderUserId,
        'The normal encrypted post must belong to the other actor'
      )
      results.push({
        case: 'one normal other-actor reply setup',
        pass: true,
        incomingId: fixture.incomingId
      })
      await capture(device, 'reply-incoming-sender')
      return
    }
    assert(
      fixture.incomingId != null && fixture.incomingBody != null,
      'Verified other-actor post required'
    )
    await device.assertVisible({ css: row(fixture.incomingId), timeout: 45000 })
    const current = await evaluate<{
      label: string
      bodyVisible: boolean
      quoteCount: number
      sender: string
      bold: boolean
      width: number
      quoteInside: boolean
    }>(
      device,
      `const post=document.querySelector(${scriptLiteral(row(fixture.incomingId))});const target=post.querySelector('[aria-label^="Jump to message from "]');const name=target.firstElementChild;const box=post.getBoundingClientRect(),inset=target.getBoundingClientRect();return JSON.stringify({label:target.getAttribute('aria-label'),bodyVisible:post.textContent.includes(${scriptLiteral(fixture.incomingBody)}),quoteCount:post.querySelectorAll('[aria-label^="Jump to message from "]').length,sender:name.textContent,bold:Number(getComputedStyle(name).fontWeight)>=600,width:innerWidth,quoteInside:inset.left>=box.left&&inset.right<=box.right&&inset.top>=box.top&&inset.bottom<=box.bottom});`
    )
    assert.equal(
      current.label,
      `Jump to message from You: ${fixture.targetBody}`
    )
    assert.equal(current.sender, 'You')
    assert.equal(current.bold, true)
    assert.equal(current.bodyVisible, true)
    assert.equal(current.quoteCount, 1)
    assert.equal(
      current.quoteInside,
      true,
      'The single inset must fit its incoming bubble'
    )
    assert(
      !current.label.includes(fixture.targetEarlierBody),
      'An incoming reply-to-reply must use the target body without nesting its earlier quote'
    )
    assert.equal(
      (await envelopes(device, fixture.conversationId)).find(
        entry => entry.id === fixture.incomingId
      )?.senderUserId,
      fixture.senderUserId
    )
    results.push({
      case: 'incoming reply resolves receiving actor as You without nesting an earlier quote',
      pass: true,
      width: current.width,
      incomingId: fixture.incomingId
    })
    await capture(device, 'reply-incoming-receiver')
    if (createOutgoing) {
      assert(
        fixture.attemptedOutgoingSend !== true && fixture.outgoingId == null,
        'Do not duplicate an attempted outgoing fixture Send'
      )
      const author = await evaluate<{ shortName: string } | null>(
        device,
        `const r=await fetch(${scriptLiteral(chat.api + '/chat/conversations/' + fixture.conversationId + '/members')},{credentials:'include'});if(!r.ok)throw new Error('Current author metadata unavailable');const author=(await r.json()).find(member=>member.userId===${scriptLiteral(fixture.senderUserId)});return JSON.stringify(author?{shortName:author.shortName}:null);`
      )
      assert(author != null, 'The other actor must remain an accessible member')
      fixture.outgoingSenderName = author.shortName
      await reply(device, fixture.incomingId)
      fixture.outgoingBody = 'Outgoing reply notes'
      fixture.attemptedOutgoingSend = true
      writeFileSync(fixturePath, `${JSON.stringify(fixture, null, 2)}\n`)
      fixture.outgoingId = await send(
        device,
        fixture.conversationId,
        fixture.outgoingBody
      )
      writeFileSync(fixturePath, `${JSON.stringify(fixture, null, 2)}\n`)
    }
    assert(
      fixture.outgoingId != null && fixture.outgoingSenderName != null,
      'The verified outgoing reply to the other actor is required'
    )
    await device.assertVisible({ css: row(fixture.outgoingId), timeout: 45000 })
    const outgoing = await evaluate<{
      label: string
      quoteCount: number
      sender: string
      bold: boolean
      quoteInside: boolean
    }>(
      device,
      `const post=document.querySelector(${scriptLiteral(row(fixture.outgoingId))});const target=post.querySelector('[aria-label^="Jump to message from "]');const name=target.firstElementChild;const box=post.getBoundingClientRect(),inset=target.getBoundingClientRect();return JSON.stringify({label:target.getAttribute('aria-label'),quoteCount:post.querySelectorAll('[aria-label^="Jump to message from "]').length,sender:name.textContent,bold:Number(getComputedStyle(name).fontWeight)>=600,quoteInside:inset.left>=box.left&&inset.right<=box.right&&inset.top>=box.top&&inset.bottom<=box.bottom});`
    )
    assert.equal(
      outgoing.label,
      `Jump to message from ${fixture.outgoingSenderName}: ${fixture.incomingBody}`
    )
    assert.equal(outgoing.sender, fixture.outgoingSenderName)
    assert.notEqual(outgoing.sender, 'You')
    assert.equal(outgoing.bold, true)
    assert.equal(outgoing.quoteCount, 1)
    assert.equal(outgoing.quoteInside, true)
    assert(
      !outgoing.label.includes(fixture.targetBody),
      'An outgoing reply must quote only the other actor’s own body'
    )
    assert.equal(
      (await envelopes(device, fixture.conversationId)).find(
        entry => entry.id === fixture.outgoingId
      )?.senderUserId,
      fixture.receiverUserId
    )
    results.push({
      case: 'outgoing reply names the other actor and quotes only that actor’s body',
      pass: true,
      width: current.width,
      outgoingId: fixture.outgoingId
    })
    await capture(device, 'reply-outgoing-other')
  }
  return {
    evaluate,
    row,
    quote,
    coldOpen,
    state,
    capture,
    reveal,
    shared,
    envelopes,
    sent,
    send,
    reply,
    more,
    small,
    paging,
    incoming
  }
}
