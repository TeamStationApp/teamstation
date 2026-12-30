import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { readTextField } from '../../../core/typeInto'
import { recordScreen } from '../../../core/video'
import {
  appOf,
  type Box,
  boxOf,
  flatten,
  type Node,
  platformOf,
  prove,
  proveLog
} from '../../../rigs/app/keyboardDock'
import {
  iphoneKeyboardTop,
  keyboardGone,
  type Picture,
  picturesOf,
  placesBetween,
  type Rows,
  screenBoxOf
} from '../../../rigs/app/pageKeyboard'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import {
  DELETE_KEY,
  expectAllKept,
  filmBetween,
  firstChange,
  gapsBetween,
  keyPlaces,
  keysOf,
  type Mix,
  mixOf,
  onShowIn,
  partly,
  pathLine,
  pictureAt,
  type Round,
  roundsReport,
  sharesAcross,
  topsOf
} from '../../../rigs/app/typedLetters'
import { assessmentDay } from '../../../rigs/league/assessmentDay'
import { barScale } from '../../../rigs/people/pinnedHeadLogic'
import {
  addNoteType,
  assign,
  dailyGames,
  insert,
  rows as sqlRows,
  type Sql,
  stackSql
} from '../../../rigs/umpires/seed'

/**
 * What a person types into a field that has just opened is what is saved,
 * whole: the umpire note's, which an app started afresh opens in each round,
 * and other fields that take the focus by themselves while they are empty.
 * On Android the letters are key presses, and on an iPhone taps on the
 * keyboard's own keys. Then how a note and its field give way to each other
 * on a phone, by a recording of its screen.
 */

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

interface Stage {
  ctx: HarnessContext
  m: any
  appId: string
  ios: boolean
  /** An iPhone's keys, by the keyboard they are on, once each has been read. */
  keys: Map<Keyboard, Map<string, Box>>
}
type Keyboard = 'letters' | 'digits'

async function stageOf(ctx: HarnessContext): Promise<Stage> {
  const appId = appOf(ctx)
  const platform = platformOf(ctx)
  const m = await ctx.attach('phone', { platform, appId })
  return { ctx, m, appId, ios: platform === 'ios', keys: new Map() }
}

const nodesOf = async (m: any): Promise<Node[]> =>
  flatten((await m.hierarchy()) as Node)

async function tapBox(m: any, box: Box): Promise<void> {
  const x = Math.round(box.x + box.width / 2)
  const y = Math.round(box.y + box.height / 2)
  await m.tapOn({ point: `${x},${y}` })
}

/** Whether the keyboard comes up within `ms`. */
async function keyboardUp(m: any, ms = 8000): Promise<boolean> {
  const until = Date.now() + ms
  for (;;) {
    const answer = await m.keyboardVisible()
    if ((answer.data ?? answer).visible === true) return true
    if (Date.now() > until) return false
    await pause(250)
  }
}

async function needKeyboard(m: any): Promise<void> {
  if (!(await keyboardUp(m))) throw new Error('no keyboard came up')
}

/** Reads the keys of the keyboard an iPhone shows: it takes some seconds. */
async function readKeys({ m, keys }: Stage, keyboard: Keyboard): Promise<void> {
  const places = keyPlaces(await nodesOf(m))
  // Whole, or the keyboard was still on its way up.
  keysOf(places, keyboard === 'digits' ? '0123456789' : LETTERS)
  keys.set(keyboard, places)
}
const LETTERS = 'abcdefghijklmnopqrstuvwxyz'

/** Types `text` where the focus is, a key at a time. */
async function press(
  stage: Stage,
  text: string,
  keyboard: Keyboard = 'letters'
): Promise<void> {
  const { m, ios, keys } = stage
  if (!ios) {
    await m.inputText({ text, keyPress: true })
    return
  }
  if (!keys.has(keyboard)) await readKeys(stage, keyboard)
  for (const box of keysOf(keys.get(keyboard)!, text)) await tapBox(m, box)
}

/** Presses the delete key once, where the focus is. */
async function pressDelete(stage: Stage): Promise<void> {
  const { m, ios, keys } = stage
  if (!ios) {
    await m.pressKey({ key: 'backspace' })
    return
  }
  if (!keys.has('letters')) await readKeys(stage, 'letters')
  const box = keys.get('letters')!.get(DELETE_KEY)
  if (box == null) throw new Error('no delete key on the iPhone’s keyboard')
  await tapBox(m, box)
}

/** The umpires' schedule in an app started afresh. */
async function openSchedule(stage: Stage, league: string): Promise<void> {
  const { m, appId } = stage
  await openInApp(m, appId, appLink(`umpires/${league}`))
  await m.assertVisible({ text: 'Leaderboard', timeout: 30000 })
  await pause(1500)
}

/** Sideways to the table's end, where the notes are. */
async function toNotes(m: any): Promise<void> {
  for (let swipe = 0; swipe < 3; swipe++)
    await m.swipe({ start: '88%, 60%', end: '8%, 60%', duration: 250 })
  await pause(800)
}

const ROUNDS = 12
const WORDS = ['Navyb', 'Hatsd', 'Limeg', 'Keysc']

/** The note as the stack's database holds it, null while there is none. */
async function savedNote(
  sql: Sql,
  game: string,
  type: string
): Promise<string | null> {
  const [row] = await sqlRows(
    sql,
    'select value from game_umpire_notes where game_id = $1 and note_type_id = $2',
    [game, type]
  )
  return (row?.value as string | undefined) ?? null
}

/** Waits until the note reads `wanted`, or answers what it still does. */
async function noteOnceSaved(
  sql: Sql,
  game: string,
  type: string,
  wanted: string
): Promise<string | null> {
  let value = await savedNote(sql, game, type)
  for (let wait = 0; wait < 16 && value !== wanted; wait++) {
    await pause(400)
    value = await savedNote(sql, game, type)
  }
  return value
}

/**
 * Twelve rounds: the app started afresh, the last game's empty note opened by
 * a tap, a word typed once the keyboard is up, and the page dragged to save
 * it. No step reads the whole screen, which takes seconds with this table on
 * it, but the one that finds an iPhone's keys.
 */
async function umpireNote(ctx: HarnessContext): Promise<void> {
  const stage = await stageOf(ctx)
  const { m, ios } = stage
  const world = await ctx.fixture('umpire-league')
  const sql = stackSql(ctx)
  const type = await addNoteType(sql, world, 'Uniform', 0)
  const games = await dailyGames(sql, world, 14)
  const game = games[games.length - 1]
  await ctx.signIn('ada', m)

  /** The note empty and just opened, its keyboard up for a second. */
  const openNote = async (): Promise<void> => {
    await sql(
      'delete from game_umpire_notes where game_id = $1 and note_type_id = $2',
      [game, type]
    )
    await openSchedule(stage, world.ids.league)
    for (let swipe = 0; swipe < 2; swipe++)
      await m.swipe({ start: '50%, 75%', end: '50%, 25%', duration: 250 })
    await toNotes(m)
    await m.tapOn({ id: `umpire-note-${game}-${type}` })
    await needKeyboard(m)
    await pause(1000)
  }

  // Read in an opening of its own, so that every round types at once.
  if (ios)
    for (let turn = 1; stage.keys.size === 0; turn++)
      try {
        await openNote()
        await readKeys(stage, 'letters')
      } catch (error) {
        if (turn === 3) throw error
      }

  const rounds: Round[] = []
  while (rounds.length < ROUNDS) {
    const round = rounds.length + 1
    const typed = WORDS[rounds.length % WORDS.length]
    const began = Date.now()
    let saved: string | null = null
    let broken: string | undefined
    try {
      await openNote()
      await press(stage, typed)
      await pause(500)
      if (round === 1) await prove(ctx, m, 'note-typed.png')
      await m.swipe({ start: '50%, 30%', end: '50%, 38%', duration: 1200 })
      saved = await noteOnceSaved(sql, game, type, typed)
      if (saved !== typed) await prove(ctx, m, `note-lost-${round}.png`)
    } catch (error) {
      broken = String(error).replace(/\s+/g, ' ').slice(0, 300)
      await prove(ctx, m, `note-broken-${round}.png`).catch(() => undefined)
    }
    rounds.push({ typed, saved, ms: Date.now() - began, broken })
    proveLog(ctx, 'typed-letters.txt', roundsReport(rounds))
    // Its steps do not run on this phone: it is given back.
    if (rounds.length === 3 && rounds.every(one => one.broken != null)) break
  }
  expectAllKept(rounds, ROUNDS)
  await ctx.checkpoint('notes-saved-whole', {
    expect: [{ text: 'Leaderboard' }],
    readBack: async () => {
      expect(await savedNote(sql, game, type)).equals(rounds[ROUNDS - 1].typed)
    }
  })
}

const NAMES = ['plate', 'glove', 'mound']

/** What the text fields on the screen hold; on an iPhone, the one named. */
async function fieldTexts({ m, ios }: Stage, name: string): Promise<string[]> {
  // An iPhone's nodes give a field's label for its text.
  if (ios) return [(await readTextField(m, name)) ?? `no field ${name}`]
  return (await nodesOf(m))
    .filter(node => (node.type ?? '').includes('EditText'))
    .map(node => node.text ?? '')
}

/**
 * Taps a dialog's Done. An iPhone's dialog stands above the keyboard and may
 * still be on its way: there Done must be at one place in two reads.
 */
async function tapDone({ m, ios }: Stage): Promise<void> {
  const places = async (): Promise<string> =>
    JSON.stringify(
      (await nodesOf(m)).filter(node => node.text === 'Done').map(boxOf)
    )
  if (ios) {
    let last = await places()
    for (let read = 0; ; read++) {
      await pause(1500)
      const now = await places()
      if (now === last && now !== '[]') break
      if (read === 8) throw new Error('Done never held still')
      last = now
    }
  }
  await m.tapOn({ text: '^Done$' })
}

/**
 * The New API key page's name, three times on a page opened afresh, and an
 * assessment's rating and note, each in a dialog. Android may show a dialog's
 * cursor and no keyboard: that one is then tapped, and its line says so.
 */
async function selfFocusingFields(ctx: HarnessContext): Promise<void> {
  const stage = await stageOf(ctx)
  const { m, ios, appId } = stage
  const world = await ctx.fixture('umpire-league')
  const day = await assessmentDay(ctx, world, 'Saturday tryouts')
  const sql = stackSql(ctx)
  const lines: string[] = []
  const say = (line: string): void => {
    lines.push(line)
    proveLog(ctx, 'self-focusing.txt', lines.join('\n') + '\n')
  }
  await ctx.signIn('uma', m)

  const openKeyPage = async (): Promise<void> => {
    await openInApp(m, appId, appLink('account/api-keys/new'))
    await m.assertVisible({ text: '^Account settings$', timeout: 30000 })
    if (await keyboardUp(m)) return
    say('API key name: keyboard stayed down')
    throw new Error('the API key page raised no keyboard')
  }
  if (ios) {
    await openKeyPage()
    await pause(1000)
    await readKeys(stage, 'letters')
  }
  const names: string[] = []
  for (const name of NAMES) {
    await openKeyPage()
    await press(stage, name)
    await pause(700)
    const held = await fieldTexts(stage, 'Name')
    const read = held.find(text => text === name) ?? held.join(' | ')
    names.push(read)
    say(`API key name: keyboard came up, typed ${name}, read back ${read}`)
    await prove(ctx, m, `api-key-${name}.png`)
  }

  const path = `groups/league/${world.ids.league}/assessments/${day}`
  await openInApp(m, appId, appLink(path))
  await m.tapOn({ text: '^Do player assessments(,.*)?$', timeout: 30000 })
  await m.assertVisible({ text: 'Rating station, Throwing', timeout: 15000 })

  /** Types into a dialog's field, tapped only if no keyboard came up for it. */
  const fill = async (
    what: string,
    text: string,
    field: Record<string, string>,
    keyboard: Keyboard,
    saved: () => Promise<unknown>
  ): Promise<unknown> => {
    const up = await keyboardUp(m)
    if (!up) {
      await m.tapOn(field)
      await needKeyboard(m)
    }
    await press(stage, text, keyboard)
    await pause(500)
    await prove(ctx, m, `${what}.png`)
    await tapDone(stage)
    let read = await saved()
    for (let wait = 0; wait < 20 && read !== text; wait++) {
      await pause(400)
      read = await saved()
    }
    say(
      `${what}: ${up ? 'keyboard came up' : 'keyboard stayed down, field tapped'}, typed ${text}, read back ${String(read)}`
    )
    // The next field's keyboard is not to be taken for this one's.
    await keyboardGone(m)
    return read
  }
  const entry = async (rating: string, column: string): Promise<unknown> => {
    const [row] = await sqlRows(
      sql,
      'select reading::text, note from assessment_entries where assessment_id = $1 and rating_id = $2',
      [day, rating]
    )
    return row?.[column]
  }
  await m.longPressOn({ text: '^N/A$' })
  const rating = await fill(
    'rating',
    '4',
    // An iPhone names an empty field by its label, Android by its hint.
    { text: ios ? '^Enter rating$' : '^N/A$' },
    'digits',
    async () => {
      const reading = await entry('arm', 'reading')
      return reading == null ? undefined : String(Number(reading))
    }
  )
  await m.tapOn({ text: 'Edit Field note for .*' })
  const note = await fill(
    'field-note',
    'Clean',
    { id: 'assessment-note' },
    'letters',
    async () => await entry('note', 'note')
  )
  await ctx.checkpoint('typed-whole', {
    expect: [{ text: 'Rating station, Throwing' }],
    readBack: async () => {
      expect(names, 'the API key names').deep.equals(NAMES)
      expect(rating, 'the rating').equals('4')
      expect(note, 'the field note').equals('Clean')
    }
  })
}

/** About eight lines of a note's column, where a phone sets some 25 letters on each. */
const LONG =
  'Meet at the north gate, wear the navy shirt and bring both ball bags, the spare mask and a brush for the plate, then call the scorer once both of you are at the field'
const OTHER_LONG =
  'Park by the west fence, collect the line up cards from the scorer and check every base before the first pitch, then tell both of the coaches where the bags are kept'
/** Which of the games has the long note; the games by it follow from it. */
const LONG_AT = 8
const SHORT = ['demo', 'navy', 'plate', 'field', 'bring', 'stripes', 'gate']
const shortNote = (n: number): string => `${SHORT[n % SHORT.length]} ${n * 7}`
/** Where the long note's top is put, in dp: a row over it, and rows under it. */
const LONG_TOP = 275
/** The page at rest before a step whose move is read from the recording. */
const REST_MS = 1600
/** For a refresh to be read, drawn and faded in. */
const REFRESH_MS = 5000
/** How far, in seconds, a recording may run behind the time it was asked for. */
const LATE = 1.2
/** The most of a cell that may be neither text in a frame read as a fade. */
const NEITHER = 0.1

interface Notes {
  world: FixtureManifest
  type: string
  games: string[]
}

/**
 * A schedule with a note in every row, each its own words, so that a recording
 * tells the rows apart; the long one, and umpires on three games about it.
 */
async function seedNotes(ctx: HarnessContext): Promise<Notes> {
  const world = await ctx.fixture('umpire-league')
  const sql = stackSql(ctx)
  const type = await addNoteType(sql, world, 'Uniform', 0)
  const games = await dailyGames(sql, world, 24)
  for (const [n, game] of games.entries())
    await insert(sql, 'game_umpire_notes', {
      game_id: game,
      note_type_id: type,
      value: n === LONG_AT ? LONG : shortNote(n)
    })
  const by = world.accounts.ada.userId
  // The last position's column stands beside the notes.
  const slot = `${world.ids.field}:1`
  for (const [n, role] of ['uma', 'lou', 'ada'].entries())
    await assign(
      sql,
      games[LONG_AT - 1 + n],
      slot,
      world.accounts[role].userId,
      by
    )
  return { world, type, games }
}

/** The film of the notes' column, and the times marked in it. */
interface Film {
  pictures: Picture[]
  /** Rows of the picture per unit of the hierarchy. */
  scale: number
  marks: Record<string, number>
  screen: Box
}

const rowsOf = ({ scale, screen }: Film, box: Box, height = Infinity): Rows => {
  const top = Math.round((box.y - screen.y) * scale)
  return { top, bottom: top + Math.round(Math.min(box.height, height) * scale) }
}

/** What an open note's field, `id`, holds. */
async function heldBy({ m, ios }: Stage, id: string): Promise<string> {
  if (ios) {
    // An iPhone's nodes give a field's label for its text.
    const value = await readTextField(m, id)
    if (value == null) throw new Error('no value of the open note to read')
    return value
  }
  const field = (await nodesOf(m)).find(one => one.id === id)
  if (field == null) throw new Error('no open note on the screen')
  // Android lists an empty field by its label.
  const text = field.text ?? ''
  return text.startsWith('Edit Uniform, ') ? '' : text
}

/** Deletes all that an open note's field, `id`, holds. */
async function empty(stage: Stage, id: string): Promise<void> {
  for (let turn = 0; ; turn++) {
    const held = await heldBy(stage, id)
    if (held === '') return
    if (turn === 4) throw new Error(`the note still holds ${held}`)
    // On Android a note opens with its whole text selected, which one key
    // deletes; an iPhone opens it with the cursor at its end. `eraseText`
    // alone has left letters behind on a phone.
    if (turn === 0) await pressDelete(stage)
    else await stage.m.eraseText({ characters: held.length })
  }
}
const shown = ({ pictures, marks }: Film, mark: string): Picture =>
  pictureAt(pictures, marks[mark] - LATE)
const filmed = (
  { pictures, marks }: Film,
  from: string,
  to: string
): Picture[] => filmBetween(pictures, marks[from] - LATE, marks[to] - LATE)

/** A long note, two short ones by it, and a shut one a refresh replaces. */
async function noteCrossing(ctx: HarnessContext): Promise<void> {
  const stage = await stageOf(ctx)
  const { m, ios } = stage
  const { world, type, games } = await seedNotes(ctx)
  const sql = stackSql(ctx)
  const [above, long, second, third, , fifth] = games.slice(LONG_AT - 1)
  const log: string[] = []
  const say = (line: string): void => {
    log.push(line)
    proveLog(ctx, 'note-crossing.txt', log.join('\n') + '\n')
  }
  await ctx.signIn('ada', m)
  await openSchedule(stage, world.ids.league)
  await toNotes(m)
  const first = await nodesOf(m)
  const screen = screenBoxOf(first)
  // An iPhone's hierarchy is in points, and has no capsule to measure.
  const dp = ios ? 1 : barScale(first)
  if (dp == null) throw new Error('no tab bar on the schedule')

  const noteId = (game: string, open: boolean): string =>
    `umpire-note-${open ? 'input-' : ''}${game}-${type}`
  /** A note's box, and whether it is open. */
  const find = (
    nodes: Node[],
    game: string
  ): { box: Box; open: boolean } | undefined => {
    for (const open of [true, false]) {
      const id = noteId(game, open)
      const node = nodes.find(one => one.id === id && boxOf(one) != null)
      if (node != null) return { box: boxOf(node)!, open }
    }
    return undefined
  }
  const boxes = async (): Promise<Record<string, Box>> => {
    const nodes = await nodesOf(m)
    return Object.fromEntries(
      Object.entries({ above, long, second, third, fifth }).map(
        ([name, game]) => {
          const found = find(nodes, game)
          if (found == null) throw new Error(`no ${name} note on the screen`)
          return [name, found.box]
        }
      )
    )
  }
  /** A slow drag by `dy` dp, down the page when negative, with no fling. */
  const drag = async (dy: number, ms = 900): Promise<void> => {
    // On an iPhone by the last column, which has no text: a drag that starts
    // on an open field there could move its caret and not the page.
    const x = Math.round(screen.x + screen.width * (ios ? 0.88 : 0.5))
    const y = screen.y + screen.height * (dy < 0 ? 0.7 : 0.35)
    await m.swipe({
      startX: x,
      startY: Math.round(y),
      endX: x,
      endY: Math.round(y + dy * dp),
      duration: ms
    })
    await pause(700)
  }
  for (let turn = 0; ; turn++) {
    const found = find(await nodesOf(m), long)
    const by = found == null ? -300 : LONG_TOP - (found.box.y - screen.y) / dp
    if (Math.abs(by) <= 20) break
    if (turn === 10) throw new Error('the long note never came to its place')
    await drag(Math.max(-300, Math.min(300, by)))
  }

  /** Opens a note, and answers where it is once its keyboard is up. */
  const open = async (box: Box, game: string): Promise<Node[]> => {
    await tapBox(m, box)
    await pause(700)
    await needKeyboard(m)
    await pause(REST_MS)
    const nodes = await nodesOf(m)
    const opened = find(nodes, game)
    expect(opened?.open, 'the note tapped is open').equals(true)
    if (ios)
      expect(
        opened!.box.y + opened!.box.height,
        'the foot of the open note, over the keyboard'
      ).lessThanOrEqual(iphoneKeyboardTop(nodes) + 1)
    return nodes
  }
  /** Types `text` in place of what an open note holds. */
  const replace = async (game: string, text: string): Promise<void> => {
    await empty(stage, noteId(game, true))
    await press(stage, text)
    await pause(500)
  }
  const rest = await boxes()
  say(`${dp} units per dp; at rest ${JSON.stringify(rest)}`)
  expect(rest.long.height / dp, 'the long note’s height').greaterThan(90)
  const umpires = ['Uma', 'Lou', 'Ada']
  const texts = [OTHER_LONG, 'caps 5', OTHER_LONG]
  const before: Array<Record<string, Box>> = []
  let saving: Record<string, Box> = rest
  const said: Record<string, number> = {}
  const mark = (name: string): void => {
    said[name] = Date.now()
  }
  if (ios) {
    // An iPhone sends its screen only while something reads it and for some
    // seconds after: started cold, the film could begin later than `LATE`.
    await m.startRecording({ path: 'note-crossing-warm-up' })
    await pause(2000)
    await m.stopRecording({ path: 'note-crossing-warm-up' })
  }
  const { file, startedAtMs } = await recordScreen(
    m,
    ctx.runDir,
    'note-crossing-phone',
    async () => {
      await pause(REST_MS)
      mark('long')
      const opened = await open(rest.long, long)
      const gap = (nodes: Node[]): number =>
        find(nodes, second)!.box.y - find(nodes, long)!.box.y
      say(`the row below: ${rest.second.y - rest.long.y}, then ${gap(opened)}`)
      expect(gap(opened), 'the row below stays as the note opens').closeTo(
        rest.second.y - rest.long.y,
        2 * dp
      )
      mark('second')
      const moved = await open(find(opened, second)!.box, second)
      const holds = await heldBy(stage, noteId(second, true))
      say(`the short note opened with ${holds}`)
      expect(holds, 'its own text').equals(shortNote(LONG_AT + 1))
      expect(find(moved, long)!.open, 'the long note is shut').equals(false)
      await prove(ctx, m, 'second-note-open.png')
      await replace(second, 'Masks')
      await open(find(moved, long)!.box, long)
      await replace(long, 'Gate')
      saving = await boxes()
      await pause(REST_MS)
      mark('saving')
      await drag(40, 1600)
      await keyboardGone(m)
      await pause(2500)
      mark('saved')
      for (const [n, text] of texts.entries()) {
        before.push(await boxes())
        await sql(
          'update game_umpire_notes set value = $3 where game_id = $1 and note_type_id = $2',
          [third, type, text]
        )
        await pause(REST_MS)
        mark(`umpire${n}`)
        const umpire = `^${umpires[n]} .*:1$`
        await m.tapOn({ text: umpire })
        await m.tapOn({ text: '^Remove assignment$', timeout: 10000 })
        // The refresh that takes the umpire off the page brings the note too.
        // Reading an iPhone's screen holds the app up, so it is left alone
        // until the fade is over.
        await pause(REFRESH_MS)
        await m.assertNotVisible({ text: umpire, timeout: 20000 })
        await pause(1000)
        mark(`replaced${n}`)
        await prove(ctx, m, `note-replaced-${n + 1}.png`)
      }
    }
  )

  const marks = Object.fromEntries(
    Object.entries(said).map(([name, ms]) => [name, (ms - startedAtMs) / 1000])
  )
  const stretches = [
    ['long', 'second'],
    ['saving', 'saved'],
    ...texts.map((_, n) => [`umpire${n}`, `replaced${n}`])
  ]
  // Only the frames that are read: an iPhone's film, at 60 a second for some
  // minutes, would take over a gigabyte.
  const { pictures, height } = await picturesOf(
    file,
    sharesAcross(rest.long, screen, 12),
    onShowIn([
      [0, marks.long],
      ...stretches.map(([from, to]): [number, number] => [
        marks[from] - LATE,
        marks[to] - LATE
      ])
    ])
  )
  const film: Film = { pictures, scale: height / screen.height, marks, screen }
  say(`${pictures.length} frames read, ${JSON.stringify(marks)}`)
  const page: Rows = {
    top: Math.round(screen.height * 0.2 * film.scale),
    bottom: Math.round(screen.height * 0.88 * film.scale)
  }
  const dots = dp * film.scale
  // The page is at rest until the long note is tapped. A film that shows it
  // change sooner than `LATE` allows began too late for its marks to be used.
  const changed = firstChange(pictures, page)
  say(`the film first changes at ${changed}`)
  expect(changed, 'the note opening in the film').greaterThan(marks.long - LATE)
  /** Where a row is in each frame between two marks, by its look at the first. */
  const follow = (
    box: Box,
    from: string,
    to: string
  ): Array<number | undefined> =>
    topsOf(filmed(film, from, to), shown(film, from), rowsOf(film, box), page)
  // An iPhone is filmed at 60 frames a second, which put 10 places in the move
  // of a row like these; a Pixel at some 5 to 20, where one may be all.
  const places = ios ? 3 : 1
  /** That a path goes from one place to another through others. */
  const travels = (path: number[], what: string): void => {
    say(`${what}: ${pathLine(path)}`)
    // The first is what stood there as the stretch began.
    expect(path.length, `${what}: frames`).greaterThan(2)
    expect(
      Math.abs(path[path.length - 1] - path[0]),
      `${what}: how far it went`
    ).greaterThan(40 * dots)
    expect(
      placesBetween(path, 2).length,
      `${what}: places in between`
    ).greaterThanOrEqual(places)
  }

  // By the row above and the row below: the drag moves the page as well.
  const opening = gapsBetween(
    follow(rest.above, 'long', 'second'),
    follow(rest.second, 'long', 'second')
  )
  say(`as the long note opens: ${pathLine(opening)}`)
  expect(opening.length, 'frames of the note opening').greaterThan(2)
  expect(
    Math.max(...opening) - Math.min(...opening),
    'no row moves as a note opens'
  ).lessThanOrEqual(2 * dots)
  travels(
    gapsBetween(
      follow(saving.above, 'saving', 'saved'),
      follow(saving.second, 'saving', 'saved')
    ),
    'the row below the long note saved short'
  )

  // The third note, replaced under a page that has it shut. A fade is a few
  // of a recording's frames, so one of the three must show both its texts.
  const mixes: Mix[] = []
  for (const [n, at] of before.entries()) {
    const from = `umpire${n}`
    const to = `replaced${n}`
    // Not the very next row, which a text on its way in may be drawn over.
    travels(
      follow(at.fifth, from, to).filter(top => top != null),
      `the second row below, replaced ${n + 1}`
    )
    const old = shown(film, from)
    const next = shown(film, to)
    const cell = rowsOf(film, at.third, 48 * dp)
    const read = filmed(film, from, to).map(frame =>
      mixOf(frame, old, next, cell)
    )
    say(
      `replaced ${n + 1}, old, new and neither: ${read
        .map(({ old: a, next: b, other }) =>
          [a, b, other].map(share => share.toFixed(2)).join('/')
        )
        .join(' ')}`
    )
    // The edge of the sheet's shade crosses the cell too, and is neither
    // text; the frames of a fade have read 0.02 of that at most.
    const fades = read.filter(({ other }) => other < NEITHER)
    expect(
      fades.some(mix => partly(mix.next)),
      `replaced ${n + 1}: the new text comes through a fade`
    ).equals(true)
    mixes.push(...fades)
  }
  expect(
    mixes.some(mix => partly(mix.old) && partly(mix.next)),
    'a frame with both texts partly drawn'
  ).equals(true)
  await ctx.checkpoint('crossed', {
    expect: [{ id: `umpire-note-${third}-${type}` }],
    readBack: async () => {
      expect(await savedNote(sql, long, type)).equals('Gate')
      expect(await savedNote(sql, second, type)).equals('Masks')
      expect(await savedNote(sql, third, type)).equals(OTHER_LONG)
    }
  })
}

/**
 * An iPhone's open note in sight, between the heads pinned over the page and
 * the keyboard: one tapped by the little of it that shows under the heads, and
 * one the return key opens as the note above it grows.
 */
async function noteInSight(ctx: HarnessContext): Promise<void> {
  const stage = await stageOf(ctx)
  const { m } = stage
  const { world, type, games } = await seedNotes(ctx)
  const long = games[LONG_AT]
  const [low, next] = games.slice(LONG_AT + 6)
  const log: string[] = []
  const say = (line: string): void => {
    log.push(line)
    proveLog(ctx, 'note-in-sight.txt', log.join('\n') + '\n')
  }
  await ctx.signIn('ada', m)
  await openSchedule(stage, world.ids.league)
  await toNotes(m)
  const screen = screenBoxOf(await nodesOf(m))
  const boxWith = (nodes: Node[], id: string): Box | undefined => {
    const node = nodes.find(one => one.id === id && boxOf(one) != null)
    return node == null ? undefined : boxOf(node)!
  }
  /** The foot of the heads, which the page takes along until they are pinned. */
  const headsOf = (nodes: Node[]): number => {
    const heads = boxWith(nodes, 'umpire-sticky-stack')
    if (heads == null) throw new Error('no heads over the table')
    return heads.y + heads.height
  }
  /** Drags the page by `dy`, by the last column, which has no text. */
  const drag = async (dy: number): Promise<void> => {
    const x = Math.round(screen.x + screen.width * 0.88)
    const y = Math.round(screen.y + screen.height * (dy < 0 ? 0.7 : 0.35))
    await m.swipe({
      startX: x,
      startY: y,
      endX: x,
      endY: Math.round(y + dy),
      duration: 900
    })
    await pause(700)
  }
  /** Drags the page until a shut note's foot is within 12 points of `foot`. */
  const bring = async (
    game: string,
    foot: (nodes: Node[]) => number
  ): Promise<Box> => {
    for (let turn = 0; ; turn++) {
      const nodes = await nodesOf(m)
      const box = boxWith(nodes, `umpire-note-${game}-${type}`)
      const by = box == null ? -250 : foot(nodes) - (box.y + box.height)
      say(`${turn}: ${JSON.stringify({ box, by })}`)
      if (box != null && Math.abs(by) <= 12) return box
      if (turn === 8) throw new Error('the note never came to its place')
      // An iPhone takes the first 10 points of a drag for itself.
      await drag(Math.max(-250, Math.min(250, by + 10 * Math.sign(by))))
    }
  }
  /** Where the open note is, which must be in sight; and the keyboard's top. */
  const inSight = async (what: string, game: string): Promise<number> => {
    await needKeyboard(m)
    await pause(2500)
    const nodes = await nodesOf(m)
    const box = boxWith(nodes, `umpire-note-input-${game}-${type}`)
    const keyboard = iphoneKeyboardTop(nodes)
    const heads = headsOf(nodes)
    say(`${what}: ${JSON.stringify({ box, heads, keyboard })}`)
    await prove(ctx, m, `${what.replaceAll(' ', '-')}.png`)
    if (box == null) throw new Error(`${what}: the note is not open`)
    expect(box.y, `${what}: its top, under the heads`).greaterThan(heads - 2)
    expect(
      box.y + box.height,
      `${what}: its foot, over the keyboard`
    ).lessThanOrEqual(keyboard + 1)
    return keyboard
  }

  const cut = await bring(long, nodes => headsOf(nodes) + 32)
  const heads = headsOf(await nodesOf(m))
  expect(cut.y, 'most of the note is behind the heads').lessThan(heads - 30)
  await m.tapOn({
    point: `${Math.round(cut.x + 40)},${Math.round(cut.y + cut.height - 10)}`
  })
  const keyboard = await inSight('tapped under the heads', long)

  // Dragging the page puts the keyboard away, and the note shuts.
  await drag(60)
  await keyboardGone(m)
  const at = await bring(low, () => keyboard - 8)
  await tapBox(m, at)
  await inSight('opened low', low)
  await empty(stage, `umpire-note-input-${low}-${type}`)
  await m.inputText({ text: OTHER_LONG })
  // Mason's typing can send the keyboard down and up again: its key is tapped
  // once two reads have it at one place on the screen.
  let last: number | undefined
  for (let read = 0; ; read++) {
    await pause(1000)
    const key = (await nodesOf(m)).find(one => /^next:?$/i.test(one.id ?? ''))
    const box = key == null ? null : boxOf(key)
    const on = box != null && box.y + box.height <= screen.y + screen.height
    if (on && box.y === last) {
      await tapBox(m, box)
      break
    }
    if (read === 6) throw new Error('no Next key at rest on the keyboard')
    last = on ? box.y : undefined
  }
  await inSight('opened by Next', next)
  const after = await nodesOf(m)
  const grown = boxWith(after, `umpire-note-${low}-${type}`)
  say(`the note above, saved long: ${JSON.stringify(grown)}`)
  expect(grown?.height, 'the note above has grown').greaterThan(90)
  await ctx.checkpoint('in-sight', {
    expect: [{ id: `umpire-note-input-${next}-${type}` }],
    readBack: async () => {
      expect(await savedNote(stackSql(ctx), low, type)).equals(OTHER_LONG)
    }
  })
}

export default defineHarness({
  id: 'app-shell/keyboard/typed-letters',
  title:
    'What is typed into a field that has just opened on a phone is what is saved, and an umpire note fades into its field and back',
  kind: 'e2e',
  covers: [
    'android/app/src/main/java/app/teamstation/app/textinput/SteadyTextInput.kt',
    'android/app/src/main/java/app/teamstation/app/MainApplication.kt',
    'src/app/umpires/useUmpireNoteEditor.tsx',
    'src/app/umpires/UmpireScheduleScreen.tsx',
    'src/app/umpires/shared.tsx',
    'src/app/components/InPlaceFade.tsx',
    'src/app/components/Reveal.tsx',
    'src/app/components/StickySectionLayout.native.tsx',
    'src/app/components/TextField.tsx',
    'src/app/components/drawnStart.ts',
    'src/app/components/revealAboveKeyboard.ts'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
  exclusive: false,
  surfaces: {
    'android-app': {
      devices: [{ role: 'phone', needs: ['android-phone'], simulator: 'never' }]
    },
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'never' }]
    }
  },
  services: [],
  apps: ['teamstation-android', 'teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 24,
  guards: [],
  faults: ['api-500', 'api-hang', 'not-saved', 'app-crash'],
  manual: false,
  sendsNoMail: true,
  // Android's page brings every field into sight itself (`page-fields`).
  scenarioOn: { 'note-in-sight': ['ios-app'] },
  scenarios: {
    'umpire-note': umpireNote,
    'self-focusing-fields': selfFocusingFields,
    'note-crossing': noteCrossing,
    'note-in-sight': noteInSight
  }
})
