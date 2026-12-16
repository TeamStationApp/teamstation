import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import {
  CHAT_KINDS_HEADER,
  NEWER_CHAT_KINDS
} from '../../../../src/common/chatKinds'
import { asUserId } from '../../../../src/common/userId'
import type { FixtureManifest } from '../../../../src/server/dev/fixtures/accounts'
import type { MaestroDevice } from '../../../core/maestro'
import { BlockedError } from '../../../core/result'
import { signInOnAnySurface } from '../../../core/signIn'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  type ChatLinkFixture,
  providerFor
} from '../../../rigs/chat/messageLinkFixture'
import { chatLinkUi } from '../../../rigs/chat/messageLinkUi'
import { scriptLiteral } from '../../../rigs/pageScript'

/** The chat kinds header the app sends, so the list holds the division chats a header-less 1.x build is not given. */
const CHAT_KINDS = `{${scriptLiteral(CHAT_KINDS_HEADER)}:${scriptLiteral(NEWER_CHAT_KINDS.join(','))}}`

/**
 * A team's and a division's Chats section in the web app: the tab sits after
 * Stats (team) or Teams (division) and before People, lists exactly the
 * reader's chats of that scope as accessible rows with the chat icon and a
 * chevron and without the scope's own name, previews the team's latest post,
 * and each row opens its conversation and Back returns to the very section
 * it came from. The reader is Hawks' coach, whose post in the team's
 * Members chat a chat engine sends before the browser links to it.
 */

const POST = 'Practice begins at six.'

interface Section {
  name: 'team' | 'division'
  path: string
  kind: 'team' | 'division'
  id: string
}

function sections(world: FixtureManifest): Section[] {
  return [
    {
      name: 'team',
      path: `/teams/${world.ids.hawks}`,
      kind: 'team',
      id: world.ids.hawks
    },
    {
      name: 'division',
      path: `/groups/division/${world.ids.division}`,
      kind: 'division',
      id: world.ids.division
    }
  ]
}

async function read<T = unknown>(
  m: MaestroDevice,
  expression: string
): Promise<T> {
  return JSON.parse(
    (
      await m.evalBrowserScript({
        script: `return JSON.stringify(await (${expression}))`
      })
    ).data
  ) as T
}

async function waitForPath(m: MaestroDevice, target: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    if ((await read(m, 'location.pathname+location.search')) === target) return
    await delay(100)
  }
  assert.equal(await read(m, 'location.pathname+location.search'), target)
}

/** Opening a conversation asks about notifications once per person: Not Now. */
async function dismissNotificationAsk(m: MaestroDevice): Promise<void> {
  try {
    await m.assertVisible({ id: 'notification-ask-not-now', timeout: 10000 })
  } catch {
    return
  }
  // The sheet slides up: a tap while it moves can land beside the button.
  await delay(800)
  await m.tapOn({ id: 'notification-ask-not-now', timeout: 5000 })
}

async function shot(
  ctx: HarnessContext,
  m: MaestroDevice,
  name: string
): Promise<void> {
  writeFileSync(ctx.artifact(name), await m.screenshot())
}

async function clearSignInLimits(ctx: HarnessContext): Promise<void> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError('this stack has no control routes')
  await control.rateLimits({ clear: ['password', 'passwordParameters'] })
}

/**
 * Each section as it opens, before Chats is chosen, pictured: the team's
 * chats are no longer buttons above its tabs but rows of its Chats tab, so
 * its opening section shows none.
 */
async function sectionsBefore(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('chat-league')
  await clearSignInLimits(ctx)
  const web = await ctx.browser({ width: 880, height: 780 })
  const m: MaestroDevice = web.m
  try {
    await m.openLink({ link: `${ctx.stack.origin}/` })
    await signInOnAnySurface(m, world.accounts.hawksCoach)
    for (const { name, path } of sections(world)) {
      await m.openLink({ link: ctx.stack.origin + path })
      await m.assertVisible({
        text: name === 'team' ? 'Team sections' : 'Division sections',
        timeout: 15000
      })
      if (name === 'team') {
        // The opening section has drawn, so an absent chat row is not early.
        await m.assertVisible({ id: 'teamTabContent', timeout: 15000 })
        await m.assertNotVisible({
          css: '[aria-label^="Open "][aria-label$=" Members"]',
          timeout: 3000
        })
      }
      await shot(ctx, m, name + '-before.png')
    }
  } finally {
    await web.close()
  }
}

/** One section's Chats tab, as the legacy `after` phase checked it. */
async function chatsTab(
  ctx: HarnessContext,
  which: Section['name']
): Promise<void> {
  const world = await ctx.fixture('chat-league')
  await clearSignInLimits(ctx)
  const coach = world.accounts.hawksCoach
  const keysDir = join(ctx.runDir, 'chat-keys')
  mkdirSync(keysDir, { recursive: true, mode: 0o700 })
  const account = { actor: 'coach', keyFile: join(keysDir, 'coach.json') }
  const f: ChatLinkFixture = {
    origin: ctx.stack.origin,
    people: {
      coach: {
        userId: asUserId(coach.userId),
        name: coach.displayName,
        email: coach.email,
        password: coach.password
      }
    },
    keysDir,
    observer: account,
    sender: account,
    conversationId: world.ids.hawksMembers
  }
  // The team's latest post, which its section's chat list previews.
  const provider = await providerFor(f, f.observer)
  try {
    const sent = await provider.engine.sendText(f.conversationId, POST)
    assert(sent?.mine === true, 'the team post must be sent')
    // The browser opens the Members chat once and links to the provider, so
    // it reads the post.
    const { m, web, enter } = await chatLinkUi(ctx, f, provider, 'web')
    try {
      await enter()
      const section = sections(world).find(row => row.name === which)
      assert(section != null)
      const { name, path, kind, id } = section
      const target = path + '?tab=chats'
      await m.openLink({ link: ctx.stack.origin + target })
      await m.assertVisible({
        text: name === 'team' ? 'Team sections' : 'Division sections',
        timeout: 15000
      })
      await m.assertVisible({ id: 'entity-chat-list', timeout: 15000 })
      if (name === 'team') await m.assertVisible({ text: POST, timeout: 15000 })
      const tabs = await read<string[]>(
        m,
        `Array.from(document.querySelectorAll('[aria-label="${name === 'team' ? 'Team' : 'Division'} sections"] [role="tab"]')).map(x=>x.textContent)`
      )
      assert.equal(
        tabs[tabs.indexOf('Chats') - 1],
        name === 'team' ? 'Stats' : 'Teams'
      )
      if (tabs.includes('People'))
        assert.equal(tabs[tabs.indexOf('Chats') + 1], 'People')
      const expected = await read<Array<{ id: string; scopeName: string }>>(
        m,
        `(async()=>{const r=await fetch(${scriptLiteral(ctx.stack.origin + '/api/v1/chat/conversations')},{credentials:'include',headers:${CHAT_KINDS}});const chats=await r.json();return chats.filter(c=>c.scope?.type===${scriptLiteral(kind)}&&c.scope.id===${scriptLiteral(id)})})()`
      )
      const rows = await read<Array<{ id: string; text: string }>>(
        m,
        `Array.from(document.querySelectorAll('[data-testid^="entity-chat-cnv"]')).map(x=>({id:x.dataset.testid.slice('entity-chat-'.length),text:x.textContent}))`
      )
      assert.deepEqual(
        rows.map(row => row.id).sort(),
        expected.map(row => row.id).sort()
      )
      assert.equal(
        await read(
          m,
          `document.querySelectorAll('[data-testid="entity-chat-list"]').length`
        ),
        1
      )
      for (const row of rows) {
        assert(row.text.includes('chat') && row.text.includes('chevron_right'))
        const scopeName = expected.find(chat => chat.id === row.id)?.scopeName
        if (scopeName != null && scopeName !== '')
          assert(!row.text.includes(scopeName))
      }
      await shot(ctx, m, name + '-after.png')
      for (const row of rows) {
        // Let the prior section transition finish before using row coordinates.
        await delay(300)
        await m.tapOn({ css: '[data-testid="entity-chat-' + row.id + '"]' })
        await waitForPath(m, '/chat/' + row.id)
        await dismissNotificationAsk(m)
        // The embedded workspace returns directly to its originating section.
        await m.tapOn({ css: '[aria-label="Back"]' })
        await waitForPath(m, target)
        await m.assertVisible({ id: 'entity-chat-' + row.id, timeout: 10000 })
      }
    } finally {
      await web?.close()
    }
  } finally {
    provider.engine.stop()
  }
}

export default defineHarness({
  id: 'messaging/entity-chats/section-chats',
  title: "A team's and a division's Chats section lists and opens their chats",
  kind: 'e2e',
  covers: [
    'src/app/chat/ChatLinks.tsx',
    'src/app/screens/TeamScreen.tsx',
    'src/app/screens/DivisionPresentation.tsx'
  ],
  stack: 'isolated',
  fixtures: ['chat-league'],
  exclusive: false,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: [] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'sections-before': sectionsBefore,
    'team-chats': async ctx => {
      await chatsTab(ctx, 'team')
    },
    'division-chats': async ctx => {
      await chatsTab(ctx, 'division')
    }
  }
})
