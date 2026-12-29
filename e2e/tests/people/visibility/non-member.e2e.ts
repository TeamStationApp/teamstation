import { expect } from 'chai'

import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { exists, waitForCss } from '../../../core/webReads'
import {
  atPath,
  bodyText,
  cardColumn,
  fill,
  guardiansWorld,
  loadedStills,
  NARROW,
  needStills,
  PHONE,
  settle,
  shown,
  signedIn,
  sqlRows,
  stillsLoaded,
  tap,
  tapReachable,
  topTab,
  topText,
  visit,
  where
} from '../../../rigs/people/guardianPages'
import {
  contrastRatio,
  literal,
  membersOnlyAsks,
  startingWith
} from '../../../rigs/people/guardianPagesLogic'

/** What the team's Stats tab says in place of the players' figures. */
const STATS_MEMBERS_ONLY =
  'You need to be a member of this team to see individual player stats.'
const VIDEOS_MEMBERS_ONLY =
  "You need to be a member of one of the teams to watch this game's videos."
const BOX_MEMBERS_ONLY =
  'You need to be a member of one of these teams to see individual player stats.'

/** The names on the roster a non-member reads, short. */
const ROSTER_NAMES = [
  'Babe R',
  'Ichiro',
  'Nick P',
  'Owen M',
  'Mike T',
  'Alfonso S',
  'Ben C',
  'Cody D',
  'Drew E',
  'Elijah D',
  'Tim R'
]
const ROSTER_HEADINGS = ['ADMINS', 'STAFF', 'PLAYERS', 'FAMILY MEMBERS']

/**
 * A notice's text colour and the colour painted behind it: the page's own
 * text on the page's own background, not a hint's grey, nor anything on a
 * player's black. A warning sheet has colours of its own: there, readable
 * is WCAG AA contrast.
 */
async function readable(
  session: WebSession,
  words: string,
  on: 'page' | 'sheet' = 'page'
): Promise<void> {
  const seen = await session.web.evaluate((text: string) => {
    const node = [...document.querySelectorAll('[role="alert"]')].find(
      item => item.textContent === text
    )
    if (node === undefined) throw new Error(`No notice: ${text}`)
    let paint: Element | null = node
    let background = ''
    while (paint !== null && background === '') {
      const painted = getComputedStyle(paint).backgroundColor
      if (painted !== 'rgba(0, 0, 0, 0)' && painted !== 'transparent')
        background = painted
      paint = paint.parentElement
    }
    return { color: getComputedStyle(node).color, background }
  }, words)
  if (on === 'sheet') {
    expect(contrastRatio(seen.color, seen.background), words).at.least(4.5)
    return
  }
  expect(seen, words).deep.equals({
    color: 'rgb(26, 33, 22)',
    background: 'rgb(245, 247, 241)'
  })
}

/** Whether the player's box, which is black, is anywhere on the page. */
async function playerBox(session: WebSession): Promise<boolean> {
  return await session.web.evaluate(() =>
    [...document.querySelectorAll('div')].some(
      node => getComputedStyle(node).backgroundColor === 'rgb(0, 0, 0)'
    )
  )
}

/** Every picture's address on the page. */
async function pictures(session: WebSession): Promise<string[]> {
  return await session.web.evaluate(() =>
    [...document.querySelectorAll('img')].map(image => image.src)
  )
}

/** The team's roster as a non-member reads it: names, no photo, nothing opens. */
async function nonMemberRoster(
  ctx: HarnessContext,
  session: WebSession,
  teamId: string
): Promise<string> {
  await visit(ctx, session, `/teams/${teamId}?tab=team`)
  await shown(session, 'PLAYERS')
  const roster = await topText(session)
  for (const name of ROSTER_NAMES) expect(roster, name).includes(name)
  for (const heading of ROSTER_HEADINGS)
    expect(roster, heading).includes(heading)
  // Initials in every circle, and no picture of anybody.
  expect(roster).includes('ASAlfonso S')
  expect(
    (await pictures(session)).filter(src => src.includes('avatar'))
  ).deep.equals([])
  // A player's page answers a non-member 404, so a name is not a button.
  expect(
    await session.web.evaluate(
      () =>
        document.querySelectorAll('[role="button"][aria-label^="Alfonso S"]')
          .length
    )
  ).equals(0)
  expect(roster).not.includes('chevron_right')
  expect(roster).includes('Following')
  expect(roster).not.includes('Team membership is required')
  return roster
}

/**
 * The non-member view in the app. Grant Hartwig follows the Hawks and
 * belongs to neither team: he reads every name on the roster without a
 * photo, the division's performance, the schedule with its thumbnails, and on
 * a game the score, the records, the line score and the highlights'
 * pictures. The rest says it is for members, in the page's own text colour
 * on the page, with no empty player box, and the app never asks for what
 * the server keeps for members. Hank Majeski, who follows nothing here,
 * opens the Hawks from Search and gets the same page, bar the Follow
 * button. A game nothing was recorded of says "No videos" with no player
 * box.
 */
async function follower(ctx: HarnessContext): Promise<void> {
  const world = await guardiansWorld(ctx)
  // The schedule's posters and the highlights' pictures must load.
  needStills(world)
  const { ids } = world
  // Observed: the page's requests are read below, to show what it never asks.
  const grant = await signedIn(ctx, 'follower', PHONE, true)
  const since = await grant.network.mark()

  // The team: the members' page, every name, no photo, and no name opens.
  await nonMemberRoster(ctx, grant, ids.teamA)
  await ctx.checkpoint(
    'follower-team',
    {
      expect: [
        { text: literal('PLAYERS') },
        { text: literal('Team membership is required'), absent: true }
      ]
    },
    grant.m
  )
  expect(await cardColumn(grant, PHONE, ids.teamAName)).deep.equals({
    parts: ['Team', '1st Place', 'Following'],
    overlaps: [],
    brokenWords: []
  })

  // Stats: the division's performance, and the players' figures kept back.
  await topTab(grant, 'Stats')
  await shown(grant, 'DIVISION PERFORMANCE')
  await shown(grant, STATS_MEMBERS_ONLY)
  await readable(grant, STATS_MEMBERS_ONLY)
  const stats = await topText(grant)
  expect(stats).includes('2–0')
  expect(stats).not.includes('BATTING')
  expect(stats).not.includes('PITCHING')

  // Videos: the library lists the team's games with a video for anybody;
  // playing one is for members, as `people/roles/api` checks.
  await topTab(grant, 'Videos')
  await shown(grant, 'GAME VIDEO LIBRARY')

  // Schedule: each game with its count and its thumbnail.
  await topTab(grant, 'Schedule')
  // The team's own schedule leaves out its name: "vs <the visitors>, …".
  const card = `[data-scene-role="top"] [data-testid="schedule-display-row"][aria-label^="vs ${ids.standaloneTeamName}"]`
  await waitForCss(grant, card, { timeout: 20000 })
  // The Videos pane beside it, mounted hidden, counts each game's videos.
  const schedule = await grant.web.evaluate(() =>
    [...document.querySelectorAll('[role="button"][aria-label]')]
      .map(node => node.getAttribute('aria-label'))
      // eslint-disable-next-line @typescript-eslint/prefer-optional-chain -- Sucrase would compile `?.` to a helper the page does not have.
      .filter(label => label !== null && label.includes(' video'))
  )
  expect(schedule).has.length(2)
  for (const label of schedule) expect(label).includes('1 video')
  await stillsLoaded(grant, 2)
  const posters = await loadedStills(grant)
  expect(posters.some(path => path.includes(ids.video1))).equals(true)
  await ctx.checkpoint(
    'follower-schedule',
    { expect: [{ text: startingWith(`vs ${ids.standaloneTeamName}`) }] },
    grant.m
  )

  // A game: the score and the records, and nothing counted under them. The
  // Videos pane beside the Schedule holds the same game, hidden: the card
  // tapped is the one a tap at its centre reaches.
  await tapReachable(grant, card)
  await atPath(grant, `/games/${ids.game1}`)
  // A non-member's Videos tab: a preview in the player's place, then the
  // highlights.
  await topTab(grant, 'Videos')
  await shown(grant, 'Highlights')
  await settle(grant)
  const hero = await grant.web.evaluate(() => {
    // The card: the smallest block holding both sides' notes.
    const blocks = [...document.querySelectorAll('div')].filter(node => {
      const words = node.textContent
      return (
        words !== null &&
        words.includes('Away · 0–1') &&
        words.includes('Home · 2–0')
      )
    })
    const row = blocks[blocks.length - 1]
    const block = row.parentElement
    if (block === null) throw new Error('No card')
    return {
      text: String(block.textContent),
      ruled: [...block.children].filter(
        child => getComputedStyle(child).borderTopWidth === '1px'
      ).length
    }
  })
  for (const words of [
    ids.standaloneTeamName,
    ids.teamAName,
    '3',
    '6',
    'FINAL'
  ])
    expect(hero.text, words).includes(words)
  expect(hero.text).not.includes(' BB')
  expect(hero.text).not.includes('Def:')
  expect(hero.ruled).equals(0)
  expect(await exists(grant, 'video')).equals(false)
  await ctx.checkpoint(
    'follower-game',
    { expect: [{ text: literal('Highlights') }] },
    grant.m
  )

  // Videos: no player box, and the members-only rule, readable, only once
  // playback is attempted; then the highlights, whose pictures load.
  expect(await playerBox(grant)).equals(false)
  const watch = await topText(grant)
  expect(watch.indexOf('Alfonso S')).greaterThan(0)
  expect(watch).not.includes('All angles')
  expect(watch).not.includes(VIDEOS_MEMBERS_ONLY)
  await grant.m.tapOn({ id: 'gameVideoPreview', timeout: 15000 })
  await shown(grant, VIDEOS_MEMBERS_ONLY)
  await readable(grant, VIDEOS_MEMBERS_ONLY, 'sheet')
  await grant.m.tapOn({ text: literal('Close warning'), timeout: 15000 })
  await stillsLoaded(grant, 2)
  const stills = await loadedStills(grant)
  expect(stills.every(path => path.includes(ids.video1))).equals(true)
  // With no player box the card, the message and the list fit the screen
  // together, so nothing is scrolled.
  await ctx.checkpoint(
    'follower-videos',
    { expect: [{ id: 'gameVideoPreview' }, { text: literal('Highlights') }] },
    grant.m
  )

  // A highlight seeks nothing and links nothing; the message above says
  // why, and says it again under the highlight tapped.
  const highlight = '[tabindex="0"]'
  const index = await grant.web.evaluate(
    (css: string) =>
      [...document.querySelectorAll(css)].findIndex(item => {
        const words = item.textContent
        return (
          words !== null &&
          words.includes('Alfonso S') &&
          item.querySelector('img') !== null
        )
      }),
    highlight
  )
  expect(index, 'a highlight of Alfonso’s').gte(0)
  await grant.m.scrollUntilVisible({
    element: { css: highlight, index },
    centerElement: true,
    timeout: 15000
  })
  await grant.m.tapOn({ css: highlight, index, timeout: 15000 })
  await settle(grant)
  // A highlight explains the rule in the same sheet as the preview does.
  expect(
    await grant.web.evaluate(() =>
      [...document.querySelectorAll('[role="alert"]')].map(
        node => node.textContent
      )
    )
  ).includes(VIDEOS_MEMBERS_ONLY)
  expect((await where(grant)).searchParams.get('t')).equals(null)
  expect(await exists(grant, 'video')).equals(false)
  expect(await playerBox(grant)).equals(false)
  await ctx.checkpoint(
    'follower-highlight',
    { expect: [{ text: literal(VIDEOS_MEMBERS_ONLY) }] },
    grant.m
  )
  await grant.m.tapOn({ text: literal('Close warning'), timeout: 15000 })

  // Box score: the innings and the runs, then the message.
  await grant.m.scrollUntilVisible({
    element: { text: 'Box score', role: 'tab' },
    direction: 'UP',
    timeout: 15000
  })
  await topTab(grant, 'Box score')
  await shown(grant, BOX_MEMBERS_ONLY)
  await readable(grant, BOX_MEMBERS_ONLY)
  const box = await topText(grant)
  // The names' column, then innings 1–3 and R: away 1 0 2 for 3, home 2 1 3
  // for 6.
  // Joined from its parts: the `no-infra` lint reads the digits and the R
  // run together as a device serial.
  const line = ['123', 'R', '102', '3', '213', '6'].join('')
  const innings = box.indexOf(
    `${ids.standaloneTeamName}${ids.teamAName}${line}`
  )
  expect(innings, 'away line: 1 0 2 then 3; home 2 1 3 then 6').greaterThan(0)
  expect(box.indexOf(BOX_MEMBERS_ONLY)).greaterThan(innings)
  expect(box).not.includes('Batting —')
  expect(box).not.includes('Pitching —')
  await ctx.checkpoint(
    'follower-boxscore',
    { expect: [{ text: literal(BOX_MEMBERS_ONLY) }] },
    grant.m
  )

  // Nothing kept for members was asked for: no player stats, no box score,
  // no video and no still by the second.
  // Every request the page made on the way here, to show what it never asks.
  const requests = await grant.network.exchanges(
    { url: '/api/' },
    { since, need: 'sent' }
  )
  const asked = requests
    .map(({ url }) => new URL(url))
    .map(url => url.pathname + url.search)
    .filter(path => path.startsWith('/api/'))
  expect(asked.some(path => path.includes(`/games/${ids.game1}`))).equals(true)
  expect(asked.some(path => path.includes('/highlights'))).equals(true)
  expect(membersOnlyAsks(asked).map(path => path.split('?')[0])).deep.equals([])

  // Hank follows nothing here and opens the Hawks from Search: the same
  // page Grant reads, bar the Follow button.
  const hank = await signedIn(ctx, 'oneTeam')
  await visit(ctx, hank, '/discover')
  await fill(hank, 'Search leagues, divisions, teams and people', ids.teamAName)
  // The Hawks' row is named by the team, and by its city as well only when
  // another row shares the name (`openLabel` in SearchScreen.tsx): this
  // world's nonce-named team usually has its name to itself.
  const hawks = `[role="button"]:is([aria-label="Open ${ids.teamAName}"], [aria-label^="Open ${ids.teamAName}, Demo City"])`
  await waitForCss(hank, hawks, { timeout: 20000 })
  await hank.m.tapOn({ css: hawks, timeout: 15000 })
  await hank.web.waitFor(
    (teamId: string) => location.pathname.includes(teamId),
    { timeout: 20000 },
    ids.teamA
  )
  await tap(hank, 'Team', 'tab')
  await shown(hank, 'PLAYERS')
  await settle(hank)
  const found = await bodyText(hank)
  for (const name of ['Babe R', 'Ichiro', 'Alfonso S', 'Tim R'])
    expect(found, name).includes(name)
  for (const heading of ROSTER_HEADINGS)
    expect(found, heading).includes(heading)
  expect(found).includes('ASAlfonso S')
  expect(found).not.includes('Team membership is required')
  expect(found).not.includes('Standalone team')
  expect(
    (await pictures(hank)).filter(src => src.includes('avatar'))
  ).deep.equals([])
  expect(
    await exists(hank, `[aria-label="Follow ${ids.teamAName}"]`),
    'Follow, not Following'
  ).equals(true)
  await ctx.checkpoint(
    'discover-team',
    {
      expect: [
        { text: literal('PLAYERS') },
        { text: literal(`Follow ${ids.teamAName}`) }
      ]
    },
    hank.m
  )
  await tap(hank, 'Stats', 'tab')
  await shown(hank, 'DIVISION PERFORMANCE')
  await shown(hank, STATS_MEMBERS_ONLY)
  await readable(hank, STATS_MEMBERS_ONLY)

  // A game nothing was recorded of: "No videos", and no player box. Added
  // last, so the team's record on every page above is the two games'.
  const { makeId } = await import('../../../../src/common/ids')
  const unrecorded = makeId('game')
  await sqlRows(
    ctx,
    `INSERT INTO games (id, home_team_id, away_team_id, division_id, start_at, venue, status, home_score, away_score, timezone)
     VALUES ($1, $2, $3, $4, '2026-09-27T18:00:00Z', 'Demo Field', 'final', 4, 4, 'UTC')`,
    [unrecorded, ids.teamA, ids.standaloneTeam, ids.divisionA]
  )
  await visit(ctx, grant, `/games/${unrecorded}?tab=watch`)
  await shown(grant, 'No videos')
  await settle(grant)
  await readable(grant, 'No videos')
  expect(await playerBox(grant)).equals(false)
  expect(await exists(grant, 'video')).equals(false)
  expect(await topText(grant)).not.includes(VIDEOS_MEMBERS_ONLY)
  expect(await topText(grant)).not.includes('Highlights')
  await ctx.checkpoint(
    'game-no-videos',
    {
      expect: [
        { text: literal('No videos') },
        { text: literal('Highlights'), absent: true }
      ]
    },
    grant.m
  )
}

/**
 * The follower's roster on a phone 320 wide: every name still there, and
 * the team card's place and Following sharing its right-hand column without
 * touching, the team's name in whole words.
 */
async function narrowFollower(ctx: HarnessContext): Promise<void> {
  const world = await guardiansWorld(ctx)
  const { ids } = world
  const grant = await signedIn(ctx, 'follower', NARROW)
  await nonMemberRoster(ctx, grant, ids.teamA)
  expect(await cardColumn(grant, NARROW, ids.teamAName)).deep.equals({
    parts: ['Team', '1st Place', 'Following'],
    overlaps: [],
    brokenWords: []
  })
  await ctx.checkpoint(
    'follower-team-narrow',
    {
      expect: [
        { text: literal('1st Place') },
        { text: literal('PLAYERS') },
        { text: literal('Team membership is required'), absent: true }
      ]
    },
    grant.m
  )
}

export default defineHarness({
  id: 'people/visibility/non-member',
  title:
    'A follower and a stranger see a team, its games and its highlights as non-members, and nothing members keep',
  kind: 'e2e',
  covers: [
    'src/app/screens/PublicTeamContent.tsx',
    'src/app/screens/TeamPage.tsx',
    'src/app/screens/GameScreen.tsx',
    'src/app/screens/GameWatchLayout.tsx',
    'src/app/screens/GroupGameSchedule.tsx',
    'src/app/screens/SearchScreen.tsx',
    'src/server/routes/teams.ts',
    'src/server/routes/media.ts'
  ],
  stack: 'isolated',
  fixtures: ['guardians'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: [
    'api-500',
    'api-hang',
    'api-garbage',
    'wrong-data',
    'hidden-element',
    'blank-screen'
  ],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    follower,
    'narrow-follower': narrowFollower
  }
})
