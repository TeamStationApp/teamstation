import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import {
  type Box,
  boxOf,
  flatten,
  type Node,
  prove,
  proveLog
} from '../../../rigs/app/keyboardDock'
import {
  between,
  clearOf,
  contrastOf,
  fadeRead,
  fieldsOf,
  keyboardFrame,
  keyboardGone,
  leftToGo,
  named,
  pathOf,
  type Picture,
  picturesOf,
  placesBetween,
  type Rows,
  screenBoxOf,
  shiftBetween,
  unlike,
  wentBack,
  withoutMotion
} from '../../../rigs/app/pageKeyboard'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import { endFacts } from '../../../rigs/app-shell/listEndLogic'
import { findById } from '../../../rigs/people/addPeopleLogic'
import { barScale } from '../../../rigs/people/pinnedHeadLogic'
import { tapAboveTabBar } from '../../../rigs/platform/existingPlayerNative'
import {
  addNoteType,
  dailyGames,
  insert,
  rows as sqlRows,
  stackSql
} from '../../../rigs/umpires/seed'

/**
 * On an Android phone, whose keyboard covers the page instead of shrinking
 * it, a page's focused field and the line under it stand above the keyboard,
 * and the page returns to its own end once the keyboard has gone.
 *
 * The keyboard's frame is Mason's (`keyboardVisible`), since Android's tree
 * lists no keyboard; how the page got there is read from a recording of the
 * screen, by what the page's own rows did from one frame to the next.
 */

/** The space a field keeps above the keyboard, in rem, less a rounding. */
const ROOM_DP = 47
/** How long the page is left at rest either side of a move. */
const REST_MS = 1500
/**
 * How far, in seconds, a phone's recording may run behind the time it was
 * asked for: its first frame can be drawn that much later. Every mark a move
 * is read from has the page at rest before it for longer than this.
 */
const LATE = 1.2

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

interface Stage {
  ctx: HarnessContext
  m: any
  appId: string
  /** The screen, and hierarchy units per dp. */
  screen: Box
  dp: number
  log: string[]
}

async function nodesOf(m: any): Promise<Node[]> {
  return flatten((await m.hierarchy()) as Node)
}

/** Two reads half a second apart agree: nothing is moving. */
async function settled(m: any): Promise<Node[]> {
  let last = JSON.stringify(await nodesOf(m))
  for (let read = 0; read < 16; read++) {
    await pause(500)
    const now = await nodesOf(m)
    const text = JSON.stringify(now)
    if (text === last) return now
    last = text
  }
  return expect.fail('the screen never settled')
}

async function phoneOf(ctx: HarnessContext): Promise<any> {
  const appId = ctx.app('teamstation-android')
  return await ctx.attach('phone', { platform: 'android', appId })
}

/** The app started again on the phone, attached here if it is not yet. */
async function stageOf(ctx: HarnessContext, attached?: any): Promise<Stage> {
  const appId = ctx.app('teamstation-android')
  const m = attached ?? (await phoneOf(ctx))
  await m.launchApp({ appId })
  const { screenWidth } = (await m.platformInfo()) as { screenWidth?: number }
  const screen = screenBoxOf(await nodesOf(m))
  // Most phones' width, until a page's tab bar gives the phone's own.
  const dp = (screenWidth ?? screen.width) / 411.4
  return { ctx, m, appId, screen, dp, log: [] }
}

async function openPage(stage: Stage, path: string): Promise<void> {
  await openInApp(stage.m, stage.appId, appLink(path))
  // Phones are 360 to 412 dp wide: the bar's height tells which.
  for (let wait = 0; wait < 60; wait++) {
    const dp = barScale(await nodesOf(stage.m))
    if (dp != null) {
      stage.dp = dp
      stage.log.push(`${dp} units per dp, ${stage.screen.width / dp} dp wide`)
      return
    }
    await pause(500)
  }
  expect.fail(`no tab bar on ${path}`)
}

const at = (x: number, y: number): string => `${Math.round(x)},${Math.round(y)}`

async function tapBox(m: any, box: Box): Promise<void> {
  await m.tapOn({ point: at(box.x + box.width / 2, box.y + box.height / 2) })
}

/** A slow drag by `dy` dp, up the page when negative, that leaves no fling. */
async function drag(
  stage: Stage,
  dy: number,
  { from = 0.35, x = 0.5, ms = 900 } = {}
): Promise<void> {
  const { m, screen, dp } = stage
  const start = screen.y + screen.height * from
  await m.swipe({
    startX: Math.round(screen.width * x),
    startY: Math.round(start),
    endX: Math.round(screen.width * x),
    endY: Math.round(start + dy * dp),
    duration: ms
  })
}

/** Drags up until the page moves no more. */
async function toPageEnd(stage: Stage): Promise<Node[]> {
  let last = JSON.stringify(await settled(stage.m))
  for (let turn = 0; turn < 20; turn++) {
    await drag(stage, -300, { from: 0.7, ms: 500 })
    const nodes = await settled(stage.m)
    const now = JSON.stringify(nodes)
    if (now === last) return nodes
    last = now
  }
  return expect.fail('the page never came to its end')
}

/** The gap, in dp, between the page's last card and the tab bar. */
const endGap = (stage: Stage, nodes: Node[]): number | undefined =>
  endFacts(nodes, stage.screen.height, stage.dp).gap

/** A page at its own end shows one card margin over the bar. */
function expectAtEnd(stage: Stage, nodes: Node[], what: string): void {
  const gap = endGap(stage, nodes)
  stage.log.push(`${what}: ${gap} dp under the last card`)
  expect(gap, `${what}: the room under the last card`).within(14, 20)
}

/** What the recording of `action` shows, with the moments it marked in it. */
interface Recording {
  pictures: Picture[]
  /** Rows of the picture per unit of the hierarchy. */
  scale: number
  marks: Record<string, number>
}

async function record(
  stage: Stage,
  name: string,
  action: (mark: (name: string) => void) => Promise<void>
): Promise<Recording> {
  const { ctx, m, screen } = stage
  const said: Record<string, number> = {}
  const { file, startedAtMs } = await recordScreen(
    m,
    ctx.runDir,
    name,
    async () => {
      await pause(REST_MS)
      await action(mark => {
        said[mark] = Date.now()
      })
      await pause(REST_MS)
    }
  )
  const { pictures, height } = await picturesOf(file)
  const marks = Object.fromEntries(
    Object.entries(said).map(([mark, ms]) => [mark, (ms - startedAtMs) / 1000])
  )
  stage.log.push(`${name}: ${pictures.length} frames, ${JSON.stringify(marks)}`)
  return { pictures, scale: height / screen.height, marks }
}

/** The frames of the move made between two marks. */
function framesOf(recording: Recording, from: string, to: string): Picture[] {
  const { marks, pictures } = recording
  return between(pictures, Math.max(0, marks[from] - LATE), marks[to])
}

/** The page's rows, from under the header down to `foot`, in the picture. */
function pageRows(stage: Stage, recording: Recording, foot: number): Rows {
  const { screen } = stage
  return {
    top: Math.round((screen.y + screen.height * 0.16) * recording.scale),
    bottom: Math.round((foot - 4 * stage.dp) * recording.scale)
  }
}

/** The page's path between two marks, and that it passed places between. */
function moved(
  stage: Stage,
  recording: Recording,
  rows: Rows,
  from: string,
  to: string,
  what: string,
  slack = 2,
  least = 2
): number[] {
  return movedOver(
    stage,
    framesOf(recording, from, to),
    rows,
    what,
    slack,
    least
  )
}

function movedOver(
  stage: Stage,
  frames: Picture[],
  rows: Rows,
  what: string,
  slack = 2,
  least = 2
): number[] {
  // A page passes a good part of the space in one frame at its fastest: two
  // thirds of it on a 360 dp phone. A step out of reach is read as one that
  // is some rows of the table short.
  const reach = Math.round((rows.bottom - rows.top) * 0.75)
  const path = pathOf(frames, rows, reach)
  const places = placesBetween(path, slack)
  stage.log.push(`${what}: ${path.join(' ')}`)
  const far = path[path.length - 1] - path[0]
  expect(Math.abs(far), `${what}: the page moved`).greaterThan(8)
  expect(places.length, `${what}: places in between`).greaterThanOrEqual(least)
  return path
}

function keep(stage: Stage, name: string): void {
  proveLog(stage.ctx, `${name}.txt`, stage.log.join('\n') + '\n')
}

/** Types `text` where the focus is, a key at a time. */
async function type(m: any, text: string): Promise<void> {
  await m.inputText({ text })
  await pause(500)
}

const NEW_PASSWORD = 'Diamond-Lantern-Ferry'

/** Account, signed in with no password yet, its password form open. */
async function openForm(stage: Stage): Promise<void> {
  const { ctx, m } = stage
  const world = await ctx.fixture('team-with-roster')
  await ctx.signIn('player', m)
  await stackSql(ctx)('UPDATE users SET password_hash = NULL WHERE id = $1', [
    world.accounts.player.userId
  ])
  await openPage(stage, 'account')
  await m.scrollUntilVisible({
    element: { text: 'Set password' },
    direction: 'DOWN'
  })
  await m.tapOn({ text: 'Set password' })
  await m.scrollUntilVisible({
    element: { text: 'Confirm new password' },
    direction: 'DOWN'
  })
}

/** Confirm new password and the line under it, both clear of the keyboard. */
async function expectConfirmClear(
  stage: Stage,
  what: string,
  shot: string
): Promise<Box> {
  const { ctx, m } = stage
  const keyboard = await keyboardFrame(m)
  await prove(ctx, m, shot)
  const nodes = await nodesOf(m)
  const confirm = fieldsOf(nodes).at(-1)
  const match = named(nodes, '✓ Passwords match')
  stage.log.push(
    `${what}: keyboard ${JSON.stringify(keyboard)}, Confirm ${JSON.stringify(confirm)}, match line ${JSON.stringify(match)}`
  )
  expect(match, `${what}: the match line is on screen`).not.equals(undefined)
  expect(clearOf(match!, keyboard), `${what}: the match line is clear`).equals(
    true
  )
  expect(confirm, `${what}: Confirm is on screen`).not.equals(undefined)
  expect(clearOf(confirm!, keyboard), `${what}: Confirm is clear`).equals(true)
  return keyboard
}

/** Puts Confirm new password low on the screen, just over the tab bar. */
async function confirmLow(stage: Stage): Promise<Box> {
  const { m, screen, dp } = stage
  const target = screen.y + screen.height - 150 * dp
  for (let turn = 0; turn < 6; turn++) {
    const box = fieldsOf(await settled(m)).at(-1)!
    const by = (target - box.y - box.height) / dp
    if (Math.abs(by) <= 30) return box
    const dy = Math.max(-300, Math.min(300, by))
    await drag(stage, dy, { from: dy > 0 ? 0.3 : 0.7 })
  }
  return expect.fail('Confirm new password never came low on the screen')
}

/**
 * Both passwords typed, Confirm reached from the first by Tab; then the
 * keyboard put away and the page dragged, so Confirm stands low again.
 */
async function confirmByTab(stage: Stage, shot: string): Promise<Box> {
  const { m } = stage
  await tapAboveTabBar(m, 'New password')
  await keyboardFrame(m)
  await type(m, NEW_PASSWORD)
  // The next field, behind the keyboard: the keyboard's own way to it,
  // which leaves the keyboard up, past the first one's Clear.
  await m.pressKey({ key: 'tab' })
  await m.pressKey({ key: 'tab' })
  await pause(REST_MS)
  await type(m, NEW_PASSWORD)
  await pause(REST_MS)
  await expectConfirmClear(stage, 'with it up', shot)
  await m.back()
  await keyboardGone(m)
  return await confirmLow(stage)
}

async function lastField(ctx: HarnessContext): Promise<void> {
  const stage = await stageOf(ctx)
  const { m } = stage
  await openForm(stage)
  let keyboard: Box | undefined
  try {
    const low = await confirmByTab(stage, 'last-field-next.png')
    const recording = await record(stage, 'account-last-field', async mark => {
      mark('before')
      await tapBox(m, low)
      await keyboardFrame(m)
      await pause(REST_MS)
      keyboard = await expectConfirmClear(stage, 'tapped', 'last-field.png')
      mark('raised')
      await drag(stage, -60)
      await keyboardGone(m)
      await toPageEnd(stage)
    })
    // The page has no room left over under its last card.
    expectAtEnd(stage, await settled(m), 'after the drag')
    const rows = pageRows(stage, recording, keyboard!.y)
    moved(stage, recording, rows, 'before', 'raised', 'the way up')
    await ctx.checkpoint('back-at-end', { expect: [{ text: 'Account' }] })
  } finally {
    keep(stage, 'last-field')
  }
}

/** The signed-out app's sign-in card, asking for a password. */
async function openCard(stage: Stage): Promise<void> {
  const { m } = stage
  await m.assertVisible({ text: 'Sign in to TeamStation', timeout: 30000 })
  await m.tapOn({ text: 'Use a password instead' })
  await m.assertVisible({ text: 'Use a sign-in code', timeout: 15000 })
  await settled(m)
}

/** The card's title and its last button: what must be centred. */
function cardOf(nodes: Node[]): { top: number; bottom: number } {
  const title = named(nodes, 'Sign in to TeamStation')
  const last = named(nodes, 'Discover leagues, divisions and teams')
  const foot = last ?? named(nodes, 'Use a sign-in code')
  if (title == null) throw new Error('the sign-in card is not on screen')
  return {
    top: title.y,
    bottom: foot == null ? Infinity : foot.y + foot.height
  }
}

async function signInCard(ctx: HarnessContext): Promise<void> {
  const stage = await stageOf(ctx)
  const { m } = stage
  await openCard(stage)
  const rest = cardOf(await nodesOf(m))
  // Where the page ends before any keyboard: the same place as at rest unless
  // the card is too tall for the phone's page, which then scrolls.
  const end = cardOf(await toPageEnd(stage))
  for (let turn = 0; turn < 2; turn++)
    await drag(stage, 300, { from: 0.4, ms: 500 })
  const top = cardOf(await settled(m))
  stage.log.push(
    `at rest ${JSON.stringify(rest)}, at the page's end ${JSON.stringify(end)}, dragged back ${JSON.stringify(top)}`
  )
  let keyboard: Box | undefined
  try {
    const recording = await record(stage, 'sign-in-card', async mark => {
      mark('before')
      await tapBox(m, fieldsOf(await nodesOf(m))[1])
      keyboard = await keyboardFrame(m)
      await pause(REST_MS)
      mark('raised')
      await prove(ctx, m, 'sign-in-card.png')
      const nodes = await settled(m)
      const field = fieldsOf(nodes).at(-1)!
      const raised = cardOf(nodes)
      stage.log.push(
        `keyboard ${JSON.stringify(keyboard)}, Password ${JSON.stringify(field)}, card ${JSON.stringify(rest)} then ${JSON.stringify(raised)}`
      )
      expect(clearOf(field, keyboard), 'Password is clear').equals(true)
      expect(raised.top, 'the card rose').lessThan(rest.top)
      mark('closing')
      await m.back()
      await keyboardGone(m)
      await pause(REST_MS)
      mark('after')
    })
    const back = cardOf(await settled(m))
    const endAfter = cardOf(await toPageEnd(stage))
    stage.log.push(
      `after Back ${JSON.stringify(back)}, then at the page's end ${JSON.stringify(endAfter)}`
    )
    expect(
      Math.abs(endAfter.top - end.top),
      'the keyboard leaves no room under the page'
    ).lessThanOrEqual(2 * stage.dp)
    // A page that scrolls keeps the scroll its field needed, up to its end.
    expect(
      Math.min(Math.abs(back.top - rest.top), Math.abs(back.top - end.top)),
      'the card is back where it stood, or at the end the page had before'
    ).lessThanOrEqual(2 * stage.dp)
    const rows = pageRows(stage, recording, keyboard!.y)
    const up = moved(stage, recording, rows, 'before', 'raised', 'the way up')
    // On a short phone the page comes down by some 25 dp in 180 ms, easing
    // out: of a recording's 15 frames a second one or two fall in it, the
    // last a pixel from its end. A jump has none.
    const down = moved(
      stage,
      recording,
      rows,
      'closing',
      'after',
      'back down',
      0,
      1
    )
    expect(wentBack(up, 1), 'the card only rises').lessThanOrEqual(4)
    expect(wentBack(down, -1), 'the card only falls').lessThanOrEqual(4)
    await ctx.checkpoint('card-returned', {
      expect: [{ text: 'Sign in to TeamStation' }]
    })
  } finally {
    keep(stage, 'sign-in-card')
  }
}

const STACK = 'umpire-sticky-stack'
const byId = (nodes: Node[], id: string): Box | undefined =>
  boxOf(nodes.find(node => node.id === id && boxOf(node) != null))

interface Note {
  world: FixtureManifest
  game: string
  type: string
}

/**
 * The umpires' schedule at its end, its last game's note cell on show: cut
 * short by the table's side, or `whole`.
 */
async function openLastNote(stage: Stage, whole = false): Promise<Note> {
  const { ctx, m, screen } = stage
  const world = await ctx.fixture('umpire-league')
  const sql = stackSql(ctx)
  const type = await addNoteType(sql, world, 'Uniform', 0)
  // A page long enough that its last game stands at the page's end with the
  // heads pinned.
  const games = await dailyGames(sql, world, 14)
  const game = games[games.length - 1]
  // Words of its own in each row, so a recording tells them apart in any of
  // the columns: opening a note moves the table sideways.
  const words = 'demo navy plate field bring stripes early gate'.split(' ')
  for (const [n, id] of games.entries())
    await sql('update games set notes = $2 where id = $1', [
      id,
      [0, 3, 5].map(by => words[(n * (by + 1) + by) % words.length]).join(' ')
    ])
  for (const [n, other] of games.slice(0, -1).entries())
    await insert(sql, 'game_umpire_notes', {
      game_id: other,
      note_type_id: type,
      value: `${n * 7} ${'demo navy plate field'.slice(n, n + 3 + ((n * 5) % 8)).trim()}`
    })
  await ctx.signIn('ada', m)
  await openPage(stage, `umpires/${world.ids.league}`)
  await m.assertVisible({ id: STACK, timeout: 30000 })
  await toPageEnd(stage)
  // Sideways to the notes, which stand after the umpires' columns.
  for (let swipe = 0, wide = 0; ; swipe++) {
    const cell = byId(await settled(m), `umpire-note-${game}-${type}`)
    // Android's tree cuts a cell to the part that shows.
    if (
      cell != null &&
      cell.width > screen.width * 0.2 &&
      cell.x > screen.width * 0.15 &&
      (!whole || cell.width === wide)
    )
      break
    wide = cell?.width ?? 0
    if (swipe === 8) throw new Error('no note cell on screen')
    await m.swipe({ start: '80%, 60%', end: '35%, 60%', duration: 700 })
  }
  return { world, game, type }
}

/** Opens the last note, types in it, and drags the page to save it. */
async function writeNote(
  stage: Stage,
  note: Note,
  mark: (name: string) => void
): Promise<{ keyboard: Box; heads: Box }> {
  const { ctx, m } = stage
  const heads = byId(await nodesOf(m), STACK)!
  mark('before')
  await tapBox(
    m,
    byId(await nodesOf(m), `umpire-note-${note.game}-${note.type}`)!
  )
  const keyboard = await keyboardFrame(m)
  await pause(REST_MS)
  mark('raised')
  await prove(ctx, m, 'sticky-note.png')
  const nodes = await settled(m)
  const input = byId(nodes, `umpire-note-input-${note.game}-${note.type}`)
  const pinned = byId(nodes, STACK)!
  stage.log.push(
    `keyboard ${JSON.stringify(keyboard)}, note ${JSON.stringify(input)}, heads ${JSON.stringify(heads)} then ${JSON.stringify(pinned)}`
  )
  expect(input, 'the note is open').not.equals(undefined)
  expect(clearOf(input!, keyboard), 'the note is clear').equals(true)
  // The table's side cuts none of it off, though it cut the cell tapped.
  expect(input!.width, 'the whole note shows').greaterThan(
    stage.screen.width * 0.3
  )
  expect(Math.abs(pinned.y - heads.y), 'the heads stay').lessThanOrEqual(2)
  await type(m, 'Demo stripes')
  await pause(REST_MS)
  mark('dragging')
  // Down the page: a finger still going up as the page comes to its end
  // stretches it, heads and all, which is Android's own overscroll.
  await drag(stage, 40, { ms: 1600 })
  await keyboardGone(m)
  await pause(REST_MS)
  mark('after')
  return { keyboard, heads }
}

/** The note as the server holds it. */
async function expectSaved(stage: Stage, note: Note): Promise<void> {
  const { ctx } = stage
  const sql = stackSql(ctx)
  await ctx.checkpoint('note-saved', {
    expect: [{ id: STACK }],
    readBack: async () => {
      let value: unknown
      for (let wait = 0; wait < 20 && value !== 'Demo stripes'; wait++) {
        const held = await sqlRows(
          sql,
          'select value from game_umpire_notes where game_id = $1 and note_type_id = $2',
          [note.game, note.type]
        )
        value = held[0]?.value
        if (value !== 'Demo stripes') await pause(500)
      }
      expect(value, 'the drag saved the note').equals('Demo stripes')
    }
  })
}

/** The column labels, at the foot of the pinned heads: they go sideways with the table. */
function labelRows(recording: Recording, heads: Box): Rows {
  return {
    top: Math.round((heads.y + heads.height * 0.65) * recording.scale),
    bottom: Math.round((heads.y + heads.height * 0.95) * recording.scale)
  }
}

/**
 * The pills alone, of the pinned heads: the column labels under them go
 * sideways with the table as a note opens.
 */
function pillRows(recording: Recording, heads: Box): Rows {
  return {
    top: Math.round(heads.y * recording.scale),
    bottom: Math.round((heads.y + heads.height * 0.5) * recording.scale)
  }
}

async function stickyNote(ctx: HarnessContext): Promise<void> {
  const stage = await stageOf(ctx)
  const note = await openLastNote(stage, true)
  let read: { keyboard: Box; heads: Box } | undefined
  try {
    const recording = await record(stage, 'umpire-note', async mark => {
      read = await writeNote(stage, note, mark)
    })
    // The finger took the page a little up from its end, never past it, and
    // no room is left under that end.
    const left = endGap(stage, await settled(stage.m))
    stage.log.push(`after the drag: ${left} dp under the last card`)
    expect(left, 'no room left under the page').lessThanOrEqual(20)
    expectAtEnd(stage, await toPageEnd(stage), 'at the page’s end')
    const { keyboard, heads } = read!
    const rows = {
      ...pageRows(stage, recording, keyboard.y),
      top: Math.round((heads.y + heads.height + 2) * recording.scale)
    }
    const pills = pillRows(recording, heads)
    const first = recording.pictures[0]
    const pinned = recording.pictures.map(picture =>
      shiftBetween(
        first,
        picture,
        pills,
        Math.round((pills.bottom - pills.top) / 2)
      )
    )
    stage.log.push(`the heads: ${pinned.join(' ')}`)
    await expectSaved(stage, note)
    expect(
      Math.max(...pinned) - Math.min(...pinned),
      'the heads at one place in every frame'
    ).lessThanOrEqual(3)
    // The whole cell showed, so the table has nowhere to go as the note opens.
    const labels = labelRows(recording, heads)
    const sideways = Math.max(
      ...framesOf(recording, 'before', 'raised').map(frame =>
        unlike(first, frame, labels)
      )
    )
    stage.log.push(`the column labels change by at most ${sideways} levels`)
    expect(sideways, 'the table stays where it is').lessThan(3)
    const up = moved(stage, recording, rows, 'before', 'raised', 'the way up')
    moved(stage, recording, rows, 'dragging', 'after', 'the way down')
    expect(wentBack(up, 1), 'the page only rises').lessThanOrEqual(4)
  } finally {
    keep(stage, 'sticky-note')
  }
}

/**
 * A player's Settings as their coach, at the page's end: its last field, the
 * guardian invitation's e-mail.
 */
async function openInvitation(stage: Stage): Promise<Box> {
  const { ctx, m } = stage
  const world = await ctx.fixture('guardians')
  await ctx.signIn('teamCoach', m)
  await openPage(
    stage,
    `players/${world.ids.cody}?onTeam=${world.ids.teamA}&tab=settings`
  )
  await m.assertVisible({ text: 'Settings', timeout: 30000 })
  await m
    .scrollUntilVisible({
      element: { text: 'Send invitation' },
      direction: 'DOWN'
    })
    .catch(() => undefined)
  const rest = await toPageEnd(stage)
  expectAtEnd(stage, rest, 'before')
  return fieldsOf(rest).at(-1)!
}

async function pinnedSettings(ctx: HarnessContext): Promise<void> {
  const stage = await stageOf(ctx)
  const { m } = stage
  const low = await openInvitation(stage)
  const { dp } = stage
  let keyboard: Box | undefined
  try {
    const recording = await record(stage, 'player-settings', async mark => {
      mark('before')
      await tapBox(m, low)
      keyboard = await keyboardFrame(m)
      await pause(REST_MS)
      mark('raised')
      await prove(ctx, m, 'pinned-settings.png')
      const nodes = await settled(m)
      const field = fieldsOf(nodes).at(-1)!
      const past = (low.y - field.y) / dp
      stage.log.push(
        `keyboard ${JSON.stringify(keyboard)}, field ${JSON.stringify(low)} then ${JSON.stringify(field)}, ${past} dp past the page's end`
      )
      expect(clearOf(field, keyboard), 'the field is clear').equals(true)
      // Past its normal end: without this nothing below proves the head.
      expect(past, 'the page is past its end').greaterThan(24)
      await type(m, 'demo')
      mark('closing')
      await m.back()
      await keyboardGone(m)
      await pause(REST_MS)
      mark('after')
    })
    const after = await settled(m)
    expectAtEnd(stage, after, 'after Back')
    await pause(1000)
    expect(
      JSON.stringify(await nodesOf(m)),
      'the page has not moved a second later'
    ).equals(JSON.stringify(after))
    const rows = pageRows(stage, recording, keyboard!.y)
    moved(stage, recording, rows, 'before', 'raised', 'the way up')
    const down = moved(stage, recording, rows, 'closing', 'after', 'back down')
    expect(wentBack(down, -1), 'the page only comes down').lessThanOrEqual(
      Math.ceil(2 * dp)
    )
    // The pills stay pinned in every frame of it: their rows never change.
    const pill = named(after, 'Videos')!
    const pills = {
      top: Math.round(pill.y * recording.scale),
      bottom: Math.round((pill.y + pill.height) * recording.scale)
    }
    const closing = framesOf(recording, 'closing', 'after')
    const off = closing.map(picture =>
      Number(unlike(closing[0], picture, pills).toFixed(1))
    )
    stage.log.push(`the pills: ${off.join(' ')}`)
    expect(
      Math.max(...off),
      'the pills at one place in every frame'
    ).lessThanOrEqual(2)
    await ctx.checkpoint('settings-at-end', {
      expect: [{ text: 'Invite a guardian' }]
    })
  } finally {
    keep(stage, 'pinned-settings')
  }
}

/**
 * Gboard's emoji key and its panel's ABC key, which are in no tree: how far
 * across the screen, and how far, in dp, above its foot. On a keyboard laid
 * out otherwise the height does not change, and the scenario is blocked.
 */
const EMOJI = { x: 0.3, up: 88 }
const LETTERS = { x: 0.07, up: 76 }

async function keyboardHeight(ctx: HarnessContext): Promise<void> {
  const stage = await stageOf(ctx)
  const { m, screen } = stage
  // The last note has less under it than a taller keyboard adds on any phone,
  // so the page is past its end once the letters are back.
  const note = await openLastNote(stage, true)
  const { dp } = stage
  const cell = byId(await nodesOf(m), `umpire-note-${note.game}-${note.type}`)!
  const inputOf = async (): Promise<Box> => {
    const id = `umpire-note-input-${note.game}-${note.type}`
    const input = byId(await settled(m), id)
    expect(input, 'the note is open').not.equals(undefined)
    return input!
  }
  const press = async (key: { x: number; up: number }): Promise<void> => {
    await m.tapOn({
      point: at(
        screen.x + screen.width * key.x,
        screen.y + screen.height - key.up * dp
      )
    })
  }
  const keyboards: Box[] = []
  const places: number[] = []
  const heights: number[] = []
  try {
    /** The field, still focused, against the keyboard as it is now. */
    const read = async (shot: string): Promise<void> => {
      await pause(REST_MS)
      const keyboard = await keyboardFrame(m)
      const field = await inputOf()
      heights.push(field.height)
      keyboards.push(keyboard)
      places.push(field.y)
      stage.log.push(
        `${shot}: keyboard ${JSON.stringify(keyboard)}, field ${JSON.stringify(field)}`
      )
      await prove(ctx, m, `${shot}.png`)
      expect(clearOf(field, keyboard), `${shot}: the field is clear`).equals(
        true
      )
    }
    const recording = await record(stage, 'keyboard-height', async mark => {
      await tapBox(m, cell)
      await read('letters')
      mark('letters')
      await pause(REST_MS)
      await press(EMOJI)
      await read('emoji')
      mark('emoji')
      await pause(REST_MS)
      if (Math.abs(keyboards[1].height - keyboards[0].height) < 8 * dp) return
      await press(LETTERS)
      await read('letters-again')
      mark('again')
    })
    const [letters, emoji, again] = keyboards
    if (again == null)
      throw new BlockedError(
        `the emoji panel is as high as the letters, ${letters.height}: no change of height to see`
      )
    // The keyboard as it stood would cover the field, or its space, now.
    expect(emoji.y, 'the panel is the taller').lessThan(letters.y)
    expect(
      places[0] + heights[0] + ROOM_DP * dp,
      'the field has to move for the panel'
    ).greaterThan(emoji.y)
    expect(again.y, 'the letters are back').equals(letters.y)
    const heads = byId(await nodesOf(m), STACK)!
    const rows = {
      ...pageRows(stage, recording, emoji.y),
      top: Math.round((heads.y + heads.height + 2) * recording.scale)
    }
    const up = moved(stage, recording, rows, 'letters', 'emoji', 'taller')
    // The page comes down only by what it is past its new end, some 14 dp: a
    // recording has one or two frames of it, as of the sign-in card's.
    const down = moved(
      stage,
      recording,
      rows,
      'emoji',
      'again',
      'shorter',
      0,
      1
    )
    expect(wentBack(up, 1), 'the page only goes up').lessThanOrEqual(4)
    expect(wentBack(down, -1), 'the page only comes down').lessThanOrEqual(4)
    await m.back()
    await keyboardGone(m)
    expectAtEnd(stage, await settled(m), 'after Back')
    await ctx.checkpoint('heights', { expect: [{ id: STACK }] })
  } finally {
    keep(stage, 'keyboard-height')
  }
}

/**
 * Words of unlike lengths and shapes, so that a recording tells each line
 * from the ones by it, however far the page goes from one frame to the next.
 */
const UNLIKE = [
  'demo.stripes.of.navy',
  'gate',
  'umpire.plate',
  'fly',
  'early.bring.field.demo',
  'jumbo.hill',
  'at.bat'
]

interface Emails {
  /** The foot of the page's header. */
  under: number
  /** The field, the tallest on screen. */
  field: () => Promise<Box>
  /** Types so many more numbered lines at the field's end, each `word` or its own. */
  lines: (count: number, word?: string) => Promise<void>
  /** The last line's number. */
  last: () => number
  /**
   * Types on until the field's top is past the window's own, where Android
   * eases the page to an emptied field's cursor.
   */
  pastTop: () => Promise<Box>
}

/** The header's foot: just under the account button at its right. */
function headerFoot(stage: Stage, nodes: Node[]): number {
  const account = boxOf(
    nodes.find(node =>
      (node.accessibilityText ?? node.text ?? '').startsWith('Account, ')
    )
  )
  if (account == null) throw new Error('no account button in the header')
  return account.y + account.height + 2 * stage.dp
}

/** Add People, its E-mail addresses field in the middle of the screen. */
async function openEmails(stage: Stage): Promise<Emails> {
  const { ctx, m } = stage
  const world = await ctx.fixture('add-people')
  await ctx.signIn('leagueAdmin', m)
  await openPage(stage, `groups/team/${world.ids.teamA}/settings/people`)
  await m.assertVisible({ text: 'Add People', timeout: 30000 })
  await m.scrollUntilVisible({
    element: { text: 'E-MAIL ADDRESSES' },
    direction: 'DOWN',
    centerElement: true
  })
  const under = headerFoot(stage, await nodesOf(m))
  let line = 0
  const field = async (): Promise<Box> =>
    fieldsOf(await settled(m)).reduce((a, b) => (b.height > a.height ? b : a))
  const lines = async (count: number, word?: string): Promise<void> => {
    for (let n = 0; n < count; n++) {
      line++
      const own = UNLIKE[line % UNLIKE.length]
      await m.inputText({
        text: word == null ? `${own}${line}` : `${word}${line}`
      })
      await m.pressKey({ key: 'enter' })
    }
    await pause(600)
  }
  return {
    under,
    field,
    lines,
    last: () => line,
    pastTop: async () => {
      for (let turn = 0; turn < 40 && (await field()).y > 0; turn++)
        await lines(1)
      await lines(1)
      return await field()
    }
  }
}

/** The results' panel, or undefined while there is none. */
async function resultsBox(m: any): Promise<Box | undefined> {
  const panel = findById(await m.hierarchy(), 'account-search-results')
  return panel == null ? undefined : boxOf(panel)
}

/** Whether a node says `words`, or starts with them. */
const says = (node: Node, words: string): boolean =>
  (node.accessibilityText ?? '').startsWith(words) ||
  (node.text ?? '').startsWith(words)

/**
 * What Add People brings and takes away as it is filled in: a chosen
 * account, the line of an invalid address, the lines of roles that Admin
 * fixes, and the error and notice of a send the stack refuses. The
 * recordings show each easing in and out.
 */
async function chosenAndSent(
  stage: Stage,
  world: FixtureManifest,
  first: string,
  search: () => Promise<Box>
): Promise<void> {
  const { ctx, m, dp } = stage
  const pill = { text: `Remove ${world.ids.member0Name}` }
  const gone = async (selector: object): Promise<void> => {
    await m.extendedWaitUntil({ notVisible: selector, timeout: 10000 })
  }
  await record(stage, 'chosen-account', async () => {
    await m.tapOn({ text: first })
    await m.assertVisible({ ...pill, timeout: 10000 })
    // The panel keeps its id while it shrinks.
    await gone({ id: 'account-search-results' })
    await pause(REST_MS)
    await prove(ctx, m, 'chosen-account.png')
    const under = boxOf((await nodesOf(m)).find(node => says(node, pill.text)))
    const box = await search()
    expect(under!.y, 'the account stands under the field').gte(
      box.y + box.height
    )
    await m.tapOn(pill)
    await gone(pill)
  })

  const invalid = { text: '.*Invalid addresses: invalid-address.*' }
  const fixed = { text: 'Admins can do all of this' }
  const submit = { id: 'add-people-submit' }
  const address = `refused-${world.nonce}@example.test`
  const refused = { text: `${address}: .*` }
  const notice = { text: 'Added 0, invited 0, 1 failed' }
  const fail = `fail_invite_${world.nonce}`
  const sql = stackSql(ctx)
  // Of this scenario's own address alone.
  await sql(
    `create function ${fail}() returns trigger language plpgsql as $$begin if new.for_email='${address}' then perform pg_sleep(2); raise exception 'Synthetic invitation write failure'; end if; return new; end$$`
  )
  try {
    await sql(
      `create trigger ${fail} before insert on invites for each row execute function ${fail}()`
    )
    await record(stage, 'add-people-messages', async () => {
      const emails = async (): Promise<Box> =>
        fieldsOf(await settled(m)).reduce((a, b) =>
          b.height > a.height ? b : a
        )
      // Near the header first: the line stands under the field and its hint,
      // all of which then show above the keyboard.
      const under = headerFoot(stage, await settled(m))
      for (let turn = 0; turn < 6; turn++) {
        const by = (under + 40 * dp - (await emails()).y) / dp
        if (Math.abs(by) <= 12) break
        await drag(stage, Math.max(-250, Math.min(250, by)), { from: 0.5 })
      }
      await tapBox(m, await emails())
      await keyboardFrame(m)
      await type(m, 'invalid-address')
      await m.assertVisible({ ...invalid, timeout: 10000 })
      await pause(REST_MS)
      await prove(ctx, m, 'invalid-address.png')
      await m.eraseText({ characters: 'invalid-address'.length })
      await gone(invalid)
      await type(m, address)
      await m.back()
      await keyboardGone(m)

      await m.scrollUntilVisible({
        element: { text: 'Team admin' },
        direction: 'DOWN',
        centerElement: true
      })
      await m.tapOn({ text: 'Team admin' })
      await m.assertVisible({ ...fixed, timeout: 10000 })
      await pause(REST_MS)
      await prove(ctx, m, 'roles-fixed.png')
      await m.tapOn({ text: 'Team admin' })
      await gone(fixed)

      await m.scrollUntilVisible({ element: submit, direction: 'DOWN' })
      await toPageEnd(stage)
      await m.tapOn(submit)
      await m.assertVisible({ ...refused, timeout: 15000 })
      await m.assertVisible(notice)
      await pause(REST_MS)
      await prove(ctx, m, 'send-refused.png')
      await toPageEnd(stage)
      await m.tapOn(submit)
      // Gone while the stack still holds its answer back.
      await pause(700)
      const waiting = await nodesOf(m)
      for (const text of [notice.text, `${address}: `])
        expect(
          waiting.some(node => says(node, text)),
          `${text} while the next send runs`
        ).equals(false)
      await m.assertVisible({ ...refused, timeout: 15000 })
      await m.assertVisible(notice)
      // No checkpoint here: it fails on any 500, and both sends got one.
      await m.assertVisible(submit)
    })
  } finally {
    await sql(`drop trigger if exists ${fail} on invites`)
    await sql(`drop function ${fail}()`)
  }
}

/**
 * Add People's results come up at their field's foot for a tap in the field
 * with text in it: with the page moving the field clear of the header, and
 * with the keyboard put away by Back, which leaves the field in focus.
 */
async function searchResults(ctx: HarnessContext): Promise<void> {
  const stage = await stageOf(ctx)
  const { m } = stage
  const world = await ctx.fixture('add-people')
  const first = `Select ${world.ids.member0Name}`
  await ctx.signIn('leagueAdmin', m)
  await openPage(stage, `groups/team/${world.ids.teamA}/settings/people`)
  await m.assertVisible({ text: 'Add People', timeout: 30000 })
  const { dp } = stage
  const under = headerFoot(stage, await settled(m))
  /** The search is the page's first field. */
  const field = async (): Promise<Box> => fieldsOf(await settled(m))[0]
  const expectAtFoot = async (what: string, shot: string): Promise<void> => {
    const keyboard = await keyboardFrame(m)
    await pause(REST_MS)
    await prove(ctx, m, shot)
    const box = await field()
    const panel = await resultsBox(m)
    stage.log.push(
      `${what}: field ${JSON.stringify(box)}, results ${JSON.stringify(panel)}, keyboard ${JSON.stringify(keyboard)}`
    )
    expect(box.y, `${what}: the field is under the header`).gte(under - 4 * dp)
    expect(panel, `${what}: the results are up`).not.equals(undefined)
    expect(
      Math.abs(panel!.y - box.y - box.height),
      `${what}: the results stand at the field's foot`
    ).lessThanOrEqual(3 * dp)
    expect(clearOf(panel!, keyboard), `${what}: and over the keyboard`).equals(
      true
    )
    await m.assertVisible({ text: first, timeout: 15000 })
  }
  try {
    await record(stage, 'search-results', async () => {
      await tapBox(m, await field())
      await keyboardFrame(m)
      await type(m, world.ids.memberSearch)
      await m.assertVisible({ text: first, timeout: 15000 })
      await m.tapOn({ text: 'Close account results' })
      // Half of the field behind the header, the drag having taken the focus.
      let box = await field()
      for (let turn = 0; turn < 8; turn++) {
        const by = (under - 24 * dp - box.y) / dp
        if (Math.abs(by) <= 8) break
        await drag(stage, Math.max(-250, Math.min(250, by)), { from: 0.5 })
        box = await field()
      }
      expect(box.y, 'the field is partly behind the header').lessThan(under)
      const foot = box.y + box.height
      expect(foot, 'and partly in sight').greaterThan(under + 12 * dp)
      await m.tapOn({ point: at(box.x + 100 * dp, (under + foot) / 2) })
      await expectAtFoot('a tap that moves the page', 'search-results.png')

      await m.back()
      await keyboardGone(m)
      await pause(REST_MS)
      expect(await resultsBox(m), 'gone with the keyboard').equals(undefined)
      await tapBox(m, await field())
      await expectAtFoot('a tap after Back', 'search-results-back.png')
    })
    await ctx.checkpoint('results-at-field', {
      expect: [{ text: first }, { id: 'account-search-results' }]
    })
    await chosenAndSent(stage, world, first, field)
  } finally {
    keep(stage, 'search-results')
  }
}

/** Lines enough for a field taller than any phone's page. */
const TALL_LINES = 46

/**
 * A line tapped in a field taller than the page, clear of the header and of
 * the keyboard: nothing moves, and what is typed there shows.
 */
async function tallField(ctx: HarnessContext): Promise<void> {
  const stage = await stageOf(ctx)
  const { m } = stage
  const { under, field, lines } = await openEmails(stage)
  const { dp } = stage
  try {
    const empty = await field()
    await m.tapOn({ point: at(empty.x + 60 * dp, empty.y + 24 * dp) })
    await keyboardFrame(m)
    await lines(TALL_LINES, 'demo')
    await m.back()
    await keyboardGone(m)
    let rest = await field()
    for (let turn = 0; turn < 20 && rest.y < under + 40 * dp; turn++) {
      await drag(stage, 150, { from: 0.25, x: 0.97 })
      rest = await field()
    }
    expect(rest.y, 'the field’s top and its label show').greaterThan(
      under + 40 * dp - 1
    )
    // Its fourth line or so, "demo4".
    const line = rest.y + (12 + 24 * 3.5) * dp
    let keyboard: Box | undefined
    const recording = await record(stage, 'tall-field', async mark => {
      mark('before')
      await m.tapOn({ point: at(rest.x + 100 * dp, line) })
      keyboard = await keyboardFrame(m)
      await pause(REST_MS)
      mark('tapped')
    })
    await prove(ctx, m, 'tall-field-tapped.png')
    const tapped = await field()
    stage.log.push(
      `field ${JSON.stringify(rest)}, tapped at ${line}, keyboard ${JSON.stringify(keyboard)}, then ${JSON.stringify(tapped)}`
    )
    expect(
      clearOf({ ...rest, y: line, height: 12 * dp }, keyboard!, ROOM_DP * dp),
      'the line tapped was clear'
    ).equals(true)
    const rows = pageRows(stage, recording, keyboard!.y)
    const path = pathOf(
      framesOf(recording, 'before', 'tapped'),
      rows,
      Math.round((rows.bottom - rows.top) * 0.6)
    )
    stage.log.push(`the tap: ${path.join(' ')}`)
    expect(
      Math.max(...path.map(Math.abs)),
      'the page stays in every frame'
    ).lessThanOrEqual(4)
    expect(
      Math.abs(tapped.y - rest.y),
      'the line stays where it was tapped'
    ).lessThanOrEqual(2 * dp)
    // As keys, where the cursor is.
    await m.inputText({ text: 'zzz', keyPress: true })
    await pause(600)
    await prove(ctx, m, 'tall-field-typed.png')
    const typed = await field()
    expect(Math.abs(typed.y - rest.y), 'typing moves nothing').lessThanOrEqual(
      2 * dp
    )
    await m.pressKey({ key: 'enter' })
    await pause(600)
    const entered = await field()
    stage.log.push(`after Enter: ${JSON.stringify(entered)}`)
    // By the shape of its lines: a phone's keyboard can put a word it has
    // learned, "demo19", for the one typed.
    const text = (await nodesOf(m)).find(node =>
      /^(demo\d+\n){2}/.test(node.text ?? '')
    )?.text
    const typedIn = text?.split('\n').findIndex(one => /^demo\d+z/.test(one))
    // A line is 20 to 24 dp tall, by the phone's font.
    expect(typedIn, 'typed in the line tapped').within(2, 4)
    expect(entered.y, 'its first line shows').greaterThan(under)
    expect(
      entered.y + (12 + 24 * (typedIn! + 2)) * dp,
      'and the new one is over the keyboard'
    ).lessThan(keyboard!.y)
    await ctx.checkpoint('typed-in-tall-field', {
      expect: [{ text: 'E-MAIL ADDRESSES' }]
    })
  } finally {
    keep(stage, 'tall-field')
  }
}

async function growingField(ctx: HarnessContext): Promise<void> {
  const stage = await stageOf(ctx)
  const { m, screen } = stage
  const { under, field, lines, last, pastTop } = await openEmails(stage)
  const { dp } = stage
  let keyboard: Box | undefined
  /** The field's top at first, and after each line added. */
  const tops: number[] = []
  try {
    const recording = await record(stage, 'growing-field', async mark => {
      const empty = await field()
      await m.tapOn({ point: at(empty.x + 60 * dp, empty.y + 24 * dp) })
      const kb = await keyboardFrame(m)
      keyboard = kb
      const space = kb.y - under
      await pause(REST_MS)
      mark('typing')
      // Until the field's foot has reached the space kept, then line by line.
      let now = await field()
      tops.push(now.y)
      mark('line0')
      for (let turn = 0; turn < 30 && now.height < space; turn++) {
        await lines(1)
        now = await field()
        tops.push(now.y)
        mark(`line${tops.length - 1}`)
        stage.log.push(`line ${last()}: ${JSON.stringify(now)}`)
        expect(clearOf(now, kb), `line ${last()}: the foot is clear`).equals(
          true
        )
      }
      mark('tall')
      expect(now.height, 'the field is taller than the space').gte(space)
      await prove(ctx, m, 'growing-field-tall.png')

      // Back to its first lines, and the second tapped.
      for (let turn = 0; turn < 12 && now.y < under; turn++) {
        await drag(stage, 150, { from: 0.25, x: 0.97 })
        now = await field()
      }
      const second = now.y + (12 + 24 * 1.5) * dp
      await m.tapOn({ point: at(now.x + 60 * dp, second) })
      const again = await keyboardFrame(m)
      await pause(REST_MS)
      let held = await field()
      stage.log.push(`second line tapped at ${second}: ${JSON.stringify(held)}`)
      expect(held.y + 48 * dp, 'the tapped line shows').within(under, again.y)
      expect(clearOf(held, again), 'the foot stays below').equals(false)
      // Keys, not `inputText`, which empties a field whose cursor is not at
      // its end.
      for (let n = 0; n < 2; n++) await m.pressKey({ key: 'enter' })
      await pause(600)
      const grown = await field()
      expect(grown.height, 'two lines longer').greaterThan(
        held.height + 40 * dp
      )
      held = grown
      expect(held.y + 96 * dp, 'the typed lines show').within(under, again.y)
      expect(clearOf(held, again), 'the page stays by them').equals(false)
      await prove(ctx, m, 'growing-field-second-line.png')

      // The field's last line tapped, and lines deleted from there.
      for (let turn = 0; turn < 12; turn++) {
        now = await field()
        if (now.y + now.height < screen.y + screen.height * 0.6) break
        await drag(stage, -150, { from: 0.55, x: 0.97 })
      }
      await m.tapOn({
        point: at(now.x + 60 * dp, now.y + now.height - 24 * dp)
      })
      await keyboardFrame(m)
      await pause(REST_MS)
      now = await field()
      stage.log.push(`last line tapped: ${JSON.stringify(now)}`)
      expect(now.y, 'the field’s top is behind the header').lessThan(under)
      mark('deleting')
      for (let turn = 0; turn < 40; turn++) {
        // Keys, not `eraseText`, which empties the field and types what is
        // left of it.
        for (let key = 0; key < 7; key++) await m.pressKey({ key: 'backspace' })
        now = await field()
        if (now.height + ROOM_DP * dp <= space && now.y >= under) break
      }
      await pause(REST_MS)
      mark('deleted')
      now = await field()
      stage.log.push(`deleted: ${JSON.stringify(now)}`)
      expect(now.y, 'the first line shows').greaterThanOrEqual(under - 2 * dp)
      expect(clearOf(now, kb), 'and the foot').equals(true)

      // Too tall once more, then cleared with the keyboard up.
      now = await pastTop()
      expect(now.y, 'the top is behind the header again').lessThan(under)
      await pause(REST_MS)
      mark('clearing')
      await m.tapOn({ text: 'Clear E-mail addresses' })
      await pause(REST_MS)
      mark('cleared')
      now = await field()
      stage.log.push(`cleared: ${JSON.stringify(now)}`)
      expect(now.y, 'the empty field shows').greaterThanOrEqual(under - 2 * dp)
      expect(clearOf(now, kb), 'all of it').equals(true)
      await prove(ctx, m, 'growing-field-cleared.png')
      await type(m, 'demo')
    })
    const rows = pageRows(stage, recording, keyboard!.y)
    // The page's own way up, a line at a time, by what stands above the field
    // for as long as any of it shows. The field's text is no guide: Android
    // scrolls it inside the field for a frame before the field grows.
    let read = 0
    for (const [n, top] of tops.entries()) {
      if (n === 0) continue
      const above = {
        top: rows.top,
        bottom: Math.round((top - 2 * dp) * recording.scale)
      }
      if (above.bottom - above.top < 40 * dp * recording.scale) break
      const path = pathOf(
        framesOf(recording, `line${n - 1}`, `line${n}`),
        above,
        Math.round((above.bottom - above.top) * 0.6)
      )
      const went = path[path.length - 1]
      stage.log.push(`growing, line ${n}: ${path.join(' ')}`)
      expect(
        wentBack(path, 1),
        `line ${n}: the page only moves up`
      ).lessThanOrEqual(Math.ceil(2 * dp))
      if (went > 8) read++
    }
    expect(read, 'lines that moved the page').greaterThan(4)
    // What is under the field goes up as its lines go; then the page itself
    // comes down, which is read from the highest place on.
    const shorter = framesOf(recording, 'deleting', 'deleted')
    const deleting = pathOf(
      shorter,
      rows,
      Math.round((rows.bottom - rows.top) * 0.6)
    )
    movedOver(
      stage,
      shorter.slice(deleting.lastIndexOf(Math.max(...deleting))),
      rows,
      'lines deleted'
    )
    // Then, with the field short again at once, by how far each frame is from
    // where the page comes to rest.
    const left = leftToGo(framesOf(recording, 'clearing', 'cleared'), rows)
    stage.log.push(`cleared, left to go: ${left.join(' ')}`)
    const onTheWay = new Set(left.filter(rest => Math.abs(rest) > 2 * dp))
    expect(onTheWay.size, 'cleared: places on the way').greaterThanOrEqual(2)
    expect(
      wentBack(left, 1),
      'cleared: the page only comes down'
    ).lessThanOrEqual(Math.ceil(2 * dp))
    await ctx.checkpoint('typed-after-clear', {
      expect: [{ text: 'demo' }]
    })
  } finally {
    keep(stage, 'growing-field')
  }
}

/** Runs `action` in the app started with Remove animations on. */
async function withoutAnimations(
  ctx: HarnessContext,
  action: (stage: Stage) => Promise<void>
): Promise<void> {
  const m = await phoneOf(ctx)
  await withoutMotion(m, async () => {
    await action(await stageOf(ctx, m))
  })
}

/**
 * The page faded out where it was and in where it went over `frames`: it was
 * out when it changed place, and no frame shows it sliding, at any opacity.
 */
function faded(
  stage: Stage,
  frames: Picture[],
  rows: Rows,
  what: string
): void {
  const read = fadeRead(frames, rows)
  stage.log.push(`${what}: ${JSON.stringify(read)}`)
  expect(read.least, `${what}: the page is out as it moves`).lessThan(0.1)
  expect(read.astray, `${what}: frames out of place`).deep.equals([])
}

async function removeAnimations(stage: Stage): Promise<void> {
  const { ctx, m } = stage
  await openForm(stage)
  let keyboard: Box | undefined
  try {
    // The tap asks for the very place the page was given for the Tab.
    const low = await confirmByTab(stage, 'remove-animations-next.png')
    const recording = await record(stage, 'remove-animations', async mark => {
      mark('before')
      await tapBox(m, low)
      await keyboardFrame(m)
      await pause(REST_MS)
      mark('raised')
      keyboard = await expectConfirmClear(
        stage,
        'tapped',
        'remove-animations.png'
      )
      await drag(stage, -60)
      await keyboardGone(m)
      await toPageEnd(stage)
    })
    expectAtEnd(stage, await settled(m), 'after the drag')
    const rows = pageRows(stage, recording, keyboard!.y)
    faded(stage, framesOf(recording, 'before', 'raised'), rows, 'the way up')
    await ctx.checkpoint('faded-back', {
      expect: [{ text: 'Account' }]
    })
  } finally {
    keep(stage, 'remove-animations')
  }
}

/** A field too tall for the space cleared: the page fades to the empty one. */
async function removeAnimationsClear(stage: Stage): Promise<void> {
  const { ctx, m } = stage
  const { under, field, pastTop } = await openEmails(stage)
  const { dp } = stage
  try {
    const empty = await field()
    await m.tapOn({ point: at(empty.x + 60 * dp, empty.y + 24 * dp) })
    const keyboard = await keyboardFrame(m)
    const tall = await pastTop()
    expect(tall.y, 'the top is behind the header').lessThan(under)
    const recording = await record(
      stage,
      'remove-animations-clear',
      async mark => {
        mark('clearing')
        await m.tapOn({ text: 'Clear E-mail addresses' })
        await pause(REST_MS)
        mark('cleared')
      }
    )
    const now = await field()
    stage.log.push(
      `keyboard ${JSON.stringify(keyboard)}, field ${JSON.stringify(tall)}, cleared ${JSON.stringify(now)}`
    )
    await prove(ctx, m, 'remove-animations-clear.png')
    expect(now.y, 'the empty field shows').greaterThanOrEqual(under - 2 * dp)
    expect(clearOf(now, keyboard), 'all of it').equals(true)
    const rows = pageRows(stage, recording, keyboard.y)
    const read = fadeRead(framesOf(recording, 'clearing', 'cleared'), rows)
    stage.log.push(`the clear: ${JSON.stringify(read)}`)
    expect(read.least, 'the page is out as it moves').lessThan(0.1)
    await type(m, 'demo')
    await ctx.checkpoint('typed-after-faded-clear', {
      expect: [{ text: 'demo' }]
    })
  } finally {
    keep(stage, 'remove-animations-clear')
  }
}

async function removeAnimationsHeads(stage: Stage): Promise<void> {
  const note = await openLastNote(stage)
  const { dp } = stage
  try {
    let read: { keyboard: Box; heads: Box } | undefined
    const recording = await record(
      stage,
      'remove-animations-heads',
      async mark => {
        read = await writeNote(stage, note, mark)
      }
    )
    const { keyboard, heads } = read!
    const page = {
      ...pageRows(stage, recording, keyboard.y),
      top: Math.round((heads.y + heads.height + 2) * recording.scale)
    }
    // The cell was cut short, so the table goes sideways too: in the same
    // fade, its column labels with it.
    const up = framesOf(recording, 'before', 'raised')
    faded(stage, up, page, 'the way up')
    faded(stage, up, labelRows(recording, heads), 'the column labels')
    // The finger still has the page as it comes back, so no place is asked.
    const down = fadeRead(framesOf(recording, 'dragging', 'after'), page)
    stage.log.push(`the way down: ${JSON.stringify(down)}`)
    expect(down.least, 'the way down: the page is out').lessThan(0.1)
    // The header's own rows, just over its foot and clear of its title.
    const foot = Math.round(heads.y * recording.scale)
    const strip = {
      top: foot - Math.round(8 * dp * recording.scale),
      bottom: foot - Math.round(3 * dp * recording.scale)
    }
    const read1 = framesOf(recording, 'before', 'after')
    const fill = (picture: Picture): number[] =>
      picture.columns.map(column => column[strip.top])
    // By the pills: the table is all but empty for a frame going sideways.
    const pills = pillRows(recording, heads)
    const whole = contrastOf(read1[0], pills) * 0.5
    const before = fill(read1[0])
    const off = Math.max(
      ...read1.map(picture =>
        Math.max(...fill(picture).map((v, i) => Math.abs(v - before[i])))
      )
    )
    stage.log.push(`the header's fill moves by at most ${off} levels`)
    expect(off, 'the header keeps its fill in every frame').lessThanOrEqual(6)
    const out = read1.filter(picture => contrastOf(picture, pills) < whole)
    const lined = out.filter(({ columns }) => {
      const line = Array.from(columns[3].slice(foot - 4, foot + 4))
      return Math.max(...line) - Math.min(...line) >= 3
    })
    stage.log.push(`${lined.length} of ${out.length} faded frames have a line`)
    expect(lined.length, 'the header’s line while the page is out').equals(
      out.length
    )
    await expectSaved(stage, note)
  } finally {
    keep(stage, 'remove-animations-heads')
  }
}

export default defineHarness({
  id: 'app-shell/keyboard/page-fields',
  title:
    'On an Android phone a page’s focused field stands above the keyboard, and the page returns to its end when the keyboard goes',
  kind: 'e2e',
  covers: [
    'src/app/components/usePageKeyboard.tsx',
    'src/app/components/keyboardGap.ts',
    'src/app/components/fieldPlace.ts',
    'src/app/components/pageFade.ts',
    'src/app/components/Screen.tsx',
    'src/app/components/StickySectionLayout.native.tsx',
    'src/app/components/usePinnedHead.native.ts',
    'src/app/components/pinnedGlass.ts',
    'src/app/components/pinnedHead.ts',
    'src/app/umpires/UmpireScheduleScreen.tsx',
    'src/app/screens/AddPeopleScreen.tsx',
    'src/app/screens/PeopleAccountSearch.tsx'
  ],
  stack: 'isolated',
  fixtures: ['team-with-roster', 'umpire-league', 'guardians', 'add-people'],
  exclusive: false,
  surfaces: {
    'android-app': {
      devices: [{ role: 'phone', needs: ['android-phone'], simulator: 'never' }]
    }
  },
  services: [],
  apps: ['teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  faults: ['api-500', 'api-hang', 'not-saved', 'app-crash'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'last-field': lastField,
    'sign-in-card': signInCard,
    'sticky-note': stickyNote,
    'pinned-settings': pinnedSettings,
    'keyboard-height': keyboardHeight,
    'growing-field': growingField,
    'tall-field': tallField,
    'search-results': searchResults,
    'remove-animations': async ctx => {
      await withoutAnimations(ctx, removeAnimations)
    },
    'remove-animations-clear': async ctx => {
      await withoutAnimations(ctx, removeAnimationsClear)
    },
    'remove-animations-heads': async ctx => {
      await withoutAnimations(ctx, removeAnimationsHeads)
    }
  }
})
