import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { hashToken } from '../../../../src/server/auth/tokens'
import type { FixtureAccount, FixtureManifest } from '../../../core/fixtures'
import { masonCommand } from '../../../core/masonGap'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import { seasonIn, showGroups } from '../../../rigs/people/groupSlugs'
import { HERO_GROUPS } from '../../../rigs/people/heroGroups'
import {
  type HeroChange,
  type HeroChanges,
  leftOut
} from '../../../rigs/people/heroMotion'
import { HERO_PAGES } from '../../../rigs/people/heroPages'
import { HERO_SETTINGS } from '../../../rigs/people/heroSettings'
import {
  COPIED,
  copied,
  COPY,
  icon,
  keepsItsCorner,
  mayCopy,
  NOT_COPIED,
  phoneBoxes,
  phoneFinds,
  phoneShows,
  phoneTextHeight,
  PILL,
  pillDrawn,
  pressAt,
  refuseCopies,
  rule,
  said,
  scrolledTo,
  selected,
  showsSlug,
  slugCard,
  withRules
} from '../../../rigs/people/heroSlugs'
import { HeroStack, heroWorldOn } from '../../../rigs/people/heroStack'
import { movesWell, paste, slugIn } from '../../../rigs/people/slugMotion'
import {
  settle,
  signedInPhone,
  tap as tapOnPhone
} from '../../../rigs/platform/existingPlayerNative'
import {
  byLabel,
  exactly,
  openSearch,
  proveScreen,
  readRows,
  rowName,
  SEARCH_FIELD,
  within
} from '../../../rigs/search/searchRig'
import { insert, newId, stackSql } from '../../../rigs/umpires/seed'
import {
  contains,
  fill,
  go,
  mailedCode,
  openAs,
  type Opened,
  openSettings,
  PHONE,
  tap
} from '../../account/settings/settingsScreens'
import { picture } from '../../schedule/sponsors/sponsorMedia'

/**
 * Every hero card of a group, a season or a person shows its slug, with a
 * button that copies it: a person's at the card's bottom left, any other at
 * its bottom right. Whoever may open the page sees it. Leagues, divisions and
 * seasons are in `groupSlugs.ts`.
 */

const DESKTOP = { width: 1440, height: 900 }
const FIELD = byLabel(SEARCH_FIELD)
const REFUSED = 'The conversation could not be started.'
const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** One of the six pages with a card, for the world's administrator. */
interface Page {
  /** Its screenshot, `<name>-after.png`. */
  name: string
  path: string
  /** Text the page shows once it is drawn. */
  ready: string
  of: 'group' | 'person'
  slug: string
  /** Whom or what the slug finds in Search. */
  finds: string
}

async function pagesOf(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<Page[]> {
  const { mudcats } = world.ids
  const { admin, slugger } = world.accounts
  const team = await slugIn(ctx, 'team', mudcats)
  const mookie = await slugIn(ctx, 'user', slugger.userId)
  const mudcatsName = `Mudcats ${world.nonce}`
  const teamPage = { of: 'group', slug: team, finds: mudcatsName } as const
  const personPage = {
    of: 'person',
    slug: mookie,
    finds: 'Mookie Betts',
    ready: 'Mookie'
  } as const
  // No page has the slug of the one before it, so each copy is a new one.
  return [
    {
      name: 'team-page',
      path: `/teams/${mudcats}`,
      ready: mudcatsName,
      ...teamPage
    },
    {
      name: 'player-page',
      path: `/players/${slugger.userId}`,
      ...personPage
    },
    {
      name: 'team-settings',
      path: `/groups/team/${mudcats}/settings`,
      ready: 'TEAM DETAILS',
      ...teamPage
    },
    {
      name: 'person-page',
      path: `/teams/${mudcats}/people/${slugger.userId}`,
      ...personPage
    },
    {
      name: 'account',
      path: '/account',
      ready: 'Babe',
      of: 'person',
      slug: await slugIn(ctx, 'user', admin.userId),
      finds: 'Babe Ruth'
    },
    {
      name: 'user-management',
      path: '/node/users?tab=users',
      ...personPage,
      ready: 'User List'
    }
  ]
}

/** Makes these users adults who have said so, so that chat asks no age. */
async function sayAdult(ctx: HarnessContext, userIds: string[]): Promise<void> {
  await stackSql(ctx)(
    `update users set is_adult = true, age_source = 'self', age_set_at = now()
      where id = any($1)`,
    [userIds]
  )
}

/** Makes `userId` a coach of the Mudcats who may write to Mookie Betts. */
async function coachMudcats(
  ctx: HarnessContext,
  world: FixtureManifest,
  userId: string
): Promise<void> {
  await insert(stackSql(ctx), 'scope_roles', {
    id: newId('scopeRole'),
    user_id: userId,
    scope_type: 'team',
    scope_id: world.ids.mudcats,
    role: 'coach'
  })
  await sayAdult(ctx, [userId, world.accounts.slugger.userId])
}

/** Opens Mookie Betts from the Mudcats' roster, as a coach of theirs does. */
async function openFromRoster(opened: Opened, web: WebSession): Promise<void> {
  await go(
    opened,
    web,
    `/teams/${opened.ids.mudcats}?tab=team`,
    `Mudcats ${opened.nonce}`
  )
  await web.m.scrollUntilVisible({
    element: { text: '.*Mookie B.*' },
    centerElement: true
  })
  await web.m.tapOn({ text: '.*Mookie B.*' })
}

/** The Player page before its own read answers, and that read let go. */
async function arrives(
  ctx: HarnessContext,
  opened: Opened,
  web: WebSession,
  coach: string,
  watch: (act: () => Promise<void>) => Promise<void>
): Promise<void> {
  const player = await rule(ctx, coach, 'player', 'defer')
  const reach = await rule(ctx, coach, 'dm-reach', 'defer')
  await withRules([player, reach], async () => {
    await openFromRoster(opened, web)
    await contains(web, 'No highlights under this filter.')
    await within(5000, async () => {
      expect(await player.held(), 'the player is still being read').least(1)
    })
    expect(await slugCard(web), 'no slug before the read').equals(null)
    await watch(async () => {
      await player.clear()
      await within(5000, async () => {
        expect(await reach.held(), 'the reach is asked for').least(1)
      })
      await reach.clear()
      await web.m.assertVisible({ css: PILL, timeout: 10000 })
    })
  })
}

/** Presses Message with the start refused, and then again with it held. */
async function startsAgain(
  ctx: HarnessContext,
  web: WebSession,
  coach: string,
  watch: (name: string, act: () => Promise<void>) => Promise<void>
): Promise<void> {
  const refused = await rule(ctx, coach, 'dm-start', 'fail')
  await withRules([refused], async () => {
    await watch('a refused conversation opens its line', async () => {
      await web.m.tapOn({ css: PILL })
      await contains(web, REFUSED)
    })
  })
  const held = await rule(ctx, coach, 'dm-start', 'defer')
  await withRules([held], async () => {
    await watch('one that starts closes the line', async () => {
      await web.m.tapOn({ css: PILL })
      await within(5000, async () => {
        expect(await held.held(), 'the start is held').equals(1)
      })
    })
  })
  // Let go, it opens the conversation.
  await within(20000, async () => {
    expect(new URL(await web.web.url()).pathname).matches(/^\/chat/)
  })
}

/** Copies, and answers how long the page said so, in ms. */
async function toldFor(web: WebSession, says: string): Promise<number> {
  return Number(
    await web.web.evaluate(
      async (css: string, wanted: string) => {
        const region = document.querySelector(
          '[data-testid="hero-slug-line"] [aria-live="polite"]'
        )!
        const until = async (text: string): Promise<number> => {
          for (let frame = 0; frame < 600; frame++) {
            if (region.textContent === text) return performance.now()
            await new Promise(requestAnimationFrame)
          }
          throw new Error(`The line never said "${text}"`)
        }
        document.querySelector<HTMLElement>(css)!.click()
        const from = await until(wanted)
        return (await until('')) - from
      },
      COPY,
      says
    )
  )
}

async function seeAndCopy(ctx: HarnessContext): Promise<void> {
  const opened = await openSettings(ctx)
  const { web, world } = opened
  const { coach, slugger } = world.accounts
  await mayCopy(ctx, web)
  for (const page of await pagesOf(ctx, world)) {
    await go(opened, web, page.path, page.ready)
    if (page.name === 'user-management') {
      await fill(web, 'Find a person', slugger.email)
      await contains(web, 'Mookie Betts')
      await web.m.tapOn({ text: '.*Mookie Betts.*', timeout: 15000 })
      await contains(web, 'Betts')
    }
    await showsSlug(web, page.of, page.slug, page.name)
    await web.m.waitForAnimationToEnd().catch(() => undefined)
    await pause(2500)
    await proveScreen(ctx, web, `${page.name}-after.png`)
    expect(await copied(web), page.name).equals(page.slug)
    await openSearch(ctx, web)
    const text = await web.web.evaluate(
      async () => await navigator.clipboard.readText()
    )
    await paste(web, FIELD, text)
    await ctx.checkpoint(
      `${page.name}-copied`,
      {
        readBack: async () => {
          await within(15000, async () => {
            expect((await readRows(web)).map(rowName), page.name).deep.equals([
              page.finds
            ])
          })
        }
      },
      web.m
    )
  }

  // How long it says so, and the ways a copy is refused.
  await go(opened, web, `/players/${slugger.userId}`, 'Mookie')
  const slug = await slugIn(ctx, 'user', slugger.userId)
  await showsSlug(web, 'person', slug, 'the Player page')
  expect(await icon(web)).equals('content_copy')
  expect(await toldFor(web, COPIED), 'the check, for two seconds').within(
    1900,
    2600
  )
  expect(await icon(web)).equals('content_copy')
  await refuseCopies(web, 'the clipboard')
  await web.m.tapOn({ css: COPY })
  await within(5000, async () => {
    expect(await said(web)).equals(COPIED)
  })
  expect(await selected(web), 'copied by a selection').deep.equals([slug])
  await refuseCopies(web, 'both')
  await pause(2500)
  expect(await toldFor(web, NOT_COPIED), 'the cross, for two seconds').within(
    1900,
    2600
  )
  await web.m.tapOn({ css: COPY })
  await ctx.checkpoint(
    'copy-refused',
    {
      readBack: async () => {
        expect(await icon(web)).equals('close')
        expect(await said(web)).equals(NOT_COPIED)
      }
    },
    web.m
  )

  // The same changes frame by frame, for a coach of his team, on a phone's
  // width and a desktop's.
  await coachMudcats(ctx, world, coach.userId)
  await web.close()
  for (const size of [PHONE, DESKTOP]) {
    const page = await openAs(ctx, opened, 'coach', size)
    await mayCopy(ctx, page)
    const named = (name: string): string => `${size.width}: ${name}`
    await arrives(ctx, opened, page, coach.userId, async act => {
      await movesWell(ctx, page, named('the slug and Message come'), act, {
        maxMs: 3000
      })
    })
    await showsSlug(page, 'person', slug, named('the Player page'))
    await movesWell(
      ctx,
      page,
      named('a copy, and the icon again'),
      async () => {
        await page.m.tapOn({ css: COPY })
        await pause(2400)
      },
      // What it says is read out, never seen.
      { ignore: [COPIED] }
    )
    await startsAgain(ctx, page, coach.userId, async (name, act) => {
      await movesWell(ctx, page, named(name), async () => {
        await keepsItsCorner(page, named(name), async () => {
          await act()
          // The line has opened or closed.
          await pause(600)
        })
      })
    })
    await page.close()
  }

  // The two films.
  const film = await openAs(ctx, opened, 'coach', PHONE)
  await mayCopy(ctx, film)
  await recordScreen(film.m, ctx.runDir, 'slug-arrives', async () => {
    await arrives(ctx, opened, film, coach.userId, async act => {
      await pause(1000)
      await act()
      await pause(1500)
    })
    await startsAgain(ctx, film, coach.userId, async (_name, act) => {
      await act()
      await pause(1500)
    })
  })
  await go(opened, film, `/players/${slugger.userId}`, 'Mookie')
  await showsSlug(film, 'person', slug, 'filmed')
  await recordScreen(film.m, ctx.runDir, 'slug-copy', async () => {
    await pause(800)
    await film.m.tapOn({ css: COPY })
    await pause(3200)
    await refuseCopies(film, 'both')
    await film.m.tapOn({ css: COPY })
    await pause(3200)
  })
}

async function seeAndCopyOnPhone(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('settings-league')
  const { m, appId } = await signedInPhone(ctx, 'admin')
  const openCard = async (page: Page): Promise<void> => {
    await openInApp(m, appId, appLink(page.path.slice(1)))
    if (page.name !== 'user-management') return
    await tapOnPhone(m, 'Find a person')
    await m.inputText({ text: world.accounts.slugger.email })
    await m.assertVisible({ text: '.*Mookie Betts.*', timeout: 30000 })
    // The keyboard would cover the card's slug.
    await m.hideKeyboard()
    await tapOnPhone(m, '.*Mookie Betts.*')
  }
  const pages = await pagesOf(ctx, world)
  for (const page of pages) {
    await openCard(page)
    const { copy } = await phoneShows(m, page.of, page.slug, page.name)
    await pressAt(m, copy)
    await openInApp(m, appId, appLink('discover'))
    await phoneFinds(m, page.finds)
    await ctx.checkpoint(
      `${page.name}-copied`,
      { expect: [{ text: exactly(`Open ${page.finds}`) }] },
      m
    )
  }
  const team = pages[0]
  await openCard(team)
  await settle(m, 3000)
  const { copy } = await phoneShows(m, team.of, team.slug, 'filmed')
  await recordScreen(m, ctx.runDir, 'slug-copy-phone', async () => {
    await pause(1000)
    await pressAt(m, copy)
    await pause(3500)
  })
}

/** One read, by curl: its status, and each slug in the answer. */
function readers(
  ctx: HarnessContext,
  lines: string[]
): {
  as: (
    account: FixtureAccount | null
  ) => Promise<(path: string) => { status: string; slugs: string[] }>
} {
  return {
    as: async account => {
      const token = randomBytes(32).toString('base64url')
      if (account != null)
        await insert(stackSql(ctx), 'auth_sessions', {
          id: newId('authSession'),
          user_id: account.userId,
          token_hash: hashToken(token),
          user_agent: 'e2e read-back',
          expires_at: new Date(Date.now() + 3_600_000).toISOString()
        })
      lines.push(
        `# ${account == null ? 'Signed out' : `As ${account.displayName}`}`
      )
      return path => {
        const url = `${ctx.stack.origin.replace(/\/+$/, '')}/api/v1${path}`
        const keep = `grep -oE '"slug":"[^"]*"|^HTTP [0-9]+$'`
        const answer = execFileSync(
          '/bin/sh',
          [
            '-c',
            `curl -sS ${account == null ? '' : '-K -'} -w '\\nHTTP %{http_code}\\n' "$1" | ${keep}`,
            'sh',
            url
          ],
          {
            // The session goes in on stdin, so no list of processes shows it.
            input: `header = "authorization: Bearer ${token}"\n`,
            encoding: 'utf8',
            timeout: 30000
          }
        )
        const header =
          account == null
            ? ''
            : ` -H 'authorization: Bearer <${account.displayName}>'`
        lines.push(
          `$ curl -sS${header} -w '\\nHTTP %{http_code}\\n' '${url}' | ${keep}`,
          answer
        )
        const found = answer.trim().split('\n')
        return {
          status: String(found.at(-1)).replace('HTTP ', ''),
          slugs: found
            .slice(0, -1)
            .map(line => String(JSON.parse(`{${line}}`).slug))
        }
      }
    }
  }
}

async function publicTeam(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('settings-league')
  const { mudcats, mudcatsDivision, leagueA } = world.ids
  const { admin, coach, member, slugger, visitor } = world.accounts
  const slug = await slugIn(ctx, 'team', mudcats)
  const leagueSlug = await slugIn(ctx, 'league', leagueA)
  const divisionSlug = await slugIn(ctx, 'division', mudcatsDivision)
  const season = await seasonIn(ctx, leagueA)
  const mookie = await slugIn(ctx, 'user', slugger.userId)
  const origin = ctx.stack.origin.replace(/\/+$/, '')
  const named = `Mudcats ${world.nonce}`

  const everyTab = async (web: WebSession, who: string): Promise<void> => {
    await mayCopy(ctx, web)
    await go({ origin }, web, `/teams/${mudcats}`, named)
    for (const tab of ['Videos', 'Schedule', 'Team', 'Stats']) {
      await tap(web, tab, 'tab')
      await showsSlug(web, 'group', slug, `${who}, ${tab}`)
      expect(await copied(web), `${who}, ${tab}`).equals(slug)
      await pause(2300)
    }
    for (const [path, own] of [
      [`/groups/league/${leagueA}`, leagueSlug],
      [`/groups/division/${mudcatsDivision}`, divisionSlug]
    ] as const) {
      await web.m.openLink({ link: origin + path })
      await showsSlug(web, 'group', own, `${who}, ${path}`)
    }
  }
  const visitorWeb = await ctx.browser(PHONE)
  await everyTab(visitorWeb, 'signed out')
  await go({ origin }, visitorWeb, `/teams/${mudcats}`, named)
  await showsSlug(visitorWeb, 'group', slug, 'signed out')
  await pause(1500)
  await proveScreen(ctx, visitorWeb, 'public-team-slug.png')
  await visitorWeb.close()

  const web = await openSettings(ctx, { role: 'member', world })
  await everyTab(web.web, 'a non-member')
  // A player he may not open: the page that says so has no slug.
  await web.web.m.openLink({ link: `${origin}/players/${slugger.userId}` })
  await pause(4000)
  await ctx.checkpoint(
    'player-refused',
    {
      readBack: async () => {
        expect(await slugCard(web.web)).equals(null)
        expect(
          await web.web.web.evaluate(() => document.body.innerText)
        ).not.includes(mookie)
      }
    },
    web.web.m
  )

  await coachMudcats(ctx, world, coach.userId)
  const lines: string[] = []
  const read = readers(ctx, lines)
  const list = `/teams?view=public&query=${encodeURIComponent(named)}`
  for (const [account, reads] of [
    [
      null,
      [
        [`/teams/${mudcats}`, '200', [slug]],
        [list, '200', []],
        [`/leagues/${leagueA}`, '200', [leagueSlug]],
        [`/divisions/${mudcatsDivision}`, '200', [divisionSlug]],
        [`/seasons/${season.id}`, '200', [season.slug]],
        [`/seasons?league=${leagueA}`, '200', []],
        [`/divisions?view=public&league=${leagueA}`, '200', []],
        [`/players/${slugger.userId}`, '401', []],
        ['/me/account', '401', []]
      ]
    ],
    [
      visitor,
      [
        [`/teams/${mudcats}`, '200', [slug]],
        [`/players/${slugger.userId}`, '404', []],
        [`/teams/${mudcats}/people/${slugger.userId}`, '404', []],
        [`/users/${slugger.userId}/administration`, '403', []]
      ]
    ],
    [
      coach,
      [
        [`/players/${slugger.userId}`, '200', [mookie]],
        [`/teams/${mudcats}/people/${slugger.userId}`, '200', [mookie]],
        [`/teams/${mudcats}/roster`, '200', []]
      ]
    ],
    [
      member,
      [['/me/account', '200', [await slugIn(ctx, 'user', member.userId)]]]
    ],
    [
      admin,
      [
        [`/users/${slugger.userId}/account`, '200', [mookie]],
        [`/users/${slugger.userId}/administration`, '200', [mookie]],
        [`/users?view=directory&q=${slugger.email}`, '200', []]
      ]
    ]
  ] as Array<[FixtureAccount | null, Array<[string, string, string[]]>]>) {
    const get = await read.as(account)
    for (const [path, status, slugs] of reads)
      expect(get(path), `${String(account?.displayName)} ${path}`).deep.equals({
        status,
        slugs
      })
  }
  writeFileSync(ctx.artifact('slug-readers.log'), lines.join('\n') + '\n')
}

/**
 * A team whose slug is as long as one can be, 35 characters: made from its
 * first word, and kept when it is given a shorter name.
 */
async function longTeam(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<{ id: string; name: string; slug: string }> {
  const id = newId('team')
  const name = `Thunderbirds ${world.nonce}`
  await insert(stackSql(ctx), 'teams', {
    id,
    name: 'SilverbrookThunderbirdsAllStar',
    kind: 'full'
  })
  await stackSql(ctx)('update teams set name = $2 where id = $1', [id, name])
  const slug = await slugIn(ctx, 'team', id)
  expect(slug.length, 'the longest slug').equals(35)
  return { id, name, slug }
}

async function layout(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('settings-league')
  const { slugger, admin } = world.accounts
  const { mudcats } = world.ids
  const long = await longTeam(ctx, world)
  const mookie = await slugIn(ctx, 'user', slugger.userId)
  const babe = await slugIn(ctx, 'user', admin.userId)
  const origin = ctx.stack.origin.replace(/\/+$/, '')
  for (const width of [320, 375, 402, 874, 1440]) {
    const size = {
      width,
      height: width === 874 ? 402 : width === 1440 ? 900 : 874
    }
    const { web } = await openSettings(ctx, { size, world })
    const at = (what: string): string => `${width}: ${what}`
    await go({ origin }, web, `/teams/${long.id}`, long.name)
    await showsSlug(web, 'group', long.slug, at('a long team slug'))
    await ctx.checkpoint(
      `long-team-${width}`,
      {
        readBack: async () => {
          await showsSlug(web, 'group', long.slug, at('a long team slug'))
        }
      },
      web.m
    )
    await go(
      { origin },
      web,
      `/groups/team/${long.id}/settings`,
      'TEAM DETAILS'
    )
    await showsSlug(web, 'group', long.slug, at('Team settings'))
    // With the pill, and on his own page without one.
    await go({ origin }, web, `/players/${slugger.userId}`, 'Mookie')
    await web.m.assertVisible({ css: PILL, timeout: 15000 })
    const card = await showsSlug(web, 'person', mookie, at('a player'))
    expect(card.pill, at('the pill')).not.equals(null)
    expect(
      Math.abs(
        (card.pill!.top +
          card.pill!.bottom -
          card.copy.top -
          card.copy.bottom) /
          2
      ),
      at('the slug and the pill share a line')
    ).most(1)
    await go(
      { origin },
      web,
      `/teams/${mudcats}/people/${admin.userId}`,
      'Babe Ruth'
    )
    const own = await showsSlug(web, 'person', babe, at('his own page'))
    expect(own.pill, at('no pill on his own page')).equals(null)

    if (width === 320) {
      // The place sends the name to a line of its own, right under the
      // emblem's row: nothing is left of the height it had beside it.
      await go({ origin }, web, `/teams/${mudcats}`, ' Place')
      await pause(1500)
      const gap = await web.web.evaluate(() => {
        const words = [
          ...document.querySelectorAll('[data-testid="team-hero-words"]')
        ].at(-1)!
        const row = document.querySelector('[data-testid="team-card-end"]')!
          .parentElement!.firstElementChild!
        return (
          words.getBoundingClientRect().top - row.getBoundingClientRect().bottom
        )
      })
      expect(gap, at('the name under the emblem')).within(0, 24)
    }

    // The pills pin below the card, whoever reads it.
    if (width !== 402 && width !== 1440) {
      await web.close()
      continue
    }
    const outsider = await openSettings(ctx, { size, world, role: 'member' })
    for (const [who, page] of [
      ['a manager', web],
      ['an outsider', outsider.web]
    ] as const) {
      await go({ origin }, page, `/teams/${mudcats}?tab=schedule`, 'Mudcats')
      await showsSlug(
        page,
        'group',
        await slugIn(ctx, 'team', mudcats),
        at(who)
      )
      const [start, one, two] = [
        await scrolledTo(page, 'Team sections', 0),
        await scrolledTo(page, 'Team sections', 420),
        await scrolledTo(page, 'Team sections', 560)
      ]
      expect(one.pills, at(`${who}: the pills rose`)).lessThan(start.pills)
      expect(two.pills, at(`${who}: the pills are pinned`)).closeTo(
        one.pills,
        1
      )
      expect(two.slug, at(`${who}: the slug went under`)).lessThan(two.pills)
    }
    await outsider.web.close()
    await web.close()
  }
}

const LARGEST = 'accessibilityExtraExtraExtraLarge'

async function layoutOnPhone(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('settings-league')
  const { slugger, admin } = world.accounts
  const long = await longTeam(ctx, world)
  const mookie = await slugIn(ctx, 'user', slugger.userId)
  await sayAdult(ctx, [admin.userId, slugger.userId])
  const { m, appId } = await signedInPhone(ctx, 'admin')
  const ios = ctx.surface === 'ios-app'
  const visit = async (path: string): Promise<void> => {
    await openInApp(m, appId, appLink(path))
  }

  await visit(`teams/${long.id}`)
  const team = await phoneShows(m, 'group', long.slug, 'a long team slug')
  await settle(m, 3000)
  writeFileSync(ctx.artifact('long-slug-phone.png'), await m.screenshot())
  await pillDrawn(m, 'Videos', 'a team')
  // The button takes a press 22 points above its middle, over its own edge.
  const points = (team.copy.bottom - team.copy.top) / 40
  await pressAt(m, team.copy, { y: -22 * points })
  await visit('discover')
  await phoneFinds(m, long.name)

  await visit(`players/${slugger.userId}`)
  await m.assertVisible({ id: 'person-message', timeout: 30000 })
  const player = await phoneShows(m, 'person', mookie, 'a player')
  await pillDrawn(m, 'Videos', 'a player')
  expect(player.pill, 'the pill').not.equals(null)
  // And one 18 points below it, past the end of the slug's line.
  await pressAt(m, player.copy, { y: 18 * points })
  await visit('discover')
  await phoneFinds(m, 'Mookie Betts')
  await visit(`players/${slugger.userId}`)
  await m.assertVisible({ id: 'person-message', timeout: 30000 })
  await phoneShows(m, 'person', mookie, 'a player again')
  await ctx.checkpoint(
    'player-card',
    { expect: [{ id: 'hero-slug' }, { id: 'person-message' }] },
    m
  )
  if (!ios) return

  await masonCommand('text-size', { commands: ['setTextSize'] }, () =>
    m.setTextSize({ size: LARGEST })
  )
  try {
    await m.openLink({ link: appLink(`players/${slugger.userId}`) })
    await m.assertVisible({ id: 'person-message', timeout: 30000 })
    await settle(m, 3000)
    writeFileSync(ctx.artifact('slug-large-text.png'), await m.screenshot())
    const large = await phoneShows(m, 'person', mookie, 'the largest text')
    expect(large.pill!.bottom, 'the pill stands on the line above').most(
      large.words.top + 2
    )
    // The gear came after the name and took width from it. One line of it is
    // less tall than the slug's two.
    expect(
      await phoneTextHeight(m, 'Mookie Betts'),
      'the name keeps every line at the largest text'
    ).greaterThan((large.words.bottom - large.words.top) * 1.2)
    const refused = await rule(ctx, admin.userId, 'dm-start', 'fail')
    await withRules([refused], async () => {
      await m.tapOn({ id: 'person-message' })
      await m.assertVisible({ text: exactly(REFUSED), timeout: 15000 })
      // The message pushes the last line down, off a short screen.
      await m.scrollUntilVisible({
        element: { id: 'hero-slug' },
        timeout: 15000
      })
      await settle(m, 2000)
      const after = await phoneShows(m, 'person', mookie, 'refused')
      const line = (await phoneBoxes(m))('person-message')
      expect(line!.bottom, 'above the slug still').most(after.words.top + 2)
    })
  } finally {
    await m.resetTextSize()
  }
}

const HERO_SCREENS = { ...HERO_PAGES, ...HERO_SETTINGS }

/**
 * What each film shows: a screen's changes from one on, by its label, and how
 * many of them.
 */
const FILMS: Record<
  string,
  Array<[screen: string, from: string, changes: number]>
> = {
  'division-page-motion': [
    ['division', 'the gear comes to its administrator, in the app', 1],
    ['division', 'Follow comes to somebody outside the division', 1],
    ['division', 'the schedule comes in place of Loading', 1],
    ['division', 'its games come', 2],
    ['division', 'the standings come', 3],
    ['division', 'the statistics come', 3],
    ['division', 'the people come', 3],
    ['division', 'a team leaves', 2]
  ],
  'league-page-motion': [
    ['league', 'Follow comes to somebody outside the league', 4],
    ['league', 'a division leaves its season', 3]
  ],
  'extra-parent-change': [
    ['extra-change', 'the preview says who approves', 10]
  ],
  'card-lines': [
    [
      'team',
      'the schedule comes in place of Loading, and the place with it',
      2
    ],
    ['team', 'the place opens above Follow', 1],
    ['player', 'the player comes', 2]
  ],
  'late-sections': [
    ['team', 'they ask for membership from Stats', 4],
    ['team', 'a reply is refused', 3],
    ['player', 'a request to be a guardian is refused', 4],
    ['person', 'a role is refused', 2],
    ['person', 'a coach gives up their own role, and every switch goes', 1],
    ['team-settings', 'the cards come', 3],
    ['team-settings', 'a player’s removal is refused', 2],
    ['league-settings', 'SafeSport and the people come', 1],
    ['account', 'the affiliations come', 2],
    ['account', 'its deletion is refused', 2],
    ['users', 'the logins cannot be read', 2]
  ],
  'form-errors': [
    ['team-settings', 'a name is refused', 4],
    ['division-settings', 'the range is refused', 2],
    ['account', 'the password form opens', 7]
  ],
  'time-frame-dialog': [['division-settings', 'the time frame is left', 11]],
  'person-states': [['users', 'the search fails', 5]],
  'name-saved-toast': [
    ['account', 'the refusal goes, with the next save held', 2]
  ]
}

/** The film a screen's change is in, if any. */
function filmOf(screen: string, changes: HeroChange[], at: number): string {
  for (const [film, parts] of Object.entries(FILMS))
    for (const [name, label, count] of parts) {
      if (name !== screen) continue
      const from = changes.findIndex(one => one.label.endsWith(`: ${label}`))
      expect(from, `${film}: ${label}`).least(0)
      if (at >= from && at < from + count) return film
    }
  return ''
}

/** Films a browser from now until the answer is called. */
function filming(
  ctx: HarnessContext,
  web: WebSession,
  name: string
): () => Promise<void> {
  let stop = (): void => undefined
  const over = new Promise<void>(resolve => {
    stop = resolve
  })
  const done = recordScreen(web.m, ctx.runDir, name, async () => {
    await over
  })
  return async () => {
    stop()
    await done
  }
}

/** What a page says of a read that the app gave up by itself. */
const GAVE_UP = 'Cannot reach TeamStation'

/** Makes every change at one size, and answers what went wrong in any. */
async function changesWell(
  ctx: HarnessContext,
  screens: Record<string, HeroChanges>,
  size: { width: number; height: number },
  films: boolean
): Promise<string[]> {
  const drawn = (name: string, width: number, height: number): string =>
    picture(ctx.artifact(`${name}.png`), width, height, 'orange')
  const { hero } = await heroWorldOn(ctx, {
    photo: drawn('photo', 256, 256),
    rowLogo: drawn('rowLogo', 128, 128),
    rowBackground: drawn('rowBackground', 1920, 224)
  })
  const on = new HeroStack(
    ctx,
    size,
    async (address, since) => await mailedCode(ctx, address, since)
  )
  const wrong: string[] = []
  const reel: {
    now?: { name: string; web: WebSession; end: () => Promise<void> }
  } = {}
  let parts = 0
  const cut = async (): Promise<void> => {
    await reel.now?.end()
    reel.now = undefined
  }
  on.leaving = cut
  try {
    for (const [screen, changesOf] of Object.entries(screens)) {
      const changes = changesOf(hero)
      for (const [at, change] of changes.entries()) {
        const name = films ? filmOf(screen, changes, at) : ''
        if (reel.now !== undefined && reel.now.name !== name) await cut()
        const label = `${size.width}: ${change.label}`
        const make = async (): Promise<void> => {
          await change.before?.(on)
          if (!films) {
            await movesWell(
              ctx,
              on.web,
              label,
              async () => {
                await change.act(on)
              },
              {
                ignore: leftOut(change, size.width),
                known: change.known,
                dips: change.dips,
                drifts: change.drifts
              }
            )
            return
          }
          if (name !== '' && reel.now?.web !== on.web) {
            await cut()
            reel.now = {
              name,
              web: on.web,
              end: filming(ctx, on.web, `${name}-${++parts}`)
            }
          }
          if (name !== '' && change.filmed !== undefined)
            await on.near(change.filmed)
          if (name !== '') await pause(1000)
          await change.act(on)
          if (name !== '') await pause(1200)
          if (change.label === 'Team settings: and a short one')
            await proveScreen(ctx, on.web, 'name-saved-after.png')
          // Until its toast has gone.
          if (name === 'name-saved-toast') await pause(4000)
        }
        try {
          try {
            await make()
          } catch (error) {
            const gaveUp =
              change.repeats === true && String(error).includes(GAVE_UP)
            if (!gaveUp) throw error
            await make()
          }
        } catch (error) {
          wrong.push(
            `${label}: ${error instanceof Error ? error.message : String(error)}`
          )
        }
      }
    }
  } finally {
    await cut()
    await on.close()
  }
  return wrong
}

/**
 * What the screens with a hero card change once they are on show, frame by
 * frame at both widths, and then filmed. All that went wrong is told at once.
 */
async function moves(
  ctx: HarnessContext,
  screens: Record<string, HeroChanges>
): Promise<void> {
  const wrong = [
    ...(await changesWell(ctx, screens, PHONE, false)),
    ...(await changesWell(ctx, screens, DESKTOP, false)),
    ...(await changesWell(ctx, screens, PHONE, true))
  ]
  expect(wrong, wrong.join('\n')).deep.equals([])
}
const motion = async (ctx: HarnessContext): Promise<void> => {
  await moves(ctx, HERO_SCREENS)
}
/** The same of the League and Division pages and an extra parent change. */
const groupMotion = async (ctx: HarnessContext): Promise<void> => {
  await moves(ctx, HERO_GROUPS)
}

export default defineHarness({
  id: 'people/slugs/show',
  title: 'Every hero card shows its slug and copies it',
  kind: 'e2e',
  covers: [
    'src/app/components/HeroSlug.tsx',
    'src/app/components/HeroCard.tsx',
    'src/app/chat/PersonMessageButton.tsx',
    'src/app/chat/chatClipboard.ts',
    'src/app/chat/chatClipboard.native.ts',
    'src/app/screens/TeamScreen.tsx',
    'src/app/screens/TeamPage.tsx',
    'src/app/screens/PlayerScreen.tsx',
    'src/app/screens/PersonProfileScreen.tsx',
    'src/app/screens/GroupSettingsScreen.tsx',
    'src/app/screens/GroupScreen.tsx',
    'src/app/screens/LeaguePage.tsx',
    'src/app/screens/DivisionPresentation.tsx',
    'src/app/screens/LevelPeopleTab.tsx',
    'src/app/screens/SeasonScreen.tsx',
    'src/app/screens/GroupLinkScreen.tsx',
    'src/app/screens/AccountScreen.tsx',
    'src/app/screens/UserManagementScreen.tsx',
    'src/app/screens/MembershipAccess.tsx',
    'src/app/screens/EventRsvpModal.tsx',
    'src/app/components/RoleRows.tsx',
    'src/app/screens/PlayerNamePrivacyRow.tsx',
    'src/app/components/DateRangePicker.tsx',
    'src/app/components/Expanding.tsx',
    'src/app/components/StateCrossFade.tsx',
    'src/app/components/SteadyButton.tsx',
    'src/server/groups/publicSummary.ts',
    'src/server/seasons/seasons.ts',
    'src/server/routes/players.ts',
    'src/server/routes/account.ts',
    'src/server/teams/personProfile.ts',
    'src/server/admin/userDirectory.ts',
    'src/server/slugs/**'
  ],
  stack: 'isolated',
  fixtures: ['settings-league', 'seasonless-league'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } },
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  scenarioOn: {
    'public-team': ['web-chromium'],
    motion: ['web-chromium'],
    'group-motion': ['web-chromium']
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 40,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'see-and-copy': async ctx => {
      if (ctx.surface === 'web-chromium') await seeAndCopy(ctx)
      else await seeAndCopyOnPhone(ctx)
    },
    'public-team': publicTeam,
    groups: showGroups,
    motion,
    'group-motion': groupMotion,
    layout: async ctx => {
      if (ctx.surface === 'web-chromium') await layout(ctx)
      else await layoutOnPhone(ctx)
    }
  }
})
