import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  openWeb,
  WEB_SURFACE,
  type WebChat,
  webChat,
  type WebDevice
} from './webChat'

/** The league administrator sets the SafeSport switch on the manage page. */
async function toggle(
  ctx: HarnessContext,
  chat: WebChat,
  m: WebDevice,
  desired: boolean
): Promise<void> {
  const league = chat.league

  await m.openLink({ link: chat.origin + '/leagues/' + league + '/manage' })
  await m.scrollUntilVisible({
    element: {
      css: '[aria-label="SafeSport Local Affiliated Organization"]'
    },
    direction: 'DOWN',
    centerElement: true,
    timeout: 30000
  })
  const before = (await m.evalBrowserScript({
    script: `const r=await fetch(${scriptLiteral(chat.api + '/manage/league/' + league)},{credentials:'include'});if(!r.ok)throw new Error('Owned league unavailable');return JSON.stringify((await r.json()).scope.safesportLao)`
  })) as { data: unknown }
  const value =
    typeof before.data === 'string' ? JSON.parse(before.data) : before.data
  assert.equal(typeof value, 'boolean')
  if (value !== desired) {
    await m.tapOn({
      css: '[aria-label="SafeSport Local Affiliated Organization"]'
    })
    // Turning it on asks first, since it closes direct messages that do
    // not meet the rule; turning it off saves at once.
    if (desired) {
      await m.assertVisible({ text: '^Turn On SafeSport\\?$', timeout: 10000 })
      await m.tapOn({ text: '^Turn On$' })
    }
  }
  await m.evalBrowserScript({
    script: `for(let n=0;n<100;n++){const r=await fetch(${scriptLiteral(chat.api + '/manage/league/' + league)},{credentials:'include'});if(r.ok&&(await r.json()).scope.safesportLao===${desired})return true;await new Promise(r=>setTimeout(r,50))}throw new Error('Normal league switch not saved')`
  })
  writeFileSync(
    ctx.artifact(`safesport-${desired ? 'on' : 'off'}.json`),
    JSON.stringify(
      { normalUi: true, before: value, after: desired, leagueId: league },
      null,
      2
    )
  )
}

async function safesportSwitch(
  ctx: HarnessContext,
  states: boolean[]
): Promise<void> {
  const chat = await webChat(ctx)
  try {
    const { m } = await openWeb(
      ctx,
      chat,
      'L',
      { width: 1440, height: 1000 },
      '/leagues/' + chat.league + '/manage',
      { link: false }
    )
    for (const desired of states) await toggle(ctx, chat, m, desired)
  } finally {
    await chat.stop()
  }
}

export default defineHarness({
  id: 'messaging/web-chat/safesport-switch',
  title:
    'The league’s SafeSport Local Affiliated Organization switch saves on and off from its manage page',
  kind: 'e2e',
  covers: ['src/app/screens/SafesportRow.tsx', 'src/server/routes/manage.ts'],
  stack: 'isolated',
  fixtures: ['web-chat'],
  exclusive: false,
  surfaces: WEB_SURFACE,
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 3,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'safesport-switch-on': async ctx => {
      await safesportSwitch(ctx, [true])
    },
    // Back off: the closed rooms stay closed, which the native follow-up reads.
    'safesport-switch-off': async ctx => {
      await safesportSwitch(ctx, [true, false])
    }
  }
})
