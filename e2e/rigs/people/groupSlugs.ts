import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { TeamStationClient } from '../../../src/common/api'
import { makeId } from '../../../src/common/ids'
import type { FixtureManifest } from '../../core/fixtures'
import { masonCommand } from '../../core/masonGap'
import type { HarnessContext, WebSession } from '../../core/spec'
import { recordScreen } from '../../core/video'
import type { Web } from '../../core/webReads'
import { appLink, openInApp } from '../app/pointAtStack'
import { apiToken } from '../media/recordingSeek'
import { stackApi } from '../media/stackSpace'
import { settle, signedInPhone } from '../platform/existingPlayerNative'
import {
  byLabel,
  byLabelStart,
  exactly,
  openSearch,
  proveScreen,
  readRows,
  rowName,
  SEARCH_FIELD,
  within
} from '../search/searchRig'
import { insert, stackSql } from '../umpires/seed'
import {
  copied,
  mayCopy,
  phoneFinds,
  phoneShows,
  pillDrawn,
  pressAt,
  rule,
  showsSlug,
  SLUG,
  type SlugCard,
  slugCard,
  withRules
} from './heroSlugs'
import { movesWell, paste, slugIn, withoutScrollBar } from './slugMotion'

/**
 * The slugs of leagues, divisions and seasons, as `people/slugs/show#groups`
 * reads and copies them on their hero cards and `people/slugs/find#groups`
 * pastes them in the fields that look for one.
 */

const FIELD = byLabel(SEARCH_FIELD)
const LINK_FIELD = byLabel('Search by name or city')
const PHONE = { width: 402, height: 874 }
const DESKTOP = { width: 1440, height: 900 }
/** The narrowest phone, where the longest slug takes two rows. */
const NARROW = { width: 320, height: 640 }
/** The largest text size the app supports. */
const LARGEST = 'extraExtraExtraLarge'
const WAIT = 15_000

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** A page with a card, and what its slug finds in Search. */
interface Page {
  /** Its screenshot, `<name>-after.png`. */
  name: string
  path: string
  slug: string
  finds: string
}

interface Groups {
  world: FixtureManifest
  /** The league's, a division's and a season's page, which anybody opens. */
  open: Page[]
  /** The league's and the division's settings. */
  settings: Page[]
  /** A division whose slug has 35 characters, coached by the member. */
  long: { id: string; name: string; slug: string }
  as: (role: string) => Promise<TeamStationClient>
}

async function groupsOf(ctx: HarnessContext): Promise<Groups> {
  const world = await ctx.fixture('seasonless-league')
  const { riverside, twelveU, spring2027 } = world.ids
  const { nonce } = world
  const sql = stackSql(ctx)
  const baseUrl = stackApi(ctx)
  const as = async (role: string): Promise<TeamStationClient> =>
    new TeamStationClient({
      baseUrl,
      token: await apiToken(baseUrl, world.accounts[role])
    })

  // Another season of the same name: its slug is its own.
  const second = await (
    await as('leagueAdmin')
  ).createSeason({
    idempotencyKey: makeId('season'),
    leagueId: riverside,
    name: 'Spring 2027',
    startsOn: '2027-03-01',
    endsOn: '2027-06-30',
    timezone: 'UTC'
  })
  const spring = await slugIn(ctx, 'season', spring2027)
  expect(second.slug, 'the second Spring 2027').equals(
    await slugIn(ctx, 'season', second.id)
  )
  expect(second.slug).not.equals(spring)
  for (const slug of [spring, second.slug]) expect(slug).matches(/^spring2027-/)

  // As long as one can be: made from its first word, and kept when renamed.
  const longId = makeId('division')
  const longName = `Thunderbirds ${nonce}`
  await insert(sql, 'divisions', {
    id: longId,
    name: 'SilverbrookThunderbirdsAllStar',
    league_id: riverside,
    year: 2027,
    starts_on: '2027-03-01',
    ends_on: '2027-06-30',
    timezone: 'UTC'
  })
  await sql('update divisions set name = $2 where id = $1', [longId, longName])
  await insert(sql, 'scope_roles', {
    id: makeId('scopeRole'),
    user_id: world.accounts.divisionMember.userId,
    scope_type: 'division',
    scope_id: longId,
    role: 'coach'
  })
  const longSlug = await slugIn(ctx, 'division', longId)
  expect(longSlug.length, 'the longest slug').equals(35)

  const league = {
    slug: await slugIn(ctx, 'league', riverside),
    finds: `Riverside LL ${nonce}`
  }
  const division = {
    slug: await slugIn(ctx, 'division', twelveU),
    finds: `12U ${nonce}`
  }
  return {
    world,
    as,
    open: [
      { name: 'league-page', path: `/groups/league/${riverside}`, ...league },
      {
        name: 'division-page',
        path: `/groups/division/${twelveU}`,
        ...division
      },
      {
        name: 'season-page',
        path: `/seasons/${spring2027}`,
        slug: spring,
        finds: 'Spring 2027'
      }
    ],
    settings: [
      {
        name: 'league-settings',
        path: `/groups/league/${riverside}/settings`,
        ...league
      },
      {
        name: 'division-settings',
        path: `/groups/division/${twelveU}/settings`,
        ...division
      }
    ],
    long: { id: longId, name: longName, slug: longSlug }
  }
}

/** A season made for the league, and its slug. */
export async function seasonIn(
  ctx: HarnessContext,
  league: string
): Promise<{ id: string; slug: string }> {
  const id = makeId('season')
  await insert(stackSql(ctx), 'seasons', {
    id,
    league_id: league,
    name: 'Spring 2027',
    starts_on: '2027-03-01',
    ends_on: '2027-06-30',
    timezone: 'UTC'
  })
  return { id, slug: await slugIn(ctx, 'season', id) }
}

/** A browser of `size`, signed in as `role` or as nobody. */
async function browserOf(
  ctx: HarnessContext,
  role: string | null,
  size: { width: number; height: number }
): Promise<WebSession> {
  const web = await ctx.browser(size)
  if (role !== null) {
    await web.m.openLink({ link: `${ctx.stack.origin}/sign-in` })
    await ctx.signIn(role, web.m)
  }
  return web
}
const visit = async (
  ctx: HarnessContext,
  web: WebSession,
  path: string
): Promise<void> => {
  await web.m.openLink({ link: ctx.stack.origin.replace(/\/+$/, '') + path })
}

const rowsAre = async (web: Web, names: string[]): Promise<void> => {
  await within(WAIT, async () => {
    expect((await readRows(web)).map(rowName)).deep.equals(names)
  })
}

/** Copies each page's slug, and finds the page's group with it in Search. */
async function eachCopies(
  ctx: HarnessContext,
  web: WebSession,
  who: string,
  pages: Page[],
  proves: boolean
): Promise<void> {
  await mayCopy(ctx, web)
  for (const page of pages) {
    const where = `${who}, ${page.name}`
    await visit(ctx, web, page.path)
    await showsSlug(web, 'group', page.slug, where)
    await web.m.waitForAnimationToEnd().catch(() => undefined)
    await pause(2500)
    if (proves) await proveScreen(ctx, web, `${page.name}-after.png`)
    const text = await copied(web)
    expect(text, where).equals(page.slug)
    await openSearch(ctx, web)
    await paste(web, FIELD, text)
    await ctx.checkpoint(
      `${page.name}-${who.replaceAll(' ', '-')}`,
      {
        readBack: async () => {
          await rowsAre(web, [page.finds])
        }
      },
      web.m
    )
  }
}

/**
 * A member's division at its own address, its page's read held, and that read
 * let go under `watch`: the card is there first, without its slug.
 */
async function arrives(
  ctx: HarnessContext,
  web: WebSession,
  member: string,
  division: { id: string; name: string; slug: string },
  watch: (act: () => Promise<void>) => Promise<void>
): Promise<{ before: number; card: SlugCard }> {
  const read = await rule(ctx, member, 'group-read', 'defer', division.id)
  let before = 0
  await withRules([read], async () => {
    await visit(ctx, web, `/divisions/${division.id}`)
    await web.m.assertVisible({ text: exactly(division.name) })
    await within(WAIT, async () => {
      expect(await read.held(), 'the division is still being read').least(1)
      expect(new URL(await web.web.url()).pathname).includes(division.id)
    })
    await pause(1500)
    expect(await slugCard(web), 'no slug before the read').equals(null)
    before = await heroHeight(web)
    await watch(async () => {
      await read.clear()
      await web.m.assertVisible({ css: SLUG, timeout: 10_000 })
    })
  })
  const card = await slugCard(web)
  expect(card, 'the slug').not.equals(null)
  expect(card!.slug).equals(division.slug)
  expect(card!.cut, 'the slug is whole').equals(false)
  return { before, card: card! }
}

/** How tall the card at the top of the page on top is: its pills' top below it. */
async function heroHeight(web: Web): Promise<number> {
  return await web.web.evaluate(() => {
    const pills = [
      ...document.querySelectorAll('[aria-label="Division sections"]')
    ].find(
      node =>
        node.closest('[data-scene-role="covered"], [aria-hidden="true"]') ===
        null
    )
    return pills === undefined ? -1 : pills.getBoundingClientRect().top
  })
}

export async function showGroups(ctx: HarnessContext): Promise<void> {
  if (ctx.surface !== 'web-chromium') {
    await showGroupsOnPhone(ctx)
    return
  }
  const { world, open, settings, long } = await groupsOf(ctx)
  const admin = await browserOf(ctx, 'leagueAdmin', PHONE)
  await eachCopies(ctx, admin, 'an administrator', [...open, ...settings], true)
  await admin.close()
  for (const [role, who] of [
    ['divisionMember', 'a member'],
    [null, 'signed out']
  ] as const) {
    const web = await browserOf(ctx, role, DESKTOP)
    await eachCopies(ctx, web, who, open, false)
    await web.close()
  }

  const member = world.accounts.divisionMember.userId
  const twelveU = {
    id: world.ids.twelveU,
    name: open[1].finds,
    slug: open[1].slug
  }
  for (const size of [PHONE, DESKTOP]) {
    const web = await browserOf(ctx, 'divisionMember', size)
    const label = `${size.width}: a division's slug comes`
    const { before } = await arrives(ctx, web, member, twelveU, async act => {
      await movesWell(ctx, web, label, act, { maxMs: 3000 })
    })
    expect(
      await heroHeight(web),
      `${label}: the card keeps its height`
    ).closeTo(before, 1)
    await showsSlug(web, 'group', twelveU.slug, label)
    await web.close()
  }

  // One that takes two rows: both fit beside the button that copies it.
  const narrow = await browserOf(ctx, 'divisionMember', NARROW)
  const label = `${NARROW.width}: a slug of 35 characters comes`
  const { before, card } = await arrives(
    ctx,
    narrow,
    member,
    long,
    async act => {
      await movesWell(ctx, narrow, label, act, { maxMs: 3000 })
    }
  )
  expect(card.words.bottom - card.words.top, `${label}: two rows`).greaterThan(
    26
  )
  expect(card.page.content, `${label}: nothing scrolls sideways`).most(
    card.page.window
  )
  expect(
    await heroHeight(narrow),
    `${label}: the card keeps its height`
  ).closeTo(before, 1)
  await proveScreen(ctx, narrow, 'long-division-slug.png')
  await narrow.close()

  const film = await browserOf(ctx, 'divisionMember', PHONE)
  await recordScreen(film.m, ctx.runDir, 'division-slug-arrives', async () => {
    await arrives(ctx, film, member, twelveU, async act => {
      await pause(1000)
      await act()
      await pause(1500)
    })
  })
  await film.close()
}

async function showGroupsOnPhone(ctx: HarnessContext): Promise<void> {
  const { open, settings, long } = await groupsOf(ctx)
  const { m, appId } = await signedInPhone(ctx, 'leagueAdmin')
  for (const page of [...open, ...settings]) {
    await openInApp(m, appId, appLink(page.path))
    const { copy } = await phoneShows(m, 'group', page.slug, page.name)
    await settle(m, 1500)
    await pressAt(m, copy)
    await openInApp(m, appId, appLink('discover'))
    await phoneFinds(m, page.finds)
    await ctx.checkpoint(
      `${page.name}-copied`,
      { expect: [{ text: exactly(`Open ${page.finds}`) }] },
      m
    )
  }
  await openInApp(m, appId, appLink(`groups/division/${long.id}`))
  await phoneShows(m, 'group', long.slug, 'a long division slug')
  await openInApp(
    m,
    appId,
    appLink(`groups/division/${long.id}?tab=schedule&when=upcoming`)
  )
  await m.assertVisible({ text: 'Upcoming', timeout: 30000 })
  await settle(m, 1500)
  await pillDrawn(m, 'Schedule', 'a division')
  await pillDrawn(m, 'Upcoming', 'a division’s games')
  if (ctx.surface !== 'ios-app') return

  await masonCommand('text-size', { commands: ['setTextSize'] }, () =>
    m.setTextSize({ size: LARGEST })
  )
  try {
    await m.openLink({ link: appLink(`groups/division/${long.id}`) })
    await m.assertVisible({ text: exactly(long.name), timeout: 30000 })
    await settle(m, 3000)
    writeFileSync(ctx.artifact('division-large-text.png'), await m.screenshot())
    // Beside its badge the name takes more lines at this size, which can push
    // the slug below the screen.
    await m.scrollUntilVisible({
      element: { id: 'hero-slug' },
      centerElement: true,
      timeout: 90_000
    })
    await settle(m, 1500)
    await phoneShows(m, 'group', long.slug, 'the largest text')
    writeFileSync(
      ctx.artifact('division-slug-large-text.png'),
      await m.screenshot()
    )
  } finally {
    await m.resetTextSize()
  }
}

/** The names of the shown cards whose labels begin with `verb`. */
async function offered(web: Web, verb: string): Promise<string[]> {
  return await web.web.evaluate(
    (css: string, start: string) =>
      [...document.querySelectorAll(css)]
        .filter(
          node =>
            node.getClientRects().length > 0 &&
            node.closest(
              '[data-scene-role="covered"], [aria-hidden="true"]'
            ) === null
        )
        .map(
          node =>
            node.getAttribute('aria-label')!.slice(start.length).split(', ')[0]
        ),
    byLabelStart(verb),
    verb
  )
}

/**
 * Follows `name` from its row in Search, then stops, each answer held and then
 * let go: `watch` sees the press and the answer.
 */
async function follows(
  ctx: HarnessContext,
  web: WebSession,
  person: string,
  name: string,
  watch: (label: string, act: () => Promise<void>) => Promise<void>
): Promise<void> {
  for (const [kind, before, after] of [
    ['follow', `Follow ${name}`, `Unfollow ${name}`],
    ['unfollow', `Unfollow ${name}`, `Follow ${name}`]
  ] as const) {
    await web.m.assertVisible({ css: byLabel(before), timeout: WAIT })
    const answer = await rule(ctx, person, kind, 'defer')
    await withRules([answer], async () => {
      await watch(`${kind} is pressed`, async () => {
        await web.m.tapOn({ css: byLabel(before) })
        await within(WAIT, async () => {
          expect(await answer.held(), `${kind} waits`).least(1)
        })
      })
      await watch(`${kind} is answered`, async () => {
        await answer.clear()
        await web.m.assertVisible({ css: byLabel(after), timeout: WAIT })
      })
    })
  }
}

export async function findGroups(ctx: HarnessContext): Promise<void> {
  const { world, open, as } = await groupsOf(ctx)
  const { ids, nonce } = world
  const [league, division, season] = open
  const minors = `Minors ${nonce}`
  const minorsSlug = await slugIn(ctx, 'division', ids.minors)
  const lakesideSlug = await slugIn(ctx, 'league', ids.lakeside)
  const winter = `Lakeside Winter 2027 ${nonce}`
  const winterSlug = await slugIn(ctx, 'division', ids.lakesideWinter2027)

  for (const [role, size] of [
    [null, DESKTOP],
    ['leagueAdmin', PHONE]
  ] as const) {
    const web = await browserOf(ctx, role, size)
    const who = role ?? 'signed-out'
    for (const [page, path] of [
      [league, `/groups/league/${ids.riverside}`],
      [division, `/groups/division/${ids.twelveU}`],
      [season, `/seasons/${ids.spring2027}`]
    ] as const) {
      await openSearch(ctx, web)
      await paste(web, FIELD, page.slug)
      await rowsAre(web, [page.finds])
      if (page === season && role !== null) {
        const [row] = await readRows(web)
        expect(row.text, 'its league, and its kind')
          .includes(league.finds)
          .and.matches(/season/i)
        expect(row.follow, 'nobody follows a season').equals(null)
        await proveScreen(ctx, web, 'season-slug-after.png')
      }
      await web.m.tapOn({ css: byLabelStart(`Open ${page.finds}`) })
      await ctx.checkpoint(
        `${page.name}-opens-${who}`,
        {
          readBack: async () => {
            await within(WAIT, async () => {
              expect(new URL(await web.web.url()).pathname).equals(path)
            })
          }
        },
        web.m
      )
    }
    // By its name a season is not found, as before. Another scenario's division
    // may have the same name, so only rows that say they are seasons count.
    await openSearch(ctx, web)
    await paste(web, FIELD, season.finds)
    await pause(3000)
    const byName = await readRows(web)
    expect(
      byName.filter(row => /season/i.test(row.text)).map(rowName),
      'no season by its name'
    ).not.includes(season.finds)

    // The season's row takes the place of the rows before it.
    if (role !== null) {
      await paste(web, FIELD, nonce)
      await within(WAIT, async () => {
        expect((await readRows(web)).length).greaterThan(1)
      })
      await movesWell(
        ctx,
        web,
        `${size.width}: a season's row comes`,
        async () => {
          await paste(web, FIELD, season.slug)
          await rowsAre(web, [season.finds])
        }
      )
    }
    await web.close()
  }

  // Somebody with no part in the league follows the division found, and stops.
  const fan = world.accounts.lakesideAdmin.userId
  for (const size of [PHONE, DESKTOP]) {
    const page = await browserOf(ctx, 'lakesideAdmin', size)
    await openSearch(ctx, page)
    await paste(page, FIELD, division.slug)
    await rowsAre(page, [division.finds])
    await follows(ctx, page, fan, division.finds, async (label, act) => {
      await movesWell(ctx, page, `${size.width}: ${label}`, act)
    })
    await page.close()
  }
  const film = await browserOf(ctx, 'lakesideAdmin', PHONE)
  await openSearch(ctx, film)
  await paste(film, FIELD, nonce)
  await within(WAIT, async () => {
    expect((await readRows(film)).length).greaterThan(1)
  })
  await recordScreen(film.m, ctx.runDir, 'season-slug-motion', async () => {
    await pause(1000)
    await paste(film, FIELD, season.slug)
    await rowsAre(film, [season.finds])
    await pause(1500)
    await paste(film, FIELD, division.slug)
    await rowsAre(film, [division.finds])
    await pause(1000)
    await follows(ctx, film, fan, division.finds, async (_label, act) => {
      await act()
      await pause(1000)
    })
  })
  await film.close()

  const web = await browserOf(ctx, 'leagueAdmin', DESKTOP)
  const wide = async (
    act: () => Promise<void>,
    label: string
  ): Promise<void> => {
    await movesWell(ctx, web, `${DESKTOP.width}: ${label}`, act)
  }
  await openSearch(ctx, web)
  await paste(web, FIELD, nonce)
  await within(WAIT, async () => {
    expect((await readRows(web)).length).greaterThan(1)
  })
  await wide(async () => {
    await paste(web, FIELD, season.slug)
    await rowsAre(web, [season.finds])
  }, "a season's row comes")

  // A team's links: each finds what its slug names, of the kind it links.
  const links = `/groups/team/${ids.tigers}/link?direction=parents`
  const finds = async (
    slug: string,
    { choose = [], add = [] }: { choose?: string[]; add?: string[] }
  ): Promise<void> => {
    await paste(web, LINK_FIELD, slug)
    await within(WAIT, async () => {
      expect(await offered(web, 'Choose '), slug).deep.equals(choose)
      expect(await offered(web, 'Add '), slug).deep.equals(add)
    })
  }
  const linking = async (path: string): Promise<void> => {
    await visit(ctx, web, path)
    await web.m.assertVisible({ css: LINK_FIELD, timeout: 30_000 })
  }
  await linking(`${links}&target=league&relationship=parent`)
  await finds(lakesideSlug, { choose: [`Lakeside LL ${nonce}`] })
  await finds(winterSlug, {})
  await linking(`${links}&target=division&relationship=participation`)
  await finds(winterSlug, { choose: [winter] })
  await finds(season.slug, {})

  // From a season: the league's own division by its slug, though its name
  // does not match it, and another league's as a search by name gives it.
  await linking(
    `/groups/league/${ids.riverside}/link?target=division&relationship=parent&direction=children&seasonId=${ids.spring2027}`
  )
  await finds(minorsSlug, { add: [minors] })
  await finds(winterSlug, { choose: [winter] })
  await ctx.checkpoint('add-existing-by-slug', {}, web.m)

  // The slug outlives the name.
  const renamed = `Juniors ${nonce}`
  await (
    await as('leagueAdmin')
  ).updateGroup({ kind: 'division', id: ids.minors }, { name: renamed })
  expect(await slugIn(ctx, 'division', ids.minors)).equals(minorsSlug)
  await openSearch(ctx, web)
  await paste(web, FIELD, minorsSlug)
  await rowsAre(web, [renamed])

  // An extra parent change: a slug leaves its one card, and the division
  // chosen as the child brings the parent's step.
  for (const size of [PHONE, DESKTOP]) {
    const page = await browserOf(ctx, 'leagueAdmin', size)
    await visit(
      ctx,
      page,
      `/groups/league/${ids.lakeside}/link?target=team&relationship=parent&direction=children`
    )
    await page.m.assertVisible({ css: LINK_FIELD, timeout: 30_000 })
    await withoutScrollBar(page)
    await page.m.tapOn({ css: byLabelStart(`Choose Tigers ${nonce}`) })
    const more = { text: 'Add another parent change' }
    await page.m.scrollUntilVisible({ element: more, centerElement: true })
    await page.m.tapOn(more)
    await page.m.tapOn({ text: 'Find a division' })
    const choices = async (names: string[]): Promise<void> => {
      await within(WAIT, async () => {
        expect(await offered(page, 'Choose change ')).deep.equals(names)
      })
    }
    await within(WAIT, async () => {
      expect((await offered(page, 'Choose change ')).length).greaterThan(1)
    })
    await movesWell(ctx, page, `${size.width}: a slug leaves one`, async () => {
      await paste(page, byLabel('Search additional group'), minorsSlug)
      await choices([renamed])
    })
    await movesWell(
      ctx,
      page,
      `${size.width}: it is chosen as the child`,
      async () => {
        await page.m.tapOn({ css: byLabel(`Choose change ${renamed}`) })
        await page.m.assertVisible({
          text: exactly(`Choose the parent for ${renamed}.`),
          timeout: WAIT
        })
      },
      // The search field's Clear goes in one frame (#686).
      { known: true }
    )
    await page.close()
  }
  await web.close()
}
