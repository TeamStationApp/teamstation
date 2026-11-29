import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  CHAT_COVERS,
  dismissNotificationAskOn,
  membersFixture,
  openWeb,
  picture,
  WEB_SURFACE,
  webChat
} from './webChat'

/**
 * Returning from a conversation's information page keeps the list's rows
 * where they were even when the refresh is slow; a metadata update leaves
 * the menu's keyboard focus where it was; a failed pin says so, reachably,
 * and closes the menu.
 */
async function infoReturnFocusAndPinFailure(
  ctx: HarnessContext,
  narrow: boolean
): Promise<void> {
  const chat = await webChat(ctx)
  try {
    const fixture = await membersFixture(chat)
    // A list long enough to scroll: twenty more rooms of the coach's with
    // Harper and Hugo.
    const coach = await chat.provider('Hc')
    await chat.provider('Ha')
    const rooms = new Set<string>()
    for (let index = 0; index < 20; index++) {
      const room = await coach.client.createDm([
        chat.people.Ha.userId,
        chat.people.Hs.userId
      ])
      assert.notEqual(room.id, fixture.conversationId)
      assert(!rooms.has(room.id), 'Distinct list rows are required')
      rooms.add(room.id)
    }
    const conversation = fixture.conversationId
    const message = fixture.originalId
    const row = `[data-testid="chat-message-${message}"]`
    const path = chat.api + '/chat/conversations/' + conversation
    const read = async <T>(script: string): Promise<T> => {
      const result = (await m.evalBrowserScript({ script })) as {
        data: unknown
      }
      return (
        typeof result.data === 'string' ? JSON.parse(result.data) : result.data
      ) as T
    }
    interface ListReadingGeometry {
      offset: number
      content: number
      height: number
      width: number
      sampledAt: number
      rows: Array<{
        id: string
        top: number
        height: number
        absoluteTop: number
      }>
    }
    const geometryScript = `const pane=document.querySelector('[data-testid="chat-list-pane"]');const scroll=pane&&[...pane.querySelectorAll('div')].find(x=>['auto','scroll'].includes(getComputedStyle(x).overflowY));if(!scroll||scroll.clientHeight<=0)return null;const box=scroll.getBoundingClientRect();const rows=[...scroll.querySelectorAll('[data-testid^="chat-conversation-cnv_"]')].map(row=>{const r=row.getBoundingClientRect();return{id:row.getAttribute('data-testid').slice('chat-conversation-'.length),top:r.top-box.top,height:r.height,absoluteTop:r.top-box.top+scroll.scrollTop,bottom:r.bottom-box.top}}).filter(row=>row.top>=2&&row.bottom<=box.height-2);return{offset:scroll.scrollTop,content:scroll.scrollHeight,height:scroll.clientHeight,width:scroll.clientWidth,sampledAt:Date.now(),rows}`
    const sampleReading = async (): Promise<ListReadingGeometry> =>
      await read(`return JSON.stringify((()=>{${geometryScript}})())`)
    let previousMuted: boolean | undefined
    const preference = async (muted: boolean): Promise<void> => {
      await read(
        `const r=await fetch(${scriptLiteral(path + '/preferences')},{method:'PATCH',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({muted:${muted}})});if(!r.ok)throw new Error('Normal personal preference unavailable');return true`
      )
    }
    const { m } = await openWeb(
      ctx,
      chat,
      narrow ? 'Hs' : 'Hc',
      narrow ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
      '/chat/' + conversation
    )
    try {
      await m.openLink({ link: chat.origin + '/chat/' + conversation })
      await m.assertVisible({ css: row, timeout: 60000 })
      previousMuted = await read<boolean>(
        `const r=await fetch(${scriptLiteral(chat.api + '/chat/conversations')},{credentials:'include'});const chat=(await r.json()).find(x=>x.id===${scriptLiteral(conversation)});if(!chat)throw new Error('Fixture room missing');return JSON.stringify(chat.preferences.muted)`
      )
      if (narrow) await m.tapOn({ text: 'Back' })
      // Narrow, Back shows the list pane (display: none under an open
      // conversation) on the app's own time: wait for its scroller to fill.
      let offset = await read<number>(
        `let scroll=null;for(let n=0;n<120&&!scroll;n++){const pane=document.querySelector('[data-testid="chat-list-pane"]');const found=pane&&getComputedStyle(pane).display!=='none'?[...pane.querySelectorAll('div')].find(x=>['auto','scroll'].includes(getComputedStyle(x).overflowY)):null;if(found&&found.scrollHeight>found.clientHeight+30)scroll=found;else await new Promise(r=>setTimeout(r,250))}if(!scroll)throw new Error('Populated list lacks reading geometry');window.chatUiReviewList=scroll;scroll.dispatchEvent(new WheelEvent('wheel',{bubbles:true,deltaY:120}));scroll.scrollTop=Math.min(120,scroll.scrollHeight-scroll.clientHeight);scroll.dispatchEvent(new Event('scroll',{bubbles:true}));await new Promise(r=>setTimeout(r,200));return JSON.stringify(scroll.scrollTop)`
      )
      let beforeReading: ListReadingGeometry
      if (narrow) {
        offset = await read<number>(
          `const row=document.querySelector('[data-testid="chat-conversation-${conversation}"]');const scroll=window.chatUiReviewList;row.scrollIntoView({block:'center'});await new Promise(r=>setTimeout(r,200));const r=row.getBoundingClientRect(),s=scroll.getBoundingClientRect();if(r.top<s.top||r.bottom>s.bottom)throw new Error('Selected row must be visible before navigation');return JSON.stringify(scroll.scrollTop)`
        )
        beforeReading = await sampleReading()
        await m.tapOn({
          css: `[data-testid="chat-conversation-${conversation}"]`
        })
        await dismissNotificationAskOn(m)
      } else beforeReading = await sampleReading()
      beforeReading.rows = beforeReading.rows.slice(0, 2)
      assert(
        beforeReading.rows.length === 2,
        'Two full identified reading rows are required'
      )
      // The conversation's title opens its members (develop 2bc27808d).
      await m.tapOn({ css: '[data-testid="chat-conversation-identity"]' })
      // The title opens the conversation's information page (develop
      // 3757c207d), a moment after the press: a real click navigates on the
      // app's own time, as maestro-d 3.2.0's does.
      let atInfo = false
      for (let tries = 0; tries < 40 && !atInfo; tries++) {
        atInfo = await read<boolean>(
          'return JSON.stringify(location.pathname.endsWith("/info"))'
        )
        if (!atInfo) await new Promise(resolve => setTimeout(resolve, 250))
      }
      assert(atInfo, 'Info must navigate outside the workspace')
      await m.assertVisible({ css: '[data-testid="chat-info-members"]' })
      await m.setNetworkConditions({
        latency: 1200,
        downloadSpeed: -1,
        uploadSpeed: -1
      })
      await m.tapOn({ text: 'Back' })
      if (narrow) await m.tapOn({ text: 'Back' })
      const returned = await read<{
        geometry: ListReadingGeometry | null
        matched: boolean
        unchangedGeometry: boolean
      }>(
        `const before=${scriptLiteral(beforeReading)};const sample=()=>{${geometryScript}};const matches=value=>value&&before.rows.every(row=>{const now=value.rows.find(candidate=>candidate.id===row.id);return now&&Math.abs(now.top-row.top)<=2&&Math.abs(now.height-row.height)<=2});let geometry=null;for(let n=0;n<300;n++){geometry=sample();if(matches(geometry)){await new Promise(r=>setTimeout(r,1400));geometry=sample();break}await new Promise(r=>setTimeout(r,100))}const unchangedGeometry=geometry&&geometry.height===before.height&&geometry.width===before.width&&geometry.content===before.content&&before.rows.every(row=>{const now=geometry.rows.find(candidate=>candidate.id===row.id);return now&&Math.abs(now.absoluteTop-row.absoluteTop)<=2&&Math.abs(now.height-row.height)<=2});return JSON.stringify({geometry,matched:!!matches(geometry),unchangedGeometry:!!unchangedGeometry})`
      )
      // Keep the retained settled identities and geometry even when the assertion
      // fails; duplicate titles and a numeric offset cannot identify the reader.
      writeFileSync(
        ctx.artifact(
          `${narrow ? 'narrow' : 'wide'}-members-reading-return.json`
        ),
        JSON.stringify(
          { listBeforeMembers: offset, before: beforeReading, after: returned },
          null,
          2
        )
      )
      await picture(
        ctx,
        m,
        `${narrow ? 'narrow' : 'wide'}-members-reading-return`
      )
      assert(
        returned.matched,
        'Members return must preserve identified rows and viewport geometry after async refresh'
      )
      if (returned.unchangedGeometry)
        assert(
          Math.abs(returned.geometry!.offset - beforeReading.offset) <= 2,
          'Unchanged measured geometry also preserves its numeric offset'
        )
      await m.setNetworkConditions({
        latency: 0,
        downloadSpeed: -1,
        uploadSpeed: -1
      })
      if (narrow) {
        await m.tapOn({
          css: `[data-testid="chat-conversation-${conversation}"]`
        })
        await dismissNotificationAskOn(m)
      }
      await m.evalBrowserScript({
        script: `const row=document.querySelector(${scriptLiteral(row)});row.scrollIntoView({block:'center'});row.dispatchEvent(new PointerEvent('pointerenter',{bubbles:false}));return true`
      })
      await m.tapOn({ css: row + ' [aria-label="More message actions"]' })
      const pinLabel = await read<string>(
        'const label=[...document.querySelectorAll("[role=\\"button\\"]")].some(x=>x.textContent.trim()==="Unpin")?"Unpin":"Pin";return JSON.stringify(label)'
      )
      for (let n = 0; n < 8; n++) {
        if (
          await read<boolean>(
            `return JSON.stringify(document.activeElement?.textContent.trim()===${scriptLiteral(pinLabel)})`
          )
        )
          break
        await m.pressKey({ key: 'Tab' })
      }
      assert(
        await read<boolean>(
          `return JSON.stringify(document.activeElement?.textContent.trim()===${scriptLiteral(pinLabel)})`
        ),
        'Keyboard focus must reach the personal pin action'
      )
      await preference(!previousMuted)
      await read(
        `for(let n=0;n<80;n++){const r=await fetch(${scriptLiteral(chat.api + '/chat/conversations')},{credentials:'include'});const chat=(await r.json()).find(x=>x.id===${scriptLiteral(conversation)});if(chat.preferences.muted===${!previousMuted}){await new Promise(r=>setTimeout(r,400));if(document.activeElement?.textContent.trim()!==${scriptLiteral(pinLabel)})throw new Error('Metadata update moved popup keyboard focus');return JSON.stringify({menuFocusSurvivesMetadataUpdate:true})}await new Promise(r=>setTimeout(r,100))}throw new Error('Preference update unavailable')`
      )
      await m.mockNetwork({
        // By path: the page calls through the web app's own origin, which is
        // not the API address the fixture names.
        url: new URL(path).pathname + '/pins/' + message,
        method: pinLabel === 'Pin' ? 'PUT' : 'DELETE',
        response: {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ error: 'Synthetic personal pin failure' })
        }
      })
      await m.pressKey({ key: 'Enter' })
      await m.assertVisible({
        text: 'Could not update this message pin. Try again.',
        timeout: 30000
      })
      await read(
        `const error=[...document.querySelectorAll('*')].find(x=>x.childElementCount===0&&x.textContent==='Could not update this message pin. Try again.');if(!error||error.closest('[aria-hidden="true"]'))throw new Error('Pin feedback hidden from accessibility');if(document.querySelector('[aria-label^="Message actions for"]'))throw new Error('Failed pin left obscuring menu');return JSON.stringify({pinFailureVisibleAndReachable:true})`
      )
      await picture(
        ctx,
        m,
        narrow
          ? 'narrow-review-pin-failure-after'
          : 'wide-review-pin-failure-after'
      )
    } finally {
      await m.clearNetworkMocks()
      await m.setNetworkConditions({
        latency: 0,
        downloadSpeed: -1,
        uploadSpeed: -1
      })
      if (previousMuted != null) await preference(previousMuted)
    }
  } finally {
    await chat.stop()
  }
}

export default defineHarness({
  id: 'messaging/web-chat/review-navigation',
  title:
    'Leaving a chat’s information page keeps the list’s reading position, and a failed pin is reported',
  kind: 'e2e',
  covers: [
    ...CHAT_COVERS,
    'src/app/chat/ChatInfoScreen.tsx',
    'src/app/chat/ChatConversationIdentity.tsx',
    'src/app/chat/MessageMenu.tsx',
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
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'info-return-focus-and-pin-failure-wide': async ctx => {
      await infoReturnFocusAndPinFailure(ctx, false)
    },
    'info-return-focus-and-pin-failure-narrow': async ctx => {
      await infoReturnFocusAndPinFailure(ctx, true)
    }
  }
})
