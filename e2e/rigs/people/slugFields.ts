import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { MAX_BODY } from '../../../src/common/chatContent'
import { hashToken } from '../../../src/server/auth/tokens'
import type { FixtureAccount, FixtureManifest } from '../../core/fixtures'
import { signInOnAnySurface } from '../../core/signIn'
import type { HarnessContext, WebSession } from '../../core/spec'
import { recordScreen } from '../../core/video'
import type { Web } from '../../core/webReads'
import {
  byLabel,
  byLabelStart,
  openSearch,
  PHONE,
  proveScreen,
  readRows,
  rowName,
  SEARCH_FIELD,
  within
} from '../search/searchRig'
import { insert, newId, type Sql, stackSql } from '../umpires/seed'
import { movesWell, paste, slugIn } from './slugMotion'

/**
 * The fields that look for a team or a person outside the search engine
 * (`people/slugs/find#opposing-team` and `#limited-fields`): each is given a
 * name, the whole slug of somebody it may offer and that of somebody it may
 * not, and what is chosen is saved.
 */

const DESKTOP = { width: 1440, height: 900 }
const WAIT = 15000

/** A browser of its own, signed in through the password form. */
async function browserOf(
  ctx: HarnessContext,
  account: FixtureAccount,
  size = DESKTOP
): Promise<WebSession> {
  await ctx.stack.control?.rateLimits({
    clear: ['password', 'passwordParameters']
  })
  const web = await ctx.browser(size)
  await web.m.openLink({ link: `${ctx.stack.origin}/sign-in` })
  await signInOnAnySurface(web.m, account)
  return web
}

const visit = async (
  ctx: HarnessContext,
  web: WebSession,
  path: string
): Promise<void> => {
  await web.m.openLink({ link: ctx.stack.origin + path })
}

/**
 * What of each element `css` names the page draws and leaves readable: its
 * label, or its test id.
 */
async function drawn(
  web: Web,
  css: string,
  attribute = 'aria-label'
): Promise<string[]> {
  return await web.web.evaluate(
    (selector: string, name: string) =>
      [...document.querySelectorAll(selector)]
        .filter(node => node.closest('[aria-hidden="true"]') === null)
        .map(node => String(node.getAttribute(name))),
    css,
    attribute
  )
}

/** Whether the page says `text` now, in a text of its own. */
async function said(web: Web, text: string): Promise<boolean> {
  return await web.web.evaluate(
    (wanted: string) =>
      [...document.querySelectorAll('div')].some(
        node =>
          node.children.length === 0 &&
          node.textContent === wanted &&
          node.closest('[aria-hidden="true"]') === null
      ),
    text
  )
}
async function says(web: Web, text: string, yes = true): Promise<void> {
  await within(WAIT, async () => {
    expect(await said(web, text), text).equals(yes)
  })
}

/** One field: how it is found, and what it offers. */
interface Field {
  web: WebSession
  css: string
  /** The rows it offers now. */
  rows: () => Promise<string[]>
  /** What it says when it offers nobody. */
  nobody?: string
}

/** Pastes `text`, and waits until the field offers exactly `rows`. */
async function offers(
  field: Field,
  text: string,
  rows: string[]
): Promise<void> {
  await paste(field.web, field.css, text)
  await within(WAIT, async () => {
    expect((await field.rows()).sort(), text).deep.equals([...rows].sort())
  })
  if (rows.length > 0) return
  if (field.nobody != null) await says(field.web, field.nobody)
  // A field with nothing to say is given the time its answer takes.
  else await new Promise(resolve => setTimeout(resolve, 2000))
  expect(await field.rows(), text).deep.equals([])
}

/** The API as `account` asks it, each read by curl and kept for the log. */
async function curlAs(
  ctx: HarnessContext,
  sql: Sql,
  account: FixtureAccount,
  lines: string[]
): Promise<(path: string) => unknown> {
  const token = randomBytes(32).toString('base64url')
  await insert(sql, 'auth_sessions', {
    id: newId('authSession'),
    user_id: account.userId,
    token_hash: hashToken(token),
    user_agent: 'e2e read-back',
    expires_at: new Date(Date.now() + 3_600_000).toISOString()
  })
  return path => {
    const url = `${ctx.stack.origin}/api/v1${path}`
    // The session goes in on stdin, so no list of processes shows it.
    const answer = execFileSync('curl', ['-sS', '-K', '-', url], {
      input: `header = "authorization: Bearer ${token}"\n`,
      encoding: 'utf8',
      timeout: 30000
    })
    lines.push(
      `$ curl -sS -H 'authorization: Bearer <${account.displayName}>' '${url}'`,
      answer,
      ''
    )
    return JSON.parse(answer) as unknown
  }
}

// ---------------------------------------------------------------------------
// Teams
// ---------------------------------------------------------------------------

/** Create Game's two team fields, a group link and following a team. */
export async function opposingTeam(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('game-form')
  const sql = stackSql(ctx)
  const { ids, accounts } = world
  const { tag, teamA, sameDivision, sameDivisionName, accountTeam } = ids
  const placeholder = newId('team')
  const placeholderName = `Riverside Owls ${tag}`
  await insert(sql, 'teams', {
    id: placeholder,
    name: placeholderName,
    kind: 'external',
    custodian_type: 'team',
    custodian_id: teamA
  })
  const slugs = {
    own: await slugIn(ctx, 'team', teamA),
    opponent: await slugIn(ctx, 'team', sameDivision),
    placeholder: await slugIn(ctx, 'team', placeholder),
    followed: await slugIn(ctx, 'team', ids.staleOpponent)
  }
  const web = await browserOf(ctx, accounts.owner, PHONE)
  const selector: Field = {
    web,
    css: byLabel('Search all teams'),
    rows: async () =>
      (await drawn(web, '[data-testid^="team-result-"]', 'data-testid')).map(
        id => id.slice('team-result-'.length)
      )
  }
  /** Names a side's team by `name`, which finds `named`, then by its slug. */
  const choose = async (
    side: 'Home' | 'Away',
    name: string,
    named: string[],
    team: { id: string; name: string; slug: string }
  ): Promise<void> => {
    await web.m.tapOn({ text: `Choose ${side} Team`, timeout: 30000 })
    await web.m.assertVisible({ css: selector.css, timeout: WAIT })
    await offers(selector, name, named)
    await offers(selector, team.slug, [team.id])
    if (team.id === sameDivision)
      await proveScreen(ctx, web, 'opposing-team-slug.png')
    await web.m.tapOn({ css: byLabel(`Choose ${team.name}`), timeout: WAIT })
    await web.m.assertNotVisible({ id: 'team-selector', timeout: WAIT })
  }
  const save = async (home: string, away: string): Promise<void> => {
    await web.m.scrollUntilVisible({
      element: { text: 'Save' },
      centerElement: true
    })
    await web.m.tapOn({ text: 'Save' })
    await within(30000, async () => {
      const { rows } = await sql(
        'select id from games where home_team_id = $1 and away_team_id = $2',
        [home, away]
      )
      expect(rows.length, 'the game is saved').equals(1)
    })
  }

  // A division's game: this side by its slug, then the opposing one.
  const owls = [sameDivision, placeholder]
  await visit(ctx, web, `/groups/division/${ids.divisionA}/create-game`)
  await choose('Home', `Hawks ${tag}`, [teamA, accountTeam], {
    id: teamA,
    name: ids.teamAName,
    slug: slugs.own
  })
  await choose('Away', `Owls ${tag}`, owls, {
    id: sameDivision,
    name: sameDivisionName,
    slug: slugs.opponent
  })
  await save(teamA, sameDivision)

  // A team's own game, against a placeholder.
  await visit(ctx, web, `/groups/team/${teamA}/create-game`)
  await choose('Away', `Owls ${tag}`, owls, {
    id: placeholder,
    name: placeholderName,
    slug: slugs.placeholder
  })
  await save(teamA, placeholder)

  // A group link, which leaves a placeholder out by its name and its slug.
  await visit(
    ctx,
    web,
    `/groups/division/${ids.playoffs}/link?target=team&relationship=participation&direction=children`
  )
  const link: Field = {
    web,
    css: byLabel('Search by name or city'),
    rows: async () =>
      (await drawn(web, byLabelStart('Choose '))).map(
        label => label.slice('Choose '.length).split(', ')[0]
      )
  }
  await web.m.assertVisible({ css: link.css, timeout: 30000 })
  await offers(link, `Hawks ${tag}`, [ids.teamAName, ids.teamAName])
  await offers(link, slugs.placeholder, [])
  await offers(link, slugs.opponent, [sameDivisionName])
  await web.m.tapOn({ css: byLabel(`Choose ${sameDivisionName}`) })
  await web.m.scrollUntilVisible({
    element: { text: 'Save' },
    centerElement: true
  })
  await web.m.tapOn({ text: 'Save' })
  await within(30000, async () => {
    const { rows } = await sql(
      'select 1 from division_teams where division_id = $1 and team_id = $2',
      [ids.playoffs, sameDivision]
    )
    expect(rows.length, 'the link is saved').equals(1)
  })

  // Follow a team: the read its field makes, then the Search tab's Follow.
  const lines: string[] = []
  const read = await curlAs(ctx, sql, accounts.owner, lines)
  const follow = (text: string): string[] =>
    (
      read(`/teams/search?q=${encodeURIComponent(text)}`) as Array<{
        id: string
      }>
    ).map(team => team.id)
  expect(follow(`Owls ${tag}`), 'by its name').deep.equals([sameDivision])
  expect(follow(slugs.opponent), 'by its slug').deep.equals([sameDivision])
  expect(follow(slugs.placeholder), 'no placeholder').deep.equals([])
  await openSearch(ctx, web)
  await paste(web, byLabel(SEARCH_FIELD), slugs.followed)
  await within(WAIT, async () => {
    expect((await readRows(web)).map(rowName)).deep.equals([
      ids.staleOpponentName
    ])
  })
  await web.m.tapOn({ css: byLabel(`Follow ${ids.staleOpponentName}`) })
  await within(WAIT, async () => {
    const { rows } = await sql(
      'select 1 from team_follows where user_id = $1 and team_id = $2',
      [accounts.owner.userId, ids.staleOpponent]
    )
    expect(rows.length, 'the follow is saved').equals(1)
  })
}

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------

/** The API as one person asks it. */
type Curl = Awaited<ReturnType<typeof curlAs>>

/** The people of the umpire-chat world, and their slugs. */
interface League {
  world: FixtureManifest
  sql: Sql
  slug: (role: string) => Promise<string>
  curl: (role: string) => Promise<Curl>
  lines: string[]
}

/** The league's umpires, as its administrator, and a team's Add People. */
async function groupFields(ctx: HarnessContext, league: League): Promise<void> {
  const { world, sql, slug, curl, lines } = league
  const { accounts, ids } = world
  const nora = accounts.parentNora

  const lena = await browserOf(ctx, accounts.leagueAdmin)
  await visit(ctx, lena, `/groups/league/${ids.league}/umpires`)
  const umpires: Field = {
    web: lena,
    css: byLabel('Search affiliated people'),
    rows: async () =>
      (
        await drawn(
          lena,
          '[data-testid^="candidate-affiliation-"]',
          'data-testid'
        )
      )
        .map(id => id.slice('candidate-affiliation-'.length))
        // What a line is drawn with is named after it.
        .filter(id => !id.includes('-'))
  }
  await lena.m.assertVisible({ css: umpires.css, timeout: 30000 })
  await offers(umpires, 'Nora', [nora.userId])
  await offers(umpires, await slug('fan'), [])
  await offers(umpires, await slug('parentNora'), [nora.userId])
  await lena.m.tapOn({ id: `candidate-affiliation-${nora.userId}` })
  await lena.m.tapOn({ text: 'Save' })
  await within(WAIT, async () => {
    const { rows } = await sql(
      'select 1 from league_umpires where league_id = $1 and user_id = $2',
      [ids.league, nora.userId]
    )
    expect(rows.length, 'the umpire is saved').equals(1)
  })
  await lena.close()
  lines.push('# League umpires: a coach of the league, then a fan')
  const asLena = await curl('leagueAdmin')
  for (const role of ['eaglesCoach', 'fan'])
    asLena(`/leagues/${ids.league}/umpire-candidates?q=${await slug(role)}`)

  const harper = await browserOf(ctx, accounts.hawksAdmin)
  await visit(ctx, harper, `/groups/team/${ids.hawks}/settings/people`)
  const people: Field = {
    web: harper,
    css: byLabel('Search users'),
    nobody: 'No accounts match',
    rows: async () =>
      (await drawn(harper, byLabelStart('Select '))).map(label =>
        label.slice('Select '.length)
      )
  }
  await harper.m.assertVisible({ css: people.css, timeout: 30000 })
  const cannotSignIn = await slugIn(ctx, 'user', ids.noAccount)
  const eddie = accounts.eaglesCoach
  // Every account is searched, so another world's Eddie is found too, and a
  // Freddie, whose name has the same letters in it.
  const first = eddie.displayName.split(' ')[0]
  await paste(harper, people.css, first)
  let eddieName = ''
  await within(WAIT, async () => {
    const rows = await people.rows()
    expect(rows, 'found by name').not.deep.equals([])
    for (const row of rows)
      expect(row.toLowerCase()).includes(first.toLowerCase())
    eddieName = rows.find(row => row.startsWith(first)) ?? ''
    expect(eddieName, `a row that starts ${first}`).not.equals('')
  })
  await offers(people, cannotSignIn, [])
  await offers(people, await slug('eaglesCoach'), [eddieName])
  await harper.m.tapOn({ css: byLabel(`Select ${eddieName}`) })
  await harper.m.scrollUntilVisible({
    element: { id: 'add-people-submit' },
    centerElement: true
  })
  await harper.m.tapOn({ id: 'add-people-submit' })
  await within(WAIT, async () => {
    const { rows } = await sql(
      'select 1 from memberships where team_id = $1 and user_id = $2',
      [ids.hawks, eddie.userId]
    )
    expect(rows.length, 'the person is added').equals(1)
  })
  await harper.close()
  lines.push('# Add People: somebody who can sign in, then somebody who cannot')
  const asHarper = await curl('hawksAdmin')
  const add = `/users?forGroupKind=team&forGroupId=${ids.hawks}&q=`
  asHarper(add + (await slug('fan')))
  asHarper(add + cannotSignIn)
}

const PICKED = '[data-testid^="chat-mention-member-"]'
const LOOKING = 'Looking for that member…'
const NOBODY = 'No members found.'
const FAILED = 'The search did not work. Change the text to try again.'
const TOO_LONG = 'This mention would make the message too long.'

/** A new message to a player and an adult to include, as their coach. */
async function newMessage(
  league: League,
  web: WebSession,
  ctx: HarnessContext
): Promise<void> {
  const { world, sql, slug, curl, lines } = league
  const { accounts } = world
  // A SafeSport league asks for an adult beside a player and their coach.
  await sql('update leagues set safesport_lao = true where id = $1', [
    world.ids.league
  ])
  await visit(ctx, web, '/chat/new')
  const to: Field = {
    web,
    css: `input${byLabel('Name')}`,
    nobody: 'Nobody matches.',
    rows: async () => await drawn(web, byLabelStart('Pick '))
  }
  await web.m.assertVisible({ css: to.css, timeout: 60000 })
  await notNow(web)
  await paste(web, to.css, 'Pat')
  let pat = ''
  await within(WAIT, async () => {
    const rows = await to.rows()
    expect(rows.length, 'found by name').equals(1)
    pat = rows[0]
  })
  await offers(to, await slug('rookie'), [])
  await offers(to, await slug('player'), [pat])
  await web.m.tapOn({ css: byLabel(pat) })
  await web.m.tapOn({ text: 'Start conversation' })

  const adult: Field = {
    web,
    css: byLabel('Search for an adult'),
    nobody: 'Nobody matches that name.',
    rows: async () => await drawn(web, byLabelStart('Include '))
  }
  await web.m.assertVisible({ css: adult.css, timeout: WAIT })
  await paste(web, adult.css, 'Harper')
  let harper = ''
  await within(WAIT, async () => {
    const rows = await adult.rows()
    expect(rows.length, 'found by name').equals(1)
    expect(rows[0]).includes('Harper')
    harper = rows[0]
  })
  await offers(adult, await slug('leagueAdmin'), [])
  await offers(adult, await slug('hawksAdmin'), [harper])
  await web.m.tapOn({ css: byLabel(harper) })
  await web.m.tapOn({ text: 'Start with them' })
  await within(30000, async () => {
    const { rows } = await sql(
      `select conversation_id from chat_members
        where left_at is null
        group by conversation_id
       having count(*) = 3
          and count(*) filter (where user_id = any($1)) = 3`,
      [
        ['hawksCoach', 'player', 'hawksAdmin'].map(
          role => accounts[role].userId
        )
      ]
    )
    expect(rows.length, 'the conversation is started').equals(1)
  })

  const asHank = await curl('hawksCoach')
  lines.push('# New message: a player of fifteen, then one too young for chat')
  for (const role of ['player', 'rookie'])
    asHank(`/chat/dm-candidates?q=${await slug(role)}`)
  lines.push('# Include an adult: the team’s administrator, then the league’s')
  for (const role of ['hawksAdmin', 'leagueAdmin'])
    asHank(
      `/chat/included-adults?playerIds=${accounts.player.userId}&q=${await slug(role)}`
    )
  lines.push(
    '# Mentions: anybody’s id and short name, which the picker offers only to a member; part of a slug is nobody’s'
  )
  asHank(`/users?slug=${await slug('parentNora')}`)
  asHank(`/users?slug=${await slug('eaglesCoach')}`)
  asHank(`/users?slug=${(await slug('parentNora')).slice(0, -1)}`)
}

/** Chat asks about notifications once per person per device. */
async function notNow(web: WebSession): Promise<void> {
  try {
    await web.m.assertVisible({
      id: 'notification-ask-not-now',
      timeout: 8000
    })
  } catch {
    return
  }
  await new Promise(resolve => setTimeout(resolve, 800))
  await web.m.tapOn({ id: 'notification-ask-not-now', timeout: 5000 })
}

/**
 * The mention picker in Hawks' Members chat, in a browser of one size, as the
 * page of a Mason browser cannot be resized. `reader` has opened no chat
 * before, so nothing asks to be approved. The one a phone's width films the
 * picker, and sends what Enter picks.
 */
async function mentions(
  ctx: HarnessContext,
  league: League,
  reader: FixtureAccount,
  size: { width: number; height: number }
): Promise<void> {
  const { world, slug } = league
  const { accounts, ids } = world
  const web = await browserOf(ctx, reader, size)
  const control = ctx.stack.control!
  const nora = accounts.parentNora
  const member = `[data-testid="chat-mention-member-${nora.userId}"]`
  const composer = '[data-testid="chat-composer"]'
  const search = byLabel('Search members')
  const rows = async (): Promise<string[]> =>
    (await drawn(web, PICKED, 'data-testid')).map(id =>
      id.slice('chat-mention-member-'.length)
    )
  const picks = async (wanted: string[]): Promise<void> => {
    await within(WAIT, async () => {
      expect(await rows()).deep.equals(wanted)
    })
  }
  /** Adds `text` at the end of the message, as typing does. */
  const add = async (text: string): Promise<void> => {
    await web.m.evalBrowserScript({
      script: `const field = document.querySelector(${JSON.stringify(composer)})
        field.focus()
        field.setSelectionRange(field.value.length, field.value.length)
        document.execCommand('insertText', false, ${JSON.stringify(text)})`
    })
  }
  /** Runs `act` with the picker's lookups held, or failed once let go. */
  const held = async (
    action: 'defer' | 'hold-then-fail',
    act: (letGo: () => Promise<void>) => Promise<void>
  ): Promise<void> => {
    const { rule } = (await control.call('PUT', 'rules', {
      class: 'person-by-slug',
      person: reader.userId,
      action,
      ...(action === 'defer' ? {} : { holdMs: 60000 })
    })) as { rule: { id: string } }
    try {
      await act(async () => {
        const { settled } = (await control.call(
          'POST',
          `rules/${rule.id}/release`
        )) as { settled: number }
        expect(settled, 'one lookup was held').equals(1)
      })
    } finally {
      await control.call('DELETE', `rules/${rule.id}`)
    }
  }

  await visit(ctx, web, `/chat/${ids.hawksMembers}`)
  await web.m.assertVisible({ css: composer, timeout: 60000 })
  await notNow(web)
  await web.m.tapOn({ css: composer })
  await add('@')
  await web.m.assertVisible({ css: search, timeout: WAIT })
  await within(WAIT, async () => {
    expect((await rows()).length, 'several members').greaterThan(3)
  })
  const nobodySlug = await slug('eaglesCoach')
  const noraSlug = await slug('parentNora')

  /** Every state of the picker, each a step the caller watches. */
  const states = async (
    step: (name: string, act: () => Promise<void>) => Promise<void>
  ): Promise<void> => {
    await held('defer', async letGo => {
      await step('a slug is looked for', async () => {
        await paste(web, search, noraSlug)
        await says(web, LOOKING)
      })
      await picks([])
      await step('the member is found', async () => {
        await letGo()
        await picks([nora.userId])
        await says(web, LOOKING, false)
      })
    })
    await held('hold-then-fail', async letGo => {
      await step('another slug is looked for', async () => {
        await paste(web, search, nobodySlug)
        await says(web, LOOKING)
      })
      await step('the lookup fails', async () => {
        await letGo()
        await says(web, FAILED)
      })
    })
    await step('a name finds the member', async () => {
      await paste(web, search, 'nora')
      await says(web, FAILED, false)
      await picks([nora.userId])
    })
    await step('no member is found', async () => {
      await paste(web, search, nobodySlug)
      await says(web, NOBODY)
      await picks([])
    })
  }
  /** Films every state, then has Enter pick the member, and sends that. */
  const film = async (): Promise<void> => {
    await paste(web, search, 'a')
    await recordScreen(web.m, ctx.runDir, 'mention-slug', async () => {
      const pause = async (): Promise<void> => {
        await new Promise(resolve => setTimeout(resolve, 1500))
      }
      await pause()
      await states(async (_name, act) => {
        await act()
        await pause()
      })
    })

    // Enter picks nobody while the slug is looked for, and the member after.
    await held('defer', async letGo => {
      await paste(web, search, noraSlug)
      await says(web, LOOKING)
      await web.m.pressKey({ key: 'Enter' })
      await letGo()
      await picks([nora.userId])
    })
    await web.m.pressKey({ key: 'Enter' })
    await web.m.assertNotVisible({ css: search, timeout: WAIT })
    const name = await web.web.evaluate(
      () =>
        document.querySelector<HTMLTextAreaElement>(
          '[data-testid="chat-composer"]'
        )!.value
    )
    expect(name).matches(/^@Nora/)
    await web.m.tapOn({
      css: '[data-testid="chat-composer-band"] [aria-label="Send"]'
    })
    await web.m.assertVisible({ text: `.*${name.trim()}.*`, timeout: 30000 })
    // A message that finishes sending closes a picker opened meanwhile.
    await web.m.assertVisible({ text: '.*Sent.*', timeout: 30000 })
  }
  await paste(web, search, 'a')
  await within(WAIT, async () => {
    expect((await rows()).length).greaterThan(1)
  })
  await states(async (name, act) => {
    await movesWell(ctx, web, `${size.width}: ${name}`, act)
  })
  if (size === PHONE) await film()
  else {
    await web.m.tapOn({ text: 'Cancel' })
    await web.m.assertNotVisible({ css: search, timeout: WAIT })
  }

  // A message with no room left takes nobody, and says so.
  await paste(web, composer, 'x'.repeat(MAX_BODY - 2) + ' ')
  await add('@')
  await web.m.assertVisible({ css: search, timeout: WAIT })
  await new Promise(resolve => setTimeout(resolve, 1000))
  await movesWell(ctx, web, `${size.width}: a member too many`, async () => {
    await web.m.tapOn({ css: member })
    await says(web, TOO_LONG)
  })
  await web.close()
}

/** User management and Node administrators, as the node's administrator. */
async function nodeFields(ctx: HarnessContext, lines: string[]): Promise<void> {
  const { accounts } = await ctx.fixture('settings-league')
  const { admin, member } = accounts
  const slug = await slugIn(ctx, 'user', member.userId)
  const web = await browserOf(ctx, admin)
  await visit(ctx, web, '/node')
  const access: Field = {
    web,
    css: byLabel('Find an account'),
    rows: async () => await drawn(web, byLabelStart('Add '))
  }
  await web.m.assertVisible({ css: access.css, timeout: 30000 })
  // Every account is searched, so a namesake in another world is found too.
  await paste(web, access.css, member.displayName)
  await within(WAIT, async () => {
    const rows = await access.rows()
    expect([...new Set(rows)]).deep.equals([`Add ${member.displayName}`])
  })
  await offers(access, slug, [`Add ${member.displayName}`])

  await visit(ctx, web, '/node/users?tab=users')
  const find = byLabel('Find a person')
  await web.m.assertVisible({ css: find, timeout: 30000 })
  await paste(web, find, member.displayName)
  await says(web, member.displayName)
  await paste(web, find, slug)
  await within(WAIT, async () => {
    // The rows found by name go first: the same person is among them, and a
    // press would land on that row as it leaves.
    const addresses = await web.web.evaluate(() =>
      [...document.querySelectorAll('div')]
        .filter(node => node.children.length === 0)
        .map(node => String(node.textContent))
        .filter(text => text.includes('@'))
    )
    expect(addresses, 'one account').deep.equals([member.email])
  })
  await web.m.tapOn({ text: member.email })
  await web.m.assertVisible({ text: 'EMAIL ADDRESSES', timeout: WAIT })
  await web.close()

  lines.push(
    '# User management and Node administrators, as the node’s administrator'
  )
  const curl = await curlAs(ctx, stackSql(ctx), admin, lines)
  curl(`/users?view=directory&q=${slug}`)
  curl(`/users?view=administration&query=${slug}`)
}

/** Every field that offers only some people. */
export async function limitedFields(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-chat')
  const sql = stackSql(ctx)
  const lines: string[] = []
  const league: League = {
    world,
    sql,
    lines,
    slug: async role => await slugIn(ctx, 'user', world.accounts[role].userId),
    curl: async role => await curlAs(ctx, sql, world.accounts[role], lines)
  }
  const hank = await browserOf(ctx, world.accounts.hawksCoach)
  await newMessage(league, hank, ctx)
  await hank.close()
  const { parentAlex, parentBlair } = world.accounts
  await mentions(ctx, league, parentAlex, DESKTOP)
  await mentions(ctx, league, parentBlair, PHONE)
  await groupFields(ctx, league)
  await nodeFields(ctx, lines)
  writeFileSync(ctx.artifact('limited-fields.log'), lines.join('\n') + '\n')
}
