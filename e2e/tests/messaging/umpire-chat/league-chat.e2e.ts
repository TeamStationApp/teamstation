import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import {
  CHAT_KINDS_HEADER,
  NEWER_CHAT_KINDS
} from '../../../../src/common/chatKinds'
import { makeId } from '../../../../src/common/ids'
import { asUserId } from '../../../../src/common/userId'
import type {
  FixtureAccount,
  FixtureManifest
} from '../../../../src/server/dev/fixtures/accounts'
import type { MaestroDevice } from '../../../core/maestro'
import { BlockedError } from '../../../core/result'
import { signInOnAnySurface } from '../../../core/signIn'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  type ChatLinkFixture,
  providerFor
} from '../../../rigs/chat/messageLinkFixture'
import { scriptLiteral } from '../../../rigs/pageScript'

/**
 * A league's umpire chat in the web app (#349): the Umpire chat pill beside
 * Leaderboard, the chat in the league's Chats and in the chat list, a league
 * administrator who is not an umpire and then grants themselves the role,
 * and the chat's members as the role and the league's settings change. The
 * `umpire-chat` world has the league managing umpires, with parents Blair
 * and Alex holding the role. Each scenario's browser is the first chat
 * device of whoever it signs in.
 */

const FIRST_POST = 'Who has the 5 pm plate?'

interface Run {
  ctx: HarnessContext
  world: FixtureManifest
  m: MaestroDevice
}

async function sql(
  ctx: HarnessContext,
  text: string,
  values: unknown[] = []
): ReturnType<NonNullable<HarnessContext['stack']['control']>['sql']> {
  const control = ctx.stack.control
  if (typeof control?.sql !== 'function')
    throw new BlockedError('this stack runs no setup SQL')
  return await control.sql(text, values)
}

function account(world: FixtureManifest, role: string): FixtureAccount {
  const found = world.accounts[role]
  assert(found != null, `the umpire-chat world has no ${role}`)
  return found
}

const api = (run: Run): string => run.ctx.stack.origin + '/api/v1'

async function read<T>(m: MaestroDevice, expression: string): Promise<T> {
  return JSON.parse(
    (
      await m.evalBrowserScript({
        script: `return JSON.stringify(await (${expression}))`
      })
    ).data
  ) as T
}

async function address(m: MaestroDevice): Promise<string> {
  return await read<string>(m, 'location.pathname + location.search')
}

/** Chat asks about notifications once per person per device: Not Now. */
async function notNow(m: MaestroDevice): Promise<void> {
  try {
    await m.assertVisible({ id: 'notification-ask-not-now', timeout: 10000 })
  } catch {
    return
  }
  await delay(800)
  await m.tapOn({ id: 'notification-ask-not-now', timeout: 5000 })
}

async function shot(run: Run, name: string): Promise<void> {
  // A sheet slides up, and a page slides across: let both land first.
  await delay(1500)
  writeFileSync(run.ctx.artifact(name), await run.m.screenshot())
}

/** A scenario's own browser, signed in as `role` through the password form. */
async function asRole(
  ctx: HarnessContext,
  role: string,
  work: (run: Run) => Promise<void>,
  world?: FixtureManifest
): Promise<void> {
  const seeded = world ?? (await ctx.fixture('umpire-chat'))
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError('this stack has no control routes')
  // Each sign-in starts the limits over, as the legacy run's own reset did.
  await control.rateLimits({ clear: ['password', 'passwordParameters'] })
  const web = await ctx.browser({ width: 1440, height: 900 })
  try {
    const run: Run = { ctx, world: seeded, m: web.m }
    await run.m.openLink({ link: `${ctx.stack.origin}/` })
    await signInOnAnySurface(run.m, account(seeded, role))
    await work(run)
  } finally {
    await web.close()
  }
}

/** Opens `path` and waits for `text`, answering the notification ask. */
async function open(run: Run, path: string, text: string): Promise<void> {
  await run.m.openLink({ link: run.ctx.stack.origin + path })
  await run.m.assertVisible({ text, timeout: 30000 })
  await notNow(run.m)
}

/** The league's umpire chat, as the reader's own list holds it. */
async function umpireChatIn(
  run: Run
): Promise<{ id: string; title: string; memberCount: number } | null> {
  const league = run.world.ids.league
  return await read(
    run.m,
    `fetch(${scriptLiteral(api(run) + '/chat/conversations')}, { credentials: 'include', headers: { ${scriptLiteral(CHAT_KINDS_HEADER)}: ${scriptLiteral(NEWER_CHAT_KINDS.join(','))} } }).then(r => r.json()).then(list => list.find(c => c.kind === 'leagueUmpires' && c.scope && c.scope.id === ${scriptLiteral(league)}) || null).then(c => c && { id: c.id, title: c.title, memberCount: c.memberCount })`
  )
}

/** Waits for the chat's own page, titled for the league. */
async function opened(run: Run): Promise<void> {
  for (let tries = 0; tries < 60; tries++) {
    if ((await address(run.m)).startsWith('/chat/')) break
    await delay(500)
  }
  assert.match(await address(run.m), /^\/chat\//, 'the chat opened')
  await notNow(run.m)
  // The chat's header: the league's name over "League Umpires".
  await run.m.assertVisible({ text: 'League Umpires', timeout: 30000 })
}

/** Opens the chat's page, then sends `text` and waits to see it. */
async function post(run: Run, text: string): Promise<void> {
  await opened(run)
  await run.m.assertVisible({ id: 'chat-composer', timeout: 60000 })
  await run.m.tapOn({ id: 'chat-composer' })
  await run.m.inputText({ text })
  await run.m.tapOn({
    css: '[data-testid="chat-composer-band"] [aria-label="Send"]'
  })
  await run.m.assertVisible({ text, timeout: 30000 })
}

/**
 * The page expressions that measure each element the layout checks read:
 * whole literals, so no selector is spliced into code at run time.
 */
const BOXES = {
  schedule:
    '(() => { const r = document.querySelector(\'[aria-label="Umpire pages"] [role="tab"]:nth-child(1)\').getBoundingClientRect(); return { left: r.left, right: r.right, middle: (r.top + r.bottom) / 2 } })()',
  leaderboard:
    '(() => { const r = document.querySelector(\'[aria-label="Umpire pages"] [role="tab"]:nth-child(2)\').getBoundingClientRect(); return { left: r.left, right: r.right, middle: (r.top + r.bottom) / 2 } })()',
  umpireChat:
    '(() => { const r = document.querySelector(\'[data-testid="umpire-chat"]\').getBoundingClientRect(); return { left: r.left, right: r.right, middle: (r.top + r.bottom) / 2 } })()'
}

async function box(
  run: Run,
  which: keyof typeof BOXES
): Promise<{ left: number; right: number; middle: number }> {
  return await read(run.m, BOXES[which])
}

async function schedule(run: Run): Promise<void> {
  const { league } = run.world.ids
  await open(run, `/umpires/${league}`, 'Leaderboard')
  await run.m.assertVisible({ id: 'umpire-chat', timeout: 30000 })
  // Right after Leaderboard, with the same gap as from Schedule to it; or,
  // where the three do not fit, whole on a row of its own under Schedule.
  const first = await box(run, 'schedule')
  const second = await box(run, 'leaderboard')
  const pill = await box(run, 'umpireChat')
  if (Math.abs(pill.middle - second.middle) <= 4)
    assert.ok(
      Math.abs(pill.left - second.right - (second.left - first.right)) <= 4,
      `the pill is the strip's next pill (gaps ${second.left - first.right} and ${pill.left - second.right})`
    )
  else {
    assert.ok(pill.middle > second.middle, 'below the tabs')
    assert.ok(
      Math.abs(pill.left - first.left) <= 2,
      `under Schedule (${pill.left} and ${first.left})`
    )
    // Both tabs whole: the strip is never squeezed.
    const strip = await read<{ clipped: boolean }>(
      run.m,
      `(() => { const s = document.querySelector('[aria-label="Umpire pages"]'); return { clipped: s.scrollWidth > s.clientWidth + 1 } })()`
    )
    assert.equal(strip.clipped, false, 'neither tab is cut off')
  }
  await shot(run, 'umpire-schedule-after.png')
  await run.m.tapOn({ id: 'umpire-chat' })
  await post(run, FIRST_POST)
  await shot(run, 'umpire-chat-message.png')
}

/**
 * Blair's post, sent by a chat engine of Blair's (their first device), as
 * the legacy run's `schedule` mode left it before `reply`.
 */
async function blairPosts(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<void> {
  const blair = account(world, 'parentBlair')
  const keysDir = join(ctx.runDir, 'chat-keys')
  mkdirSync(keysDir, { recursive: true, mode: 0o700 })
  const keys = { actor: 'blair', keyFile: join(keysDir, 'blair.json') }
  const f: ChatLinkFixture = {
    origin: ctx.stack.origin,
    people: {
      blair: {
        userId: asUserId(blair.userId),
        name: blair.displayName,
        email: blair.email,
        password: blair.password
      }
    },
    keysDir,
    observer: keys,
    sender: keys,
    conversationId: world.ids.umpireChat
  }
  const provider = await providerFor(f, f.observer)
  try {
    const sent = await provider.engine.sendText(f.conversationId, FIRST_POST)
    assert(sent?.mine === true, 'Blair’s post must be sent')
  } finally {
    provider.engine.stop()
  }
}

async function reply(run: Run): Promise<void> {
  const { league } = run.world.ids
  // The league's Chats list it by its label alone, as they do Org.
  await open(run, `/groups/league/${league}?tab=chats`, 'Umpires')
  await shot(run, 'league-chats.png')
  await open(run, '/chat', 'League Umpires')
  await shot(run, 'chat-list-after.png')
  await run.m.tapOn({ text: 'League Umpires' })
  // Alex's keys are new on this device: Blair's message waits for Blair to
  // share them, as in any group chat a member joins on a new device.
  await opened(run)
}

async function admin(run: Run): Promise<void> {
  const { league } = run.world.ids
  const lena = account(run.world, 'leagueAdmin')
  const log: string[] = [
    '# After #349 — umpire-chat world, the league managing umpires; Blair and Alex hold the umpire role'
  ]
  const conversations = async (when: string): Promise<void> => {
    const chat = await umpireChatIn(run)
    log.push(
      `# league admin Lena, ${when}`,
      '$ GET /api/v1/chat/conversations   (as Lena; its leagueUmpires entries)',
      `200 ${scriptLiteral(chat == null ? [] : [chat])}`
    )
  }
  try {
    await conversations('without the umpire role')
    await open(run, `/umpires/${league}`, 'Leaderboard')
    await run.m.assertNotVisible({ id: 'umpire-chat', timeout: 5000 })
    await shot(run, 'admin-no-chat.png')
    await open(run, '/chat', 'Messages')
    await run.m.assertNotVisible({ text: 'League Umpires', timeout: 5000 })
    await open(run, `/groups/league/${league}/umpires`, 'Manage Umpires')
    await run.m.tapOn({ text: 'Search affiliated people' })
    await run.m.inputText({ text: lena.displayName.split(' ')[0] })
    // The search result, not the account entry that also names Lena.
    await run.m.tapOn({
      css: `[role="button"][aria-label="${lena.displayName}"]`,
      timeout: 30000
    })
    await run.m.tapOn({ text: 'Save' })
    await run.m.assertVisible({
      id: 'umpire-management-table',
      timeout: 30000
    })
    for (
      let tries = 0;
      tries < 20 && (await umpireChatIn(run)) == null;
      tries++
    )
      await delay(500)
    await conversations('after granting themselves the umpire role')
    await open(run, `/umpires/${league}`, 'Leaderboard')
    await run.m.assertVisible({ id: 'umpire-chat', timeout: 30000 })
    await shot(run, 'admin-self-granted.png')
    await run.m.tapOn({ id: 'umpire-chat' })
    await opened(run)
  } finally {
    writeFileSync(run.ctx.artifact('umpire-chat.log'), log.join('\n') + '\n')
  }
}

async function membership(run: Run): Promise<void> {
  const { league } = run.world.ids
  const log: string[] = [
    "# After #349 — the league's umpire chat's members as Lena changes the role and the settings"
  ]
  const call = async (
    method: string,
    path: string,
    body?: unknown
  ): Promise<void> => {
    const answer = await read<{ status: number; text: string }>(
      run.m,
      `fetch(${scriptLiteral(api(run) + path)}, { method: ${scriptLiteral(method)}, credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: ${body == null ? 'undefined' : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, text: await r.text() }))`
    )
    log.push(
      `$ ${method} /api/v1${path}${body == null ? '' : ' ' + JSON.stringify(body)}   (as Lena)`,
      `${answer.status} ${answer.text.slice(0, 120)}`
    )
    assert.ok(answer.status < 300, `${method} ${path}: ${answer.status}`)
  }
  try {
    // Lena grants themselves the role first, as the legacy `admin` mode had
    // before this one.
    log.push('# Lena grants themselves the umpire role')
    await call('POST', `/leagues/${league}/umpires`, {
      userId: account(run.world, 'leagueAdmin').userId
    })
    for (
      let tries = 0;
      tries < 20 && (await umpireChatIn(run)) == null;
      tries++
    )
      await delay(500)
    const chat = await umpireChatIn(run)
    assert(chat != null, 'Lena is in the umpire chat')
    const members = async (): Promise<string[]> =>
      (
        await sql(
          run.ctx,
          `select users.display_name as name from chat_members
             join users on users.id = chat_members.user_id
            where conversation_id = $1 and left_at is null
            order by name`,
          [chat.id]
        )
      ).rows.map(row => String(row.name))
    const show = async (before: string[]): Promise<void> => {
      let now = await members()
      for (
        let tries = 0;
        tries < 20 && JSON.stringify(now) === JSON.stringify(before);
        tries++
      ) {
        await delay(500)
        now = await members()
      }
      log.push(
        `$ select display_name from chat_members … where conversation_id = <the umpire chat> and left_at is null`,
        JSON.stringify(now)
      )
    }
    const blair = account(run.world, 'parentBlair').userId
    const fan = account(run.world, 'fan').userId
    const fanMembership = makeId('leagueMember')
    let before = await members()
    log.push('# at the start', JSON.stringify(before))
    log.push('# revoke Blair')
    await call('DELETE', `/leagues/${league}/umpires/${blair}`)
    await show(before)
    before = await members()
    log.push(
      '# fan Frankie, who only follows Hawks: a league membership (no route here), then the role'
    )
    await sql(
      run.ctx,
      `insert into league_members (id, league_id, user_id, role, source)
       values ($1, $2, $3, 'member', 'manual')`,
      [fanMembership, league, fan]
    )
    log.push(
      `$ insert into league_members (league_id, user_id) values (<the league>, <Frankie>)`
    )
    await call('POST', `/leagues/${league}/umpires`, { userId: fan })
    await show(before)
    before = await members()
    log.push('# Frankie leaves the league, keeping the role (lost acceptance)')
    await sql(run.ctx, 'delete from league_members where id = $1', [
      fanMembership
    ])
    log.push(
      `$ delete from league_members where league_id = <the league> and user_id = <Frankie>`
    )
    await show(before)
    before = await members()
    log.push('# umpire management off, then on')
    await call('PUT', `/leagues/${league}/umpire-settings`, {
      management: false,
      credits: false
    })
    await show(before)
    before = await members()
    await call('PUT', `/leagues/${league}/umpire-settings`, {
      management: true,
      credits: false
    })
    await show(before)
  } finally {
    writeFileSync(
      run.ctx.artifact('umpire-membership.log'),
      log.join('\n') + '\n'
    )
  }
}

export default defineHarness({
  id: 'messaging/umpire-chat/league-chat',
  title: "A league's umpire chat: its pill, its lists and its members",
  kind: 'e2e',
  covers: [
    'src/app/umpires/UmpireScheduleScreen.tsx',
    'src/server/chat/audiences.ts',
    'src/server/routes/umpires.ts',
    'src/server/umpires/admin.ts'
  ],
  stack: 'isolated',
  fixtures: ['umpire-chat'],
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
    schedule: async ctx => {
      await asRole(ctx, 'parentBlair', schedule)
    },
    reply: async ctx => {
      const world = await ctx.fixture('umpire-chat')
      await blairPosts(ctx, world)
      await asRole(ctx, 'parentAlex', reply, world)
    },
    admin: async ctx => {
      await asRole(ctx, 'leagueAdmin', admin)
    },
    membership: async ctx => {
      await asRole(ctx, 'leagueAdmin', membership)
    }
  }
})
