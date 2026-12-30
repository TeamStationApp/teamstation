import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { recordPage } from '../../../core/video'
import { tapPoint } from '../../../rigs/tapPoint'
import { saveNote, scheduledGame } from '../../../rigs/umpires/api'
import {
  type Cell,
  cleared,
  editing,
  editorValue,
  type Grid,
  type GridKey,
  nextCell,
  noteCss,
  notEditing,
  noteText,
  openNote
} from '../../../rigs/umpires/notesGrid'
import { assign, type Sql, stackSql } from '../../../rigs/umpires/seed'
import { NARROW, openPath, signedIn, WIDE } from '../../../rigs/umpires/session'
import { notesState } from '../../../rigs/umpires/setups'
import {
  failure,
  STAND_IN,
  standIn,
  type StandInRule,
  standInSeen
} from '../../../rigs/umpires/standIn'
import {
  address,
  contains,
  evaluate,
  fitsWidth,
  reveal,
  script,
  tap,
  tapCss
} from '../../../rigs/umpires/web'

/**
 * The league schedule's per-game notes, edited like a spreadsheet by the
 * league's administrator: Enter saves and goes down, Tab right and on to
 * the next game, Shift+Tab back, Escape and the grid's edge leave it; a
 * failed save keeps the draft and its focus, and is sent once on retry; a
 * note changed meanwhile is offered to discard; a composing Enter, a tap on
 * another note and opening the filters each commit as they should; Back and
 * a team link wait for a failed draft; and the grid fits a phone.
 */

interface Opened {
  world: FixtureManifest
  web: WebSession
  grid: Grid
  color: string
  contact: string
  path: string
  g1: (type: string) => Cell
}

/**
 * The world with its note types and three games, Blue already on the
 * game's Jersey Color and Gold on the next day's, and its schedule open.
 * `seed` adds to the world before a page reads it; `standsIn` for a scenario
 * that answers the page's saves itself. The page keeps the real clock, as the
 * world's games are ahead of it: a mesh browser can be given no other.
 */
async function openGrid(
  ctx: HarnessContext,
  {
    seed,
    size = WIDE,
    standsIn = false
  }: {
    seed?: (sql: Sql, world: FixtureManifest) => Promise<void>
    size?: typeof WIDE
    standsIn?: boolean
  } = {}
): Promise<Opened> {
  const world = await ctx.fixture('umpire-league')
  const notes = await notesState(stackSql(ctx), world)
  await seed?.(stackSql(ctx), world)
  const { ids } = world
  const web = await signedIn(ctx, world, 'ada', size, {
    clock: false,
    ...(standsIn ? { beforeLoad: STAND_IN } : {})
  })
  const path = `/umpires/${ids.league}?view=league`
  await openPath(ctx, web, path)
  await saveNote(web, ids.game, notes.color, '', 'Blue')
  await saveNote(web, notes.second, notes.color, '', 'Gold')
  await openPath(ctx, web, path)
  const grid = {
    games: [ids.game, notes.second, notes.third],
    types: [notes.color, notes.contact]
  }
  const g1 = (type: string): Cell => ({ game: ids.game, type })
  await noteText(web, g1(notes.color))
  return { world, web, grid, ...notes, path, g1 }
}

/** Presses `key` in the editor of `at`, and waits for where it should go. */
async function press(
  opened: Opened,
  at: Cell,
  key: GridKey,
  value?: string
): Promise<Cell | null> {
  const to = nextCell(opened.grid, at, key)
  await opened.web.m.pressKey({ key })
  if (to == null) await notEditing(opened.web)
  else await editing(opened.web, to, value)
  return to
}

const type = async (web: WebSession, text: string): Promise<void> => {
  await web.m.inputText({ text })
}

const NOTE_WRITES = (fail: boolean): StandInRule[] => [
  {
    name: 'notes',
    method: 'PUT',
    path: '/umpire-notes/',
    ...(fail ? { answer: failure(503, 'Simulated note failure') } : {})
  }
]

/** A note of several lines in its column. */
const LONG =
  'Meet at the north gate, wear the navy shirt, bring both ball bags and the spare mask, and check the plate meeting time with the scorer before the first pitch. '
    .repeat(2)
    .trim()

/** One copy of a note's cell, as a frame drew it. */
interface DrawnCopy {
  /** `game-type`. */
  note: string
  field: boolean
  /** What it says or holds. */
  text: string
  opacity: number
}
interface Frame {
  copies: DrawnCopy[]
  /** Each game's row, from the first row's top, in pixels. */
  rows: Record<string, number>
}
/** A field as it was put in the page. */
interface Entered {
  note: string
  focused: boolean
  /** Whether its whole text was selected. */
  selected: boolean
}

/**
 * Reads the notes and rows as each frame draws them, and each new field in
 * the same task that puts it in the page, until the page is left.
 */
const WATCH = `
  window.__notes = { frames: [], entered: [] }
  const noteOf = node => node.dataset.testid.replace(/^umpire-note-(input-)?/, '')
  new MutationObserver(records => {
    for (const record of records)
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1) continue
        const css = 'input[data-testid^="umpire-note-input-"]'
        const found = [...node.querySelectorAll(css)]
        if (node.matches(css)) found.push(node)
        for (const input of found)
          window.__notes.entered.push({
            note: noteOf(input),
            focused: document.activeElement === input,
            selected: input.selectionStart === 0 && input.selectionEnd === input.value.length
          })
      }
  }).observe(document.body, { childList: true, subtree: true })
  const look = () => {
    const rows = {}
    let first
    for (const row of document.querySelectorAll('[data-testid^="umpire-game-"]')) {
      const { top } = row.getBoundingClientRect()
      if (first === undefined) first = top
      rows[row.dataset.testid.replace('umpire-game-', '')] = top - first
    }
    window.__notes.frames.push({
      rows,
      copies: [...document.querySelectorAll('[data-testid^="umpire-note-"]')].map(node => ({
        note: noteOf(node),
        field: node.nodeName === 'INPUT',
        text: node.nodeName === 'INPUT' ? node.value : node.textContent,
        opacity: Number(getComputedStyle(node.parentElement).opacity)
      }))
    })
    requestAnimationFrame(look)
  }
  requestAnimationFrame(look)`

/** Past the longest of a note's fades and eases. */
const SETTLE_MS = 900

/** What the page drew while `act` ran and until it had settled. */
async function watched(
  web: WebSession,
  act: () => Promise<unknown>
): Promise<{ frames: Frame[]; entered: Entered[] }> {
  await script(web, 'window.__notes.frames = []; window.__notes.entered = []')
  await act()
  await new Promise(resolve => setTimeout(resolve, SETTLE_MS))
  return JSON.parse(
    await script(web, 'return JSON.stringify(window.__notes)')
  ) as { frames: Frame[]; entered: Entered[] }
}

const noteKey = ({ game, type }: Cell): string => `${game}-${type}`
const partly = ({ opacity }: DrawnCopy): boolean => opacity > 0 && opacity < 1

/** A frame has two copies of the note partly drawn, one for each test. */
function crosses(
  frames: Frame[],
  cell: Cell,
  old: (copy: DrawnCopy) => boolean,
  next: (copy: DrawnCopy) => boolean
): void {
  const key = noteKey(cell)
  expect(
    frames.some(({ copies }) => {
      const both = copies.filter(copy => copy.note === key && partly(copy))
      return both.some(old) && both.some(next)
    }),
    `${key} crosses in one of ${frames.length} frames`
  ).equals(true)
}
const isField = (copy: DrawnCopy): boolean => copy.field
const isText = (copy: DrawnCopy): boolean => !copy.field
const opens = (frames: Frame[], cell: Cell): void => {
  crosses(frames, cell, isText, isField)
}
const closes = (frames: Frame[], cell: Cell): void => {
  crosses(frames, cell, isField, isText)
}

/** The height of `game`'s row in each frame, by where the next one starts. */
const rowHeights = (frames: Frame[], game: string, below: string): number[] =>
  frames.map(({ rows }) => rows[below] - rows[game])

/** No row moved. */
function still(frames: Frame[]): void {
  expect(frames.length).greaterThan(1)
  for (const { rows } of frames)
    for (const [game, top] of Object.entries(rows))
      expect(top, game).closeTo(frames[0].rows[game], 0.5)
}

/** The row below went from one height to another through places in between. */
function travels(heights: number[]): void {
  const from = heights[0]
  const to = heights.at(-1)!
  expect(Math.abs(to - from), heights.join(' ')).greaterThan(20)
  expect(
    heights.filter(
      at => at > Math.min(from, to) + 1 && at < Math.max(from, to) - 1
    ).length,
    heights.join(' ')
  ).greaterThan(1)
}

export default defineHarness({
  id: 'umpires/notes/keyboard-grid',
  title:
    'A league administrator edits the schedule’s umpire notes from the keyboard, safely through failures and conflicts',
  kind: 'e2e',
  covers: [
    'src/app/umpires/useUmpireNoteEditor.tsx',
    'src/app/umpires/useUmpireLeaveGuard.ts',
    'src/app/umpires/UmpireScheduleScreen.tsx',
    'src/app/components/SpreadsheetTable.tsx',
    'src/server/umpires/notes.ts'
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
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    // Enter down (the next note opens all selected), Tab right and on to
    // the next game, Shift+Tab back, Escape, a blank note saved, and Tab
    // past the grid's last note.
    keys: async ctx => {
      const opened = await openGrid(ctx)
      const { web, color, contact, grid, g1 } = opened
      expect(
        await evaluate(
          web,
          () =>
            document.querySelector(
              'input[data-testid^="umpire-note-input-"]'
            ) === null
        )
      ).equals(true)
      await openNote(web, g1(color))
      await type(web, 'Navy')
      let at = await press(opened, g1(color), 'Enter', 'Gold')
      expect(at).deep.equals({ game: grid.games[1], type: color })
      at = await press(opened, at!, 'Tab')
      await type(web, 'Demo contact')
      at = await press(opened, at!, 'Tab')
      expect(at).deep.equals({ game: grid.games[2], type: color })
      at = await press(opened, at!, 'Shift+Tab', 'Demo contact')
      await type(web, 'Discard')
      await press(opened, at!, 'Escape')
      const second = { game: grid.games[1], type: contact }
      await openNote(web, second)
      await editing(web, second, 'Demo contact')
      await web.m.pressKey({ key: 'backspace' })
      expect(await editorValue(web, second)).equals(
        cleared('Demo contact', [0, 'Demo contact'.length])
      )
      at = await press(opened, second, 'Enter')
      expect(at).deep.equals({ game: grid.games[2], type: contact })
      await press(opened, at!, 'Tab')
      await ctx.checkpoint(
        'saved-from-keys',
        {
          expect: [{ text: '.*Navy.*' }],
          readBack: async () => {
            const league = opened.world.ids.league
            expect(
              (await scheduledGame(web, league, grid.games[0])).umpireNotes[
                color
              ]
            ).equals('Navy')
            const next = await scheduledGame(web, league, grid.games[1])
            expect(next.umpireNotes[color]).equals('Gold')
            expect(next.umpireNotes[contact] ?? '').equals('')
          }
        },
        web.m
      )
    },

    // A failed save keeps the draft and its focus, and the retry sends one
    // write; a failed draft edited again saves when the admin taps away.
    'failure-retry': async ctx => {
      const opened = await openGrid(ctx, { standsIn: true })
      const { web, contact, grid, g1 } = opened
      await standIn(web, NOTE_WRITES(true))
      await openNote(web, g1(contact))
      await type(web, 'At entrance')
      await web.m.pressKey({ key: 'enter' })
      await contains(web, 'Simulated note failure')
      await editing(web, g1(contact))
      expect(await editorValue(web, g1(contact))).equals('At entrance')
      await standIn(web, NOTE_WRITES(false))
      await press(opened, g1(contact), 'Enter')
      expect(await standInSeen(web, 'notes')).equals(2)
      await web.m.pressKey({ key: 'escape' })
      // Editing a failed draft makes the ordinary tap-away save it again.
      await openNote(web, g1(contact))
      await type(web, 'Second attempt')
      await standIn(web, NOTE_WRITES(true))
      await web.m.pressKey({ key: 'enter' })
      await contains(web, 'Simulated note failure')
      await editing(web, g1(contact))
      await standIn(web, NOTE_WRITES(false))
      await script(
        web,
        `document.querySelector(${JSON.stringify(noteCss(g1(contact), true))}).select()`
      )
      await type(web, 'Revised entrance')
      // The heading's blank margin, not a navigation action.
      await web.m.tapOnPoint(tapPoint({ x: 720, y: 80 }))
      expect(await noteText(web, g1(contact))).equals('Revised entrance')
      await ctx.checkpoint(
        'saved-on-tap-away',
        {
          expect: [{ text: '.*Revised entrance.*' }],
          readBack: async () => {
            expect(await standInSeen(web, 'notes')).equals(4)
            expect(
              (await scheduledGame(web, opened.world.ids.league, grid.games[0]))
                .umpireNotes[contact]
            ).equals('Revised entrance')
          }
        },
        web.m
      )
    },

    // Another's change to the note meanwhile: the save says so, keeps the
    // draft, and Discard note changes shows theirs. The filters still open.
    conflict: async ctx => {
      const opened = await openGrid(ctx)
      const { web, color, g1 } = opened
      await openNote(web, g1(color))
      await type(web, 'Red')
      await saveNote(web, g1(color).game, color, 'Blue', 'Green')
      await web.m.pressKey({ key: 'enter' })
      await contains(web, 'This note changed')
      await editing(web, g1(color))
      expect(await editorValue(web, g1(color))).equals('Red')
      await tap(web, 'Discard note changes')
      expect(await noteText(web, g1(color))).equals('Green')
      await tap(web, 'Schedule filters')
      await contains(web, 'Apply filters')
      await tap(web, 'Cancel')
      await ctx.checkpoint(
        'theirs-kept',
        { expect: [{ text: 'Green' }] },
        web.m
      )
    },

    // A composing Enter commits nothing; a tap on another note commits;
    // opening the filters commits the note being edited; a reload reads all
    // of it, and the game's own notes are untouched.
    'commit-paths': async ctx => {
      const opened = await openGrid(ctx)
      const { web, color, contact, grid, g1, path, world } = opened
      await saveNote(web, g1(contact).game, contact, '', 'Revised entrance')
      await openPath(ctx, web, path)
      await openNote(web, g1(color))
      await type(web, 'White')
      await script(
        web,
        `document.querySelector(${JSON.stringify(noteCss(g1(color), true))}).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }))`
      )
      await editing(web, g1(color))
      await web.m.tapOn({ css: noteCss(g1(contact)) })
      await editing(web, g1(contact), 'Revised entrance')
      await type(web, 'Gate A')
      await tap(web, 'Schedule filters')
      await contains(web, 'Apply filters')
      await tap(web, 'Cancel')
      await openPath(ctx, web, path)
      expect(await noteText(web, g1(contact))).equals('Gate A')
      expect(await noteText(web, g1(color))).equals('White')
      expect(
        await noteText(web, { game: grid.games[1], type: contact })
      ).equals('')
      await ctx.checkpoint(
        'committed',
        {
          expect: [{ text: 'Gate A' }],
          readBack: async () => {
            expect(
              (await scheduledGame(web, world.ids.league, grid.games[0])).notes
            ).equals('North diamond entrance')
          }
        },
        web.m
      )
    },

    // Back, and a team's link, wait on the screen for a failed draft, and
    // go once it saves.
    'guarded-navigation': async ctx => {
      const opened = await openGrid(ctx, { standsIn: true })
      const { web, color, g1, world } = opened
      await tap(web, 'Schedule filters')
      await tap(web, 'Saturday')
      await tap(web, 'Apply filters')
      await openNote(web, g1(color))
      await type(web, 'History saved')
      await standIn(web, NOTE_WRITES(true))
      await web.m.back()
      await contains(web, 'Simulated note failure')
      await editing(web, g1(color))
      expect((await address(web)).searchParams.get('days')).equals('5')
      await standIn(web, NOTE_WRITES(false))
      await web.m.back()
      await web.web.waitFor(
        () => !new URL(location.href).searchParams.has('days')
      )
      await openNote(web, g1(color))
      await type(web, 'Link saved')
      await standIn(web, NOTE_WRITES(true))
      await reveal(web, '[aria-label="Open Demo Hawks"]')
      await tap(web, 'Open Demo Hawks', 'link')
      await contains(web, 'Simulated note failure')
      await editing(web, g1(color))
      expect((await address(web)).pathname).contains('/umpires/')
      await standIn(web, NOTE_WRITES(false))
      await reveal(web, '[aria-label="Open Demo Hawks"]')
      await tap(web, 'Open Demo Hawks', 'link')
      await web.web.waitFor(() => location.pathname.startsWith('/teams/'))
      await ctx.checkpoint(
        'link-saved',
        {
          expect: [{ text: '.*Demo Hawks.*' }],
          readBack: async () => {
            expect(
              (await scheduledGame(web, world.ids.league, g1(color).game))
                .umpireNotes[color]
            ).equals('Link saved')
          }
        },
        web.m
      )
    },

    // A note and its field fade into each other as it opens, moves and
    // closes, and no row moves; a note saved shorter, and one a refresh
    // gives a longer text, take the rows below along. Each field has the
    // focus as it is drawn, so a letter sent right after Tab is its own.
    crossing: async ctx => {
      const opened = await openGrid(ctx, {
        seed: async (sql, { ids, accounts }) => {
          const uma = accounts.uma.userId
          await assign(sql, ids.game, `${ids.plate}:1`, uma, uma, ids.hawks)
        }
      })
      const { web, color, contact, grid, g1, path, world } = opened
      const [, second, third] = grid.games
      const gold = { game: second, type: color }
      const long = { game: second, type: contact }
      await saveNote(web, second, contact, '', LONG)
      await openPath(ctx, web, path)
      expect(await noteText(web, long)).equals(LONG)
      await script(web, WATCH)
      const entered: Entered[] = []
      /** The frames of a change that moves no row. */
      const change = async (act: () => Promise<unknown>): Promise<Frame[]> => {
        const seen = await watched(web, act)
        entered.push(...seen.entered)
        still(seen.frames)
        return seen.frames
      }
      const film = await recordPage(web, ctx.artifact('note-crossing-web.mp4'))
      try {
        opens(
          await change(async () => {
            await openNote(web, g1(color))
          }),
          g1(color)
        )
        let frames = await change(async () => {
          await press(opened, g1(color), 'Enter', 'Gold')
        })
        closes(frames, g1(color))
        opens(frames, gold)
        frames = await change(async () => {
          await press(opened, gold, 'Tab', LONG)
        })
        closes(frames, gold)
        opens(frames, long)
        const last = { game: third, type: color }
        frames = await change(async () => {
          await openNote(web, last)
        })
        closes(frames, long)
        opens(frames, last)
        closes(
          await change(async () => {
            await press(opened, last, 'Escape')
          }),
          last
        )

        // The long note saved short.
        await change(async () => {
          await openNote(web, long)
          await type(web, 'Gate A')
        })
        const shorter = await watched(web, async () => {
          await press(opened, long, 'Enter')
        })
        entered.push(...shorter.entered)
        closes(shorter.frames, long)
        travels(rowHeights(shorter.frames, second, third))
        await press(opened, { game: third, type: contact }, 'Escape')

        // A letter right behind the Tab that opens its note.
        await change(async () => {
          await openNote(web, g1(color))
          await web.m.pressKey({ key: 'Tab' })
          await type(web, 'N')
        })
        expect(await editorValue(web, g1(contact))).equals('N')
        await press(opened, g1(contact), 'Enter')
        await press(opened, long, 'Escape')
        expect(await noteText(web, g1(contact))).equals('N')
        // The six moves above, and the two notes just opened.
        expect(entered.length).greaterThan(6)
        for (const field of entered)
          expect(field).deep.equals({
            note: field.note,
            focused: true,
            selected: true
          })

        // Another administrator's longer text, read by the next refresh.
        await saveNote(web, second, color, 'Gold', LONG)
        const { ids } = world
        await tapCss(
          web,
          `[data-testid="umpire-game-${ids.game}"] [aria-label="Uma Lee, ${ids.plate}:1"]`
        )
        await contains(web, 'Remove assignment')
        const refreshed = await watched(web, async () => {
          await tap(web, 'Remove assignment')
          await web.web.waitFor(
            (css: string, text: string) =>
              document.querySelector(css)!.textContent === text,
            {},
            noteCss(gold),
            LONG
          )
        })
        crosses(
          refreshed.frames,
          gold,
          copy => copy.text === 'Gold',
          copy => copy.text === LONG
        )
        travels(rowHeights(refreshed.frames, second, third))
      } catch (error) {
        await film.stopAfterFailure()
        throw error
      }
      await film.stop()
      await ctx.checkpoint(
        'crossed',
        {
          expect: [{ text: 'Gate A' }],
          readBack: async () => {
            const { league } = world.ids
            const saved = await scheduledGame(web, league, second)
            expect(saved.umpireNotes[color]).equals(LONG)
            expect(saved.umpireNotes[contact]).equals('Gate A')
          }
        },
        web.m
      )
    },

    narrow: async ctx => {
      const opened = await openGrid(ctx, { size: NARROW })
      const { web, color, g1 } = opened
      await openNote(web, g1(color))
      await web.m.pressKey({ key: 'escape' })
      await notEditing(web)
      expect(await fitsWidth(web)).equals(true)
      await ctx.checkpoint('narrow', { expect: [{ text: 'Blue' }] }, web.m)
    }
  }
})
