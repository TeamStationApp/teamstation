import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import type { Web } from '../../../core/webReads'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import { player } from '../../../rigs/league/assessmentPeople'
import { findGroups, seasonIn } from '../../../rigs/people/groupSlugs'
import { limitedFields, opposingTeam } from '../../../rigs/people/slugFields'
import { movesWell, paste, slugIn } from '../../../rigs/people/slugMotion'
import {
  apiAs,
  keyboardAwayForChoice,
  labels,
  openFalconsSettings,
  openRosters,
  settle,
  signedInPhone,
  tap,
  tapAboveTabBar
} from '../../../rigs/platform/existingPlayerNative'
import { onTeam } from '../../../rigs/search/resultLines'
import {
  byLabel,
  byLabelStart,
  exactly,
  named,
  openSearch,
  PHONE,
  proveScreen,
  readRows,
  rowName,
  SEARCH_FIELD,
  within
} from '../../../rigs/search/searchRig'
import { insert, newId, stackSql } from '../../../rigs/umpires/seed'

/**
 * A whole slug finds its one team or person in the Search tab, in Add
 * Player and in a league's Add players, by what the reader may be shown: a
 * stranger by their short name, with nothing to open. The other fields that
 * look for a team or a person are in `slugFields.ts`, and what the slug of a
 * league, a division or a season finds is in `groupSlugs.ts`.
 */

const FIELD = byLabel(SEARCH_FIELD)
const DESKTOP = { width: 1440, height: 900 }

/** A browser of `size` signed in as `role`, one for each width a scenario needs. */
async function signedIn(
  ctx: HarnessContext,
  role: string,
  size: { width: number; height: number }
): Promise<WebSession> {
  const web = await ctx.browser(size)
  await web.m.openLink({ link: `${ctx.stack.origin}/sign-in` })
  await ctx.signIn(role, web.m)
  return web
}

const visit = async (
  ctx: HarnessContext,
  web: WebSession,
  path: string
): Promise<void> => {
  await web.m.openLink({ link: ctx.stack.origin + path })
}
const NOTHING = 'Nothing matches.'

/** Waits until the rows read exactly `names`. */
async function rowsAre(web: Web, names: string[]): Promise<void> {
  await within(15000, async () => {
    expect((await readRows(web)).map(rowName)).deep.equals(names)
  })
}

/** Waits until the rows read each of `names`, whatever else they read. */
async function rowsHave(web: Web, names: string[]): Promise<void> {
  await within(15000, async () => {
    expect((await readRows(web)).map(rowName)).includes.members(names)
  })
}

/** Waits until the one row reads `name` and opens nothing. */
async function onlyAStranger(web: Web, name: string): Promise<void> {
  await within(15000, async () => {
    const rows = await readRows(web)
    expect(rows.length, 'one row').equals(1)
    expect(rows[0].text).includes(name)
    expect(rows[0].label, 'no target').equals('')
    expect(rows[0].follow).equals(null)
  })
}

/** Waits for the page to say, or to stop saying, `text`. */
async function says(web: Web, text: string, shown = true): Promise<void> {
  await web.web.waitFor(
    (wanted: string, on: boolean) =>
      [...document.querySelectorAll('div')].some(
        node =>
          node.children.length === 0 &&
          node.textContent === wanted &&
          node.closest('[aria-hidden="true"]') === null
      ) === on,
    { timeout: 15000 },
    text,
    shown
  )
}

/** Waits until places are suggested, or until none is drawn. */
async function suggests(web: Web, shown: boolean): Promise<void> {
  await web.web.waitFor(
    (on: boolean) =>
      (document.querySelector('[data-testid="location-suggestions"]') !==
        null) ===
      on,
    { timeout: 15000 },
    shown
  )
}

/** Where the group mate's affiliations line stands in its row, over 4 s. */
async function lineMoves(web: Web): Promise<void> {
  const seen = new Set<string>()
  for (let read = 0; read < 9; read++) {
    seen.add(
      await web.web.evaluate(() => {
        const line = document.querySelector(
          '[data-testid="search-result-associations-motion"]'
        )
        return line === null ? 'missing' : getComputedStyle(line).transform
      })
    )
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  expect([...seen], 'the row draws the line').not.includes('missing')
  expect(seen.size, 'the long line moves in its row').greaterThan(1)
}

async function searchTab(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('search')
  const sql = stackSql(ctx)
  const { otherTeam } = world.ids
  const freeman = world.accounts.teammate.userId
  const mate = world.accounts.divisionPlayer.userId
  // Corbin Burnes joins the reader's team, and the two of them play for enough
  // others that his line, which names only what they share, is a long one.
  await onTeam(sql, otherTeam, [mate])
  const freemanTeams: string[] = []
  for (const name of ['Freeman Hawks', 'Freeman Owls', 'Freeman Herons']) {
    const id = newId('team')
    await insert(sql, 'teams', {
      id,
      name: named(world, name),
      league_id: world.ids.otherLeague
    })
    await onTeam(sql, id, [mate, world.accounts.stranger.userId])
    freemanTeams.push(named(world, name))
  }
  const slug = await slugIn(ctx, 'user', freeman)
  const teamSlug = await slugIn(ctx, 'team', otherTeam)
  const desert = named(world, 'Desert Hawks')

  // Yoshinobu Yamamoto plays only in the Desert league: Freddie Freeman and
  // he share no group.
  const web = await signedIn(ctx, 'stranger', PHONE)
  await openSearch(ctx, web)

  // A group mate, whose long line moves in the row, and whose page opens.
  await paste(web, FIELD, 'Corbin')
  await web.m.assertVisible({
    css: byLabelStart('Open Corbin'),
    timeout: 15000
  })
  await lineMoves(web)
  await web.m.tapOn({ css: byLabelStart('Open Corbin') })
  await ctx.checkpoint(
    'group-mate-opens',
    {
      readBack: async () => {
        await within(15000, async () => {
          expect(new URL(await web.web.url()).pathname).includes(mate)
        })
      }
    },
    web.m
  )
  await web.m.back()
  await web.m.assertVisible({
    css: byLabelStart('Open Corbin'),
    timeout: 15000
  })

  // A place narrows the teams found by their first letters.
  const letters = `des ${world.nonce}`
  const inPhoenix = [desert, named(world, 'Desert Hawks League')]
  const seesDesert = async (yes: boolean): Promise<void> => {
    await within(15000, async () => {
      const names = (await readRows(web)).map(rowName)
      for (const name of inPhoenix)
        expect(names.includes(name), `${name} found`).equals(yes)
    })
  }
  await paste(web, FIELD, letters)
  await seesDesert(true)
  await paste(web, FIELD, 'californ')
  await web.m.tapOn({ css: byLabel('Choose California'), timeout: 15000 })
  await web.m.tapOn({ css: FIELD })
  await web.m.inputText({ text: letters })
  await web.m.assertVisible({
    css: byLabelStart(`Open ${named(world, 'Demo Hawks')}`),
    timeout: 15000
  })
  await seesDesert(false)
  await ctx.checkpoint(
    'place-narrows',
    {
      expect: [
        { text: exactly('Remove California') },
        { text: exactly(`Open ${desert}`), absent: true }
      ]
    },
    web.m
  )
  // Nothing narrows a whole slug: the Phoenix team, with California chosen.
  await paste(web, FIELD, teamSlug)
  await rowsAre(web, [desert])
  await ctx.checkpoint(
    'team-slug-past-a-place',
    { expect: [{ text: exactly('Remove California') }] },
    web.m
  )
  await web.m.tapOn({ css: byLabel('Clear search') })
  await web.m.tapOn({ css: FIELD })
  await web.m.pressKey({ key: 'Backspace' })
  await ctx.checkpoint(
    'place-removed',
    { expect: [{ text: exactly('Remove California'), absent: true }] },
    web.m
  )
  await web.m.inputText({ text: letters })
  await seesDesert(true)

  // His name finds only teams; his whole slug finds him, with nothing to
  // open; a letter short, it finds nobody.
  await paste(web, FIELD, 'Freeman')
  await rowsHave(web, freemanTeams)
  await paste(web, FIELD, slug)
  await onlyAStranger(web, 'Freddie F')
  // By its place: the row takes no press, so there is no control to name.
  const middle = await web.web.evaluate(() => {
    const row = document.querySelector('[data-testid="search-result-row"]')!
    const box = row.getBoundingClientRect()
    return `${Math.round(box.x + box.width / 2)},${Math.round(box.y + box.height / 2)}`
  })
  await web.m.tapOn({ point: middle })
  await ctx.checkpoint(
    'stranger-by-slug',
    {
      expect: [
        { text: exactly('Freddie F') },
        { text: '.*Freddie Freeman.*', absent: true }
      ],
      readBack: async () => {
        await onlyAStranger(web, 'Freddie F')
        expect(new URL(await web.web.url()).pathname).equals('/discover')
        expect(
          await web.web.evaluate(
            () =>
              document.querySelectorAll(
                '[data-testid="search-result-row"] [role="button"]'
              ).length
          ),
          'no button in the row'
        ).equals(0)
      }
    },
    web.m
  )
  await proveScreen(ctx, web, 'search-slug-after.png')
  await paste(web, FIELD, slug.slice(0, -1))
  await says(web, NOTHING)
  await rowsAre(web, [])

  // The same changes, frame by frame, on a phone's width and a desktop's.
  const changes = async (
    page: Web,
    step: (name: string, act: () => Promise<void>) => Promise<void>
  ): Promise<void> => {
    await step('several become one', async () => {
      await paste(page, FIELD, slug)
      await onlyAStranger(page, 'Freddie F')
    })
    await step('one becomes none', async () => {
      await paste(page, FIELD, slug.slice(0, -1))
      await says(page, NOTHING)
    })
    await step('suggested places come', async () => {
      await paste(page, FIELD, 'teme')
      await suggests(page, true)
    })
    await step('suggested places go', async () => {
      await paste(page, FIELD, slug)
      await suggests(page, false)
      await onlyAStranger(page, 'Freddie F')
    })
  }
  const wide = await signedIn(ctx, 'stranger', DESKTOP)
  await openSearch(ctx, wide)
  for (const [width, page] of [
    [PHONE.width, web],
    [DESKTOP.width, wide]
  ] as const) {
    await paste(page, FIELD, 'Freeman')
    await rowsHave(page, freemanTeams)
    await changes(page, async (name, act) => {
      await movesWell(ctx, page, `${width}: ${name}`, act)
    })
  }
  await wide.close()
  await paste(web, FIELD, 'Freeman')
  await rowsHave(web, freemanTeams)
  await recordScreen(web.m, ctx.runDir, 'search-slug-motion', async () => {
    const pause = async (): Promise<void> => {
      await new Promise(resolve => setTimeout(resolve, 1200))
    }
    await pause()
    await changes(web, async (_name, act) => {
      await act()
      await pause()
    })
  })

  // Signed out, a team is still found by its slug, and a person never is.
  await web.m.openLink({ link: `${ctx.stack.origin}/account` })
  await web.m.scrollUntilVisible({
    element: { text: 'Sign out' },
    centerElement: true
  })
  await web.m.tapOn({ text: 'Sign out' })
  await web.m.assertVisible({ text: 'Sign in to TeamStation', timeout: 30000 })
  await openSearch(ctx, web)
  await paste(web, FIELD, teamSlug)
  await rowsAre(web, [desert])
  await paste(web, FIELD, slug)
  await says(web, NOTHING)
  await ctx.checkpoint(
    'signed-out',
    {
      expect: [{ text: exactly('Freddie F'), absent: true }],
      readBack: async () => {
        await rowsAre(web, [])
      }
    },
    web.m
  )
}

/** The people the Add Player steps look for, by slug. */
interface Wanted {
  /** Jose Ramirez and Luis Arraez, of a team and league the coach is not in. */
  jose: string
  luis: string
  /** Clayton Kershaw, already a Falcon. */
  onTeam: string
  /** Corbin Burnes, whose team the coach's league owns. */
  eligible: string
  /** The page that adds players to the league's assessment. */
  leaguePath: string
}

async function wantedIn(
  ctx: HarnessContext,
  { ids, accounts }: FixtureManifest
): Promise<Wanted> {
  const sql = stackSql(ctx)
  const luis = await player(sql, 'Luis', 'Arraez', ids.gulls)
  // Somebody to ask: the approval goes to a stranger's guardian.
  for (const child of [ids.joseRamirez, luis])
    await insert(sql, 'user_links', {
      id: newId('userLink'),
      user_id: accounts.guardian.userId,
      related_user_id: child,
      kind: 'guardian',
      can_manage: true
    })
  const assessment = newId('assessment')
  await insert(sql, 'league_assessments', {
    id: assessment,
    league_id: ids.league,
    season_id: (await seasonIn(ctx, ids.league)).id,
    name: 'Spring tryouts',
    state: 'open',
    rubric: JSON.stringify([
      {
        id: 'arm',
        letter: 'A',
        name: 'Throwing',
        description: 'Accuracy to target',
        type: 'integer',
        minimum: 0,
        maximum: 5
      }
    ])
  })
  return {
    jose: await slugIn(ctx, 'user', ids.joseRamirez),
    luis: await slugIn(ctx, 'user', luis),
    onTeam: await slugIn(ctx, 'user', ids.claytonKershaw),
    eligible: await slugIn(ctx, 'user', ids.corbinBurnes),
    leaguePath: `/groups/league/${ids.league}/assessments/${assessment}/players/add`
  }
}

/** Makes the coach an administrator of the league, last: it widens whom they reach. */
async function administerLeague(
  ctx: HarnessContext,
  coach: string,
  league: string
): Promise<void> {
  await insert(stackSql(ctx), 'scope_roles', {
    id: newId('scopeRole'),
    user_id: coach,
    scope_type: 'league',
    scope_id: league,
    role: 'admin'
  })
}

/** The short names the server lists for the coach's search, in its order. */
async function serverOrder(
  ctx: HarnessContext,
  coach: { userId: string },
  team: string,
  typed: string
): Promise<string[]> {
  const api = await apiAs(ctx, coach)
  const rows = (await api(
    `/users?forTeam=${team}&q=${encodeURIComponent(typed)}`
  )) as Array<{ shortName: string }>
  return rows.map(row => row.shortName)
}

const PLAYERS = 'Search players'
const APPROVAL = '.*This needs approval first.*'
/** Letters that start several Owls' names. */
const LETTERS = 'ma'

async function addPlayerInBrowser(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('existing-player')
  const { coach } = world.accounts
  const { falcons, game, league } = world.ids
  const wanted = await wantedIn(ctx, world)
  const field = byLabel(PLAYERS)
  const choices = async (web: Web): Promise<string[]> =>
    await web.web.evaluate(() =>
      [...document.querySelectorAll('[aria-label^="Choose "]')]
        .map(node => ({
          top: node.getBoundingClientRect().top,
          name: String(node.getAttribute('aria-label')).slice(7)
        }))
        .sort((a, b) => a.top - b.top)
        .map(row => row.name)
    )
  const offers = async (web: Web, names: string[]): Promise<void> => {
    await within(15000, async () => {
      expect(await choices(web)).deep.equals(names)
    })
  }

  // Team settings.
  const phone = await signedIn(ctx, 'coach', PHONE)
  await visit(ctx, phone, `/groups/team/${falcons}/settings`)
  await phone.m.scrollUntilVisible({
    element: { text: 'Add Player' },
    centerElement: true
  })
  await phone.m.tapOn({ text: 'Add Player', timeout: 15000 })
  await phone.m.assertVisible({ css: field, timeout: 15000 })
  await paste(phone, field, LETTERS)
  const order = await serverOrder(ctx, coach, falcons, LETTERS)
  expect(order.length, 'several to put in order').greaterThan(2)
  await offers(phone, order)
  await paste(phone, field, wanted.onTeam)
  await phone.m.assertVisible({
    text: exactly(`No players match “${wanted.onTeam}”.`),
    timeout: 15000
  })
  await offers(phone, [])
  await paste(phone, field, wanted.jose)
  await offers(phone, ['Jose R'])
  await phone.m.tapOn({ css: byLabel('Choose Jose R') })
  await phone.m.tapOn({ css: byLabel('Add to Roster'), timeout: 15000 })
  await ctx.checkpoint(
    'settings-waits-for-approval',
    { expect: [{ text: APPROVAL, timeout: 15000 }] },
    phone.m
  )
  await proveScreen(ctx, phone, 'add-player-slug.png')

  // While scoring.
  const scoring = await signedIn(ctx, 'coach', DESKTOP)
  const { m } = scoring
  await visit(ctx, scoring, `/games/${game}/score`)
  await m.tapOn({ css: byLabel('Open scoring menu'), timeout: 60000 })
  await m.tapOn({ text: 'Set Team Rosters', timeout: 15000 })
  await m.tapOn({ css: byLabel('Home Team'), timeout: 15000 })
  const search = async (): Promise<void> => {
    await m.tapOn({ css: byLabel('Add Existing Player'), timeout: 15000 })
    await m.assertVisible({ css: field, timeout: 15000 })
  }
  await search()
  await paste(scoring, field, LETTERS)
  await offers(scoring, order)
  await paste(scoring, field, wanted.onTeam)
  await offers(scoring, [])
  await paste(scoring, field, wanted.jose)
  await offers(scoring, ['Jose R'])
  await paste(scoring, field, wanted.luis)
  await offers(scoring, ['Luis A'])
  await m.tapOn({ css: byLabel('Choose Luis A') })
  await m.tapOn({ css: byLabel('Add to Roster'), timeout: 15000 })
  await ctx.checkpoint(
    'scoring-waits-for-approval',
    { expect: [{ text: APPROVAL, timeout: 15000 }] },
    m
  )
  // Offline, the first slug finds him again, and one not asked finds nobody. A
  // browser's sockets outlive its network, so the stack drops the search's.
  await m.assertNotVisible({ css: field, timeout: 15000 })
  const control = ctx.stack.control!
  await control.setFault('socket-drop')
  try {
    await m.setNetworkConditions({ offline: true })
    await search()
    await paste(scoring, field, wanted.eligible)
    await offers(scoring, [])
    await paste(scoring, field, wanted.jose)
    await offers(scoring, ['Jose R'])
  } finally {
    await control.setFault(null)
    await m.setNetworkConditions({ offline: false })
  }
  await scoring.close()

  // A league's administrator, adding to its assessment.
  await administerLeague(ctx, coach.userId, league)
  await visit(ctx, phone, wanted.leaguePath)
  const pool = `[data-scene-role="top"] input${field}`
  await phone.m.assertVisible({ css: pool, timeout: 30000 })
  await paste(phone, pool, wanted.eligible)
  const row =
    '[data-scene-role="top"] [data-testid="search-result-row"] [role="button"]'
  await phone.m.assertVisible({
    css: `${row}[aria-label^="Corbin B"]`,
    timeout: 15000
  })
  await paste(phone, pool, wanted.jose)
  await phone.web.waitFor(
    (css: string) => document.querySelector(css) === null,
    { timeout: 15000 },
    row
  )
  await ctx.checkpoint(
    'league-offers-its-own',
    { expect: [{ text: '.*Jose R.*', absent: true }] },
    phone.m
  )
}

async function addPlayerOnPhone(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('existing-player')
  const { coach } = world.accounts
  const { falcons, league } = world.ids
  const wanted = await wantedIn(ctx, world)
  const { m, appId } = await signedInPhone(ctx, 'coach')
  /**
   * Types `text` into the empty field until the screen shows `sign`: an
   * iPhone's driver can lose letters as the keyboard rises.
   */
  const look = async (text: string, sign: string): Promise<void> => {
    for (let tries = 0; ; tries++) {
      await m.inputText({ text })
      try {
        await m.assertVisible({ text: sign, timeout: 10000 })
        return
      } catch (error) {
        if (tries === 2) throw error
      }
      await tap(m, 'Clear search')
      await tap(m, PLAYERS)
    }
  }
  const again = async (): Promise<void> => {
    await tap(m, 'Clear search')
    await tap(m, PLAYERS)
  }
  const choices = async (): Promise<string[]> => {
    const rows = (await labels(m))
      .filter(node => node.label.startsWith('Choose '))
      .sort((a, b) => a.y - b.y)
      .map(node => node.label.slice(7))
    return [...new Set(rows)]
  }
  /** The steps settings and scoring share, the list open. */
  const findAndAdd = async (slug: string, name: string): Promise<void> => {
    const order = await serverOrder(ctx, coach, falcons, LETTERS)
    await tap(m, PLAYERS)
    await look(LETTERS, `Choose ${order[0]}`)
    // The keyboard may cover the last of them.
    const drawn = await choices()
    expect(drawn.length, 'several in order').greaterThan(2)
    expect(drawn).deep.equals(order.slice(0, drawn.length))
    await again()
    await look(wanted.onTeam, `.*No players match.*${wanted.onTeam}.*`)
    expect(await choices()).deep.equals([])
    await again()
    await look(slug, `Choose ${name}`)
    expect(await choices()).deep.equals([name])
    await keyboardAwayForChoice(ctx, m)
    await tap(m, `Choose ${name}`)
    await tap(m, 'Add to Roster')
    await m.assertVisible({ text: APPROVAL, timeout: 15000 })
  }

  await openFalconsSettings(ctx, m, appId, world)
  await tapAboveTabBar(m, 'Add Player')
  await findAndAdd(wanted.jose, 'Jose R')
  await ctx.checkpoint(
    'settings-waits-for-approval',
    { expect: [{ text: APPROVAL }] },
    m
  )
  await m.takeScreenshot({ path: ctx.artifact('add-player-slug-phone.png') })

  await m.launchApp({ appId, stopApp: true })
  await settle(m, 3000)
  await openRosters(ctx, m, world)
  await tap(m, 'Home Team')
  await m.scrollUntilVisible({ element: { text: 'Add Existing Player' } })
  await tapAboveTabBar(m, 'Add Existing Player')
  await findAndAdd(wanted.luis, 'Luis A')

  await administerLeague(ctx, coach.userId, league)
  await openInApp(m, appId, appLink(wanted.leaguePath))
  await m.tapOn({ id: 'search-field-input', timeout: 30000 })
  await look(wanted.eligible, 'Corbin B.*')
  await again()
  await look(wanted.jose, NOTHING)
  await ctx.checkpoint(
    'league-offers-its-own',
    {
      expect: [
        { text: 'Jose R.*', absent: true },
        { text: 'Corbin B.*', absent: true }
      ]
    },
    m
  )
}

export default defineHarness({
  id: 'people/slugs/find',
  title:
    'A whole slug finds its one group, season or person in every field that looks for one',
  kind: 'e2e',
  covers: [
    'src/server/slugs/**',
    'src/server/search/**',
    'src/server/users/rosterCandidates.ts',
    'src/server/assessments/candidates.ts',
    'src/server/routes/groups.ts',
    'src/server/routes/follows.ts',
    'src/server/routes/chat.ts',
    'src/server/routes/umpires.ts',
    'src/server/routes/users.ts',
    'src/server/umpires/admin.ts',
    'src/server/users/peopleCandidates.ts',
    'src/server/admin/userDirectory.ts',
    'src/server/admin/nodeAdministration.ts',
    'src/app/chat/MentionPicker.tsx',
    'src/app/components/KeptRows.tsx',
    'src/app/components/SearchResultRow.tsx',
    'src/app/hooks/useRosterCandidates.ts',
    'src/app/screens/AddPlayerScene.tsx',
    'src/app/screens/GroupLinkScreen.tsx',
    'src/app/screens/SearchFieldDock.tsx',
    'src/app/screens/SearchScreen.tsx',
    'src/app/scoring/ExistingPlayerSheet.tsx'
  ],
  stack: 'isolated',
  fixtures: [
    'search',
    'existing-player',
    'game-form',
    'umpire-chat',
    'settings-league',
    'seasonless-league'
  ],
  // It drops the stack's sockets, which are everybody's.
  exclusive: true,
  surfaces: {
    // Set Team Rosters opens over the scoring field, which a GPU draws.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    },
    'ios-app': {
      devices: [
        { role: 'phone', needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    }
  },
  scenarioOn: {
    'search-tab': ['web-chromium'],
    'opposing-team': ['web-chromium'],
    groups: ['web-chromium'],
    'limited-fields': ['web-chromium']
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 25,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'search-tab': searchTab,
    'add-player': async ctx => {
      if (ctx.surface === 'ios-app') await addPlayerOnPhone(ctx)
      else await addPlayerInBrowser(ctx)
    },
    'opposing-team': opposingTeam,
    groups: findGroups,
    'limited-fields': limitedFields
  }
})
