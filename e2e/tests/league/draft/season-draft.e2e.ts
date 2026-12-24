import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  add,
  proof,
  saveIs,
  search
} from '../../../rigs/league/assessmentPeople'
import {
  addToSeason,
  done,
  liveDraft,
  offeredNames,
  openProgram,
  SEASON_WORLD,
  turnOffer
} from '../../../rigs/league/seasonPrograms'
import { stackSql } from '../../../rigs/umpires/seed'
import { NARROW, signedIn, WIDE } from '../../../rigs/umpires/session'
import {
  address,
  api,
  element,
  fill,
  reveal,
  until
} from '../../../rigs/umpires/web'

const NAME = 'Spring draft'

/** A player's row in the board's pool, whichever body it is in. */
const poolRow = (userId: string): string =>
  `[data-scene-role="top"] [data-testid="draft-pool-row-${userId}"]`

/** Waits until a pool row is listed with `text` under its name, or is gone. */
async function rowSays(
  web: WebSession,
  userId: string,
  text: string | null
): Promise<void> {
  await until(
    web,
    (css: string, wanted: string | null) => {
      const row = document.querySelector<HTMLElement>(css)
      const drawn = row !== null && row.getBoundingClientRect().height > 1
      if (wanted === null) return !drawn
      return drawn && row.innerText.includes(wanted)
    },
    poolRow(userId),
    text
  )
}

/** The players a draft's pool holds, by the database. */
async function poolIds(ctx: HarnessContext, draft: string): Promise<string[]> {
  const { rows } = await stackSql(ctx)(
    'select user_id from draft_players where draft_id=$1 order by 1',
    [draft]
  )
  return rows.map(row => String(row.user_id))
}

/** Opens a player's details and asks to confirm them as the pick. */
async function select(web: WebSession, userId: string): Promise<void> {
  // Clear of the search dock and the tab bar over the page's foot.
  await element(web, poolRow(userId))
  await reveal(web, poolRow(userId))
  await web.m.tapOn({ css: poolRow(userId), timeout: 15000 })
  await web.m.tapOn({ text: '^Select player$', timeout: 15000 })
  await element(web, '[data-testid="draft-confirm-pick"]')
}

/** Picks a player on the team's behalf. */
async function pick(web: WebSession, userId: string): Promise<void> {
  await select(web, userId)
  await web.m.tapOn({ id: 'draft-confirm-pick', timeout: 15000 })
}

/**
 * A draft made from the bottom of its season: named and created there, two
 * teams of two divisions, and the season's players who are on no team added
 * at once but for one turned off. It starts with those in its pool, and the
 * administrator picks one on a team's behalf.
 */
async function fromSeason(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(SEASON_WORLD)
  const { ids, nonce } = world
  const season = '/seasons/' + ids.spring2027
  const admin = await signedIn(ctx, world, 'leagueAdmin', WIDE, {
    clock: false,
    path: season
  })
  await openProgram(admin, 'Draft')
  await admin.m.assertVisible({ text: '^No drafts yet\\.$', timeout: 20000 })
  await admin.m.assertVisible({ text: '^Spring 2027$' })
  const listed = await address(admin)
  expect(listed.pathname + listed.search).eq(
    `/groups/league/${ids.harbor}/drafts?season=${ids.spring2027}`
  )
  await admin.m.tapOn({ text: '^Create draft$' })
  await fill(admin, 'Draft name', NAME)
  await admin.m.tapOn({ text: '^Create$' })
  await admin.m.assertVisible({ text: '^Spring 2027 · setup$', timeout: 20000 })
  const draft = (await address(admin)).pathname.split('/').pop()!

  // Teams of two divisions of the season.
  await admin.m.tapOn({ text: '^Add teams$', timeout: 15000 })
  for (const team of [`Hawks ${nonce}`, `Bears ${nonce}`]) {
    await search(admin, 'Search teams', team)
    await add(admin, team)
  }
  await saveIs(admin, true)
  await admin.m.tapOn({ text: '^Save$' })
  for (const team of [`Hawks ${nonce}`, `Bears ${nonce}`]) {
    const css = `input[aria-label="Allow proxy for ${team}"]`
    await admin.m.tapOn({ css, timeout: 15000 })
    await until(
      admin,
      (selector: string) => {
        const node = document.querySelector<HTMLInputElement>(selector)
        return node !== null && node.checked && !node.disabled
      },
      css
    )
  }

  // Whoever is on no team of the season is offered, and nobody on one.
  await admin.m.tapOn({
    text: '^Add players from the season$',
    timeout: 15000
  })
  expect((await offeredNames(admin)).sort()).deep.eq([
    'Hank Aaron',
    'Honus Wagner',
    'Rogers Hornsby'
  ])
  await turnOffer(admin, 'everybody', true)
  await admin.m.assertVisible({ text: '^Add 3$' })
  await turnOffer(admin, 'Rogers Hornsby', false)
  await admin.m.assertVisible({ text: '^Add 2$' })
  await proof(ctx, admin, 'draft-from-season-1280.png')
  await admin.m.tapOn({ text: '^Add 2$' })
  const chosen = [ids.hankAaron, ids.honusWagner].sort()
  await ctx.checkpoint(
    'pool-from-season',
    {
      expect: [
        { text: '^Draft pool · 2$', timeout: 20000 },
        { text: '^Player details for Rogers Hornsby.*', absent: true }
      ],
      readBack: async () => {
        expect(await poolIds(ctx, draft)).deep.eq(chosen)
      }
    },
    admin.m
  )

  await admin.m.tapOn({ text: '^Start draft$', timeout: 15000 })
  await admin.m.tapOn({ text: '^Confirm start$', timeout: 15000 })
  await admin.m.assertVisible({
    text: '^2 available · 0 picked$',
    timeout: 20000
  })
  await pick(admin, ids.hankAaron)
  await ctx.checkpoint(
    'picked-one',
    {
      expect: [{ text: '^1 available · 1 picked$', timeout: 20000 }],
      readBack: async () => {
        const { rows } = await stackSql(ctx)(
          'select player_id, team_id from draft_picks where draft_id=$1 and undone_at is null',
          [draft]
        )
        expect(rows).deep.eq([{ player_id: ids.hankAaron, team_id: ids.hawks }])
      }
    },
    admin.m
  )
}

/**
 * Two live drafts of one season, open side by side. A pick in the first
 * takes the player out of the second's pool on its next read, where a search
 * says which draft has them; undone, they come back. Then both confirm one
 * player: the first has them, and the second is told why not.
 */
async function twoDrafts(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(SEASON_WORLD)
  const { ids } = world
  const first = await signedIn(ctx, world, 'leagueAdmin', WIDE, {
    clock: false,
    path: '/seasons/' + ids.spring2027
  })
  const past = ['louGehrig', 'joeDiMaggio', 'tedWilliams']
  await addToSeason(first, world, past)
  const pool = [...past, 'hankAaron']
  const one = await liveDraft(first, world, 'Majors draft', pool)
  const two = await liveDraft(first, world, 'Minors draft', pool)
  const second = await signedIn(ctx, world, 'leagueAdmin', NARROW, {
    clock: false,
    path: two.path
  })
  await first.m.openLink({ link: ctx.stack.origin + one.path })
  await rowSays(first, ids.louGehrig, 'Available')
  await rowSays(second, ids.louGehrig, 'Available')

  await pick(first, ids.louGehrig)
  await first.m.assertVisible({
    text: '^3 available · 1 picked$',
    timeout: 20000
  })
  await rowSays(second, ids.louGehrig, null)
  await second.m.assertVisible({
    text: '^3 available · 0 picked$',
    timeout: 20000
  })
  await search(second, 'Find a player', 'Gehrig')
  await rowSays(second, ids.louGehrig, 'Picked in Majors draft')
  await proof(ctx, second, 'draft-picked-elsewhere-390.png')
  const refused = await api(second, 'POST', `${two.route}/picks`, {
    pickId: '00000000-0000-4000-8000-000000000001',
    version: (await done(second, 'GET', two.route)).version,
    teamId: ids.hawks,
    playerId: ids.louGehrig,
    proxy: true
  })
  expect(refused.status, JSON.stringify(refused.body)).eq(409)
  expect(JSON.stringify(refused.body)).contains('Picked in Majors draft')
  await search(second, 'Find a player', '')

  await first.m.tapOn({ text: '^Undo latest pick$', timeout: 15000 })
  await first.m.tapOn({ text: '^Confirm undo$', timeout: 15000 })
  await rowSays(second, ids.louGehrig, 'Available')
  await second.m.assertVisible({
    text: '^4 available · 0 picked$',
    timeout: 20000
  })

  // Both ask for Ted Williams before either has him.
  for (const web of [first, second]) await select(web, ids.tedWilliams)
  await first.m.tapOn({ id: 'draft-confirm-pick' })
  await first.m.assertVisible({
    text: '^3 available · 1 picked$',
    timeout: 20000
  })
  await second.m.tapOn({ id: 'draft-confirm-pick' })
  await ctx.checkpoint(
    'second-is-told',
    {
      expect: [{ text: '^Picked in Majors draft$', timeout: 20000 }],
      readBack: async () => {
        await eventually(async () => {
          const { rows } = await stackSql(ctx)(
            'select draft_id from draft_picks where player_id=$1 and undone_at is null',
            [ids.tedWilliams]
          )
          expect(rows).deep.eq([{ draft_id: one.id }])
        })
      }
    },
    second.m
  )
  await proof(ctx, second, 'draft-pick-refused-390.png')
}

export default defineHarness({
  id: 'league/draft/season-draft',
  title:
    'A draft is made from the bottom of its season, takes teams of any division and the season’s players on no team, and shares them with the season’s other drafts',
  kind: 'e2e',
  covers: [
    'src/app/screens/SeasonScreen.tsx',
    'src/app/screens/SeasonPoolPicker.tsx',
    'src/app/drafts/LeagueDraftScreen.tsx',
    'src/app/drafts/DraftPool.tsx',
    'src/server/drafts/board.ts',
    'src/server/drafts/boardToken.ts',
    'src/server/drafts/setup.ts',
    'src/server/drafts/turns.ts',
    'src/server/seasons/players.ts'
  ],
  stack: 'isolated',
  fixtures: [SEASON_WORLD],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: ['api-500', 'wrong-data', 'hidden-element', 'blank-screen'],
  manual: false,
  scenarios: {
    'from-season': fromSeason,
    'two-drafts': twoDrafts
  }
})
