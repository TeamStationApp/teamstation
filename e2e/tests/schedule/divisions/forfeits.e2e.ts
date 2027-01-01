import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { makeId } from '../../../../src/common/ids'
import { checkMotion } from '../../../core/motion'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { recordPage } from '../../../core/video'
import { motionPage } from '../../../rigs/app/motionPage'
import { overlayScrollbars } from '../../../rigs/motionSession'
import { boxNonce } from '../../../rigs/nonceBox'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  absent,
  apiAs,
  contains,
  type Division,
  divisionOf,
  holding,
  person,
  rows,
  scrollTo,
  signedIn,
  tap,
  visit,
  WORLD
} from './divisionWeb'

/**
 * A division admin's forfeit and double forfeit, on the
 * `division-refinements` world in a browser. In `single-and-double` they are
 * entered through the API: Demo Eagles forfeit the Hawks' game
 * of yesterday, which nobody scored, Demo Comets forfeit the final they won
 * 6–1 at home, and both sides of the Hawks' game against the Comets two days
 * ahead forfeit. The standings count the two forfeits whose games have
 * started and not the double forfeit still ahead, the played game's header
 * reads "FORFEIT 7–0" over the official score with the box score's
 * "Forfeit: 7–0" line, the unplayed one reads "FORFEIT 7–0", the Hawks'
 * result pills read the forfeits, Game Settings' swap hint does not call the
 * forfeit "scored outside TeamStation", and Home's Recent game stays the
 * game played, not the one forfeited ahead of its start.
 *
 * `from-game-settings` enters them on the page: the admin forfeits the
 * Eagles in the Forfeit section, reads the header and the standings, undoes
 * it and enters a double forfeit; the visitors' own team admin sees no
 * section. In a game somebody made between two divisions of a season, an
 * admin of the visitors' division alone, which is not that team's parent,
 * opens it from the gear and finds the section and none of the form.
 *
 * The league plays USA Softball's rules, whose forfeit is 7–0.
 * The world's names carry its nonce and its dates move with the day it was
 * seeded, so the goldens mask both.
 */

const SIZE = { width: 1280, height: 800 }

/** Game Settings' swap hint for a game whose result was not scored here. */
const SWAP_HINT =
  "This game's result was not scored play by play in TeamStation, so home and away cannot be swapped here."

/** Team, division and league tiles, tinted by the world's new ids. */
const EMBLEMS = [{ css: '[data-testid="emblem"]', every: true }]
/** The world's names, which carry its nonce: marked by `markNames`. */
const NAMES = [{ css: '[data-e2e-mask="name"]', every: true }]

/** Marks every element whose own text holds the world's nonce. */
async function markNames(web: WebSession, nonce: string): Promise<void> {
  await web.m.evalBrowserScript({
    script: `const nonce = ${scriptLiteral(nonce)}
      for (const node of document.querySelectorAll('body *'))
        if (Array.from(node.childNodes).some(child =>
          child.nodeType === 3 && String(child.textContent).includes(nonce)))
          node.setAttribute('data-e2e-mask', 'name')`
  })
}

/**
 * Marks every element whose own text is a time or a date of the world's day,
 * and writes the same one line in each: a game past midnight names two days,
 * on two lines, and would move all that is under it.
 */
async function markTimes(web: WebSession): Promise<void> {
  await web.m.evalBrowserScript({
    script: `for (const node of document.querySelectorAll('body *'))
        for (const child of Array.from(node.childNodes))
          if (child.nodeType === 3 && /\\b\\d{1,2}:\\d{2}\\b/.test(String(child.textContent))) {
            node.setAttribute('data-e2e-mask', 'name')
            child.textContent = 'Monday, June 1, 1:00 PM – 4:00 PM'
          }`
  })
}

/** Lets the screen finish drawing before a frame is kept. */
async function settle(web: WebSession): Promise<void> {
  await web.m.waitForAnimationToEnd()
}

/** The browser's frame, kept as the run's `name`. */
async function keep(s: Division, web: WebSession, name: string): Promise<void> {
  writeFileSync(s.ctx.artifact(name), await web.m.screenshot())
}

interface Standing {
  teamId: string
  w: number
  l: number
  t: number
  played: number
  runsFor: number
  runsAgainst: number
}

async function standings(s: Division): Promise<Map<string, Standing>> {
  const answer = await apiAs(
    s.ctx,
    s.world,
    'admin',
    'GET',
    `/divisions/${s.ids.division}/standings`
  )
  expect(answer.status, 'the standings').equals(200)
  return new Map((answer.body as Standing[]).map(row => [row.teamId, row]))
}

async function forfeit(
  s: Division,
  gameId: string,
  body: { forfeitingTeamId: string } | { both: true }
): Promise<any> {
  const answer = await apiAs(
    s.ctx,
    s.world,
    'admin',
    'POST',
    `/games/${gameId}/forfeit`,
    body
  )
  expect(answer.status, `the forfeit of ${gameId}`).equals(200)
  return answer.body
}

/** A phone's window, and a desktop's. */
const PHONE = { width: 390, height: 844 }
const WIDE = { width: 1280, height: 900 }

/** A sheet's modal is a clear frame the size of the window, there at once. */
const DIALOG = ['[dialog]']

/** Both stored fields of a game's result. */
async function resultOf(
  s: Division,
  gameId: string
): Promise<{ status: string; official: string | null }> {
  const [row] = await rows(
    s.ctx,
    'select status, official_result from games where id = $1',
    [gameId]
  )
  return { status: row.status, official: row.official_result }
}

/** A signed-in browser whose changes are judged frame by frame, or filmed. */
interface Judged {
  web: WebSession
  filming: boolean
}

async function judged(ctx: HarnessContext, role: string): Promise<Judged> {
  const web = await ctx.browser(PHONE)
  await web.m.openLink({ link: ctx.stack.origin })
  await ctx.signIn(role, web.m)
  return { web, filming: false }
}

/**
 * Makes a change and fails on any flag of its frames. A film of the change is
 * made apart, as filming slows every frame.
 */
async function changes(
  ctx: HarnessContext,
  j: Judged,
  name: string,
  act: () => Promise<unknown>,
  /** What the change is about, where the page changes more with it. */
  of?: RegExp
): Promise<void> {
  if (j.filming) {
    await act()
    await settle(j.web)
    return
  }
  const report = await overlayScrollbars(
    j.web,
    async () =>
      await checkMotion(motionPage(j.web.m), name, act, {
        dir: ctx.artifact('motion'),
        strip: false,
        ignore: DIALOG
      })
  )
  expect(report.changed, `${name}: the change was sampled`).equals(true)
  expect(
    report.flags
      .filter(flag => of == null || flag.elements.some(at => of.test(at)))
      .map(flag => `${flag.kind}: ${flag.detail}`),
    `${name}: ${report.report}`
  ).deep.equals([])
}

/** Films the page through `act` as the scenario's `file`. */
async function filmed(
  ctx: HarnessContext,
  j: Judged,
  file: string,
  act: () => Promise<void>
): Promise<void> {
  const film = await recordPage(j.web, ctx.artifact(file))
  j.filming = true
  try {
    await act()
  } catch (error) {
    await film.stopAfterFailure()
    throw error
  } finally {
    j.filming = false
  }
  await film.stop()
}

/** Opens a sheet from the section, and confirms it, until `then` shows, or has left. */
async function asked(
  ctx: HarnessContext,
  j: Judged,
  label: string,
  opener: string,
  confirm: { text: string } | { id: string },
  then: string | { gone: string }
): Promise<void> {
  await changes(ctx, j, `${label}-sheet`, async () => {
    await tap(j.web, opener)
  })
  await changes(ctx, j, `${label}-kept`, async () => {
    await j.web.m.tapOn({ ...confirm, timeout: 15000 })
    if (typeof then === 'string') await contains(j.web, then)
    else await absentSoon(j.web, then.gone)
  })
}

/** Makes the visitors' account an admin of `division`, or no longer one. */
async function divisionAdmin(
  s: Division,
  division: string,
  admin: boolean
): Promise<void> {
  const { userId } = person(s.world, 'visitors')
  await rows(
    s.ctx,
    `delete from scope_roles
     where user_id = $1 and scope_type = 'division' and scope_id = $2`,
    [userId, division]
  )
  if (admin)
    await rows(
      s.ctx,
      `insert into scope_roles (id, user_id, scope_type, scope_id, role, granted_by, granted_at)
       values ($1, $2, 'division', $3, 'admin', $2, now())`,
      [makeId('scopeRole'), userId, division]
    )
}

/**
 * Waits for a game's own page. Home, drawn behind a page as it arrives, names
 * the same teams and results.
 */
async function onGame(web: WebSession): Promise<void> {
  await web.web.waitFor(
    () =>
      Array.from(document.querySelectorAll('[data-testid="event-hero"]')).some(
        node => node.getClientRects().length > 0
      ),
    { timeout: 30000 }
  )
}

/** What the standings page draws under `column` on `team`'s line. */
async function standingShown(
  web: WebSession,
  team: string,
  column: string
): Promise<string | null> {
  return await web.web.evaluate(
    (name: string, heading: string) => {
      const leaves = Array.from(document.querySelectorAll('body *')).filter(
        node => node.children.length === 0 && node.getClientRects().length > 0
      )
      const headed = leaves.find(node => node.textContent === heading)
      // The table's own line: Home, still behind the page, names the team too.
      let table = headed == null ? null : headed.parentElement
      let named: Element | undefined
      while (table != null && named == null) {
        const within = table
        named = leaves.find(
          node => node.textContent === name && within.contains(node)
        )
        if (named == null) table = table.parentElement
      }
      if (headed == null || named == null || table == null) return null
      const row = named.getBoundingClientRect()
      const head = headed.getBoundingClientRect()
      const inTable = leaves.filter(node => table.contains(node))
      const middle = row.top + row.height / 2
      const cell = inTable.find(node => {
        const box = node.getBoundingClientRect()
        return (
          box.top <= middle &&
          box.bottom >= middle &&
          box.left < head.right &&
          box.right > head.left &&
          /^\d+$/.test(String(node.textContent))
        )
      })
      return cell == null ? null : cell.textContent
    },
    team,
    column
  )
}

/**
 * A game a person made between the Hawks of Demo Regular and the Owls, who
 * play in a second division of the same season, which has an admin of its
 * own. The Owls' parent stays Demo Regular.
 */
async function betweenDivisions(
  s: Division
): Promise<{ game: string; division: string }> {
  const { ctx, ids, world } = s
  const season = makeId('season')
  const division = makeId('division')
  const game = makeId('game')
  const league = ids.league
  await rows(
    ctx,
    `insert into seasons (id, league_id, name, starts_on, ends_on, timezone)
     values ($1, $2, $3, now() - interval '200 days', now() + interval '200 days', 'UTC')`,
    [season, league, `Demo Season ${world.nonce}`]
  )
  await rows(ctx, 'update divisions set season_id = $1 where id = $2', [
    season,
    ids.division
  ])
  await rows(
    ctx,
    `insert into divisions (id, league_id, season_id, name, year, starts_on, ends_on)
     select $1, league_id, season_id, $2, year, starts_on, ends_on
     from divisions where id = $3`,
    [division, `Demo Twin ${world.nonce}`, ids.division]
  )
  await rows(
    ctx,
    'delete from division_teams where division_id = $1 and team_id = $2',
    [ids.division, ids.Owls]
  )
  await rows(
    ctx,
    `insert into division_teams (division_id, team_id, active, joined_at)
     values ($1, $2, true, now() - interval '100 days')`,
    [division, ids.Owls]
  )
  await divisionAdmin(s, division, true)
  await rows(
    ctx,
    `insert into games (id, home_team_id, away_team_id, division_id, start_at, venue, status, timezone, notes, arrival_time_delta)
     values ($1, $2, $3, $4, now() - interval '3 hours', 'Demo Field', 'scheduled', 'UTC', 'Bring water', 45)`,
    [game, ids.Hawks, ids.Owls, ids.division]
  )
  return { game, division }
}

/** Forfeit alone's own changes, each judged. */
async function onForfeitAlone(s: Division, game: string): Promise<void> {
  const { ctx } = s
  const undo = { id: 'confirm-forfeit-undo' }
  const j = await judged(ctx, 'visitors')
  await visit(ctx, j.web, `/games/${game}/settings`)
  await contains(j.web, 'Both teams')
  await settle(j.web)
  await asked(
    ctx,
    j,
    'alone-forfeit',
    `Forfeit by ${s.names.Hawks}`,
    { text: `Confirm forfeit by ${s.names.Hawks}` },
    `${s.names.Hawks} forfeited`
  )
  await asked(ctx, j, 'alone-undo', 'Undo forfeit', undo, 'Both teams')
  await asked(
    ctx,
    j,
    'alone-both',
    'Forfeit by both teams',
    { text: 'Confirm forfeit by both teams' },
    'Both teams forfeited'
  )
  await asked(ctx, j, 'alone-both-undo', 'Undo forfeit', undo, {
    gone: 'Both teams forfeited'
  })
  expect((await resultOf(s, game)).official).equals(null)
  await j.web.close()
}

/** The gear, the pill, and the date beside them. */
const OF_HEADER = /^(Event settings|event-hero-|FORFEIT|DBL FORFEIT|settings)/

/**
 * The game's open page as another admin forfeits it: the gear arrives for
 * somebody made the visitors' division's admin meanwhile, the pill beside it
 * reads each result in turn, and the gear leaves with the role. The score,
 * the winner's star and the box score's line change with a result as they
 * always have, and are not judged here.
 */
async function onGamePage(
  s: Division,
  game: string,
  division: string
): Promise<void> {
  const { ctx } = s
  const undone = async (): Promise<void> => {
    const answer = await apiAs(
      ctx,
      s.world,
      'admin',
      'DELETE',
      `/games/${game}/forfeit`
    )
    expect(answer.status, 'the undo').equals(200)
  }
  const geared = async (j: Judged, there: boolean): Promise<void> => {
    await j.web.web.waitFor(
      (wanted: boolean) =>
        (document.querySelector(
          '[aria-label="Event settings"]:not([aria-hidden="true"] *)'
        ) !=
          null) ===
        wanted,
      { timeout: 30000 },
      there
    )
  }
  const j = await judged(ctx, 'visitors')
  const change = async (): Promise<void> => {
    await changes(
      ctx,
      j,
      'gear-arrives',
      async () => {
        await divisionAdmin(s, division, true)
        await forfeit(s, game, { forfeitingTeamId: s.ids.Hawks })
        await contains(j.web, 'FORFEIT 7–0')
        await geared(j, true)
      },
      OF_HEADER
    )
    await changes(
      ctx,
      j,
      'pill-leaves',
      async () => {
        await undone()
        await absentSoon(j.web, 'FORFEIT 7–0')
      },
      OF_HEADER
    )
    await changes(
      ctx,
      j,
      'pill-double',
      async () => {
        await forfeit(s, game, { both: true })
        await contains(j.web, 'DBL FORFEIT')
      },
      OF_HEADER
    )
    await changes(
      ctx,
      j,
      'gear-leaves',
      async () => {
        await divisionAdmin(s, division, false)
        await undone()
        await geared(j, false)
      },
      OF_HEADER
    )
  }
  // A member of the division the game is filed in: whoever has no place in a
  // game hears no change to it on an open page.
  const member = makeId('divisionMember')
  await rows(
    ctx,
    'insert into division_members (id, user_id, division_id) values ($1, $2, $3)',
    [member, person(s.world, 'visitors').userId, s.ids.division]
  )
  const open = async (): Promise<void> => {
    await divisionAdmin(s, division, false)
    await visit(ctx, j.web, `/games/${game}`)
    await onGame(j.web)
    await contains(j.web, s.names.Owls)
    await geared(j, false)
    await settle(j.web)
  }
  await open()
  await change()
  await filmed(ctx, j, 'game-page-gear.mp4', change)
  await j.web.close()
  await rows(ctx, 'delete from division_members where id = $1', [member])
  await divisionAdmin(s, division, true)
}

/** Waits until the page no longer shows `text`. */
async function absentSoon(web: WebSession, text: string): Promise<void> {
  await web.web.waitFor(
    (words: string) => !document.body.innerText.includes(words),
    { timeout: 30000 },
    text
  )
}

export default defineHarness({
  id: 'schedule/divisions/forfeits',
  title:
    "A division admin's forfeit and double forfeit count in the standings and read on the game's header, box score and result pill, on the web",
  kind: 'e2e',
  covers: [
    'src/server/routes/forfeit.ts',
    'src/server/games/officialResult.ts',
    'src/common/officialResult.ts',
    'src/common/divisionStandings.ts',
    'src/server/stats/divisionTeams.ts',
    'src/server/stats/records.ts',
    'src/app/screens/format.ts',
    'src/app/screens/GameScreen.tsx',
    'src/app/screens/GameFormScreen.tsx',
    'src/app/screens/GameForfeitCard.tsx',
    'src/app/screens/GameForfeitOnly.tsx',
    'src/app/components/GameHeroCard.tsx',
    'src/server/seasons/teamDivision.ts',
    'src/app/screens/BoxScore.tsx',
    'src/common/scoring/playsLost.ts',
    'src/server/routes/divisions.ts'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 25,
  guards: [],
  faults: [],
  manual: false,
  exclusive: false,
  scenarios: {
    'single-and-double': async ctx => {
      const s = await divisionOf(ctx)
      const { Hawks, Eagles, Comets } = s.ids
      const ruleSet = await apiAs(
        ctx,
        s.world,
        'admin',
        'PUT',
        `/groups/league/${s.ids.league}`,
        { gameRules: { set: 'usaSoftball' } }
      )
      expect(ruleSet.status, 'the league rules').equals(200)
      // The played game is the admin's newest, inside Home's three days; the
      // Eagles' game started yesterday, and the double forfeit is entered
      // ahead of its start, so it is not played (nor counted) yet and the
      // Hawks' streak (by start) always ends on the win.
      await rows(
        ctx,
        "update games set start_at = now() - interval '2 hours' where id = $1",
        [s.ids.cometsHawks]
      )
      await rows(
        ctx,
        "update games set start_at = now() + interval '2 days' where id = $1",
        [s.ids.managedGame]
      )
      await rows(
        ctx,
        "update games set start_at = now() - interval '1 day' where id = $1",
        [s.ids.game]
      )
      const before = await standings(s)
      const single = await forfeit(s, s.ids.game, { forfeitingTeamId: Eagles })
      expect(single.officialResult).deep.equals({
        kind: 'forfeit',
        forfeitingTeamId: Eagles,
        homeScore: 7,
        awayScore: 0
      })
      const played = await forfeit(s, s.ids.cometsHawks, {
        forfeitingTeamId: Comets
      })
      expect(played.officialResult).deep.equals({
        kind: 'forfeit',
        forfeitingTeamId: Comets,
        homeScore: 0,
        awayScore: 7
      })
      const both = await forfeit(s, s.ids.managedGame, { both: true })
      expect(both.officialResult).deep.equals({
        kind: 'doubleForfeit',
        forfeitingTeamId: null,
        homeScore: 0,
        awayScore: 0
      })
      const detail = await apiAs(
        ctx,
        s.world,
        'admin',
        'GET',
        `/games/${s.ids.cometsHawks}`
      )
      // The detail keeps the played 6–1 beside the official result.
      expect(detail.body).deep.includes({ homeScore: 6, awayScore: 1 })

      const admin = await signedIn(ctx, 'admin', SIZE)
      await visit(ctx, admin, `/divisions/${s.ids.division}?tab=standings`)
      await contains(admin, s.names.Foxes)
      await settle(admin)
      await markNames(admin, s.world.nonce)
      await boxNonce(admin, s.world.nonce)
      await ctx.checkpoint('forfeit-standings', {
        expect: [{ text: holding(s.names.Hawks) }],
        readBack: async () => {
          const after = await standings(s)
          const moved = (id: string): Record<string, number> => {
            const a = after.get(id)
            const b = before.get(id)
            if (a == null || b == null) throw new Error(`no standing for ${id}`)
            return {
              w: a.w - b.w,
              l: a.l - b.l,
              t: a.t - b.t,
              played: a.played - b.played,
              runsFor: a.runsFor - b.runsFor,
              runsAgainst: a.runsAgainst - b.runsAgainst
            }
          }
          // Hawks: a forfeit win over the Eagles (7–0) and the 1–6 loss now
          // a 7–0 win: one more played. The double forfeit two days ahead is
          // not played yet, so it is no loss and no game played.
          expect(moved(Hawks)).deep.equals({
            w: 2,
            l: -1,
            t: 0,
            played: 1,
            runsFor: 13,
            runsAgainst: -6
          })
          expect(moved(Eagles)).deep.equals({
            w: 0,
            l: 1,
            t: 0,
            played: 1,
            runsFor: 0,
            runsAgainst: 7
          })
          expect(moved(Comets)).deep.equals({
            w: -1,
            l: 1,
            t: 0,
            played: 0,
            runsFor: -6,
            runsAgainst: 6
          })
        },
        golden: { mask: [...NAMES, ...EMBLEMS] }
      })
      await keep(s, admin, 'forfeit-standings-after.png')

      await visit(ctx, admin, `/games/${s.ids.cometsHawks}`)
      await contains(admin, 'FORFEIT 7–0')
      await contains(admin, 'Forfeit: 7–0')
      await settle(admin)
      await markNames(admin, s.world.nonce)
      await boxNonce(admin, s.world.nonce)
      await ctx.checkpoint('game-header', {
        expect: [
          { text: holding('FORFEIT 7–0') },
          { id: 'box-official-result' }
        ],
        golden: {
          mask: [
            ...NAMES,
            ...EMBLEMS,
            { id: 'event-hero-date' },
            { id: 'event-hero-time' }
          ]
        }
      })
      await keep(s, admin, 'game-header-after.png')

      await visit(ctx, admin, `/games/${s.ids.game}`)
      await ctx.checkpoint('unplayed-header', {
        expect: [{ text: holding('FORFEIT 7–0'), timeout: 30000 }]
      })

      await visit(ctx, admin, `/teams/${Hawks}?tab=schedule`)
      await contains(admin, 'W 7–0 · Forfeit')
      await settle(admin)
      await ctx.checkpoint('team-pill', {
        expect: [
          { text: holding('W 7–0 · Forfeit') },
          { text: holding('L · Double forfeit') }
        ]
      })
      await keep(s, admin, 'team-pill-after.png')

      await visit(ctx, admin, `/games/${s.ids.cometsHawks}/settings`)
      await contains(admin, 'Swap home and away')
      await contains(admin, SWAP_HINT)
      // The hint is under the details card.
      await scrollTo(admin, holding(SWAP_HINT))
      await settle(admin)
      await ctx.checkpoint('swap-hint', {
        expect: [
          {
            text: holding(SWAP_HINT)
          },
          { text: holding('scored outside TeamStation'), absent: true }
        ]
      })
      await keep(s, admin, 'swap-hint-after.png')

      await visit(ctx, admin, '/')
      await contains(admin, 'FORFEIT 7–0')
      await settle(admin)
      await ctx.checkpoint('home-card', {
        expect: [{ text: holding('FORFEIT 7–0') }],
        readBack: async () => {
          const recent = await apiAs(
            ctx,
            s.world,
            'admin',
            'GET',
            '/events?played=1&limit=1'
          )
          expect(recent.status, 'the recent game').equals(200)
          const body = recent.body
          const items: any[] = Array.isArray(body) ? body : body.items
          expect(items.map(item => item.id)).deep.equals([s.ids.cometsHawks])
        }
      })
      await keep(s, admin, 'home-card-after.png')
    },
    'from-game-settings': async ctx => {
      const s = await divisionOf(ctx)
      const { Eagles, Hawks } = s.ids
      const { game } = s.ids
      const preset = await apiAs(
        ctx,
        s.world,
        'admin',
        'PUT',
        `/groups/league/${s.ids.league}`,
        { gameRules: { set: 'usaSoftball' } }
      )
      expect(preset.status, 'the league preset').equals(200)
      await rows(
        ctx,
        "update games set start_at = now() - interval '1 day' where id = $1",
        [game]
      )
      const before = await standings(s)
      const byEagles = `Forfeit by ${s.names.Eagles}`
      const settings = `/games/${game}/settings`
      const yes = { text: `Confirm forfeit by ${s.names.Eagles}` }
      const undo = { id: 'confirm-forfeit-undo' }

      // The page as it settles, at a phone's size and a desktop's.
      for (const [size, where] of [
        [PHONE, 'phone'],
        [WIDE, 'wide']
      ] as const) {
        const web = await signedIn(ctx, 'admin', size)
        await visit(ctx, web, settings)
        await scrollTo(web, 'Both teams')
        await settle(web)
        await keep(s, web, `game-settings-after-${where}.png`)
        await tap(web, byEagles)
        await contains(web, `${s.names.Hawks} win 7–0`)
        await settle(web)
        await keep(s, web, `forfeit-confirm-${where}.png`)
        // Each browser is given back when its part is done: the shared ones are few.
        await web.close()
      }

      const bothYes = { text: 'Confirm forfeit by both teams' }
      const forfeited = `${s.names.Eagles} forfeited`
      const j = await judged(ctx, 'admin')
      await visit(ctx, j.web, settings)
      await scrollTo(j.web, 'Both teams')
      await settle(j.web)
      const change = async (): Promise<void> => {
        await asked(ctx, j, 'forfeit', byEagles, yes, forfeited)
        await asked(ctx, j, 'undo', 'Undo forfeit', undo, 'Both teams')
      }
      await change()
      await asked(
        ctx,
        j,
        'both',
        'Forfeit by both teams',
        bothYes,
        'Both teams forfeited'
      )
      await asked(ctx, j, 'both-undo', 'Undo forfeit', undo, {
        gone: 'Both teams forfeited'
      })
      await filmed(ctx, j, 'forfeit.mp4', async () => {
        // From the page's opening on: its sections arrive.
        await visit(ctx, j.web, settings)
        await scrollTo(j.web, 'Both teams')
        await settle(j.web)
        await change()
      })
      await j.web.close()
      expect(await resultOf(s, game)).deep.equals({
        status: 'scheduled',
        official: null
      })
      const admin = await judged(ctx, 'admin')
      await visit(ctx, admin.web, settings)
      await scrollTo(admin.web, 'Both teams')
      await settle(admin.web)
      await asked(ctx, admin, 'forfeit-again', byEagles, yes, forfeited)
      await visit(ctx, admin.web, `/games/${game}`)
      await ctx.checkpoint('header-from-settings', {
        expect: [{ text: holding('FORFEIT 7–0'), timeout: 30000 }],
        readBack: async () => {
          expect(await resultOf(s, game)).deep.equals({
            status: 'final',
            official: 'forfeit'
          })
          const after = await standings(s)
          expect(after.get(Hawks)!.w - before.get(Hawks)!.w).equals(1)
          expect(after.get(Eagles)!.l - before.get(Eagles)!.l).equals(1)
        }
      })
      await admin.web.close()
      // One team's forfeit as it stands, on the game's page and in its settings.
      for (const [size, where] of [
        [PHONE, 'phone'],
        [WIDE, 'wide']
      ] as const) {
        const web = await signedIn(ctx, 'admin', size)
        await visit(ctx, web, `/games/${game}`)
        await onGame(web)
        await contains(web, 'FORFEIT 7–0')
        await settle(web)
        await keep(s, web, `forfeit-game-${where}.png`)
        await visit(ctx, web, settings)
        await scrollTo(web, 'Undo forfeit')
        await contains(web, forfeited)
        await settle(web)
        await keep(s, web, `forfeit-recorded-${where}.png`)
        await web.close()
      }
      // A checkpoint reads the browser opened last.
      const again = await judged(ctx, 'admin')
      await visit(ctx, again.web, settings)
      await scrollTo(again.web, holding('forfeited'))
      await settle(again.web)
      await asked(ctx, again, 'undo-again', 'Undo forfeit', undo, 'Both teams')
      await settle(again.web)
      await keep(s, again.web, 'forfeit-undone.png')
      await asked(
        ctx,
        again,
        'both-again',
        'Forfeit by both teams',
        bothYes,
        'Both teams forfeited'
      )
      await ctx.checkpoint('double-from-settings', {
        expect: [{ text: holding('Both teams forfeited'), timeout: 15000 }],
        readBack: async () => {
          expect(await resultOf(s, game)).deep.equals({
            status: 'final',
            official: 'doubleForfeit'
          })
        }
      })

      await again.web.close()

      // The visitors' own admin schedules the team and forfeits nothing.
      const eagles = await signedIn(ctx, 'opponent', PHONE)
      await visit(ctx, eagles, settings)
      await ctx.checkpoint('no-section', {
        expect: [
          { text: 'Swap home and away', timeout: 30000 },
          { id: 'forfeit-section', absent: true }
        ]
      })

      await eagles.close()

      // Nor does a scorekeeper, who may only swap home and away there.
      const keeper = person(s.world, 'visitors').userId
      await rows(
        ctx,
        `insert into scope_roles (id, user_id, scope_type, scope_id, role, granted_by, granted_at)
         values ($1, $2, 'team', $3, 'scorekeeper', $2, now())`,
        [makeId('scopeRole'), keeper, Eagles]
      )
      const scorer = await signedIn(ctx, 'visitors', PHONE)
      await visit(ctx, scorer, settings)
      await ctx.checkpoint('no-section-for-a-scorekeeper', {
        expect: [
          { text: 'Swap home and away', timeout: 30000 },
          { id: 'forfeit-section', absent: true }
        ]
      })

      await scorer.close()

      const { game: twin, division } = await betweenDivisions(s)
      for (const [size, where] of [
        [WIDE, 'wide'],
        [PHONE, 'phone']
      ] as const) {
        const web = await signedIn(ctx, 'visitors', size)
        await visit(ctx, web, `/games/${twin}`)
        await tap(web, 'Event settings')
        await contains(web, 'Both teams')
        await settle(web)
        await keep(s, web, `forfeit-only-${where}.png`)
        for (const word of ['Bring water', 'rrival', 'Swap home and away'])
          await absent(web, word)
        const fields = await web.web.evaluate(
          () => document.querySelectorAll('input, textarea').length
        )
        expect(fields, 'the form’s fields').equals(0)
        if (where === 'phone') {
          await markNames(web, s.world.nonce)
          await markTimes(web)
          await boxNonce(web, s.world.nonce)
          await ctx.checkpoint(
            'forfeit-card',
            {
              expect: [{ id: 'forfeit-section' }],
              golden: { mask: [...NAMES, ...EMBLEMS] }
            },
            web.m
          )
        }
        await web.close()
      }

      // The visitors' division's admin, from the game's page on: its gear is
      // big enough to tap, and what it opens is saved, undone and doubled.
      const web = await signedIn(ctx, 'visitors', PHONE)
      const page = `/games/${twin}`
      await visit(ctx, web, page)
      await contains(web, s.names.Owls)
      await web.web.waitFor(
        () => document.querySelector('[aria-label="Event settings"]') != null,
        { timeout: 30000 }
      )
      const gear = await web.web.evaluate(() => {
        const box = document
          .querySelector('[aria-label="Event settings"]')!
          .getBoundingClientRect()
        return { width: box.width, height: box.height }
      })
      expect(Math.min(gear.width, gear.height), 'the gear').at.least(48)
      const began = await standings(s)
      await tap(web, 'Event settings')
      await tap(web, `Forfeit by ${s.names.Hawks}`)
      await tap(web, `Confirm forfeit by ${s.names.Hawks}`)
      await ctx.checkpoint('forfeit-only', {
        expect: [
          { text: holding(`${s.names.Hawks} forfeited`), timeout: 15000 },
          { text: holding('FORFEIT 7–0'), timeout: 15000 }
        ],
        readBack: async () => {
          expect(await resultOf(s, twin)).deep.equals({
            status: 'final',
            official: 'forfeit'
          })
          const [was, now] = [began, await standings(s)].map(table =>
            table.get(Hawks)!
          )
          expect([
            now.l - was.l,
            now.runsFor - was.runsFor,
            now.runsAgainst - was.runsAgainst
          ]).deep.equals([1, 0, 7])
        }
      })
      const seven = String((await standings(s)).get(Hawks)!.runsAgainst)
      // The league's admin reads the table: Demo Regular is not open to the visitors' own.
      const table = await signedIn(ctx, 'admin', WIDE)
      await visit(ctx, table, `/divisions/${s.ids.division}?tab=standings`)
      // A heading of the table's: Home, behind a page as it arrives, names the team too.
      await contains(table, 'Streak')
      await settle(table)
      expect(
        await standingShown(table, s.names.Hawks, 'RA'),
        'the runs against the Hawks, on the page'
      ).equals(seven)
      await keep(s, table, 'forfeit-only-standings.png')
      await table.close()
      await tap(web, 'Undo forfeit')
      await web.m.tapOn({ id: 'confirm-forfeit-undo', timeout: 15000 })
      await contains(web, 'Both teams')
      expect(await resultOf(s, twin)).deep.equals({
        status: 'scheduled',
        official: null
      })
      await web.close()
      await onForfeitAlone(s, twin)
      await onGamePage(s, twin, division)
      await forfeit(s, twin, { both: true })
      for (const [size, where] of [
        [WIDE, 'wide'],
        [PHONE, 'phone']
      ] as const) {
        const seen = await signedIn(ctx, 'visitors', size)
        await visit(ctx, seen, page)
        await onGame(seen)
        await contains(seen, 'DBL FORFEIT')
        await settle(seen)
        await keep(s, seen, `dbl-forfeit-${where}.png`)
        // The last stays, for the checkpoint to look at.
        if (where === 'wide') await seen.close()
      }
      await ctx.checkpoint('double-forfeit-pill', {
        expect: [],
        readBack: async () => {
          expect(await resultOf(s, twin)).deep.equals({
            status: 'final',
            official: 'doubleForfeit'
          })
        }
      })
    }
  }
})
