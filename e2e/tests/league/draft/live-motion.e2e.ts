import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { MotionReport } from '../../../core/motion'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { holdRequests } from '../../../rigs/league/assessmentMotion'
import {
  adminRoom,
  animatedBodies,
  changeBoard,
  collapsedRows,
  countAnimatedBodies,
  dialogClosing,
  eased,
  heldBoard,
  holdSweep,
  logged,
  type MotionRun,
  pickByApi,
  poolRows,
  samplesOf,
  startByApi,
  sweepRuns,
  tracksLabelled,
  undoByApi
} from '../../../rigs/league/draftMotion'
import { turnIs } from '../../../rigs/league/draftTurn'
import {
  changedOffsets,
  pageEndFaults,
  type PageFrame
} from '../../../rigs/league/pageEnd'
import {
  PROGRAM_SEASON,
  programSeason
} from '../../../rigs/league/programSeason'
import { insert, newId, stackSql } from '../../../rigs/umpires/seed'
import { NARROW, signedIn, SMALLEST, WIDE } from '../../../rigs/umpires/session'
import {
  api,
  contains,
  element,
  present,
  until
} from '../../../rigs/umpires/web'

const SPEC = 'e2e/tests/league/draft/live-motion.e2e.ts'
const CARD = '[data-testid="draft-your-turn"]'
const HISTORY = '[data-testid="draft-pick-history"]'
/**
 * The shared search field's Clear button pops in and narrows the input as
 * the first letter is typed: older than this branch, tracked in #686.
 */
const SEARCH_FIELD = ['Clear search', 'close', 'search-field-input']
/**
 * The shared `SegmentedPill` draws its highlight at no width on its first
 * frame and stretches it once it has measured its options: older than this
 * branch, tracked in #686. The Show picked pill comes with the first pick,
 * so its highlight is skipped in the checks it enters in.
 */
const PILL_FILL = ['segmented-pill-fill']
/**
 * The history's own pills draw the highlight at no width too, until their
 * strip is measured: older than this branch. The first pick brings them in
 * with the section, so that check expects this one flag.
 */
const TEAM_PILL = {
  kind: 'snap',
  edge: 'right',
  element: 'glass-tab-pill'
} as const
const SEARCH = '[data-testid="draft-player-search"] input'
/**
 * A pressed `Button` swaps its label for its spinner, and back, in one
 * frame: older than this branch, tracked in #686.
 */
const BUSY = ['settings-pill-button', '[progressbar]']

/**
 * A player's first name: the board names a player as its reader may see
 * them (`shortNamesOf`), "Aaron J" for one the administrator does not
 * read in full, so a history row is matched on the first name.
 */
const first = (name: string): string => name.split(' ')[0]

const tab = (label: string): string => `[role="tab"][aria-label="${label}"]`

/** Taps `text` (a control's words) on the run's page. */
async function tap(run: MotionRun, text: string): Promise<void> {
  await run.web.m.tapOn({ text, timeout: 15000 })
}

/** Taps the element `css` names on the run's page. */
async function tapCss(run: MotionRun, css: string): Promise<void> {
  await run.web.m.tapOn({ css, timeout: 15000 })
}

/**
 * Scrolls the first control `css` names, or the button reading `text`, to
 * the middle of its scroller and lets the scroll settle, so the tap that a
 * check then makes scrolls nothing itself.
 * `above` px over it count as part of it, so it ends half as far below.
 */
async function reveal(
  run: MotionRun,
  target: { css: string } | { text: string },
  above = 0
): Promise<void> {
  await run.web.web.evaluate(
    (css: string, text: string, room: number) => {
      const node =
        css !== ''
          ? document.querySelector(css)
          : [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
              n => n.innerText.trim() === text
            )
      if (node === null || node === undefined)
        throw new Error('No ' + css + text)
      const { style } = node as HTMLElement
      style.scrollMarginTop = `${room}px`
      node.scrollIntoView({ block: 'center' })
      style.scrollMarginTop = ''
    },
    'css' in target ? target.css : '',
    'text' in target ? target.text : '',
    above
  )
  await new Promise(resolve => setTimeout(resolve, 500))
}

/**
 * Waits until no button on the page has moved for 300 ms: picks made
 * through the API ease the board as they arrive, and a tap aimed at a
 * button on its way lands beside it.
 */
async function atRest(run: MotionRun): Promise<void> {
  const places = async (): Promise<string> =>
    await run.web.web.evaluate(() =>
      [...document.querySelectorAll('[role="button"]')]
        .map(node => {
          const { x, y } = node.getBoundingClientRect()
          return Math.round(x) + ',' + Math.round(y)
        })
        .join(' ')
    )
  let last = await places()
  for (let waited = 0, still = 0; still < 300; waited += 100) {
    expect(waited, 'the page comes to rest').lt(10000)
    await new Promise(resolve => setTimeout(resolve, 100))
    const now = await places()
    still = now === last ? still + 100 : 0
    last = now
  }
}

/**
 * Fails unless each of `parts` is drawn wholly between the header and the
 * tab bar: a check judges only what is in the window, so a row that moves
 * behind either, or below, would pass unseen. A part is a selector
 * (`[data-testid="…"]`) or the words a text starts with.
 */
async function inView(run: MotionRun, parts: string[]): Promise<void> {
  const out = await run.web.web.evaluate((wanted: string[]) => {
    const bar = (id: string): DOMRect | null => {
      const node = document.querySelector(`[data-testid="${id}"]`)
      return node === null ? null : node.getBoundingClientRect()
    }
    const header = bar('app-header')
    if (header === null) throw new Error('No app-header')
    const top = header.bottom
    // A wide window has its tabs elsewhere.
    const tabs = bar('tab-bar-capsule')
    if (tabs === null && window.innerWidth < 1000)
      throw new Error('No tab-bar-capsule')
    const bottom = tabs === null ? window.innerHeight : tabs.top
    return wanted.flatMap(part => {
      const nodes = part.startsWith('[')
        ? [...document.querySelectorAll(part)]
        : [...document.querySelectorAll('*')].filter(
            node =>
              node.children.length === 0 &&
              String(node.textContent).trim().startsWith(part)
          )
      const boxes = nodes
        .map(node => node.getBoundingClientRect())
        .filter(box => box.width > 0 && box.height > 0)
      return boxes.some(
        box => box.top >= top - 0.5 && box.bottom <= bottom + 0.5
      )
        ? []
        : [
            `${part} at ${boxes.map(b => `${b.top}–${b.bottom}`).join(', ')}, between ${top} and ${bottom}`
          ]
    })
  }, parts)
  expect(out, `parts out of view: ${out.join('; ')}`).deep.eq([])
}

/** The selector of a player's row in the pool. */
const poolRow = (id: string): string => `[data-testid="draft-pool-row-${id}"]`

/** The players the pool lists now, in the order it draws them. */
async function poolOrder(run: MotionRun): Promise<string[]> {
  return await run.web.web.evaluate(() =>
    [
      ...document.querySelectorAll(
        '[data-testid="draft-pool-available-rows"] [data-testid^="draft-pool-row-"]'
      )
    ].map(node => String(node.getAttribute('data-testid')).slice(15))
  )
}

/**
 * How far the text `words` stood below the pool's heading in each frame of a
 * check, so that what eases above the pool is left out.
 */
function belowPool(report: MotionReport, words: string): number[] {
  const samples = samplesOf(report)
  const tops = (starts: string): Array<number | undefined> => {
    const tracks = [
      ...tracksLabelled(samples, label => label.startsWith(starts)).values()
    ]
    return samples.frames.map(
      (_, at) => tracks.find(boxes => boxes[at] !== undefined)?.[at]?.[1]
    )
  }
  const heading = tops('Draft pool · ')
  const places = tops(words).flatMap((y, at) => {
    const from = heading[at]
    return y === undefined || from === undefined ? [] : [y - from]
  })
  expect(
    places.length,
    `frames with “${words}” and “Draft pool · ” on the screen`
  ).gt(0)
  return places
}

/** How far a row may go past its place, in px: a frame between two rows. */
const MOST_PAST = 4

/** Where the text `words` stood in the window in each frame of a check. */
function inWindow(report: MotionReport, words: string): number[] {
  const samples = samplesOf(report)
  const tracks = [
    ...tracksLabelled(samples, label => label.startsWith(words)).values()
  ]
  return samples.frames.flatMap((_, at) => {
    const top = tracks.find(boxes => boxes[at] !== undefined)?.[at]?.[1]
    return top === undefined ? [] : [top]
  })
}

/** How far a series went beyond both where it began and where it ended. */
const pastPlace = (places: number[]): number => {
  const from = places[0]
  const to = places[places.length - 1]
  return Math.max(
    0,
    Math.max(...places) - Math.max(from, to),
    Math.min(from, to) - Math.min(...places)
  )
}

/**
 * Checks that each of `rows` went from its place to its new one, in the
 * window as a person sees it, and past neither.
 */
function straight(
  run: MotionRun,
  report: MotionReport,
  label: string,
  rows: string[]
): void {
  for (const words of rows) {
    const past = pastPlace(inWindow(report, words))
    run.log.push(`  ${words} went ${past.toFixed(1)} px past its place`)
    writeFileSync(run.file, run.log.join('\n') + '\n')
    expect(past, `${label}: ${words} past its place`).lte(MOST_PAST)
  }
}

/** A wide window low enough for its page to end well below what is looked at. */
const LOW_WIDE = { ...WIDE, height: 600 }

/** How far what a change leaves in place may be from it in a frame, in px. */
const MOST_OFF = 1
/**
 * The history's first row gains a divider over its words, 1 px high, as a pick
 * comes above it, which moves them and what is below: older than this branch,
 * tracked in #904.
 */
const DIVIDER = 1

/** The gap of the draft page's column, `theme.rem(0.7)`, in px. */
const COLUMN_GAP = 11.2

/** Checks that each of `rows` stood where it was in every frame of a check. */
function kept(
  run: MotionRun,
  report: MotionReport,
  label: string,
  rows: string[],
  most = MOST_OFF
): void {
  for (const words of rows) {
    const places = inWindow(report, words)
    expect(places.length, `${label}: frames with ${words}`).gt(0)
    const off = Math.max(...places.map(y => Math.abs(y - places[0])))
    run.log.push(
      `  ${words} at ${places[0].toFixed(1)}, ended at ${places[places.length - 1].toFixed(1)}, ${off.toFixed(1)} px off at most`
    )
    writeFileSync(run.file, run.log.join('\n') + '\n')
    expect(off, `${label}: ${words} stays in its place`).lte(most)
  }
}

/** The most a series went back up, from the furthest down it had been. */
const wentUp = (places: number[]): number => {
  let lowest = -Infinity
  let most = 0
  for (const place of places) {
    lowest = Math.max(lowest, place)
    most = Math.max(most, lowest - place)
  }
  return most
}

/** The title and the text of the dialog that removes a player. */
const REMOVE_PLAYER_WORDS = [
  /^Remove .+ from Age draft\?$/,
  /^Removing this player also removes/
]

/** The title and the text of the dialog that removes a team. */
const REMOVE_TEAM_WORDS = [
  /^Remove .+ from Age draft\?$/,
  /^The team will lose its place in the order/
]

/** Waits until the page's text no longer holds `text`. */
async function lacks(run: MotionRun, text: string): Promise<void> {
  await until(
    run.web,
    (wanted: string) => !document.body.innerText.includes(wanted),
    text
  )
}

/** Opens a player's details and asks to select them, up to Confirm pick. */
async function selecting(run: MotionRun, playerId: string): Promise<void> {
  await tapCss(run, `[data-testid="draft-pool-row-${playerId}"]`)
  await run.web.m.assertVisible({ text: '.*Original readings', timeout: 15000 })
  await tap(run, '^Select player$')
  await element(run.web, '[data-testid="draft-confirm-pick"]')
}

/**
 * The your-turn card enters when the turn reaches the administrator's
 * proxy team, and the turn rows cross-fade; it leaves after a confirmed
 * pick, while a pick-history row grows in and Draft settings move down;
 * "Final pick" swaps for the Next team block, and back when that pick is
 * undone.
 */
async function turnCard(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  await logged(ctx, SPEC, 'turn-card', 'turn-card', async (log, file) => {
    const { run, room, board } = await adminRoom(ctx, world, log, file)
    const p = room.players
    await startByApi(run.web, board)
    await turnIs(run.web, 1, 'Demo Hawks')
    expect(await present(run.web, CARD), 'no card on Demo Hawks’ turn').eq(
      false
    )
    // Demo Hawks pick: the turn reaches Draft Eagles, which allow a proxy.
    await eased(
      run,
      'card enters with the turn',
      async () => {
        await pickByApi(run.web, board, p[0].id, 'motion-1')
        await turnIs(run.web, 2, 'Draft Eagles')
        await element(run.web, CARD)
      },
      {
        ignore: PILL_FILL
      }
    )
    await sweepRuns(run)
    // Snake order: Draft Eagles pick twice, then Demo Hawks.
    await pickByApi(run.web, board, p[1].id, 'motion-2')
    await turnIs(run.web, 3, 'Draft Eagles')
    await atRest(run)
    await selecting(run, p[2].id)
    const confirmed = await eased(
      run,
      'card leaves after a confirmed pick',
      async () => {
        await tapCss(run, '[data-testid="draft-confirm-pick"]')
        await turnIs(run.web, 4, 'Demo Hawks')
        await element(run.web, CARD, true)
        await contains(run.web, '3. ' + first(p[2].name))
      },
      {
        ignore: dialogClosing('Confirm proxy pick', [
          'Confirm pick',
          `Draft Eagles selects ${p[2].name}.`,
          /^Confirming reserves this player/,
          /^Confirm as the league administrator/
        ])
      }
    )
    straight(run, confirmed, 'a pick confirmed on the board', [
      `2. ${first(p[1].name)}`,
      'Draft settings'
    ])
    await pickByApi(run.web, board, p[3].id, 'motion-4')
    await turnIs(run.web, 5, 'Demo Hawks')
    // Pick 5 leaves one player: the Next team block swaps for Final pick.
    const last = await eased(
      run,
      'final pick swaps for the next team',
      async () => {
        await pickByApi(run.web, board, p[4].id, 'motion-5')
        await turnIs(run.web, 6, 'Draft Eagles')
        await contains(run.web, 'Final pick')
        await lacks(run, 'Next team:')
      }
    )
    straight(run, last, 'the pick before the final one', [
      `3. ${first(p[2].name)}`
    ])
    await eased(run, 'the next team swaps back for final pick', async () => {
      await undoByApi(run.web, board, 'motion-5')
      await turnIs(run.web, 5, 'Demo Hawks')
      await contains(run.web, 'Next team:')
      await lacks(run, 'Final pick')
    })
    await run.web.close()
  })
}

/**
 * The setup's order preview cross-fades on Snake ↔ Round robin and on a team
 * added, with Start draft moving with its height; Start draft swaps the
 * setup block for the started block on one clock, the counts line grows in
 * with it, the pool moves one way and Draft settings grow in.
 */
async function startSwap(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const sql = stackSql(ctx)
  await logged(ctx, SPEC, 'start-swap', 'start-swap', async (log, file) => {
    const { run, room } = await adminRoom(ctx, world, log, file)
    const preview = async (text: string): Promise<void> => {
      await until(
        run.web,
        (wanted: string) => {
          const node = document.querySelector(
            '[data-testid="draft-order-preview"]'
          )
          return node !== null && String(node.textContent) === wanted
        },
        text
      )
    }
    await preview('Demo Hawks → Draft Eagles → Draft Eagles → Demo Hawks')
    await reveal(run, { css: tab('Round robin') })
    await eased(run, 'order preview on Round robin', async () => {
      await tapCss(run, tab('Round robin'))
      await preview('Demo Hawks → Draft Eagles → Demo Hawks → Draft Eagles')
    })
    // A third team joins: the preview gains a line's worth of names.
    const third = newId('team')
    await insert(sql, 'teams', {
      id: third,
      name: 'Draft Orioles',
      kind: 'full',
      league_id: world.ids.league
    })
    await insert(sql, 'division_teams', {
      team_id: third,
      division_id: world.ids.regular,
      active: true
    })
    await eased(run, 'order preview on a team added', async () => {
      // As every write to a draft does, it moves the version on: the page's
      // poll reads the board again only then.
      await sql(
        'with joined as (insert into draft_teams (draft_id, team_id, position, allow_proxy) values ($1, $2, 2, true)) update league_drafts set version = version + 1 where id = $1',
        [room.draft, third]
      )
      await preview(
        'Demo Hawks → Draft Eagles → Draft Orioles → Demo Hawks → Draft Eagles → Draft Orioles'
      )
    })
    await tap(run, 'Start draft')
    await run.web.m.assertVisible({ text: '^Confirm start$', timeout: 15000 })
    await eased(
      run,
      'setup swaps for the started board',
      async () => {
        await tap(run, '^Confirm start$')
        await turnIs(run.web, 1, 'Demo Hawks')
        await element(run.web, '[data-testid="draft-setup-block"]', true)
        await element(run.web, '[data-testid="draft-settings"]')
        await contains(run.web, '6 available · 0 picked')
      },
      {
        ignore: dialogClosing('Confirm start', ['Start draft?'])
      }
    )
    await run.web.close()
  })
}

/**
 * Undo latest pick collapses its history row and the rows below and the
 * card's edge close up; after the only pick, the history section collapses,
 * Undo leaves and the pool's Show picked pill leaves.
 */
async function undo(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  await logged(ctx, SPEC, 'undo', 'undo', async (log, file) => {
    const { run, room, board } = await adminRoom(ctx, world, log, file)
    const p = room.players
    await startByApi(run.web, board)
    await pickByApi(run.web, board, p[0].id, 'undo-1')
    await pickByApi(run.web, board, p[1].id, 'undo-2')
    await contains(run.web, '2. ' + first(p[1].name))
    await atRest(run)
    await tap(run, 'Undo latest pick')
    await run.web.m.assertVisible({ text: '^Confirm undo$', timeout: 15000 })
    await eased(
      run,
      'undo collapses a history row',
      async () => {
        await tap(run, '^Confirm undo$')
        await lacks(run, '2. ' + first(p[1].name))
        await turnIs(run.web, 2, 'Draft Eagles')
      },
      {
        ignore: dialogClosing('Confirm undo', ['Undo latest pick?'])
      }
    )
    await tap(run, 'Undo latest pick')
    await run.web.m.assertVisible({ text: '^Confirm undo$', timeout: 15000 })
    await eased(
      run,
      'the only undo collapses the history',
      async () => {
        await tap(run, '^Confirm undo$')
        await element(run.web, HISTORY, true)
        await element(run.web, tab('Show picked'), true)
        await lacks(run, 'Undo latest pick')
      },
      {
        ignore: dialogClosing('Confirm undo', ['Undo latest pick?'])
      }
    )
    await run.web.close()
  })
}

/**
 * The only pick undone from outside, with the end of the pool, the history
 * and Draft settings on the screen: the history section closes as the
 * player's row grows back above it.
 */
async function onlyUndo(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  await logged(ctx, SPEC, 'only-undo', 'only-undo', async (log, file) => {
    const { run, room, board } = await adminRoom(ctx, world, log, file)
    const p = room.players
    await startByApi(run.web, board)
    await turnIs(run.web, 1, 'Demo Hawks')
    await pickByApi(run.web, board, p[0].id, 'only-1')
    await turnIs(run.web, 2, 'Draft Eagles')
    await poolRows(
      run.web,
      'available',
      p.slice(1).map(player => player.id)
    )
    await contains(run.web, '1. ' + first(p[0].name))
    await atRest(run)
    const end = poolRow((await poolOrder(run)).slice(-1)[0])
    await reveal(run, { css: end })
    await atRest(run)
    await inView(run, [end, HISTORY, 'Draft settings'])
    await eased(run, 'the only pick undone from outside', async () => {
      await undoByApi(run.web, board, 'only-1')
      await turnIs(run.web, 1, 'Demo Hawks')
      await element(run.web, poolRow(p[0].id))
      await element(run.web, HISTORY, true)
      await element(run.web, tab('Show picked'), true)
    })
    await inView(run, [poolRow(p[0].id), 'Draft settings'])
    await run.web.close()
  })
}

/**
 * Picks made from outside with the end of the pool, the history and Draft
 * settings on the screen: the first, which opens the whole history section
 * and brings the your-turn card and Undo in above the pool, a later one,
 * whose row grows in at the top of the history, and one that takes the turn
 * and its card away. The picked player's row closes in the pool as they do,
 * and what is below goes to its new place and never past it.
 */
async function picks(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  await logged(ctx, SPEC, 'picks', 'picks', async (log, file) => {
    const { run, room, board } = await adminRoom(ctx, world, log, file)
    const nameOf = new Map(room.players.map(p => [p.id, first(p.name)]))
    await startByApi(run.web, board)
    await turnIs(run.web, 1, 'Demo Hawks')
    await element(run.web, '[data-testid="draft-setup-block"]', true)
    const rowOf = (turn: number, id: string): string =>
      `${turn}. ${nameOf.get(id) ?? ''}`
    const made: string[] = []
    for (const [label, team] of [
      ['the first pick opens the history', 'Draft Eagles'],
      ['a later pick grows a row in the history', 'Draft Eagles'],
      ['a pick takes the your-turn card away', 'Demo Hawks']
    ]) {
      const order = await poolOrder(run)
      const [above, picked] = order.slice(-2)
      const turn = made.length + 1
      const stays = made.map((id, at) => rowOf(at + 1, id))
      await reveal(run, { css: turn === 1 ? poolRow(picked) : HISTORY })
      await atRest(run)
      await inView(run, [
        poolRow(above),
        poolRow(picked),
        ...stays,
        'Draft settings'
      ])
      const report = await eased(
        run,
        label,
        async () => {
          await pickByApi(run.web, board, picked, `picks-${turn}`)
          await turnIs(run.web, turn + 1, team)
          await poolRows(run.web, 'available', order.slice(0, -1))
          await contains(run.web, rowOf(turn, picked))
        },
        made.length === 0 ? { ignore: PILL_FILL, known: TEAM_PILL } : {}
      )
      made.push(picked)
      await inView(run, [
        poolRow(above),
        rowOf(turn, picked),
        ...stays,
        'Draft settings'
      ])
      straight(run, report, label, [...stays, 'Draft settings'])
      if (turn === 1) await ownFirstPick(run, board)
    }
    await lastPick(run, board, made.length, rowOf(1, made[0]))
    await run.web.close()
  })
}

/**
 * With the pill of the team on turn chosen, which has no picks yet, its first
 * pick swaps "No picks yet." for a card, and its undo swaps them back. Leaves
 * every team's picks shown, as it found them.
 */
async function ownFirstPick(run: MotionRun, board: string): Promise<void> {
  const NONE = 'No picks yet.'
  const chosen = (name: string): string => `${HISTORY} ${tab(name)}`
  const order = await poolOrder(run)
  const picked = order[order.length - 1]
  await reveal(run, { css: HISTORY })
  await tapCss(run, chosen('Draft Eagles'))
  await contains(run.web, NONE)
  await atRest(run)
  await inView(run, [poolRow(picked), NONE, 'Draft settings'])
  const label = 'a team’s first pick under its own pill'
  const report = await eased(run, label, async () => {
    await pickByApi(run.web, board, picked, 'picks-own')
    await poolRows(run.web, 'available', order.slice(0, -1))
    await lacks(run, NONE)
  })
  await inView(run, ['Draft settings'])
  straight(run, report, label, ['Draft settings'])
  const back = 'that pick undone under its own pill'
  const undone = await eased(run, back, async () => {
    await undoByApi(run.web, board, 'picks-own')
    await poolRows(run.web, 'available', order)
    await contains(run.web, NONE)
  })
  await inView(run, ['Draft settings'])
  straight(run, undone, back, ['Draft settings'])
  await tapCss(run, chosen('All'))
  await lacks(run, NONE)
}

/**
 * The pick that empties the pool ends the draft, and the turn goes from
 * above the pool; undone, the turn opens again.
 */
async function lastPick(
  run: MotionRun,
  board: string,
  made: number,
  oldest: string
): Promise<void> {
  let order = await poolOrder(run)
  for (let turn = made + 1; order.length > 1; turn++) {
    await pickByApi(run.web, board, order[order.length - 1], `picks-${turn}`)
    order = order.slice(0, -1)
    await poolRows(run.web, 'available', order)
  }
  const BLOCK = '[data-testid="draft-turn-block"]'
  const stays = [oldest, 'Draft settings']
  // Room above it, for the pool's row is to be on the screen too.
  await reveal(run, { css: HISTORY }, 60)
  await atRest(run)
  await inView(run, [poolRow(order[0]), ...stays])
  const label = 'the pick that empties the pool takes the turn away'
  const report = await eased(run, label, async () => {
    await pickByApi(run.web, board, order[0], 'picks-last')
    await poolRows(run.web, 'available', [])
    await element(run.web, BLOCK, true)
  })
  // With the history a row taller, Draft settings ends behind the tab bar.
  await inView(run, [oldest])
  straight(run, report, label, stays)
  const back = 'that pick undone brings the turn back'
  const undone = await eased(run, back, async () => {
    await undoByApi(run.web, board, 'picks-last')
    await poolRows(run.web, 'available', order)
    await element(run.web, BLOCK)
  })
  await inView(run, [oldest])
  straight(run, undone, back, stays)
}

/** Picks the pool's last player from outside until `left` remain in it. */
async function pickDownTo(
  run: MotionRun,
  board: string,
  left: number,
  tag: string
): Promise<string[]> {
  let order = await poolOrder(run)
  while (order.length > left) {
    await pickByApi(
      run.web,
      board,
      order[order.length - 1],
      `${tag}-${order.length}`
    )
    order = order.slice(0, -1)
    await poolRows(run.web, 'available', order)
  }
  return order
}

/** Resumes the draft from outside: the pick that ended it, undone, leaves it paused. */
async function resumed(run: MotionRun, board: string): Promise<void> {
  await startByApi(run.web, board, 'resume')
  await element(run.web, '[data-testid="draft-command-pause"]')
}

/** Scrolls the draft page to its top. */
async function toTop(run: MotionRun): Promise<void> {
  await run.web.web.evaluate(() => {
    document.querySelector('[data-testid="draft-page"]')!.scrollTop = 0
  })
}

/**
 * Scrolls the draft page until half of what `css` names is past its top edge,
 * and checks that it stands there.
 */
async function acrossTopEdge(run: MotionRun, css: string): Promise<void> {
  const from = await run.web.web.evaluate((block: string) => {
    const page = document.querySelector('[data-testid="draft-page"]')!
    const node = page.querySelector(block)
    if (node === null) throw new Error('No ' + block)
    const middle = (): number => {
      const { top, height } = node.getBoundingClientRect()
      return top + height / 2 - page.getBoundingClientRect().top
    }
    page.scrollTop += middle()
    return middle()
  }, css)
  expect(from, `${css} half past the top edge`).closeTo(0, 2)
}

/**
 * The pick that ends the draft takes Pause and Finish away while they are on
 * the screen, a pick after the Next team block gave up its height above them:
 * each fades where it stands in its row.
 */
async function endingCommands(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  await logged(
    ctx,
    SPEC,
    'ending-commands',
    'ending-commands',
    async (log, file) => {
      const { run, board } = await adminRoom(ctx, world, log, file)
      await startByApi(run.web, board)
      await turnIs(run.web, 1, 'Demo Hawks')
      for (const size of [NARROW, SMALLEST, WIDE]) {
        await run.web.page.setViewport(size)
        const tag = `ending-${size.width}`
        const [last] = await pickDownTo(run, board, 1, tag)
        await toTop(run)
        await atRest(run)
        const leaving = ['pause', 'finish'].map(
          action => `draft-command-${action}`
        )
        await inView(
          run,
          leaving.map(id => `[data-testid="${id}"]`)
        )
        const label = `the pick that ends the draft at ${size.width}`
        const report = await eased(run, label, async () => {
          await pickByApi(run.web, board, last, `${tag}-last`)
          await element(run.web, '[data-testid="draft-turn-block"]', true)
          await element(run.web, '[data-testid="draft-review-publication"]')
        })
        const samples = samplesOf(report)
        const track = (
          id: string
        ): Array<
          [number, number, number, number, number, number] | undefined
        > => [...tracksLabelled(samples, name => name === id).values()][0]
        const row = track('draft-commands')
        for (const id of leaving) {
          const beside = track(id).flatMap((box, at) => {
            const by = row[at]
            return box === undefined || by === undefined || box[4] <= 0.02
              ? []
              : [[box[0] - by[0], box[1] - by[1]]]
          })
          const strayed = Math.max(
            ...beside.map(([x, y]) =>
              Math.max(Math.abs(x - beside[0][0]), Math.abs(y - beside[0][1]))
            )
          )
          log.push(`  ${id} strayed ${strayed.toFixed(1)} px from its place`)
          expect(strayed, `${label}: ${id} in its row`).lte(1)
        }
        // Undo stays, and goes down a line that a taller command comes into.
        const undoEases = (change: MotionReport, what: string): void => {
          const row = inWindow(change, 'draft-commands')
          const tops = inWindow(change, 'draft-command-undo').map(
            (top, at) => top - row[at]
          )
          const step = Math.max(
            ...tops.slice(1).map((top, at) => Math.abs(top - tops[at]))
          )
          log.push(
            `  Undo went ${(tops[tops.length - 1] - tops[0]).toFixed(1)} px, at most ${step.toFixed(1)} px in a frame`
          )
          expect(step, `${what}: Undo eases`).lte(2)
        }
        undoEases(report, label)
        const paused = '[data-testid="draft-command-resume"]'
        const back = `that pick undone at ${size.width}`
        const undone = await eased(run, back, async () => {
          await undoByApi(run.web, board, `${tag}-last`)
          await poolRows(run.web, 'available', [last])
          await element(run.web, paused)
        })
        undoEases(undone, back)
        const end = `Finish from paused at ${size.width}`
        const finished = await eased(run, end, async () => {
          await startByApi(run.web, board, 'finish')
          await element(run.web, paused, true)
        })
        undoEases(finished, end)
        // The draft goes on, for its last pick to end it at the next width.
        await undoByApi(run.web, board, `${tag}-2`)
        await element(run.web, paused)
        await resumed(run, board)
      }
      await run.web.close()
    }
  )
}

/**
 * With the turn, the commands or the your-turn card across the page's top
 * edge: the only pick undone, and the pick that ends the draft and its undo.
 * What is below goes straight to its place, though the block the browser
 * would hold still closes half-way. That pick again with the page scrolled to
 * the history, where the browser lets go for the first frames.
 */
const topEdge =
  (size: { width: number; height: number }) =>
  async (ctx: HarnessContext): Promise<void> => {
    const world = await ctx.fixture('umpire-league')
    const name = `top-edge-${size.width}`
    await logged(ctx, SPEC, name, name, async (log, file) => {
      const { run, room, board } = await adminRoom(ctx, world, log, file)
      const nameOf = new Map(room.players.map(p => [p.id, first(p.name)]))
      await run.web.page.setViewport(size)
      await startByApi(run.web, board)
      await turnIs(run.web, 1, 'Demo Hawks')
      const BLOCKS = [
        ['[data-testid="draft-turn-block"]', 'the turn'],
        ['[data-testid="draft-commands"]', 'the commands'],
        ['[data-testid="draft-your-turn-motion"]', 'the card']
      ]
      const all = await poolOrder(run)
      const picked = all[all.length - 1]
      const oldest = `1. ${nameOf.get(picked) ?? ''}`
      for (const [css, words] of BLOCKS) {
        const pickId = `${name}-only-${words.replace(' ', '-')}`
        await pickByApi(run.web, board, picked, pickId)
        await poolRows(run.web, 'available', all.slice(0, -1))
        await element(run.web, css)
        await atRest(run)
        await acrossTopEdge(run, css)
        await atRest(run)
        const label = `the only pick undone with ${words} at the top edge`
        const report = await eased(run, label, async () => {
          await undoByApi(run.web, board, pickId)
          await poolRows(run.web, 'available', all)
          await element(run.web, HISTORY, true)
        })
        straight(run, report, label, [
          'Draft pool · ',
          'Pick history',
          'Draft settings'
        ])
      }
      const [last] = await pickDownTo(run, board, 1, name)
      // With the history's pills there, the whole pool is past the edge.
      for (const [css, words] of [...BLOCKS, [tab('All'), 'the history']]) {
        const pickId = `${name}-last-${words.replace(' ', '-')}`
        await element(run.web, css)
        await atRest(run)
        await acrossTopEdge(run, css)
        await atRest(run)
        const rows = ['Pick history', oldest, 'Draft settings']
        const label = `the last pick with ${words} at the top edge`
        const report = await eased(run, label, async () => {
          await pickByApi(run.web, board, last, pickId)
          await poolRows(run.web, 'available', [])
          await element(run.web, '[data-testid="draft-turn-block"]', true)
        })
        straight(run, report, label, rows)
        await atRest(run)
        const back = `${label}, undone`
        const undone = await eased(run, back, async () => {
          await undoByApi(run.web, board, pickId)
          await poolRows(run.web, 'available', [last])
          await element(run.web, '[data-testid="draft-turn-block"]')
        })
        straight(run, undone, back, rows)
        await resumed(run, board)
      }
      // With only a part of the words an emptied pool has there, before the undo.
      const pickId = `${name}-last-words`
      await pickByApi(run.web, board, last, pickId)
      await poolRows(run.web, 'available', [])
      await element(run.web, '[data-testid="draft-turn-block"]', true)
      await atRest(run)
      await topAt(run, '[data-testid="draft-pool-available-rows"]', -10)
      await atRest(run)
      const label = 'the last pick undone with the words across the top edge'
      const undone = await eased(run, label, async () => {
        await undoByApi(run.web, board, pickId)
        await poolRows(run.web, 'available', [last])
        await element(run.web, '[data-testid="draft-turn-block"]')
      })
      kept(run, undone, label, ['Pick history'])
      await run.web.close()
    })
  }

/**
 * Scrolls the draft page until the pool's first row begins `under` px under
 * its top edge, or, below 0, past it, and checks that it stands there.
 */
async function firstRowAt(run: MotionRun, under: number): Promise<void> {
  const from = await run.web.web.evaluate((wanted: number) => {
    const page = document.querySelector('[data-testid="draft-page"]')!
    const row = page.querySelector('[data-testid^="draft-pool-row-"]')!
    const at = (): number =>
      row.getBoundingClientRect().top - page.getBoundingClientRect().top
    page.scrollTop += at() - wanted
    return at()
  }, under)
  expect(from, 'the pool’s first row from the top edge').closeTo(under, 2)
}

/** Scrolls the draft page until what `css` names begins `under` px under its top edge. */
async function topAt(
  run: MotionRun,
  css: string,
  under: number
): Promise<void> {
  const from = await run.web.web.evaluate(
    (block: string, wanted: number) => {
      const page = document.querySelector('[data-testid="draft-page"]')!
      const node = page.querySelector(block)
      if (node === null) throw new Error('No ' + block)
      const at = (): number =>
        node.getBoundingClientRect().top - page.getBoundingClientRect().top
      page.scrollTop += at() - wanted
      return at()
    },
    css,
    under
  )
  expect(from, `${css} from the top edge`).closeTo(under, 2)
}

/** Scrolls the draft page until what `css` names ends `under` px under its top edge. */
async function bottomAt(
  run: MotionRun,
  css: string,
  under: number
): Promise<void> {
  const height = await run.web.web.evaluate(
    (block: string) =>
      document.querySelector(block)!.getBoundingClientRect().height,
    css
  )
  await topAt(run, css, under - height)
}

/** Scrolls the draft page to its end. */
async function toEnd(run: MotionRun): Promise<void> {
  await run.web.web.evaluate(() => {
    const page = document.querySelector('[data-testid="draft-page"]')!
    page.scrollTop = page.scrollHeight
  })
}

/** The players whose pool rows reach below the page's top edge, in order. */
async function rowsShown(run: MotionRun): Promise<string[]> {
  return await run.web.web.evaluate(() => {
    const page = document.querySelector('[data-testid="draft-page"]')!
    const edge = page.getBoundingClientRect().top
    return [...page.querySelectorAll('[data-testid^="draft-pool-row-"]')]
      .filter(row => row.getBoundingClientRect().bottom > edge)
      .map(row => String(row.getAttribute('data-testid')).slice(15))
  })
}

/** Clicks what `css` names where it is, for a tap of Mason's may scroll to it. */
async function clickInPlace(run: MotionRun, css: string): Promise<void> {
  await run.web.web.evaluate((target: string) => {
    document.querySelector<HTMLElement>(target)!.click()
  }, css)
}

/**
 * With the pool's first row past the top edge, across it and under it: that
 * player picked and the pick undone, and then, with no scroll in between, a
 * change of the page's layout. The page stays where the undo left it: nothing
 * is left over for the browser to move it by.
 */
const placeKept =
  (size: { width: number; height: number }) =>
  async (ctx: HarnessContext): Promise<void> => {
    const world = await ctx.fixture('umpire-league')
    const name = `place-kept-${size.width}`
    await logged(ctx, SPEC, name, name, async (log, file) => {
      const { run, board } = await adminRoom(ctx, world, log, file)
      await run.web.page.setViewport(size)
      await startByApi(run.web, board)
      await turnIs(run.web, 1, 'Demo Hawks')
      const all = await poolOrder(run)
      // A pick that stands keeps the history and Show picked on the page.
      await pickByApi(run.web, board, all[all.length - 1], `${name}-stands`)
      const order = all.slice(0, -1)
      await poolRows(run.web, 'available', order)
      await element(run.web, tab('Show picked'))
      for (const [under, words] of [
        [-80, 'past the top edge'],
        [-30, 'across the top edge'],
        [10, 'under the top edge']
      ] as Array<[number, string]>)
        for (const [css, change] of [
          [`${HISTORY} ${tab('Demo Hawks')}`, 'another team’s pill'],
          [tab('Show picked'), 'Show picked']
        ]) {
          const label = `${change}, the first row ${words}`
          await atRest(run)
          await firstRowAt(run, under)
          await atRest(run)
          const pickId = `${name}-${under}-${change.length}`
          await pickByApi(run.web, board, order[0], pickId)
          await poolRows(run.web, 'available', order.slice(1))
          await atRest(run)
          await undoByApi(run.web, board, pickId)
          await poolRows(run.web, 'available', order)
          await atRest(run)
          // Past the time the board holds the page for.
          await new Promise(resolve => setTimeout(resolve, 1500))
          const offsets = await pageOffsets(run)
          await eased(
            run,
            label,
            async () => {
              await clickInPlace(run, css)
            },
            { ignore: PILL_FILL }
          )
          const path = changedOffsets(await offsets())
          log.push(`  offsets ${path.join(' ')}`)
          writeFileSync(file, log.join('\n') + '\n')
          // A list that gets shorter may take a page at its end along, eased.
          const most = Math.max(
            ...path.slice(1).map((y, at) => Math.abs(y - path[at])),
            0
          )
          expect(most, `${label}: the page’s offset in a frame`).lte(20)
          await clickInPlace(
            run,
            change === 'Show picked'
              ? tab('Show available')
              : `${HISTORY} ${tab('All')}`
          )
          await poolRows(run.web, 'available', order)
        }
      await run.web.close()
    })
  }

/** The farthest the draft page can be scrolled, in px. */
async function pageEnd(run: MotionRun): Promise<number> {
  return await run.web.web.evaluate(() => {
    const page = document.querySelector('[data-testid="draft-page"]')!
    return page.scrollHeight - page.clientHeight
  })
}

/**
 * At 1440 px by 900 the page ends soon after the pool. With a pick and its
 * undo behind it and the first row past the top edge, Show picked leaves a
 * list so much shorter that the page cannot stay where it is: its end takes
 * it along, on the ease of the swap, and no farther.
 */
async function pageEndTakes(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  await logged(
    ctx,
    SPEC,
    'page-end-1440',
    'page-end-1440',
    async (log, file) => {
      const { run, board } = await adminRoom(ctx, world, log, file)
      await run.web.page.setViewport(WIDE)
      await startByApi(run.web, board)
      await turnIs(run.web, 1, 'Demo Hawks')
      const all = await poolOrder(run)
      // A pick that stands keeps the history and Show picked on the page.
      await pickByApi(run.web, board, all[all.length - 1], 'page-end-stands')
      const order = all.slice(0, -1)
      await poolRows(run.web, 'available', order)
      await element(run.web, tab('Show picked'))
      await atRest(run)
      await firstRowAt(run, -80)
      await atRest(run)
      await pickByApi(run.web, board, order[0], 'page-end-pick')
      await poolRows(run.web, 'available', order.slice(1))
      await atRest(run)
      await undoByApi(run.web, board, 'page-end-pick')
      await poolRows(run.web, 'available', order)
      await atRest(run)
      // Past the time the board holds the page for.
      await new Promise(resolve => setTimeout(resolve, 1500))
      const label = 'Show picked, with the page near its end'
      const endBefore = await pageEnd(run)
      const offsets = await pageOffsets(run)
      await eased(
        run,
        label,
        async () => {
          await clickInPlace(run, tab('Show picked'))
        },
        { ignore: PILL_FILL }
      )
      const frames = await offsets()
      const endAfter = await pageEnd(run)
      const moves = frames.flatMap(([ms, y], at) =>
        at === 0 || y === frames[at - 1][1]
          ? []
          : [`${y} (${(ms - frames[at - 1][0]).toFixed(1)} ms)`]
      )
      log.push(
        `  end ${endBefore} to ${endAfter}, offsets ${frames[0][1]} ${moves.join(' ')}`
      )
      writeFileSync(file, log.join('\n') + '\n')
      expect(pageEndFaults(frames, endBefore, endAfter), label).deep.eq([])
      await run.web.close()
    }
  )
}

/**
 * With the whole pool past the top edge, and the history's heading under it,
 * its pills across it or only its rows there: a pick that takes the your-turn
 * card away, and its undo, which brings it back. What was first on the screen
 * stays where it is, and a new row under the heading or the pills ends in
 * view. Before that the only pick undone at the page's end, where the history
 * closes over the settings and they stay, and made again with the first row on
 * the screen staying.
 */
const historyKept =
  (size: { width: number; height: number }) =>
  async (ctx: HarnessContext): Promise<void> => {
    const world = await ctx.fixture('umpire-league')
    const name = `history-kept-${size.width}`
    await logged(ctx, SPEC, name, name, async (log, file) => {
      const { run, room, board } = await adminRoom(ctx, world, log, file)
      const nameOf = new Map(room.players.map(p => [p.id, first(p.name)]))
      await run.web.page.setViewport(size)
      await startByApi(run.web, board)
      await turnIs(run.web, 1, 'Demo Hawks')
      const all = await poolOrder(run)
      const PILLS = `${HISTORY} [role="tablist"]`
      const only = all[all.length - 1]
      await pickByApi(run.web, board, only, `${name}-only`)
      await poolRows(run.web, 'available', all.slice(0, -1))
      await element(run.web, CARD)
      await atRest(run)
      await toEnd(run)
      await atRest(run)
      expect(await rowsShown(run), 'pool rows on the screen').deep.eq([])
      const closes = 'the only pick undone with the whole pool past the edge'
      const closed = await eased(run, closes, async () => {
        await undoByApi(run.web, board, `${name}-only`)
        await poolRows(run.web, 'available', all)
        await element(run.web, HISTORY, true)
      })
      kept(run, closed, closes, ['Draft settings'])
      await atRest(run)
      // The pool has come down into the window over them, its last rows first.
      const stays = (await rowsShown(run)).filter(id => id !== only)
      const opens = 'that pick made again from there'
      const opened = await eased(run, opens, async () => {
        await pickByApi(run.web, board, only, `${name}-first`)
        await poolRows(run.web, 'available', all.slice(0, -1))
        await element(run.web, HISTORY)
      })
      kept(run, opened, opens, [
        stays.length === 0 ? 'Draft settings' : `draft-pool-row-${stays[0]}`
      ])

      const beside = all[all.length - 2]
      await pickByApi(run.web, board, beside, `${name}-beside`)
      const order = all.slice(0, -2)
      await poolRows(run.web, 'available', order)
      await turnIs(run.web, 3, 'Draft Eagles')
      const picked = order[order.length - 1]
      const row = `3. ${nameOf.get(picked) ?? ''}`
      const newest = `2. ${nameOf.get(beside) ?? ''}`
      const oldest = `1. ${nameOf.get(only) ?? ''}`
      for (const [css, under, words, stays] of [
        [HISTORY, 6, 'its heading', 'Pick history'],
        [PILLS, -20, 'its pills', 'glass-tab-pill'],
        [PILLS, -70, 'only its rows', newest]
      ] as Array<[string, number, string, string]>) {
        const pickId = `${name}-${words.replaceAll(' ', '-')}`
        await atRest(run)
        await topAt(run, css, under)
        await atRest(run)
        const label = `a pick with ${words} at the top edge`
        const report = await eased(run, label, async () => {
          await pickByApi(run.web, board, picked, pickId)
          await poolRows(run.web, 'available', order.slice(0, -1))
          await element(run.web, CARD, true)
        })
        if (stays === newest) {
          const rows = [newest, oldest, 'Draft settings']
          kept(run, report, label, rows, MOST_OFF + DIVIDER)
        } else {
          kept(run, report, label, [stays])
          await inView(run, [row])
          straight(run, report, label, [newest, 'Draft settings'])
        }
        await atRest(run)
        const back = `${label}, undone`
        const undone = await eased(run, back, async () => {
          await undoByApi(run.web, board, pickId)
          await poolRows(run.web, 'available', order)
          await element(run.web, CARD)
        })
        kept(
          run,
          undone,
          back,
          [stays],
          stays === newest ? MOST_OFF + DIVIDER : MOST_OFF
        )
      }
      await run.web.close()
    })
  }

/**
 * Scrolled into the pool's rows with the your-turn card past the top edge: the
 * first row on the screen is picked, which takes the card away, and the rows
 * below stay where they are. The page then shows the table's heading, which
 * stays as the pick is undone, and the row opens under it. Picked again, as a
 * row that came back is drawn another way than one there from the start, and
 * undone with the next row across the edge, which stays. Then, with no scroll
 * in between, a change of the page's layout moves nothing either.
 */
const rowsKept =
  (size: { width: number; height: number }) =>
  async (ctx: HarnessContext): Promise<void> => {
    const world = await ctx.fixture('umpire-league')
    const name = `rows-kept-${size.width}`
    await logged(ctx, SPEC, name, name, async (log, file) => {
      const { run, board } = await adminRoom(ctx, world, log, file)
      await run.web.page.setViewport(size)
      await startByApi(run.web, board)
      await turnIs(run.web, 1, 'Demo Hawks')
      const order = await pickDownTo(run, board, 4, name)
      await turnIs(run.web, 3, 'Draft Eagles')
      const below = order.slice(1, 3).map(id => `draft-pool-row-${id}`)
      for (const time of ['', ' again']) {
        const pickId = `${name}-first${time.trim()}`
        await element(run.web, CARD)
        await atRest(run)
        await firstRowAt(run, -20)
        await atRest(run)
        const label = `the first row on the screen picked${time}`
        const report = await eased(run, label, async () => {
          await pickByApi(run.web, board, order[0], pickId)
          await poolRows(run.web, 'available', order.slice(1))
          await element(run.web, CARD, true)
        })
        kept(run, report, label, below)
        await atRest(run)
        if (time !== '') await firstRowAt(run, -20)
        await atRest(run)
        const back = `that pick undone${time}`
        const undone = await eased(run, back, async () => {
          await undoByApi(run.web, board, pickId)
          await poolRows(run.web, 'available', order)
          await element(run.web, CARD)
        })
        if (time === '') {
          kept(run, undone, back, ['draft-pool-table'])
          straight(run, undone, back, below)
        } else kept(run, undone, back, below)
      }
      await atRest(run)
      // Past the time the board holds the page for.
      await new Promise(resolve => setTimeout(resolve, 1500))
      const label = 'another team’s pill, with no scroll in between'
      const later = await eased(run, label, async () => {
        await clickInPlace(run, `${HISTORY} ${tab('Demo Hawks')}`)
      })
      kept(run, later, label, below)
      await run.web.close()
    })
  }

/**
 * With a strip of the your-turn card left at the page's top edge, or the whole
 * card there under the commands: a pick that takes the card away moves the
 * pool's heading and its rows up by no more than was seen of it, one way, and
 * its undo by no more than is seen to come back. So for the turn, as the draft
 * ends with a strip of that left.
 */
const cardStrip =
  (size: { width: number; height: number }) =>
  async (ctx: HarnessContext): Promise<void> => {
    const world = await ctx.fixture('umpire-league')
    const name = `card-strip-${size.width}`
    await logged(ctx, SPEC, name, name, async (log, file) => {
      const { run, board } = await adminRoom(ctx, world, log, file)
      await run.web.page.setViewport(size)
      await startByApi(run.web, board)
      await turnIs(run.web, 1, 'Demo Hawks')
      const order = await pickDownTo(run, board, 4, name)
      await turnIs(run.web, 3, 'Draft Eagles')
      const CARD_BLOCK = '[data-testid="draft-your-turn-motion"]'
      const TURN = '[data-testid="draft-turn-block"]'
      const rows = ['Draft pool · ', `draft-pool-row-${order[0]}`]
      /** How much of what `css` names is under the page's top edge. */
      const shows = async (css: string): Promise<number> =>
        await run.web.web.evaluate((block: string) => {
          const page = document.querySelector('[data-testid="draft-page"]')!
          const node = page.querySelector(block)
          if (node === null) return 0
          const { top, bottom } = node.getBoundingClientRect()
          const edge = page.getBoundingClientRect().top
          return Math.max(0, bottom - Math.max(top, edge))
        }, css)
      const moves = (
        report: MotionReport,
        label: string,
        words: string[],
        most: number
      ): void => {
        straight(run, report, label, words)
        kept(run, report, label, words, most + MOST_OFF)
      }
      for (const strip of [3, 20, 40, 60, 110]) {
        const pickId = `${name}-${strip}`
        await element(run.web, CARD)
        await atRest(run)
        await bottomAt(run, CARD_BLOCK, strip)
        await atRest(run)
        const seen = await shows(CARD_BLOCK)
        const label = `a pick with ${seen.toFixed(1)} px of the card on the screen`
        const report = await eased(run, label, async () => {
          await pickByApi(run.web, board, order[3], pickId)
          await poolRows(run.web, 'available', order.slice(0, 3))
          await element(run.web, CARD, true)
        })
        // The gap over a card seen whole goes with it.
        moves(report, label, rows, seen + (strip > 100 ? COLUMN_GAP : 0))
        await atRest(run)
        const back = `${label}, undone`
        const undone = await eased(run, back, async () => {
          await undoByApi(run.web, board, pickId)
          await poolRows(run.web, 'available', order)
          await element(run.web, CARD)
        })
        const came = await shows(CARD_BLOCK)
        moves(undone, back, rows, came === 0 ? 0 : came + COLUMN_GAP)
      }
      const [last] = await pickDownTo(run, board, 1, `${name}-to`)
      await element(run.web, TURN)
      await atRest(run)
      await bottomAt(run, TURN, 20)
      await atRest(run)
      const label = 'the pick that ends the draft with 20 px of the turn there'
      const report = await eased(run, label, async () => {
        await pickByApi(run.web, board, last, `${name}-last`)
        await poolRows(run.web, 'available', [])
        await element(run.web, TURN, true)
      })
      moves(report, label, ['Undo latest pick'], 20)
      await run.web.close()
    })
  }

/**
 * With Show picked on, one pick standing and the whole pool past the top
 * edge: that pick undone brings the list of the players available back, over
 * what is on the screen, which stays.
 */
const pickedUndone =
  (size: { width: number; height: number }) =>
  async (ctx: HarnessContext): Promise<void> => {
    const world = await ctx.fixture('umpire-league')
    const name = `picked-undone-${size.width}`
    await logged(ctx, SPEC, name, name, async (log, file) => {
      const { run, board } = await adminRoom(ctx, world, log, file)
      await run.web.page.setViewport(size)
      await startByApi(run.web, board)
      await turnIs(run.web, 1, 'Demo Hawks')
      const all = await poolOrder(run)
      for (const [css, under, words] of [
        [HISTORY, 6, 'the history'],
        ['[data-testid="draft-settings"]', 150, 'the picks']
      ] as Array<[string, number, string]>) {
        const pickId = `${name}-${under}`
        await pickByApi(run.web, board, all[all.length - 1], pickId)
        await poolRows(run.web, 'available', all.slice(0, -1))
        await element(run.web, tab('Show picked'))
        await atRest(run)
        await clickInPlace(run, tab('Show picked'))
        await poolRows(run.web, 'picked', all.slice(-1))
        await atRest(run)
        await topAt(run, css, under)
        await atRest(run)
        expect(await rowsShown(run), 'pool rows on the screen').deep.eq([])
        const label = `the only pick undone with ${words} at the top edge, the pool showing picked`
        const report = await eased(run, label, async () => {
          await undoByApi(run.web, board, pickId)
          await poolRows(run.web, 'available', all)
          await element(run.web, HISTORY, true)
        })
        kept(run, report, label, ['Draft settings'])
      }
      await run.web.close()
    })
  }

/**
 * Somebody else's pick closes the your-turn card past the top edge as the
 * person reads the pool's rows: a row pressed half-way through, or Home
 * typed in the search, scrolls nothing, and the rows stay where they are.
 */
async function pressKept(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  await logged(ctx, SPEC, 'press-kept', 'press-kept', async (log, file) => {
    const { run, board } = await adminRoom(ctx, world, log, file)
    await startByApi(run.web, board)
    await turnIs(run.web, 1, 'Demo Hawks')
    const order = await pickDownTo(run, board, 4, 'press')
    const rows = order.slice(1, 3).map(id => `draft-pool-row-${id}`)
    const held = await heldBoard(run.web, board)
    const { keyboard, mouse } = run.web.page
    for (const how of ['a row pressed', 'Home typed in the search']) {
      const typed = how !== 'a row pressed'
      const pickId = `press-${typed ? 'typed' : 'pressed'}`
      await element(run.web, CARD)
      if (typed)
        await run.web.web.evaluate((css: string) => {
          document
            .querySelector<HTMLElement>(css)!
            .focus({ preventScroll: true })
        }, SEARCH)
      await atRest(run)
      await firstRowAt(run, -20)
      await atRest(run)
      const [x, y] = await run.web.web.evaluate((css: string) => {
        const box = document.querySelector(css)!.getBoundingClientRect()
        return [box.left + 60, box.top + box.height / 2]
      }, poolRow(order[1]))
      await mouse.move(x, y)
      held.catch()
      await pickByApi(run.web, board, order[3], pickId)
      await held.caught()
      const label = `${how} as a pick eases`
      const report = await eased(
        run,
        label,
        async () => {
          const arrives = changing(run)
          await held.release()
          await arrives
          if (typed) await keyboard.press('Home')
          else await mouse.down()
          await element(run.web, CARD, true)
        },
        { ignore: SEARCH_FIELD }
      )
      // The two met: the change was still easing.
      const after = await metAt(run)
      log.push(`  came ${after.toFixed(0)} ms after the change`)
      expect(after, `${label}: ms after the change`).within(0, 120)
      kept(run, report, label, rows)
      if (!typed) {
        // Let go of outside the row, which opens nothing.
        await mouse.move(x, 4)
        await mouse.up()
      }
      await undoByApi(run.web, board, pickId)
      await poolRows(run.web, 'available', order)
    }
    await held.stop()
    await run.web.close()
  })
}

/**
 * Waits on the page for the frame after the one a board's change shows in.
 * The page then notes how long after that the next press or key came (`metAt`).
 */
async function changing(run: MotionRun): Promise<void> {
  await run.web.page.evaluate(async () => {
    await new Promise<void>(resolve => {
      const w = window as unknown as { __met: number }
      w.__met = -1
      const counts = (): string =>
        String(
          document.querySelector('[data-testid="draft-counts"]')!.textContent
        )
      const before = counts()
      const met = (from: number): void => {
        for (const type of ['pointerdown', 'keydown'])
          document.addEventListener(
            type,
            () => {
              w.__met = performance.now() - from
            },
            { capture: true, once: true }
          )
      }
      const frame = (now: number): void => {
        if (counts() === before) requestAnimationFrame(frame)
        else {
          met(now)
          requestAnimationFrame(() => {
            resolve()
          })
        }
      }
      requestAnimationFrame(frame)
    })
  })
}

/** How long after the change a press or a key came, in ms. */
async function metAt(run: MotionRun): Promise<number> {
  return await run.web.web.evaluate(
    () => (window as unknown as { __met: number }).__met
  )
}

/**
 * A notice past the top edge comes, and goes, in the same read of the board as
 * a pick and its undo, with the commands on the screen: they stay.
 */
async function noticePast(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  await logged(ctx, SPEC, 'notice-past', 'notice-past', async (log, file) => {
    const { run, board } = await adminRoom(ctx, world, log, file)
    await startByApi(run.web, board)
    await turnIs(run.web, 1, 'Demo Hawks')
    const order = await pickDownTo(run, board, 3, 'notice')
    const answers = await changeBoard(run.web, board)
    const standing = (answered: Record<string, unknown>): number =>
      (answered.picks as Array<{ undoneAt: string | null }>).filter(
        pick => pick.undoneAt === null
      ).length
    const picked = order[order.length - 1]
    const WARNING = '[data-testid="draft-mapping-warning"]'
    try {
      answers.set(answered =>
        standing(answered) > 3 ? { mappingWarnings: ['Arm and Throw'] } : {}
      )
      await atRest(run)
      await bottomAt(run, '[data-testid="draft-commands"]', 30)
      await atRest(run)
      const rows = ['Pause draft']
      const label = 'a notice that comes past the edge with a pick'
      const report = await eased(run, label, async () => {
        await pickByApi(run.web, board, picked, 'notice-pick')
        await poolRows(run.web, 'available', order.slice(0, -1))
        await element(run.web, WARNING)
      })
      kept(run, report, label, rows)
      await atRest(run)
      const back = 'that notice gone with the undo'
      const undone = await eased(run, back, async () => {
        await undoByApi(run.web, board, 'notice-pick')
        await poolRows(run.web, 'available', order)
        await element(run.web, WARNING, true)
      })
      kept(run, undone, back, rows)
    } finally {
      await answers.stop()
    }
    await run.web.close()
  })
}

/**
 * At 320 px the first pick takes Sort's row to a second line as it opens the
 * history. With that row past the top edge, across it and under it, what is
 * below goes straight to its place.
 */
async function firstPick(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const name = 'first-pick-320'
  await logged(ctx, SPEC, name, name, async (log, file) => {
    const { run, board } = await adminRoom(ctx, world, log, file)
    await run.web.page.setViewport(SMALLEST)
    await startByApi(run.web, board)
    await turnIs(run.web, 1, 'Demo Hawks')
    const order = await poolOrder(run)
    const rows = ['Pick history', 'Draft settings']
    for (const [under, words] of [
      [-30, 'its first row across the top edge'],
      [0, 'its first row at the top edge'],
      [70, 'Sort’s row across the top edge'],
      [110, 'Sort’s row under the top edge']
    ] as Array<[number, string]>) {
      await atRest(run)
      await firstRowAt(run, under)
      await atRest(run)
      const pickId = `${name}-${under}`
      const label = `the first pick with the pool scrolled to ${words}`
      const report = await eased(
        run,
        label,
        async () => {
          await pickByApi(run.web, board, order[order.length - 1], pickId)
          await poolRows(run.web, 'available', order.slice(0, -1))
          await element(run.web, HISTORY)
        },
        { ignore: [...PILL_FILL, 'glass-tab-pill'] }
      )
      straight(run, report, label, rows)
      const back = `${label}, undone`
      const undone = await eased(run, back, async () => {
        await undoByApi(run.web, board, pickId)
        await poolRows(run.web, 'available', order)
        await element(run.web, HISTORY, true)
      })
      straight(run, undone, back, rows)
    }
    await run.web.close()
  })
}

/**
 * Starts reading the draft page's offset in each frame, as it was drawn: a
 * message sent from a frame's callback is told once the frame is done. What it
 * returns stops it, and gives the time and the offset of each.
 */
async function pageOffsets(
  run: MotionRun
): Promise<() => Promise<PageFrame[]>> {
  await run.web.web.evaluate(() => {
    const w = window as unknown as {
      __offsets: Array<[number, number]>
      __offsetsOn: boolean
      __arrived?: number
    }
    const page = document.querySelector('[data-testid="draft-page"]')!
    const counts = (): string =>
      String(
        document.querySelector('[data-testid="draft-counts"]')!.textContent
      )
    const before = counts()
    let now = performance.now()
    w.__offsets = [[now, page.scrollTop]]
    w.__offsetsOn = true
    delete w.__arrived
    const drawn = new MessageChannel()
    drawn.port1.onmessage = () => {
      const last = w.__offsets[w.__offsets.length - 1]
      if (w.__offsetsOn && now > last[0])
        w.__offsets.push([now, page.scrollTop])
    }
    const frame = (time: number): void => {
      if (!w.__offsetsOn) return
      now = time
      if (w.__arrived === undefined && counts() !== before)
        w.__arrived = page.scrollTop
      drawn.port2.postMessage(0)
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  })
  return async () =>
    await run.web.web.evaluate(() => {
      const w = window as unknown as {
        __offsets: Array<[number, number]>
        __offsetsOn: boolean
      }
      w.__offsetsOn = false
      return w.__offsets
    })
}

/**
 * A Page Up or Page Down under way as a pick arrives, and as its undo does,
 * with the whole pool past the top edge: it goes as far as with no change,
 * but for the row the change takes or brings.
 */
async function scrollKept(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  await logged(ctx, SPEC, 'scroll-kept', 'scroll-kept', async (log, file) => {
    const { run, board } = await adminRoom(ctx, world, log, file)
    await startByApi(run.web, board)
    await turnIs(run.web, 1, 'Demo Hawks')
    const order = await pickDownTo(run, board, 2, 'scroll')
    const [, picked] = order
    const held = await heldBoard(run.web, board)
    let alone = 0
    for (const key of ['PageUp', 'PageDown'] as const)
      for (const change of ['none', 'pick', 'undo']) {
        const pickId = `scroll-${key}`
        if (change === 'none' || change === 'pick')
          await poolRows(run.web, 'available', order)
        await atRest(run)
        await pastPool(run, key === 'PageUp' ? 150 : 20)
        await atRest(run)
        if (change === 'pick') {
          held.catch()
          await pickByApi(run.web, board, picked, pickId)
          await held.caught()
        }
        if (change === 'undo') {
          held.catch()
          await undoByApi(run.web, board, pickId)
          await held.caught()
        }
        const offsets = await pageOffsets(run)
        await Promise.all([run.web.page.keyboard.press(key), held.release()])
        await new Promise(resolve => setTimeout(resolve, 1500))
        const path = changedOffsets(await offsets()).map(Math.round)
        const arrived = await run.web.web.evaluate(
          () => (window as unknown as { __arrived?: number }).__arrived
        )
        log.push(
          `${key}, ${change}: arrived at ${arrived}, offsets ${path.join(' ')}`
        )
        writeFileSync(file, log.join('\n') + '\n')
        const went = path[path.length - 1] - path[0]
        if (change === 'none') {
          alone = went
          continue
        }
        const label = `${key} as ${change === 'pick' ? 'a pick' : 'its undo'} arrives`
        // The two met: the page was on its way when the board changed.
        expect(arrived, `${label}: the change came`).not.eq(undefined)
        const rest = Math.abs(path[path.length - 1] - Number(arrived))
        expect(rest, `${label}: still to go`).gt(40)
        expect(went, `${label}: how far it went`).closeTo(alone, 110)
      }
    await held.stop()
    await run.web.close()
  })
}

/** Scrolls the draft page until the pool's table ends `by` px past its top edge. */
async function pastPool(run: MotionRun, by: number): Promise<void> {
  await run.web.web.evaluate((past: number) => {
    const page = document.querySelector<HTMLElement>(
      '[data-testid="draft-page"]'
    )!
    const table = page.querySelector('[data-testid="draft-pool-table"]')!
    page.scrollTop +=
      table.getBoundingClientRect().bottom -
      page.getBoundingClientRect().top +
      past
    page.tabIndex = -1
    page.focus()
  }, by)
}

/**
 * A row grows into the pool with what is below it on the screen: a player
 * added in setup, one who comes back into an empty pool of a started draft
 * as "No matching players." closes, one who comes back beside others, and a
 * pick made while Show picked is on. What is below the pool moves down only.
 */
async function poolGrows(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  await logged(ctx, SPEC, 'pool-grows', 'pool-grows', async (log, file) => {
    const { run, room, board } = await adminRoom(ctx, world, log, file)
    const p = room.players
    const all = p.map(player => player.id)
    const setup = async (action: string, userId: string): Promise<void> => {
      const { version } = (await api(run.web, 'GET', board)).body
      const saved = await api(run.web, 'PATCH', board, {
        action,
        version,
        userId
      })
      expect(saved.status, action).eq(200)
    }
    const NONE = '[data-testid="draft-pool-none"]'
    await poolRows(run.web, 'available', all)
    const [, beside, added] = await poolOrder(run)
    await setup('removePlayer', added)
    await poolRows(
      run.web,
      'available',
      all.filter(id => id !== added)
    )
    await reveal(run, { css: poolRow(beside) })
    await atRest(run)
    await inView(run, [poolRow(beside)])
    await eased(run, 'a player added in setup grows a row', async () => {
      await setup('addPlayer', added)
      await poolRows(run.web, 'available', all)
    })
    await inView(run, [poolRow(beside), poolRow(added)])

    // Every player out, as when the season's other drafts have picked them.
    await startByApi(run.web, board)
    await turnIs(run.web, 1, 'Demo Hawks')
    await element(run.web, '[data-testid="draft-setup-block"]', true)
    const answers = await changeBoard(run.web, board)
    answers.set({ unavailablePlayerIds: all })
    await contains(run.web, 'No matching players.')
    await poolRows(run.web, 'available', [])
    const back = [p[0].id, p[1].id]
    const out = (ids: string[]): string[] => all.filter(id => !ids.includes(id))
    await reveal(run, { css: NONE })
    await atRest(run)
    await inView(run, [NONE, 'Draft settings'])
    const intoEmpty = await eased(
      run,
      'a player comes back into an empty pool',
      async () => {
        answers.set({ unavailablePlayerIds: out(back.slice(0, 1)) })
        await poolRows(run.web, 'available', back.slice(0, 1))
        await element(run.web, NONE, true)
      }
    )
    await inView(run, [poolRow(back[0]), 'Draft settings'])
    const pulled = wentUp(belowPool(intoEmpty, 'Draft settings'))
    log.push(`  Draft settings went up ${pulled.toFixed(1)} px at most`)
    expect(pulled, 'Draft settings pulled up').lte(4)

    await reveal(run, { css: poolRow(back[0]) })
    await atRest(run)
    await inView(run, [poolRow(back[0]), 'Draft settings'])
    const besideOne = await eased(
      run,
      'a second player comes back beside the first',
      async () => {
        answers.set({ unavailablePlayerIds: out(back) })
        await poolRows(run.web, 'available', back)
      }
    )
    await inView(run, [...back.map(poolRow), 'Draft settings'])
    expect(
      wentUp(belowPool(besideOne, 'Draft settings')),
      'Draft settings moves down only'
    ).lte(0.5)

    answers.set({})
    await poolRows(run.web, 'available', all)
    await answers.stop()
    await pickByApi(run.web, board, p[0].id, 'grows-1')
    await turnIs(run.web, 2, 'Draft Eagles')
    await reveal(run, { css: tab('Show picked') })
    await tapCss(run, tab('Show picked'))
    await poolRows(run.web, 'picked', [p[0].id])
    await atRest(run)
    await reveal(run, { css: HISTORY })
    await atRest(run)
    const pick = (at: number): string => `${at}. ${first(p[at - 1].name)}`
    await inView(run, [poolRow(p[0].id), pick(1), 'Draft settings'])
    const pickedToo = await eased(
      run,
      'a pick grows a row in the shown picked players',
      async () => {
        await pickByApi(run.web, board, p[1].id, 'grows-2')
        await turnIs(run.web, 3, 'Draft Eagles')
        await poolRows(run.web, 'picked', [p[0].id, p[1].id])
        await contains(run.web, pick(2))
      }
    )
    await inView(run, [
      poolRow(p[0].id),
      poolRow(p[1].id),
      pick(2),
      pick(1),
      'Draft settings'
    ])
    for (const words of [pick(1), 'Draft settings'])
      expect(
        wentUp(belowPool(pickedToo, words)),
        words + ' moves down only'
      ).lte(0.5)
    const undone = await eased(
      run,
      'an undone pick’s row leaves the shown picked players',
      async () => {
        await undoByApi(run.web, board, 'grows-2')
        await turnIs(run.web, 2, 'Draft Eagles')
        await poolRows(run.web, 'picked', [p[0].id])
        await lacks(run, pick(2))
      }
    )
    straight(run, undone, 'an undone pick in the shown picked players', [
      pick(1),
      'Draft settings'
    ])

    // With no pick left the pool shows who is available again.
    await atRest(run)
    await inView(run, [poolRow(p[0].id), pick(1), 'Draft settings'])
    const label = 'the only pick undone with the picked players shown'
    const swapped = await eased(run, label, async () => {
      await undoByApi(run.web, board, 'grows-1')
      await turnIs(run.web, 1, 'Demo Hawks')
      await poolRows(run.web, 'available', all)
      await lacks(run, pick(1))
    })
    straight(run, swapped, label, ['Draft settings'])
    await run.web.close()
  })
}

/**
 * Pause ↔ Resume cross-fade in place; Undo enters with the first pick while
 * Pause and Finish slide beside it and the row's new line moves the card
 * and the pool down; Finish draft collapses the turn and swaps Finish for
 * Review publication, and what lies below moves up.
 */
async function commands(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  await logged(ctx, SPEC, 'commands', 'commands', async (log, file) => {
    const { run, room, board } = await adminRoom(ctx, world, log, file)
    await startByApi(run.web, board)
    await turnIs(run.web, 1, 'Demo Hawks')
    await tap(run, 'Pause draft')
    await run.web.m.assertVisible({ text: '^Confirm pause$', timeout: 15000 })
    await eased(
      run,
      'pause cross-fades to resume',
      async () => {
        await tap(run, '^Confirm pause$')
        await contains(run.web, 'Resume draft')
      },
      {
        // The closing dialog's own buttons, both under the shared pill
        // button's test id; Pause and Resume have ids of their own.
        ignore: [
          ...dialogClosing('Confirm pause', [
            'Pause draft?',
            /^No team can pick while the draft is paused/
          ]),
          'settings-pill-button'
        ]
      }
    )
    await tap(run, 'Resume draft')
    await run.web.m.assertVisible({
      text: '^Confirm resume$',
      timeout: 15000
    })
    await eased(
      run,
      'resume cross-fades to pause',
      async () => {
        await tap(run, '^Confirm resume$')
        await contains(run.web, 'Pause draft')
      },
      {
        // The closing dialog's own buttons, both under the shared pill
        // button's test id; Pause and Resume have ids of their own.
        ignore: [
          ...dialogClosing('Confirm resume', ['Resume draft?']),
          'settings-pill-button'
        ]
      }
    )
    await eased(
      run,
      'undo enters with the first pick',
      async () => {
        await pickByApi(run.web, board, room.players[0].id, 'commands-1')
        await contains(run.web, 'Undo latest pick')
      },
      {
        ignore: PILL_FILL
      }
    )
    await tap(run, 'Finish draft')
    await run.web.m.assertVisible({
      text: '^Confirm finish$',
      timeout: 15000
    })
    await eased(
      run,
      'finish collapses the turn',
      async () => {
        await tap(run, '^Confirm finish$')
        await element(run.web, '[data-testid="draft-review-publication"]')
        await element(run.web, '[data-testid="draft-turn-block"]', true)
      },
      {
        ignore: dialogClosing('Confirm finish', [
          'Finish draft?',
          /^\d+ players remain available\.$/
        ])
      }
    )
    await run.web.close()
  })
}

/**
 * The pool: the Show picked pill enters with the first pick; Show available
 * ↔ Show picked swap the two bodies; a picked row collapses and an undone
 * pick's row grows back; a sort and the League age column cross-fade the
 * header row and the body together, the League age heading cell fading with
 * its column's cells, out and back; a keystroke in "Find a player" and its
 * backspace each cross-fade the body as one view, collapsing no row; "No
 * matching players." grows in and collapses.
 */
async function poolToggle(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  await logged(ctx, SPEC, 'pool-toggle', 'pool-toggle', async (log, file) => {
    const { run, room, board } = await adminRoom(ctx, world, log, file)
    const p = room.players
    const ids = (indices: number[]): string[] => indices.map(i => p[i].id)
    await startByApi(run.web, board)
    // The started board, not the setup one: both list the same pool.
    await turnIs(run.web, 1, 'Demo Hawks')
    await element(run.web, '[data-testid="draft-setup-block"]', true)
    await poolRows(run.web, 'available', ids([0, 1, 2, 3, 4, 5]))
    await eased(
      run,
      'the Show picked pill enters with the first pick',
      async () => {
        await pickByApi(run.web, board, p[0].id, 'pool-1')
        await element(run.web, tab('Show picked'))
        await poolRows(run.web, 'available', ids([1, 2, 3, 4, 5]))
      },
      {
        ignore: PILL_FILL
      }
    )
    await reveal(run, { css: tab('Show picked') })
    await eased(run, 'Show picked swaps the bodies', async () => {
      await tapCss(run, tab('Show picked'))
      await poolRows(run.web, 'picked', ids([0]))
      await element(run.web, '[data-testid="draft-pool-available-rows"]', true)
    })
    await reveal(run, { css: tab('Show available') })
    await eased(run, 'Show available swaps them back', async () => {
      await tapCss(run, tab('Show available'))
      await poolRows(run.web, 'available', ids([1, 2, 3, 4, 5]))
      await element(run.web, '[data-testid="draft-pool-picked-rows"]', true)
    })
    await eased(run, 'a picked row collapses', async () => {
      await pickByApi(run.web, board, p[1].id, 'pool-2')
      await poolRows(run.web, 'available', ids([2, 3, 4, 5]))
    })
    await eased(run, 'an undone pick’s row grows back', async () => {
      await undoByApi(run.web, board, 'pool-2')
      await poolRows(run.web, 'available', ids([1, 2, 3, 4, 5]))
    })
    await reveal(run, { css: '[aria-label="Sort by Player"]' })
    await eased(run, 'a sort cross-fades the header and body', async () => {
      await tapCss(run, '[aria-label="Sort by Player"]')
      await contains(run.web, 'Player ↑')
    })
    // The League age column, from the Sort dialog, out and back: its
    // heading cell fades with its column's cells, never drawn without them
    // or they without it.
    await tapCss(run, '[data-testid="draft-sort-options"]')
    await element(run.web, '[data-testid="draft-age-column"]')
    // The players' cells by name: the switch in the open Sort dialog is
    // `draft-age-column`, and stays drawn throughout.
    const cellIds = ids([1, 2, 3, 4, 5]).map(id => 'draft-age-' + id)
    for (const leaves of [true, false]) {
      const age = await eased(
        run,
        leaves
          ? 'the League age column leaves'
          : 'the League age column comes back',
        async () => {
          await tapCss(run, '[data-testid="draft-age-column"]')
          await element(run.web, '[aria-label="Sort by League age"]', leaves)
        },
        {
          // The body's box draws nothing of its own: it takes the new rows'
          // width while the old rows, at their own width, fade out.
          ignore: ['draft-pool-available'],
          // Without the column the table fits, and its scrollbar goes.
          scrollbarOf: 'draft-pool-table'
        }
      )
      const samples = samplesOf(age)
      const heading = [
        ...tracksLabelled(
          samples,
          label => label === 'Sort by League age'
        ).values()
      ]
      const cells = [
        ...tracksLabelled(samples, label => cellIds.includes(label)).values()
      ]
      expect(heading.length, 'the League age heading sampled').gte(1)
      expect(cells.length, 'its cells sampled').gte(1)
      const drawn = (
        box: [number, number, number, number, number, number] | undefined
      ): boolean => box !== undefined && box[4] > 0.02
      for (let at = 0; at < samples.frames.length; at++) {
        const head = heading.some(series => drawn(series[at]))
        const cell = cells.some(series => drawn(series[at]))
        expect(head, `frame ${at}: heading and cells drawn together`).eq(cell)
      }
    }
    // The full-screen list a sort is chosen from slides up over the
    // settings, and back down.
    const sorts = '[data-testid="draft-sort-choices"]'
    await eased(run, 'the list of sorts slides up', async () => {
      await tapCss(run, '[data-testid="draft-sort-field-1"]')
      await element(run.web, sorts)
    })
    await eased(run, 'the list of sorts slides back down', async () => {
      await tapCss(run, '[data-testid="draft-sort-choices-cancel"]')
      await element(run.web, sorts, true)
    })
    await tap(run, '^Done$')
    await element(run.web, '[data-testid="draft-age-column"]', true)
    // One letter: of the five available, as the administrator reads them
    // (`shortNamesOf`), "Babe R" alone holds a "b".
    await run.web.m.tapOn({ css: SEARCH, timeout: 15000 })
    await countAnimatedBodies(run.web)
    const typed = await eased(
      run,
      'a keystroke cross-fades the body',
      async () => {
        await run.web.m.inputText({ text: 'b', css: SEARCH })
        await poolRows(run.web, 'available', ids([5]))
      },
      {
        ignore: SEARCH_FIELD
      }
    )
    expect(await animatedBodies(run.web), 'pool bodies animating').lte(2)
    expect(collapsedRows(samplesOf(typed)), 'rows collapsed').deep.eq([])
    await countAnimatedBodies(run.web)
    const erased = await eased(
      run,
      'its backspace cross-fades the body',
      async () => {
        await run.web.m.eraseText({ characters: 1 })
        await poolRows(run.web, 'available', ids([1, 2, 3, 4, 5]))
      },
      {
        ignore: SEARCH_FIELD
      }
    )
    expect(await animatedBodies(run.web), 'pool bodies animating').lte(2)
    expect(collapsedRows(samplesOf(erased)), 'rows collapsed').deep.eq([])
    // No player's name holds a "q": the pool says so, and stops saying so.
    const emptied = {
      ignore: SEARCH_FIELD
    }
    await eased(
      run,
      'No matching players grows in',
      async () => {
        await run.web.m.inputText({ text: 'q', css: SEARCH })
        await contains(run.web, 'No matching players.')
      },
      emptied
    )
    await eased(
      run,
      'No matching players collapses',
      async () => {
        await run.web.m.eraseText({ characters: 1 })
        await poolRows(run.web, 'available', ids([1, 2, 3, 4, 5]))
        await element(run.web, '[data-testid="draft-pool-none"]', true)
      },
      emptied
    )
    await run.web.close()
  })
}

/**
 * On a setup draft, a removed player's row collapses and the rows below close
 * up; the last player of an assessment takes its row in the sources' card
 * along.
 */
async function poolRemove(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  await logged(ctx, SPEC, 'pool-remove', 'pool-remove', async (log, file) => {
    const { run, room, board } = await adminRoom(ctx, world, log, file)
    const gone = room.players[1]
    await tapCss(run, `[data-testid="draft-pool-row-${gone.id}"]`)
    await tap(run, '^Remove from draft pool$')
    await run.web.m.assertVisible({ text: '^Remove player$', timeout: 15000 })
    await eased(
      run,
      'a removed player’s row collapses',
      async () => {
        await tap(run, '^Remove player$')
        await element(
          run.web,
          `[data-testid="draft-pool-row-${gone.id}"]`,
          true
        )
      },
      {
        ignore: dialogClosing('Remove player', REMOVE_PLAYER_WORDS)
      }
    )
    // The assessment's last player: its row leaves the sources' card.
    const last = room.players[0]
    for (const player of room.players.slice(2)) {
      const { version } = (await api(run.web, 'GET', board)).body
      const removed = await api(run.web, 'PATCH', board, {
        action: 'removePlayer',
        version,
        userId: player.id
      })
      expect(removed.status, 'remove ' + player.name).eq(200)
    }
    await poolRows(run.web, 'available', [last.id])
    // The whole page in view: scrolled to its end, the browser would also
    // move it as it loses the row, the advisory and the preview at once.
    await run.web.page.setViewport({ ...NARROW, height: 1800 })
    await atRest(run)
    await contains(run.web, 'Age draft readings')
    await tapCss(run, `[data-testid="draft-pool-row-${last.id}"]`)
    await tap(run, '^Remove from draft pool$')
    await run.web.m.assertVisible({ text: '^Remove player$', timeout: 15000 })
    await eased(
      run,
      'an assessment’s last player takes its row along',
      async () => {
        await tap(run, '^Remove player$')
        await lacks(run, 'Age draft readings')
        await contains(run.web, 'No matching players.')
      },
      {
        // Its rating's column goes with it: the body's box, which draws
        // nothing of its own, takes the new width as the old body fades.
        ignore: [
          ...dialogClosing('Remove player', REMOVE_PLAYER_WORDS),
          'draft-pool-available'
        ]
      }
    )
    await run.web.close()
  })
}

/**
 * Opening Add players from assessments and coming back cross-fade the body.
 * On it, Preview players cross-fades to the review and Change assessments
 * back, and a failed preview's error grows in and collapses on the next. On
 * Map rating columns, a failed save's error does the same, and so does the
 * line saying the draft changed.
 */
async function subPages(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  await logged(ctx, SPEC, 'sub-pages', 'sub-pages', async (log, file) => {
    const { run, room, board } = await adminRoom(ctx, world, log, file)
    await element(run.web, '[data-testid="draft-body-board"]')
    await eased(run, 'a sub-page cross-fades in', async () => {
      await tap(run, '^Add players from assessments$')
      await element(run.web, '[data-testid="draft-body-import"]')
      await element(run.web, '[data-testid="draft-body-board"]', true)
    })
    const error = '[data-testid="draft-import-error"]'
    const choose = '[data-testid="draft-import-choose"]'
    const review = '[data-testid="draft-import-review"]'
    await tapCss(run, '[aria-label="Use Age draft readings"]')
    const previews = await holdRequests(run.web, '*/import-preview')
    try {
      await tap(run, '^Preview players$')
      await previews.caught()
      await eased(
        run,
        'a failed preview’s error grows in',
        async () => {
          await previews.fail('The preview failed.')
          await element(run.web, error)
        },
        { ignore: [...BUSY, 'Preview players'] }
      )
      await eased(
        run,
        'the next preview collapses it',
        async () => {
          await tap(run, '^Preview players$')
          await previews.caught()
          await element(run.web, error, true)
        },
        { ignore: [...BUSY, 'Preview players'] }
      )
      await eased(
        run,
        'Preview players cross-fades to the review',
        async () => {
          await previews.release()
          await element(run.web, review)
          await element(run.web, choose, true)
        },
        { ignore: BUSY }
      )
    } finally {
      await previews.stop()
    }
    await contains(run.web, '7 unique players · 1 assessment')
    await reveal(run, { text: 'Change assessments' })
    await eased(run, 'Change assessments cross-fades back', async () => {
      await tap(run, '^Change assessments$')
      await element(run.web, choose)
      await element(run.web, review, true)
    })
    await eased(run, 'back cross-fades to the board', async () => {
      await tap(run, '^Cancel$')
      await element(run.web, '[data-testid="draft-body-board"]')
      await element(run.web, '[data-testid="draft-body-import"]', true)
    })
    await tap(run, '^Map rating columns$')
    await element(run.web, '[data-testid="draft-body-metrics"]')
    await element(run.web, '[data-testid="draft-body-board"]', true)
    const unsaved = '[data-testid="draft-metrics-error"]'
    const saves = await holdRequests(run.web, '*' + room.draft + '*', 'PATCH')
    try {
      await tap(run, '^Save mapping$')
      await saves.caught()
      await eased(
        run,
        'a failed mapping’s error grows in',
        async () => {
          await saves.fail('The mapping was not saved.')
          await element(run.web, unsaved)
        },
        { ignore: [...BUSY, 'Save mapping'] }
      )
      await eased(
        run,
        'the next save collapses it',
        async () => {
          await tap(run, '^Save mapping$')
          await saves.caught()
          await element(run.web, unsaved, true)
        },
        { ignore: [...BUSY, 'Save mapping'] }
      )
      await saves.fail('The mapping was not saved.')
    } finally {
      await saves.stop()
    }
    // Afresh, with no error over the line for a changed draft.
    await tap(run, '^Cancel$')
    await element(run.web, '[data-testid="draft-body-metrics"]', true)
    await tap(run, '^Map rating columns$')
    await element(run.web, '[data-testid="draft-body-board"]', true)
    const changed = '[data-testid="draft-metrics-changed"]'
    await atRest(run)
    await eased(run, 'the line for a changed draft grows in', async () => {
      const { version } = (await api(run.web, 'GET', board)).body
      const turned = await api(run.web, 'PATCH', board, {
        action: 'pickOrder',
        version,
        pickOrder: 'round_robin'
      })
      expect(turned.status, 'pick order').eq(200)
      await element(run.web, changed)
    })
    await eased(run, 'Reload mappings collapses it', async () => {
      await tap(run, '^Reload mappings$')
      await element(run.web, changed, true)
    })
    await run.web.close()
  })
}

/**
 * A failed read of the board grows the error and Refresh line in and the
 * board moves down; Refresh collapses it.
 */
async function notices(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  await logged(ctx, SPEC, 'notices', 'notices', async (log, file) => {
    const { run, room, board } = await adminRoom(ctx, world, log, file)
    await startByApi(run.web, board)
    await turnIs(run.web, 1, 'Demo Hawks')
    // The board's next poll fails: the page's error line grows in, with no
    // dialog open over it.
    const polls = await holdRequests(run.web, '*' + room.draft + '*')
    try {
      await polls.caught()
      await eased(run, 'the error line grows in', async () => {
        await polls.fail('The draft could not be read.')
        await element(run.web, '[data-testid="draft-error"]')
      })
    } finally {
      await polls.stop()
    }
    await eased(run, 'Refresh collapses the error line', async () => {
      await tap(run, '^Refresh$')
      await element(run.web, '[data-testid="draft-error"]', true)
    })
    await run.web.close()
  })
}

/**
 * The setup's lines above its first step each collapse and grow in, moving
 * the steps below: the ratings advisory with its Review button, the mapping
 * warning, and the line for a team that left the league.
 */
async function warnings(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  await logged(ctx, SPEC, 'warnings', 'warnings', async (log, file) => {
    const { run, board } = await adminRoom(ctx, world, log, file)
    const read = await api(run.web, 'GET', board)
    expect(read.status, 'board read').eq(200)
    const teams: Array<Record<string, unknown>> = read.body.teams
    const advice = 'Ratings can still change.'
    await contains(run.web, advice)
    const answers = await changeBoard(run.web, board)
    const lines: Array<{
      name: string
      css: string
      text: string
      without: Record<string, unknown>
      with: Record<string, unknown>
    }> = [
      {
        name: 'the ratings advisory',
        css: '[data-testid="draft-advisory"]',
        text: advice,
        with: {},
        without: { editableSources: [] }
      },
      {
        name: 'the mapping warning',
        css: '[data-testid="draft-mapping-warning"]',
        text: 'Review rating mappings.',
        with: { mappingWarnings: ['Arm and Throw'] },
        without: {}
      },
      {
        name: 'the missing team line',
        css: '[data-testid="draft-missing-team"]',
        text: 'A participating team has left',
        with: {
          teams: teams.map((team, at) =>
            at === 0 ? { ...team, affiliated: false } : team
          )
        },
        without: {}
      }
    ]
    try {
      for (const line of lines) {
        // The advisory shows from the start, so it leaves first.
        const shownFirst = line.text === advice
        for (const enters of [!shownFirst, shownFirst]) {
          const below = async (): Promise<number> =>
            await run.web.web.evaluate(
              () =>
                document
                  .querySelector('[data-testid="draft-setup-block"]')!
                  .getBoundingClientRect().top
            )
          const from = await below()
          await eased(
            run,
            line.name + (enters ? ' grows in' : ' collapses'),
            async () => {
              answers.set(enters ? line.with : line.without)
              if (enters) await contains(run.web, line.text)
              else await lacks(run, line.text)
            }
          )
          const moved = (await below()) - from
          expect(enters ? moved : -moved, line.name + ' moves the steps').gt(10)
        }
      }
    } finally {
      await answers.stop()
    }
    await run.web.close()
  })
}

/**
 * On a draft being set up, the league age cutoff's step grows in above the
 * others and collapses, as the division gains and loses the year it needs,
 * the steps below moving with it and their numbers cross-fading.
 */
async function cutoffStep(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  await logged(ctx, SPEC, 'cutoff-step', 'cutoff-step', async (log, file) => {
    const { run, board } = await adminRoom(ctx, world, log, file)
    const step = '[data-testid="draft-cutoff-step"]'
    const title = 'Choose league age cutoff'
    await contains(run.web, title)
    await contains(run.web, 'Step 2: Choose players')
    const answers = await changeBoard(run.web, board)
    try {
      await eased(run, 'the cutoff step collapses', async () => {
        answers.set({ seasonYear: null })
        await contains(run.web, 'Step 1: Choose players')
        await element(run.web, step, true)
      })
      await eased(run, 'the cutoff step grows in', async () => {
        answers.set({})
        await contains(run.web, title)
        await contains(run.web, 'Step 2: Choose players')
      })
    } finally {
      await answers.stop()
    }
    await run.web.close()
  })
}

/**
 * The create dialog names the season the list is of, and a failed create's
 * error grows in and collapses.
 */
async function createDialog(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const season = await programSeason(ctx, world)
  await logged(
    ctx,
    SPEC,
    'create-dialog',
    'create-dialog',
    async (log, file) => {
      const web = await signedIn(ctx, world, 'ada', NARROW, {
        clock: false,
        path: `/groups/league/${world.ids.league}/drafts?season=${season}`
      })
      const run: MotionRun = { ctx, web, log, file, sweep: null }
      await tap(run, '^Create draft$')
      await element(web, '[data-testid="draft-create-form"]')
      expect(
        await web.web.evaluate(() => {
          const form = document.querySelector<HTMLElement>(
            '[data-testid="draft-create-form"]'
          )
          return form === null ? '' : form.innerText
        }),
        'the season is named'
      ).contains(PROGRAM_SEASON)
      // A failed create's error grows the dialog, and the next collapses it.
      const error = '[data-testid="draft-dialog-error"]'
      await web.page.type(
        '[data-testid="draft-create-form"] input',
        'Moving draft'
      )
      await new Promise(resolve => setTimeout(resolve, 600))
      const creates = await holdRequests(web, '*/drafts', 'POST')
      try {
        await tap(run, '^Create$')
        await creates.caught()
        await eased(
          run,
          'a failed create’s error grows in',
          async () => {
            await creates.fail('The draft was not created.')
            await element(web, error)
          },
          { ignore: [...BUSY, 'Create'] }
        )
        await eased(
          run,
          'the next create collapses it',
          async () => {
            await tap(run, '^Create$')
            await creates.caught()
            await element(web, error, true)
          },
          {
            ignore: [...BUSY, 'Create']
          }
        )
      } finally {
        await creates.stop()
      }
      await web.close()
    }
  )
}

/**
 * A removed team collapses out of the team order (its `MotionListCard`), and
 * the last one takes the order's headings and card along.
 */
async function teamRemove(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  await logged(ctx, SPEC, 'team-remove', 'team-remove', async (log, file) => {
    const { run } = await adminRoom(ctx, world, log, file)
    await tapCss(run, '[aria-label="Remove Draft Eagles"]')
    await run.web.m.assertVisible({ text: '^Remove team$', timeout: 15000 })
    await eased(
      run,
      'a removed team collapses',
      async () => {
        await tap(run, '^Remove team$')
        await element(run.web, '[aria-label="Remove Draft Eagles"]', true)
        await lacks(run, 'Draft Eagles')
      },
      {
        ignore: dialogClosing('Remove team', REMOVE_TEAM_WORDS)
      }
    )
    const order = '[data-testid="draft-team-order-block"]'
    await tapCss(run, '[aria-label="Remove Demo Hawks"]')
    await run.web.m.assertVisible({ text: '^Remove team$', timeout: 15000 })
    await eased(
      run,
      'the last team takes the order along',
      async () => {
        await tap(run, '^Remove team$')
        await element(run.web, order, true)
        await lacks(run, 'Demo Hawks')
      },
      {
        ignore: dialogClosing('Remove team', REMOVE_TEAM_WORDS)
      }
    )
    await run.web.close()
  })
}

/**
 * A failed write's error grows in its dialog, over the buttons it pushes
 * down, and the next press collapses it: the league age cutoff's dialog,
 * whose calendar and page cross-fade too, the Remove team sheet, Start
 * draft's dialog and Confirm pick.
 */
async function dialogErrors(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  await logged(
    ctx,
    SPEC,
    'dialog-errors',
    'dialog-errors',
    async (log, file) => {
      const { run, room, board } = await adminRoom(ctx, world, log, file)
      // The page behind the dialog shows the same error over its board.
      /** Presses `confirm` twice, its first write failing, checking both. */
      const failing = async (
        what: string,
        writes: string,
        confirm: string,
        method = 'POST',
        error = '[data-testid="draft-dialog-error"]',
        cancel = false
      ): Promise<void> => {
        const held = await holdRequests(run.web, writes, method)
        try {
          await tap(run, `^${confirm}$`)
          await held.caught()
          await eased(
            run,
            what + ' fails, its error growing in',
            async () => {
              await held.fail('The change was not saved.')
              await element(run.web, error)
            },
            { ignore: [...BUSY, confirm] }
          )
          await eased(
            run,
            what + ' again collapses it',
            async () => {
              await tap(run, `^${confirm}$`)
              await held.caught()
              await element(run.web, error, true)
            },
            {
              ignore: [...BUSY, confirm]
            }
          )
          if (cancel) {
            await held.fail('The change was not saved.')
            await element(run.web, error)
            await tap(run, '^Cancel$')
            await element(run.web, error, true)
          } else await held.release()
        } finally {
          await held.stop()
        }
      }
      // The league age cutoff's dialog: its page and its calendar, each for
      // the other, a date chosen and cleared, and a failed save.
      const cutoff = (name: string): string =>
        `[data-testid="league-age-cutoff-${name}"]`
      const pages = async (
        what: string,
        css: string,
        from: string,
        to: string
      ): Promise<void> => {
        await eased(
          run,
          what,
          async () => {
            await tapCss(run, css)
            await element(run.web, cutoff('page-' + to))
            await element(run.web, cutoff('page-' + from), true)
          },
          { ignore: BUSY }
        )
        await atRest(run)
      }
      await reveal(run, { css: cutoff('row') })
      await tapCss(run, cutoff('row'))
      await element(run.web, cutoff('suggest'))
      await atRest(run)
      await pages(
        'the cutoff’s calendar opens',
        cutoff('date'),
        'edit',
        'calendar'
      )
      await pages(
        'the cutoff’s calendar is left',
        '[aria-label="Cancel date picker"]',
        'calendar',
        'edit'
      )
      await eased(run, 'the suggested cutoff is chosen', async () => {
        await tapCss(run, cutoff('suggest'))
        await element(run.web, cutoff('clear'))
      })
      await atRest(run)
      await eased(run, 'the cutoff is cleared', async () => {
        await tapCss(run, cutoff('clear'))
        await element(run.web, cutoff('clear'), true)
      })
      await atRest(run)
      await tapCss(run, cutoff('suggest'))
      await element(run.web, cutoff('clear'))
      await atRest(run)
      await failing(
        'The cutoff',
        '*groups/league/' + world.ids.league,
        'Save',
        'PUT',
        cutoff('error'),
        true
      )
      await atRest(run)
      // The confirmation sheet, which keeps the team in the end.
      await tapCss(run, '[aria-label="Remove Draft Eagles"]')
      await run.web.m.assertVisible({ text: '^Remove team$', timeout: 15000 })
      await atRest(run)
      await failing(
        'Remove team',
        '*' + room.draft,
        'Remove team',
        'PATCH',
        '[data-testid="confirmed-action-error"]',
        true
      )
      await tap(run, 'Start draft')
      await run.web.m.assertVisible({ text: '^Confirm start$', timeout: 15000 })
      await failing('Start draft', '*' + room.draft + '/state', 'Confirm start')
      await turnIs(run.web, 1, 'Demo Hawks')
      // Draft Eagles allow a proxy: the administrator picks for them.
      await pickByApi(run.web, board, room.players[0].id, 'dialog-1')
      await turnIs(run.web, 2, 'Draft Eagles')
      await atRest(run)
      await selecting(run, room.players[1].id)
      await failing(
        'Confirm pick',
        '*' + room.draft + '/picks',
        'Confirm proxy pick'
      )
      await turnIs(run.web, 3, 'Draft Eagles')
      await run.web.close()
    }
  )
}

/**
 * Review publication: a failed read's error swaps for the loading line,
 * Refresh review swaps them back, and the review grows in for the line.
 */
async function publication(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  await logged(ctx, SPEC, 'publication', 'publication', async (log, file) => {
    const { run, board } = await adminRoom(ctx, world, log, file)
    await startByApi(run.web, board)
    const { version } = (await api(run.web, 'GET', board)).body
    const finished = await api(run.web, 'POST', board + '/state', {
      version,
      action: 'finish'
    })
    expect(finished.status, 'finish').eq(200)
    const error = '[data-testid="draft-publication-error"]'
    const loading = '[data-testid="draft-publication-loading"]'
    const review = '[data-testid="draft-publication-review"]'
    const reads = await holdRequests(run.web, '*/publication/preview')
    try {
      await tapCss(run, '[data-testid="draft-review-publication"]')
      await reads.caught()
      await element(run.web, loading)
      await element(run.web, '[data-testid="draft-body-board"]', true)
      await eased(run, 'a failed review’s error grows in', async () => {
        await reads.fail('The review could not be read.')
        await element(run.web, error)
        await element(run.web, loading, true)
      })
      await eased(run, 'Refresh review collapses it', async () => {
        await tap(run, '^Refresh review$')
        await reads.caught()
        await element(run.web, loading)
        await element(run.web, error, true)
      })
      await eased(run, 'the review grows in', async () => {
        await reads.release()
        await element(run.web, review)
        await element(run.web, loading, true)
      })
    } finally {
      await reads.stop()
    }
    await contains(run.web, 'Publish placements')
    await run.web.close()
  })
}

/**
 * For the manager of the team on the turn, " · Your turn" cross-fades out of
 * the turn's heading as the draft is paused and back in as it is resumed.
 */
async function yourTurnWords(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  await logged(
    ctx,
    SPEC,
    'your-turn-words',
    'your-turn-words',
    async (log, file) => {
      const admin = await adminRoom(ctx, world, log, file)
      const { board, room } = admin
      await startByApi(admin.run.web, board)
      const web = await signedIn(ctx, world, 'lou', NARROW, {
        clock: false,
        path: room.path
      })
      const run: MotionRun = { ctx, web, log, file, sweep: null }
      await holdSweep(run)
      await contains(web, 'Current pick · #1 · Your turn')
      const set = async (action: 'pause' | 'resume'): Promise<void> => {
        const { version } = (await api(admin.run.web, 'GET', board)).body
        const answered = await api(admin.run.web, 'POST', board + '/state', {
          version,
          action
        })
        expect(answered.status, action).eq(200)
      }
      const card = '[data-testid="draft-your-turn-motion"]'
      await eased(run, 'your turn leaves the heading on a pause', async () => {
        await set('pause')
        await lacks(run, '· Your turn')
        await element(web, card, true)
      })
      await eased(run, 'your turn comes back on a resume', async () => {
        await set('resume')
        await contains(web, 'Current pick · #1 · Your turn')
        await element(web, card)
      })
      await web.close()
      await admin.run.web.close()
    }
  )
}

/**
 * Sort and the Show available pill share a row where they fit and the pill
 * takes a line of its own, still at the right, where they do not: at 320 and
 * 360 px it stays inside the page, and as it comes with the first pick the
 * table moves down with the row's height.
 */
async function narrowSort(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  await logged(ctx, SPEC, 'narrow-sort', 'narrow-sort', async (log, file) => {
    const { run, room, board } = await adminRoom(ctx, world, log, file)
    await startByApi(run.web, board)
    await turnIs(run.web, 1, 'Demo Hawks')
    await run.web.page.setViewport(SMALLEST)
    await reveal(run, { css: '[data-testid="draft-sort-options"]' })
    await atRest(run)
    const beside = first(room.players[1].name)
    const wrapped = await eased(
      run,
      'the pill takes its own line at 320',
      async () => {
        await pickByApi(run.web, board, room.players[0].id, 'narrow-1')
        await element(run.web, tab('Show picked'))
      },
      {
        ignore: PILL_FILL
      }
    )
    straight(run, wrapped, 'the pill takes its own line', [beside])
    const fits = async (web: WebSession, width: number): Promise<void> => {
      const on = { ...run, web }
      await reveal(on, { css: '[data-testid="draft-sort-options"]' })
      await atRest(on)
      const box = await web.web.evaluate(() => {
        const of = (css: string): { x: number; y: number; r: number } => {
          const rect = document.querySelector(css)!.getBoundingClientRect()
          return {
            x: rect.left,
            y: rect.top + rect.height / 2,
            r: rect.right
          }
        }
        return {
          row: of('[data-testid="draft-sort-row"]'),
          sort: of('[data-testid="draft-sort-options"]'),
          pill: of('[role="tablist"][aria-label="Players shown"]')
        }
      })
      const at = `at ${width}`
      expect(box.pill.r, `${at}: the pill at the right`).closeTo(box.row.r, 1)
      expect(box.pill.x, `${at}: the pill in the page`).gte(box.row.x - 0.5)
      expect(box.sort.x, `${at}: Sort at the left`).closeTo(box.row.x, 1)
      if (width < 390)
        expect(box.pill.y, `${at}: the pill on its own line`).gt(box.sort.y)
      else expect(box.pill.y, `${at}: one line`).closeTo(box.sort.y, 1)
      await web.m.takeScreenshot({
        path: ctx.artifact(`sort-row-${width}.png`)
      })
    }
    for (const width of [320, 360, 390]) {
      await run.web.page.setViewport({ ...NARROW, width })
      await fits(run.web, width)
    }
    const wide = await signedIn(ctx, world, 'ada', WIDE, {
      clock: false,
      path: room.path
    })
    await contains(wide, 'Show picked')
    await fits(wide, WIDE.width)
    await wide.close()
    await run.web.close()
  })
}

export default defineHarness({
  id: 'league/draft/live-motion',
  title:
    'Every state change on the draft board, its setup, pool, dialogs and notices eases on the web',
  kind: 'e2e',
  covers: [
    'src/app/drafts/LeagueDraftScreen.tsx',
    'src/app/drafts/boardPlace.ts',
    'src/app/drafts/DraftCommandRow.tsx',
    'src/app/drafts/DraftImports.tsx',
    'src/app/drafts/DraftMetrics.tsx',
    'src/app/drafts/DraftPool.tsx',
    'src/app/drafts/DraftPublication.tsx',
    'src/app/drafts/DraftSort.tsx',
    'src/app/drafts/DraftTeamOrder.tsx',
    'src/app/components/EasingRow.tsx',
    'src/app/components/Expanding.tsx',
    'src/app/components/MotionListCard.tsx'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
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
  faults: ['hidden-element', 'blank-screen'],
  manual: false,
  scenarios: {
    'turn-card': turnCard,
    'start-swap': startSwap,
    undo,
    'only-undo': onlyUndo,
    picks,
    'ending-commands': endingCommands,
    'top-edge-320': topEdge(SMALLEST),
    'top-edge-390': topEdge(NARROW),
    'top-edge-1440': topEdge(WIDE),
    'place-kept-320': placeKept(SMALLEST),
    'place-kept-390': placeKept(NARROW),
    'place-kept-1440': placeKept(LOW_WIDE),
    'page-end-1440': pageEndTakes,
    'history-kept-320': historyKept(SMALLEST),
    'history-kept-390': historyKept(NARROW),
    'history-kept-1440': historyKept(LOW_WIDE),
    'rows-kept-320': rowsKept(SMALLEST),
    'rows-kept-390': rowsKept(NARROW),
    'rows-kept-1440': rowsKept(WIDE),
    'card-strip-320': cardStrip(SMALLEST),
    'card-strip-390': cardStrip(NARROW),
    'card-strip-1440': cardStrip(LOW_WIDE),
    'picked-undone-320': pickedUndone(SMALLEST),
    'picked-undone-390': pickedUndone(NARROW),
    'picked-undone-1440': pickedUndone(LOW_WIDE),
    'press-kept': pressKept,
    'notice-past': noticePast,
    'first-pick-320': firstPick,
    'scroll-kept': scrollKept,
    commands,
    'pool-grows': poolGrows,
    'pool-toggle': poolToggle,
    'pool-remove': poolRemove,
    'sub-pages': subPages,
    notices,
    warnings,
    'cutoff-step': cutoffStep,
    'create-dialog': createDialog,
    'team-remove': teamRemove,
    'dialog-errors': dialogErrors,
    publication,
    'your-turn-words': yourTurnWords,
    'narrow-sort': narrowSort
  }
})
