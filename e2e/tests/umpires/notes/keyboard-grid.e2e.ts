import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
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
import { stackSql } from '../../../rigs/umpires/seed'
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
  fitsWidth,
  reveal,
  script,
  tap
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
 */
async function openGrid(ctx: HarnessContext): Promise<Opened> {
  const world = await ctx.fixture('umpire-league')
  const notes = await notesState(stackSql(ctx), world)
  const { ids } = world
  const web = await signedIn(ctx, world, 'ada', WIDE, { beforeLoad: STAND_IN })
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

export default defineHarness({
  id: 'umpires/notes/keyboard-grid',
  title:
    'A league administrator edits the schedule’s umpire notes from the keyboard, safely through failures and conflicts',
  kind: 'e2e',
  covers: [
    'src/app/umpires/useUmpireNoteEditor.tsx',
    'src/app/umpires/useUmpireLeaveGuard.ts',
    'src/app/umpires/UmpireScheduleScreen.tsx',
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
        await web.page.evaluate(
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
      const opened = await openGrid(ctx)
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
      const opened = await openGrid(ctx)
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
      await web.page.waitForFunction(
        () => !new URL(location.href).searchParams.has('days'),
        { polling: 100 }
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
      await web.page.waitForFunction(
        () => location.pathname.startsWith('/teams/'),
        { polling: 100 }
      )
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

    narrow: async ctx => {
      const opened = await openGrid(ctx)
      const { web, color, g1 } = opened
      await web.resize(NARROW)
      await openNote(web, g1(color))
      await web.m.pressKey({ key: 'escape' })
      await notEditing(web)
      expect(await fitsWidth(web)).equals(true)
      await ctx.checkpoint('narrow', { expect: [{ text: 'Blue' }] }, web.m)
    }
  }
})
