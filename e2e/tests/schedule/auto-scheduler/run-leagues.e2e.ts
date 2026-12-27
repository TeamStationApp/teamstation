import { expect } from 'chai'

import type {
  CrossSchedule,
  ScheduleSetup
} from '../../../../src/common/divisionScheduling'
import { MOST_SEASONS } from '../../../../src/common/seasons'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import type { HTTPRequest } from '../../../core/web'
import {
  filmed,
  motion,
  motionClean,
  type Session,
  session
} from '../../../rigs/motionSession'
import {
  api,
  fieldsRowCss,
  labelCss,
  labelled,
  pageHolds
} from '../../../rigs/schedule/divisionStages'
import { behindLoaded } from '../../../rigs/schedule/runWorld'
import { at, tapUncovered } from '../../../rigs/schedule/schedulerSteps'

/**
 * The leagues, seasons and fields of a schedule, on the `run-leagues` world:
 * its `admin` runs Westside, Eastside and Northside, and not Southside.
 *
 * - `season-entry`: a season's page opens the Auto-Scheduler on that season,
 *   which its address keeps; the League page has no row for it, and with no
 *   season in the address it opens on the current one. A league with no season
 *   opens none, and says so as the spinner fades.
 * - `search-and-remove`: the league search finds the administered leagues
 *   alone; the arrows and Enter, or a tap, add one, and Remove takes it out.
 *   One with no season is listed, and neither adds it. One taken out while its
 *   adding is still being saved stays out.
 * - `seasons-and-fields`: an added league's season and its own Field Manager,
 *   and the run read back after each reload.
 */

const WORLD = 'run-leagues'
const SIZE = { width: 1280, height: 900 }
const AUTO_SCHEDULER = 'Auto-Scheduler, Fields, division settings and schedules'
const FIELD = 'Search leagues you’re an admin of'
/** How many seasons the Auto-Scheduler asks for: any at all, or each page. */
const SCHEDULER_LIMITS = ['1', String(MOST_SEASONS)]

interface World {
  ids: Record<string, string>
  nonce: string
}

const schedulerOf = (league: string): string =>
  `/groups/league/${encodeURIComponent(league)}/scheduler`

async function visit(s: Session, path: string): Promise<void> {
  await s.web.m.openLink({ link: s.ctx.stack.origin + path })
}

/** What a league's row of a step says, once it says all of `words`. */
async function rowSays(
  s: Session,
  step: 'run-season' | 'run-fields',
  league: string,
  ...words: string[]
): Promise<void> {
  await s.web.page.waitForFunction(
    (css: string, wanted: string[]) => {
      const row = document.querySelector(css)
      return (
        row !== null &&
        wanted.every(word => String(row.textContent).includes(word))
      )
    },
    { timeout: 20_000 },
    `[data-testid="${step}-${league}"]`,
    words
  )
}

/** The run the server holds for a league, once it takes in `count` leagues. */
async function savedRun(
  s: Session,
  league: string,
  count: number
): Promise<CrossSchedule> {
  let run: CrossSchedule | undefined
  for (let tries = 0; tries < 40; tries++) {
    run = (
      await api<ScheduleSetup>(
        s.web,
        'GET',
        `/leagues/${encodeURIComponent(league)}/schedule-setup`
      )
    ).crossSchedule
    if (run?.leagues.length === count) return run
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error(`The saved run is ${JSON.stringify(run)}`)
}

/** Empties the league's run, so each pass starts from none. */
async function emptyRun(s: Session, league: string): Promise<void> {
  await api(
    s.web,
    'PUT',
    `/leagues/${encodeURIComponent(league)}/schedule-setup`,
    { crossSchedule: { leagues: [], groups: [], countInBoth: true } }
  )
}

/** The path and query of the page. */
async function address(s: Session): Promise<string> {
  return await s.web.page.evaluate(() => location.pathname + location.search)
}

async function seasonEntry(ctx: HarnessContext): Promise<void> {
  const { ids, nonce }: World = await ctx.fixture(WORLD)
  const s = await session(ctx, 'admin', SIZE, false, false, true)
  const { web } = s
  const west = ids.westsideLeague
  await visit(s, `/groups/league/${encodeURIComponent(west)}?tab=divisions`)
  await labelled(web, 'Open Majors')
  await labelled(web, AUTO_SCHEDULER, false)
  await web.m.waitForAnimationToEnd()
  await web.m.takeScreenshot(ctx.artifact('league-page-after.png'))

  // A past season's page opens it on that season.
  const past = ids.westsidePastSeason
  await visit(s, `/seasons/${encodeURIComponent(past)}`)
  await labelled(web, AUTO_SCHEDULER)
  await tapUncovered(web.m, labelCss(AUTO_SCHEDULER))
  await at(web.page, /\/scheduler$/)
  expect(await address(s)).equals(`${schedulerOf(west)}?seasonId=${past}`)
  const seasons = (
    await api<{ seasons: Array<{ id: string; name: string }> }>(
      web,
      'GET',
      `/seasons?league=${encodeURIComponent(west)}`
    )
  ).seasons
  const nameOf = (id: string): string =>
    seasons.find(season => season.id === id)!.name
  await rowSays(s, 'run-season', west, `Westside ${nonce}`, nameOf(past))
  await ctx.checkpoint('its-season', {
    readBack: async () => {
      // Its own season is fixed: the row opens nothing.
      expect(
        await web.page.evaluate(
          (css: string) => document.querySelector(css) === null,
          `[data-testid="run-season-${west}"] [role="button"]`
        )
      ).equals(true)
    }
  })

  // With no season in its address, it opens on the current one.
  await visit(s, schedulerOf(west))
  await rowSays(
    s,
    'run-season',
    west,
    nameOf(ids.westsideCurrentSeason),
    '2 divisions'
  )

  // A league with no season has none to schedule, by any address.
  const league = await seasonless(s, `Harborside ${nonce}`)
  for (const rest of ['', '/fields', '/leagues']) {
    await visit(s, schedulerOf(league) + rest)
    await pageHolds(web, 'This league needs a season first.')
  }
  await ctx.checkpoint('needs-a-season', {
    expect: [{ text: 'Step 1: .*', absent: true }]
  })

  // The spinner fades out as what it waited for fades in.
  for (const reduced of [false, true]) {
    const each = reduced
      ? await session(ctx, 'admin', SIZE, true, false, true)
      : s
    for (const [label, path, words] of [
      ['needs a season', schedulerOf(league), 'needs a season first.'],
      [
        'a screen needs a season',
        `${schedulerOf(league)}/fields`,
        'needs a season first.'
      ],
      ['a screen opened', `${schedulerOf(west)}/leagues`, 'Only leagues you']
    ])
      await spinnerGaveWay(each, label, path, words)
    motionClean(each)
  }
}

/**
 * Opens a page of the Auto-Scheduler by its address with its league's seasons
 * held back, and checks the page as they are let through, until it `says` so.
 * The League page behind asks for its own page of them, which goes through:
 * it says "Loading…" until it has them, so holding those too would last until
 * the app gave the reads up.
 */
async function spinnerGaveWay(
  s: Session,
  label: string,
  path: string,
  says: string
): Promise<void> {
  const { page } = s.web
  const held: HTTPRequest[] = []
  const intercept = (request: HTTPRequest): void => {
    const { pathname, searchParams } = new URL(request.url())
    if (
      request.method() === 'GET' &&
      pathname.endsWith('/api/v1/seasons') &&
      SCHEDULER_LIMITS.includes(searchParams.get('limit') ?? '')
    )
      held.push(request)
    else request.continue().catch(() => undefined)
  }
  await page.setRequestInterception(true)
  page.on('request', intercept)
  try {
    await visit(s, path)
    await labelled(s.web, 'Loading the Auto-Scheduler')
    await behindLoaded(s)
    await motion(
      s,
      label,
      async () => {
        for (const request of held.splice(0)) await request.continue()
        await pageHolds(s.web, says)
      },
      // The header's place for the title, empty while the title is on the page.
      [{ name: 'headerHandoff' }],
      // The spinner turns until it goes.
      { settleMs: 1500 }
    )
  } finally {
    page.off('request', intercept)
    await page.setRequestInterception(false)
  }
}

/** Makes the signed-in person a league with no season. */
async function seasonless(s: Session, name: string): Promise<string> {
  return (
    await api<{ id: string }>(s.web, 'POST', '/leagues', {
      name,
      idempotencyKey: name,
      locality: {
        city: 'Demo City',
        region: 'Demo Region',
        country: 'US',
        placeId: null,
        timezone: 'UTC'
      },
      timezone: 'UTC'
    })
  ).id
}

/** The names on the cards the search found, in order, and the lit one. */
async function found(
  s: Session
): Promise<{ names: string[]; lit: string | null }> {
  return await s.web.page.evaluate(() => {
    const cards = Array.from(
      document.querySelectorAll('[data-testid="group-search-card"]')
    ).filter(card => card.closest('[aria-hidden="true"]') === null)
    const nameOf = (card: Element): string => {
      const row = card.querySelector('[role="button"]')
      return row === null ? '' : String(row.getAttribute('aria-label'))
    }
    const lit = cards.find(
      card => card.querySelector('[aria-selected="true"]') !== null
    )
    return {
      names: cards.map(nameOf),
      lit: lit === undefined ? null : nameOf(lit)
    }
  })
}

async function finds(s: Session, names: string[]): Promise<void> {
  let last: string[] = []
  for (let tries = 0; tries < 80; tries++) {
    last = (await found(s)).names
    if (JSON.stringify(last) === JSON.stringify(names)) return
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  expect(last).deep.equals(names)
}

/** Types in the search field, over what it holds. */
async function search(s: Session, words: string): Promise<void> {
  const css = `input[aria-label="${FIELD}"]`
  await tapUncovered(s.web.m, css)
  await s.web.page.evaluate((selector: string) => {
    const field = document.querySelector(selector)
    if (field instanceof HTMLInputElement) field.select()
  }, css)
  await s.web.m.inputText({ text: words })
}

const cursorInField = async (s: Session): Promise<boolean> =>
  await s.web.page.evaluate(
    (label: string) =>
      document.activeElement !== null &&
      document.activeElement.getAttribute('aria-label') === label,
    FIELD
  )

/**
 * What the cards of a league that joins are called, exactly, from its add
 * button to its season and fields cards, which are called anew as its
 * divisions load. Names alone: words drawn on them, the league's own name
 * too, are still judged.
 */
async function joiningNames(
  s: Session,
  name: string,
  key: 'eastside' | 'northside',
  ids: World['ids']
): Promise<Array<{ name: string }>> {
  const { seasons } = await api<{
    seasons: Array<{ id: string; name: string }>
  }>(s.web, 'GET', `/seasons?league=${encodeURIComponent(ids[`${key}League`])}`)
  const season = seasons.find(({ id }) => id === ids[`${key}CurrentSeason`])!
  return [
    `Add ${name}`,
    `${name}, added`,
    name,
    `${name}, ${season.name}`,
    `${name}, ${season.name} · 2 divisions`,
    `${name}, 2 fields`
  ].map(called => ({ name: called }))
}

/**
 * Takes a league out while its adding is still being saved, then adds it and
 * takes it out again: each change is saved, and it is gone from the run opened
 * anew.
 */
async function removedWhileSaved(
  s: Session,
  name: string,
  { westsideLeague: west, eastsideLeague: east }: World['ids']
): Promise<void> {
  const { web } = s
  const { page } = web
  await tapUncovered(web.m, '[data-testid="search-leagues"]')
  await at(page, /\/scheduler\/leagues$/)
  await search(s, name)
  const add = async (): Promise<void> => {
    await tapUncovered(web.m, labelCss(`Add ${name}`))
    await labelled(web, `Remove ${name}`)
  }
  const remove = async (): Promise<void> => {
    await tapUncovered(web.m, labelCss(`Remove ${name}`))
    await labelled(web, `Add ${name}`)
  }
  let hold: (request: HTTPRequest) => void = () => undefined
  const saving = new Promise<HTTPRequest>(resolve => {
    hold = resolve
  })
  const intercept = (request: HTTPRequest): void => {
    if (request.method() === 'PUT') hold(request)
    else request.continue().catch(() => undefined)
  }
  await page.setRequestInterception(true)
  page.on('request', intercept)
  await add()
  const held = await saving
  await remove()
  await held.continue()
  await page.setRequestInterception(false)
  page.off('request', intercept)
  // Past the rest that a change is given before it is saved.
  await new Promise(resolve => setTimeout(resolve, 1500))
  await savedRun(s, west, 1)
  await add()
  await savedRun(s, west, 2)
  await remove()
  expect(
    (await savedRun(s, west, 1)).leagues.map(league => league.leagueId)
  ).deep.equals([east])
  await visit(s, schedulerOf(west))
  await pageHolds(web, '1 league added')
  await labelled(web, `Remove ${name}`, false)
}

/** Makes a league of the admin's with one to schedule, and says its entry in a run. */
async function another(
  s: Session,
  name: string
): Promise<CrossSchedule['leagues'][number]> {
  const leagueId = await seasonless(s, name)
  const { id: seasonId } = await api<{ id: string }>(
    s.web,
    'POST',
    '/seasons',
    {
      leagueId,
      name: 'Spring',
      startsOn: '2027-03-01',
      endsOn: '2027-05-31',
      timezone: 'UTC',
      idempotencyKey: `${name} spring`
    }
  )
  return { leagueId, seasonId }
}

/** Where a word was seen outside every card, as a page drew it. */
interface Strayed {
  word: string
  frame: number
  top: number
  cards: number[]
}

/**
 * The run's last league is added, and the line that says it is full comes in
 * over the cards: through every frame, "Add" and "Added" are seen only inside
 * a card that is seen too.
 */
async function wordsStayInCards(
  s: Session,
  act: () => Promise<void>
): Promise<void> {
  const { page } = s.web
  await page.evaluate(() => {
    const store = window as unknown as {
      strayed: unknown[]
      frames: number
      watching: boolean
    }
    store.strayed = []
    store.frames = 0
    store.watching = true
    const shows = (node: Element): number => {
      let opacity = 1
      for (let at: Element | null = node; at !== null; at = at.parentElement) {
        const style = getComputedStyle(at)
        if (style.visibility === 'hidden') return 0
        opacity *= Number(style.opacity)
      }
      return opacity
    }
    const look = (): void => {
      const cards = Array.from(
        document.querySelectorAll('[data-testid="group-search-card"]')
      )
        .filter(card => shows(card) > 0.05)
        .map(card => card.getBoundingClientRect())
      for (const node of document.querySelectorAll('[dir="auto"]')) {
        const word = String(node.textContent)
        if ((word !== 'Add' && word !== 'Added') || shows(node) <= 0.05)
          continue
        const box = node.getBoundingClientRect()
        if (
          !cards.some(
            card =>
              box.top >= card.top - 1 &&
              box.bottom <= card.bottom + 1 &&
              box.right <= card.right + 1
          )
        )
          store.strayed.push({
            word,
            frame: store.frames,
            top: box.top,
            cards: cards.map(card => card.top)
          })
      }
      store.frames++
      if (store.watching) requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
  await act()
  await new Promise(resolve => setTimeout(resolve, 900))
  const { strayed, frames } = await page.evaluate(() => {
    const store = window as unknown as {
      strayed: Strayed[]
      frames: number
      watching: boolean
    }
    store.watching = false
    return { strayed: store.strayed, frames: store.frames }
  })
  expect(frames, 'frames looked at').greaterThan(20)
  expect(strayed, 'words outside their card').deep.equals([])
}

async function searchAndRemove(ctx: HarnessContext): Promise<void> {
  const { ids, nonce }: World = await ctx.fixture(WORLD)
  const west = ids.westsideLeague
  const east = `Eastside ${nonce}`
  const north = `Northside ${nonce}`
  // The admin's too, and with no season to schedule.
  const lakeside = `Lakeside ${nonce}`
  const sessions: Session[] = []
  for (const reduced of [false, true]) {
    const s = await session(ctx, 'admin', SIZE, reduced, false, !reduced)
    const { web } = s
    if (!reduced) await seasonless(s, lakeside)
    const names = {
      eastside: await joiningNames(s, east, 'eastside', ids),
      northside: await joiningNames(s, north, 'northside', ids)
    }
    const changes = async (): Promise<void> => {
      await emptyRun(s, west)
      await visit(s, schedulerOf(west))
      await pageHolds(web, 'Only your league is in this schedule')
      await tapUncovered(web.m, '[data-testid="search-leagues"]')
      await at(web.page, /\/scheduler\/leagues$/)
      await pageHolds(web, 'Only leagues you administer are listed.')
      expect(await cursorInField(s), 'the cursor as it opens').equals(true)
      // Every league is some "side": Southside is not the admin's.
      await search(s, `side ${nonce}`)
      const cannot = `${lakeside}, Needs a season first`
      await finds(s, [`Add ${east}`, cannot, `Add ${north}`])
      expect((await found(s)).lit).equals(`Add ${east}`)
      await motion(s, 'highlight moved', async () => {
        await web.page.keyboard.press('ArrowDown')
        await web.page.waitForFunction(
          (label: string) => {
            const row = document.querySelector(`[aria-label="${label}"]`)
            return row !== null && row.getAttribute('aria-selected') === 'true'
          },
          { timeout: 5000 },
          `Add ${north}`
        )
      })
      // It passed the league that cannot be added, which a tap does not add
      // either. Past the last one it stays.
      expect(
        await web.page.evaluate((label: string) => {
          const row = document.querySelector<HTMLElement>(
            `[aria-label="${label}"]`
          )!
          row.click()
          return row.getAttribute('aria-disabled')
        }, cannot)
      ).equals('true')
      await web.page.keyboard.press('ArrowDown')
      expect((await found(s)).lit).equals(`Add ${north}`)
      // Only what a card is called changes at once: its words cross-fade. The
      // cards of the league that joined are called anew once its divisions
      // have loaded (`names`).
      await motion(
        s,
        'league added',
        async () => {
          await web.page.keyboard.press('Enter')
          await labelled(web, `Remove ${north}`)
        },
        names.northside
      )
      await labelled(web, `${north}, added`)
      expect(await cursorInField(s), 'the cursor after Enter').equals(true)
      await motion(
        s,
        'second league added',
        async () => {
          await tapUncovered(web.m, labelCss(`Add ${east}`))
          await labelled(web, `Remove ${east}`)
        },
        names.eastside
      )
      expect(await cursorInField(s), 'the cursor after a tap').equals(true)
      expect(
        (await savedRun(s, west, 2)).leagues.map(league => league.leagueId)
      ).deep.equals([ids.northsideLeague, ids.eastsideLeague])
      await motion(s, 'nothing found', async () => {
        await search(s, 'zzz')
        await pageHolds(web, 'No league you administer matches.')
      })
      await web.page.goBack()
      await at(web.page, /\/scheduler$/)
      await pageHolds(web, '2 leagues added')
      await rowSays(s, 'run-season', ids.eastsideLeague, '2 divisions')
      await motion(s, 'league removed', async () => {
        await tapUncovered(web.m, labelCss(`Remove ${north}`))
        await labelled(web, `Remove ${north}`, false)
      })
      await pageHolds(web, '1 league added')
      expect(
        (await savedRun(s, west, 1)).leagues.map(league => league.leagueId)
      ).deep.equals([ids.eastsideLeague])
    }
    if (!reduced) await filmed(s, 'league-search.mp4', changes)
    await changes()
    if (!reduced) await removedWhileSaved(s, north, ids)
    if (reduced) {
      // One short of full, then full: twice, as filming slows the frames.
      const others: CrossSchedule['leagues'] = []
      for (const name of ['Ash', 'Birch', 'Cedar', 'Elm', 'Fir', 'Oak'])
        others.push(await another(s, `${name} ${nonce}`))
      const fills = async (): Promise<void> => {
        await api(
          web,
          'PUT',
          `/leagues/${encodeURIComponent(west)}/schedule-setup`,
          { crossSchedule: { leagues: others, groups: [], countInBoth: true } }
        )
        await visit(s, schedulerOf(west))
        await pageHolds(web, '6 leagues added')
        await tapUncovered(web.m, '[data-testid="search-leagues"]')
        await at(web.page, /\/scheduler\/leagues$/)
        await search(s, `side ${nonce}`)
        await labelled(web, `Add ${north}`)
        await web.m.waitForAnimationToEnd()
        await wordsStayInCards(s, async () => {
          await tapUncovered(web.m, labelCss(`Add ${east}`))
          await pageHolds(web, 'A schedule holds at most 8 leagues.')
        })
      }
      await filmed(s, 'add-word-reduce-motion.mp4', fills)
      await fills()
      await api(
        web,
        'PUT',
        `/leagues/${encodeURIComponent(west)}/schedule-setup`,
        {
          crossSchedule: {
            leagues: [
              {
                leagueId: ids.eastsideLeague,
                seasonId: ids.eastsideCurrentSeason
              }
            ],
            groups: [],
            countInBoth: true
          }
        }
      )
      await visit(s, schedulerOf(west))
      await pageHolds(web, '1 league added')
    }
    // An added league's row opens its page.
    await tapUncovered(web.m, labelCss(`Open ${east}`))
    await at(web.page, new RegExp(`^/groups/league/${ids.eastsideLeague}$`))
    sessions.push(s)
  }
  for (const s of sessions) motionClean(s)
}

async function seasonsAndFields(ctx: HarnessContext): Promise<void> {
  const { ids, nonce }: World = await ctx.fixture(WORLD)
  const west = ids.westsideLeague
  const east = ids.eastsideLeague
  const at0 = `${schedulerOf(west)}?seasonId=${ids.westsideCurrentSeason}`
  const park = `Eastside Park ${nonce}`
  const sessions: Session[] = []
  for (const reduced of [false, true]) {
    const s = await session(ctx, 'admin', SIZE, reduced)
    const { web } = s
    const start = async (): Promise<void> => {
      await api(
        web,
        'PUT',
        `/leagues/${encodeURIComponent(west)}/schedule-setup`,
        {
          crossSchedule: {
            leagues: [{ leagueId: east, seasonId: ids.eastsideCurrentSeason }],
            groups: [],
            countInBoth: true
          }
        }
      )
      await visit(s, at0)
      await rowSays(s, 'run-season', east, '2 divisions')
    }
    const { seasons } = await api<{
      seasons: Array<{ id: string; name: string; endsOn: string }>
    }>(web, 'GET', `/seasons?league=${encodeURIComponent(east)}`)
    const past = seasons.find(({ id }) => id === ids.eastsidePastSeason)!
    const pastRow = `[role="radio"][aria-label^="${past.name}, "]`
    const changes = async (): Promise<void> => {
      await start()
      await tapUncovered(
        web.m,
        `[data-testid="run-season-${east}"] [role="button"]`
      )
      await at(web.page, /\/scheduler\/seasons\/[^/]+$/)
      await web.page.waitForSelector(pastRow, { timeout: 20_000 })
      const listed = await web.page.evaluate(() =>
        Array.from(document.querySelectorAll('[role="radio"]')).map(row => [
          String(row.getAttribute('aria-label')).split(', ')[0],
          row.getAttribute('aria-checked')
        ])
      )
      expect(listed).deep.equals(
        [...seasons]
          .sort((a, b) => b.endsOn.localeCompare(a.endsOn))
          .map(({ id, name }) => [
            name,
            String(id === ids.eastsideCurrentSeason)
          ])
      )
      const choose = async (): Promise<void> => {
        await tapUncovered(web.m, pastRow)
        await at(web.page, /\/scheduler$/)
        await rowSays(s, 'run-season', east, past.name, '2 divisions')
      }
      // The marks alone: the pages change with the navigator's own move. With
      // Reduce Motion that move is a cut, which takes the marks with it.
      if (reduced) await choose()
      else await motion(s, 'season chosen', choose, [/^(?!season-mark)/])
      await rowSays(s, 'run-fields', east, '2 fields')
      await tapUncovered(web.m, fieldsRowCss(east))
      await at(web.page, /\/scheduler\/fields$/)
      expect(await address(s)).equals(
        `${schedulerOf(west)}/fields?seasonId=${ids.westsideCurrentSeason}&fieldsLeagueId=${east}`
      )
      await labelled(web, `Open ${park}`)
      await pageHolds(web, `EASTSIDE ${nonce.toUpperCase()} VENUES`)
      await labelled(web, `Open Westside Park ${nonce}`, false)
      if (!reduced && s.filming !== true) {
        await web.m.waitForAnimationToEnd()
        await web.m.takeScreenshot(ctx.artifact('field-manager-after.png'))
      }
      const field = `input[aria-label="Search venues"]`
      // The field's own clear button stands at once, as in every text field.
      await motion(
        s,
        'other venues found',
        async () => {
          await tapUncovered(web.m, field)
          await web.m.inputText({ text: `Park ${nonce}` })
          await labelled(web, `Open Westside Park ${nonce}`)
          await pageHolds(web, 'CLAIMED VENUES')
        },
        ['Clear search', 'close']
      )
      const order = await web.page.evaluate(() =>
        Array.from(
          document.querySelectorAll(
            '[data-scene-role="top"] [aria-label^="Open "]'
          )
        ).map(node => String(node.getAttribute('aria-label')))
      )
      const parks = order.filter(label => label.includes(`Park ${nonce}`))
      expect(parks[0]).equals(`Open ${park}`)
      expect(parks).length(4)
      await motion(s, 'other venues gone', async () => {
        await web.page.evaluate((css: string) => {
          const input = document.querySelector(css)
          if (input instanceof HTMLInputElement) {
            input.focus()
            input.select()
          }
        }, field)
        await web.page.keyboard.press('Backspace')
        await labelled(web, `Open Westside Park ${nonce}`, false)
      })
      await labelled(web, `Open ${park}`)
    }
    if (!reduced) await filmed(s, 'field-manager-groups.mp4', changes)
    await changes()
    sessions.push(s)

    // Reloaded, Eastside's Field Manager is still Westside's run's.
    await web.page.reload({ waitUntil: 'domcontentloaded' })
    await labelled(web, `Open ${park}`)
    await tapUncovered(web.m, labelCss('Back'))
    await at(web.page, /\/scheduler$/)
    expect(await address(s)).equals(at0)
    await rowSays(s, 'run-season', east, past.name)
    await web.page.reload({ waitUntil: 'domcontentloaded' })
    await rowSays(s, 'run-season', east, past.name, '2 divisions')
    await ctx.checkpoint(reduced ? 'run-kept-reduced' : 'run-kept', {
      readBack: async () => {
        expect((await savedRun(s, west, 1)).leagues).deep.equals([
          { leagueId: east, seasonId: past.id }
        ])
      }
    })
  }
  for (const s of sessions) motionClean(s)
}

export default defineHarness({
  id: 'schedule/auto-scheduler/run-leagues',
  title:
    'A season’s Auto-Scheduler takes in other leagues the person administers, each in its season and on its own fields, and keeps them',
  kind: 'e2e',
  covers: [
    'src/app/scheduling/schedulerRun.ts',
    'src/app/screens/AddedLeagues.tsx',
    'src/app/screens/AutoSchedulerScreen.tsx',
    'src/app/screens/FieldManagerScreen.tsx',
    'src/app/screens/LeagueSearchScreen.tsx',
    'src/app/screens/NeedsSeason.tsx',
    'src/app/screens/SeasonPickScreen.tsx',
    'src/app/screens/SeasonScreen.tsx',
    'src/app/components/GroupSearchCard.tsx',
    'src/server/scheduler/setup.ts',
    'src/server/search/gather.ts',
    'src/server/venues/venues.ts'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'season-entry': seasonEntry,
    'search-and-remove': searchAndRemove,
    'seasons-and-fields': seasonsAndFields
  }
})
