import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

import { makeId } from '../../../../src/common/ids'
import type {
  FixtureAccount,
  FixtureManifest
} from '../../../../src/server/dev/fixtures/accounts'
import type { MaestroDevice } from '../../../core/maestro'
import { BlockedError } from '../../../core/result'
import { signInOnAnySurface } from '../../../core/signIn'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { scriptLiteral } from '../../../rigs/pageScript'

/**
 * The Message pill on a person's profile and a player's page, the picker of
 * whom to message for a player who cannot sign in (a guardian for a child, a
 * coach for a player with no account), and a game umpire's league card, in
 * the web app against the `chat-league` world (#347). Each scenario's browser
 * is the first chat device of whoever it signs in.
 */

const DESKTOP = { width: 1440, height: 900 }
const PHONE = { width: 390, height: 844 }

interface Run {
  ctx: HarnessContext
  world: FixtureManifest
  m: MaestroDevice
  /** What the scenario did, as the legacy run printed it. */
  steps: string[]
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

function account(run: Run, role: string): FixtureAccount {
  const found = run.world.accounts[role]
  assert(found != null, `the chat-league world has no ${role}`)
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
async function notNow(run: Run): Promise<void> {
  try {
    await run.m.assertVisible({
      id: 'notification-ask-not-now',
      timeout: 10000
    })
  } catch {
    return
  }
  await delay(800)
  await run.m.tapOn({ id: 'notification-ask-not-now', timeout: 5000 })
  run.steps.push('the notification question: Not Now')
}

async function shot(run: Run, name: string): Promise<void> {
  // A sheet slides up, and a page slides across: let both land first.
  await delay(1500)
  writeFileSync(run.ctx.artifact(name), await run.m.screenshot())
  run.steps.push(`screenshot ${name}`)
}

/** A browser of its own, signed in as `role` through the password form. */
async function browserAs(
  ctx: HarnessContext,
  world: FixtureManifest,
  role: string,
  size = DESKTOP
): Promise<{ run: Run; close: () => Promise<void> }> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError('this stack has no control routes')
  // Each sign-in starts the limits over, as the legacy run's own reset did.
  await control.rateLimits({ clear: ['password', 'passwordParameters'] })
  const web = await ctx.browser(size)
  const run: Run = { ctx, world, m: web.m, steps: [] }
  run.steps.push(`sign in as ${role}`)
  await run.m.openLink({ link: `${ctx.stack.origin}/` })
  await signInOnAnySurface(run.m, account(run, role))
  return {
    run,
    close: async () => {
      writeFileSync(
        ctx.artifact(`${ctx.scenarioId.split('#')[1] ?? 'steps'}-${role}.log`),
        run.steps.map(line => `$ ${line}`).join('\n') + '\n'
      )
      await web.close()
    }
  }
}

async function scenario(
  ctx: HarnessContext,
  role: string,
  work: (run: Run) => Promise<void>,
  size = DESKTOP
): Promise<void> {
  const world = await ctx.fixture('chat-league')
  const { run, close } = await browserAs(ctx, world, role, size)
  try {
    await work(run)
  } finally {
    await close()
  }
}

/** Opens `path` and waits for `text`, answering the notification ask. */
async function open(run: Run, path: string, text: string): Promise<void> {
  run.steps.push(`open ${path}`)
  await run.m.openLink({ link: run.ctx.stack.origin + path })
  await run.m.assertVisible({ text, timeout: 30000 })
  await notNow(run)
}

async function dms(run: Run): Promise<number> {
  return (
    await read<Array<{ kind: string }>>(
      run.m,
      `fetch(${scriptLiteral(api(run) + '/chat/conversations')}, { credentials: 'include' }).then(r => r.json()).then(b => b.conversations ?? b)`
    )
  ).filter(chat => chat.kind === 'dm').length
}

async function chatOpened(run: Run, who: string): Promise<void> {
  // The DM's own page: a browser signed in afresh links its chat keys there
  // before the composer shows, which is chat's own business, not this one's.
  for (let tries = 0; tries < 60; tries++) {
    if ((await address(run.m)).startsWith('/chat/')) {
      run.steps.push(`the DM with ${who} opened at ${await address(run.m)}`)
      await notNow(run)
      return
    }
    await delay(500)
  }
  assert.fail(
    `the DM with ${who} did not open: still at ${await address(run.m)}`
  )
}

async function pill(run: Run, name: string): Promise<void> {
  await run.m.tapOn({ css: `[aria-label="Message ${name}"]` })
}

/**
 * Where the Message pill sits on a hero card: inside the card, below the row
 * holding the name, flush with the card's right inset, and above the roles.
 */
async function heroPlacement(
  run: Run,
  name: string
): Promise<{
  inCard: boolean
  below: boolean
  right: boolean
  above: boolean
}> {
  return await read(
    run.m,
    `(() => {
      const pill = document.querySelector('[data-testid="person-message"]')
      const heading = [...document.querySelectorAll('[role="heading"]')].find(n => n.textContent === ${scriptLiteral(name)})
      // The row is what holds the name and not the pill, however deep in it
      // the name is; what holds both is the card, or, with the pill outside
      // it, the page, which holds the tabs and the roles as well.
      let row = heading
      while (row?.parentElement != null && !row.parentElement.contains(pill)) row = row.parentElement
      const card = row?.parentElement
      const roles = [...document.querySelectorAll('div')].find(n => n.textContent === 'TEAM ROLES')
      if (pill == null || row == null || card == null) return { inCard: false, below: false, right: false, above: false }
      const p = pill.getBoundingClientRect()
      const r = row.getBoundingClientRect()
      return {
        inCard: card.querySelector('[role="tablist"]') == null && (roles == null || !card.contains(roles)),
        below: p.top >= r.bottom,
        right: Math.abs(p.right - r.right) < 2,
        above: roles == null || (pill.compareDocumentPosition(roles) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
      }
    })()`
  )
}

/** Parent Nora as rookie Riley's guardian for the length of `work`. */
async function withGuardian(
  run: Run,
  work: () => Promise<void>
): Promise<void> {
  const link = makeId('userLink')
  await sql(
    run.ctx,
    `insert into user_links (id, user_id, related_user_id, kind, created_at)
     values ($1, $2, $3, 'guardian', now())`,
    [link, account(run, 'parentNora').userId, account(run, 'rookie').userId]
  )
  run.steps.push('link parent Nora as player Riley’s guardian')
  try {
    await work()
  } finally {
    await sql(run.ctx, 'delete from user_links where id = $1', [link])
    run.steps.push('unlink parent Nora from player Riley')
  }
}

async function profile(run: Run): Promise<void> {
  const alex = account(run, 'parentAlex')
  await open(
    run,
    `/teams/${run.world.ids.hawks}/people/${alex.userId}`,
    alex.displayName
  )
  assert.deepEqual(
    await heroPlacement(run, alex.displayName),
    { inCard: true, below: true, right: true, above: true },
    'the pill is at the hero card’s bottom right'
  )
  await shot(run, 'profile-message-after.png')
  await run.m.tapOn({ id: 'person-message' })
  await chatOpened(run, 'Alex')
}

async function player(run: Run): Promise<void> {
  const pat = account(run, 'player')
  await open(run, `/teams/${run.world.ids.hawks}`, 'Hawks')
  await run.m.tapOn({ css: '[role="tab"][aria-label="Team"]' })
  await run.m.assertVisible({ text: pat.displayName, timeout: 30000 })
  await run.m.tapOn({ text: pat.displayName })
  await run.m.assertVisible({
    css: `[aria-label="Message ${pat.displayName}"]`,
    timeout: 30000
  })
  await shot(run, 'player-message-after.png')
  await pill(run, pat.displayName)
  await chatOpened(run, 'Pat')
}

/**
 * At a phone's width: the pill is the chat icon alone, still named for the
 * person, at the profile hero's bottom right.
 */
async function phone(run: Run): Promise<void> {
  const alex = account(run, 'parentAlex')
  await open(
    run,
    `/teams/${run.world.ids.hawks}/people/${alex.userId}`,
    alex.displayName
  )
  const words = await read<string>(
    run.m,
    `String(document.querySelector('[data-testid="person-message"]').textContent)`
  )
  assert.equal(words, 'chat', 'the icon alone, with no label')
  assert.deepEqual(
    await heroPlacement(run, alex.displayName),
    { inCard: true, below: true, right: true, above: true },
    'the icon is at the hero card’s bottom right'
  )
  await shot(run, 'profile-message-phone.png')
}

async function guardian(run: Run): Promise<void> {
  const riley = account(run, 'rookie')
  const nora = account(run, 'parentNora')
  await withGuardian(run, async () => {
    await open(
      run,
      `/teams/${run.world.ids.hawks}/people/${riley.userId}`,
      riley.displayName
    )
    await run.m.tapOn({ id: 'person-message' })
    await run.m.assertVisible({
      text: `${riley.displayName} can't use chat yet`,
      timeout: 20000
    })
    await run.m.assertVisible({ text: 'Choose a guardian to message' })
    await run.m.assertVisible({ text: nora.displayName })
    await shot(run, 'guardian-picker.png')
    await run.m.tapOn({ id: `dm-proxy-${nora.userId}` })
    await chatOpened(run, 'Nora')
  })
}

async function coach(run: Run): Promise<void> {
  const { hawks, noAccount, noAccountName } = run.world.ids
  await open(run, `/teams/${hawks}/people/${noAccount}`, noAccountName)
  const before = await dms(run)
  await run.m.tapOn({ id: 'person-message' })
  await run.m.assertVisible({
    text: 'Choose a coach to message',
    timeout: 20000
  })
  await run.m.assertVisible({ text: account(run, 'hawksAdmin').displayName })
  await run.m.assertNotVisible({
    id: `dm-proxy-${account(run, 'hawksCoach').userId}`,
    timeout: 2000
  })
  await shot(run, 'coach-picker.png')
  await run.m.tapOn({ id: 'dm-proxy-cancel' })
  await run.m.assertNotVisible({ id: 'dm-proxy-picker', timeout: 10000 })
  assert.equal(await dms(run), before, 'Cancel made no DM')
  await run.m.tapOn({ id: 'person-message' })
  await run.m.tapOn({
    id: `dm-proxy-${account(run, 'hawksAdmin').userId}`,
    timeout: 20000
  })
  await chatOpened(run, 'Harper')
}

/**
 * The league manages its umpires, and parent Blair holds the plate on the
 * Hawks' next game: the game page's umpire opens Blair's league card, whose
 * pill messages them.
 */
async function game(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('chat-league')
  const { league, division, hawksNext } = world.ids
  const blair = world.accounts.parentBlair
  const lena = world.accounts.leagueAdmin
  const type = makeId('umpireType')
  const level = makeId('umpireLevel')
  const slot = `${type}:1`
  await sql(ctx, 'update leagues set umpire_management = true where id = $1', [
    league
  ])
  await sql(
    ctx,
    `insert into umpire_types (id, league_id, name, position) values ($1, $2, 'Plate', 0)`,
    [type, league]
  )
  await sql(
    ctx,
    `insert into umpire_levels (id, league_id, name, position) values ($1, $2, 'majors', 0)`,
    [level, league]
  )
  await sql(
    ctx,
    'insert into division_umpire_requirements (division_id, level_id) values ($1, $2)',
    [division, level]
  )
  await sql(
    ctx,
    `insert into division_umpire_type_requirements (division_id, type_id, required_count, optional_count)
     values ($1, $2, 1, 0)`,
    [division, type]
  )
  await sql(
    ctx,
    `insert into league_umpires (league_id, user_id, granted_by) values ($1, $2, $3)
     on conflict do nothing`,
    [league, blair.userId, lena.userId]
  )
  await sql(
    ctx,
    `insert into umpire_certifications (user_id, level_id, type_id, enabled) values ($1, $2, $3, true)`,
    [blair.userId, level, type]
  )
  await sql(
    ctx,
    `insert into umpire_assignments (game_id, slot, user_id, assigned_by) values ($1, $2, $3, $3)`,
    [hawksNext, slot, blair.userId]
  )
  const { run, close } = await browserAs(ctx, world, 'hawksCoach')
  try {
    run.steps.push(
      'the league’s umpires on; Blair holds the plate on the Hawks’ next game'
    )
    await open(run, `/games/${hawksNext}`, blair.displayName)
    await run.m.tapOn({ text: blair.displayName })
    await run.m.assertVisible({
      css: `[aria-label="Message ${blair.displayName}"]`,
      timeout: 30000
    })
    assert.match(
      await address(run.m),
      new RegExp(`^/leagues/${league}/people/${blair.userId}`),
      'the umpire opened their league card'
    )
    await shot(run, 'game-umpire-message.png')
    await pill(run, blair.displayName)
    await chatOpened(run, 'Blair')
  } finally {
    await close()
  }
}

/** What the reach and proxy routes answer, as the coaches see them. */
async function apiLog(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('chat-league')
  const lines: string[] = []
  const riley = world.accounts.rookie.userId
  const others: Array<[string, string]> = [
    ['Alex', world.accounts.parentAlex.userId],
    ['Riley', riley],
    ['Quinn', world.ids.noAccount]
  ]
  const get = async (
    run: Run,
    viewer: string,
    path: string,
    key: string
  ): Promise<void> => {
    const answer = await read<{ status: number; body: unknown }>(
      run.m,
      `fetch(${scriptLiteral(api(run) + path)}, { credentials: 'include' }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`
    )
    lines.push(
      `$ GET /api/v1${path.replace(/userId=[^&]+/, `userId=<${key}>`)}   (as ${viewer})`
    )
    lines.push(`${answer.status} ${scriptLiteral(answer.body)}`)
  }
  const coach = await browserAs(ctx, world, 'hawksCoach')
  try {
    await withGuardian(coach.run, async () => {
      for (const [key, id] of others)
        await get(coach.run, 'Hank', `/chat/dm-reach?userId=${id}`, key)
      for (const [key, id] of others.slice(1))
        await get(coach.run, 'Hank', `/chat/dm-proxies?userId=${id}`, key)
      const eagles = await browserAs(ctx, world, 'eaglesCoach')
      try {
        await get(
          eagles.run,
          'Eddie',
          `/chat/dm-reach?userId=${riley}`,
          'Riley'
        )
        await get(
          eagles.run,
          'Eddie',
          `/chat/dm-proxies?userId=${riley}`,
          'Riley'
        )
      } finally {
        await eagles.close()
      }
    })
  } finally {
    writeFileSync(ctx.artifact('dm-reach.log'), lines.join('\n') + '\n')
    await coach.close()
  }
}

export default defineHarness({
  id: 'messaging/message-buttons/message-pill',
  title: 'The Message pill on profiles, players and umpires opens the DM',
  kind: 'e2e',
  covers: [
    'src/app/chat/PersonMessageButton.tsx',
    'src/app/chat/GuardianPickerModal.tsx',
    'src/app/screens/PersonProfileScreen.tsx',
    'src/app/screens/PlayerScreen.tsx',
    'src/server/routes/chat.ts',
    'src/server/chat/dms.ts'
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
  minutes: 3,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    profile: async ctx => {
      await scenario(ctx, 'hawksCoach', profile)
    },
    player: async ctx => {
      await scenario(ctx, 'hawksCoach', player)
    },
    phone: async ctx => {
      await scenario(ctx, 'hawksCoach', phone, PHONE)
    },
    guardian: async ctx => {
      await scenario(ctx, 'hawksCoach', guardian)
    },
    coach: async ctx => {
      await scenario(ctx, 'hawksCoach', coach)
    },
    game,
    'api-log': apiLog
  }
})
