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
  animationsSwitch,
  between,
  clearOf,
  contrastOf,
  fadeRead,
  fieldsOf,
  keyboardFrame,
  keyboardGone,
  named,
  pathOf,
  type Picture,
  picturesOf,
  placesBetween,
  type Rows,
  screenBoxOf,
  wentBack
} from '../../../rigs/app/pageKeyboard'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import { endFacts } from '../../../rigs/app-shell/listEndLogic'
import { tapAboveTabBar } from '../../../rigs/platform/existingPlayerNative'
import {
  addNoteType,
  dailyGames,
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

async function stageOf(ctx: HarnessContext): Promise<Stage> {
  const appId = ctx.app('teamstation-android')
  const m = await ctx.attach('phone', { platform: 'android', appId })
  await m.launchApp({ appId })
  const { screenWidth } = (await m.platformInfo()) as { screenWidth?: number }
  const screen = screenBoxOf(await nodesOf(m))
  // Every Pixel and Galaxy phone here is 411 or 412 dp wide.
  const dp = (screenWidth ?? screen.width) / 411.4
  return { ctx, m, appId, screen, dp, log: [] }
}

async function openPage(stage: Stage, path: string): Promise<void> {
  await openInApp(stage.m, stage.appId, appLink(path))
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
  what: string
): number[] {
  const { marks, pictures } = recording
  const path = pathOf(between(pictures, marks[from], marks[to]), rows)
  const places = placesBetween(path)
  stage.log.push(`${what}: ${path.join(' ')}`)
  const far = path[path.length - 1] - path[0]
  expect(Math.abs(far), `${what}: the page moved`).greaterThan(8)
  expect(places.length, `${what}: places in between`).greaterThanOrEqual(2)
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

async function lastField(ctx: HarnessContext): Promise<void> {
  const stage = await stageOf(ctx)
  const { m } = stage
  await openForm(stage)
  let keyboard: Box | undefined
  try {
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
    await expectConfirmClear(stage, 'with it up', 'last-field-next.png')
    await m.back()
    await keyboardGone(m)
    const low = await confirmLow(stage)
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
  const last = named(nodes, 'Discover leagues, seasons and teams')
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
    expect(
      Math.abs(back.top - rest.top),
      'the card is back where it stood'
    ).lessThanOrEqual(2 * stage.dp)
    const rows = pageRows(stage, recording, keyboard!.y)
    const up = moved(stage, recording, rows, 'before', 'raised', 'the way up')
    const down = moved(stage, recording, rows, 'closing', 'after', 'back down')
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

/** The umpire schedule at its end, its last game's note cell on screen. */
async function openLastNote(stage: Stage): Promise<Note> {
  const { ctx, m, screen } = stage
  const world = await ctx.fixture('umpire-league')
  const sql = stackSql(ctx)
  const type = await addNoteType(sql, world, 'Uniform', 0)
  // A page long enough that its last game stands at the page's end with the
  // heads pinned.
  const games = await dailyGames(sql, world, 14)
  const game = games[games.length - 1]
  await ctx.signIn('ada', m)
  await openPage(stage, `umpires/${world.ids.league}`)
  await m.assertVisible({ id: STACK, timeout: 30000 })
  await toPageEnd(stage)
  // Sideways to the notes, which stand after the umpires' columns.
  for (let swipe = 0; ; swipe++) {
    const cell = byId(await settled(m), `umpire-note-${game}-${type}`)
    if (
      cell != null &&
      cell.x + cell.width / 2 > screen.width * 0.3 &&
      cell.x + cell.width / 2 < screen.width * 0.97
    )
      break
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
  expect(Math.abs(pinned.y - heads.y), 'the heads stay').lessThanOrEqual(2)
  await type(m, 'Demo stripes')
  mark('dragging')
  await drag(stage, -60)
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

async function stickyNote(ctx: HarnessContext): Promise<void> {
  const stage = await stageOf(ctx)
  const note = await openLastNote(stage)
  let read: { keyboard: Box; heads: Box } | undefined
  try {
    const recording = await record(stage, 'umpire-note', async mark => {
      read = await writeNote(stage, note, mark)
    })
    expectAtEnd(stage, await settled(stage.m), 'after the drag')
    const { keyboard, heads } = read!
    const rows = {
      ...pageRows(stage, recording, keyboard.y),
      top: Math.round((heads.y + heads.height + 2) * recording.scale)
    }
    moved(stage, recording, rows, 'before', 'raised', 'the way up')
    moved(stage, recording, rows, 'dragging', 'after', 'the way down')
    const pinned = pathOf(
      recording.pictures,
      {
        top: Math.round(heads.y * recording.scale),
        bottom: Math.round((heads.y + heads.height) * recording.scale)
      },
      Math.round(40 * stage.dp * recording.scale)
    )
    stage.log.push(`the heads: ${pinned.join(' ')}`)
    expect(
      Math.max(...pinned) - Math.min(...pinned),
      'the heads at one place in every frame'
    ).lessThanOrEqual(3)
    await expectSaved(stage, note)
  } finally {
    keep(stage, 'sticky-note')
  }
}

async function pinnedSettings(ctx: HarnessContext): Promise<void> {
  const stage = await stageOf(ctx)
  const { m, dp } = stage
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
  let keyboard: Box | undefined
  try {
    const recording = await record(stage, 'player-settings', async mark => {
      mark('before')
      await tapBox(m, fieldsOf(rest).at(-1)!)
      keyboard = await keyboardFrame(m)
      await pause(REST_MS)
      mark('raised')
      await prove(ctx, m, 'pinned-settings.png')
      const nodes = await settled(m)
      const field = fieldsOf(nodes).at(-1)!
      const gap = endGap(stage, nodes)
      stage.log.push(
        `keyboard ${JSON.stringify(keyboard)}, field ${JSON.stringify(field)}, ${gap} dp under the last card`
      )
      expect(clearOf(field, keyboard), 'the field is clear').equals(true)
      // Past its normal end: without this nothing below proves the head.
      expect(gap, 'the page is past its end').greaterThan(24)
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
    await ctx.checkpoint('settings-at-end', { expect: [{ text: 'Settings' }] })
  } finally {
    keep(stage, 'pinned-settings')
  }
}

async function keyboardHeight(ctx: HarnessContext): Promise<void> {
  const stage = await stageOf(ctx)
  const { m } = stage
  await openCard(stage)
  const heights: number[] = []
  let least = Infinity
  try {
    /** Focuses the card's `index`th field and checks it against the keyboard. */
    const step = async (index: number, shot: string): Promise<void> => {
      // Password starts behind E-mail address's keyboard, whose own way to
      // the next field leaves it up.
      if (index === 1) await m.pressKey({ key: 'tab' })
      else await tapBox(m, fieldsOf(await settled(m))[index])
      await pause(REST_MS)
      const keyboard = await keyboardFrame(m)
      const field = fieldsOf(await settled(m))[index]
      heights.push(Math.round(keyboard.height))
      least = Math.min(least, keyboard.y)
      stage.log.push(
        `${shot}: keyboard ${JSON.stringify(keyboard)}, field ${JSON.stringify(field)}`
      )
      await prove(ctx, m, `${shot}.png`)
      expect(clearOf(field, keyboard), `${shot}: the field is clear`).equals(
        true
      )
    }
    const recording = await record(stage, 'keyboard-height', async mark => {
      await step(0, 'email')
      mark('email')
      await step(1, 'password')
      mark('password')
      await step(0, 'email-again')
      mark('again')
    })
    if (heights[0] === heights[1])
      throw new BlockedError(
        `both keyboards are ${heights[0]} high: no change of height to see`
      )
    const rows = pageRows(stage, recording, least)
    moved(stage, recording, rows, 'email', 'password', 'to the second')
    moved(stage, recording, rows, 'password', 'again', 'and back')
    await ctx.checkpoint('heights', {
      expect: [{ text: 'Sign in to TeamStation' }]
    })
  } finally {
    keep(stage, 'keyboard-height')
  }
}

async function growingField(ctx: HarnessContext): Promise<void> {
  const stage = await stageOf(ctx)
  const { m, dp, screen } = stage
  const world = await ctx.fixture('add-people')
  await ctx.signIn('leagueAdmin', m)
  await openPage(stage, `groups/team/${world.ids.teamA}/settings/people`)
  await m.assertVisible({ text: 'Add People', timeout: 30000 })
  await m.scrollUntilVisible({
    element: { text: 'E-MAIL ADDRESSES' },
    direction: 'DOWN',
    centerElement: true
  })
  const under = screen.y + screen.height * 0.13
  /** The field, the tallest on screen. */
  const field = async (): Promise<Box> =>
    fieldsOf(await settled(m)).reduce((a, b) => (b.height > a.height ? b : a))
  let line = 0
  const lines = async (count: number): Promise<void> => {
    for (let n = 0; n < count; n++) {
      line++
      await m.inputText({ text: `demo${line}@example.com` })
      await m.pressKey({ key: 'enter' })
    }
    await pause(600)
  }
  let keyboard: Box | undefined
  try {
    const recording = await record(stage, 'growing-field', async mark => {
      const empty = await field()
      await m.tapOn({ point: at(empty.x + 60 * dp, empty.y + 24 * dp) })
      const kb = await keyboardFrame(m)
      keyboard = kb
      const space = kb.y - under
      mark('typing')
      // Until the field's foot has reached the space kept, then line by line.
      let now = await field()
      for (let turn = 0; turn < 30 && now.height < space; turn++) {
        await lines(1)
        now = await field()
        stage.log.push(`line ${line}: ${JSON.stringify(now)}`)
        expect(clearOf(now, kb), `line ${line}: the foot is clear`).equals(true)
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
      await lines(2)
      held = await field()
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
        await m.eraseText({ characters: 21 })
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
      for (let turn = 0; turn < 30 && now.height < space + 24 * dp; turn++) {
        await lines(1)
        now = await field()
      }
      expect(now.y, 'the top is behind the header again').lessThan(under)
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
    const { pictures, marks } = recording
    const growing = pathOf(between(pictures, marks.typing, marks.tall), rows)
    stage.log.push(`growing: ${growing.join(' ')}`)
    expect(
      wentBack(growing, 1),
      'the page only moves up as lines are added'
    ).lessThanOrEqual(Math.ceil(2 * dp))
    moved(stage, recording, rows, 'deleting', 'deleted', 'lines deleted')
    moved(stage, recording, rows, 'clearing', 'cleared', 'cleared')
    await ctx.checkpoint('typed-after-clear', {
      expect: [{ text: 'demo' }]
    })
  } finally {
    keep(stage, 'growing-field')
  }
}

/** Android Settings' "Remove animations", open on its page and read. */
async function openAnimations(m: any): Promise<{ on: boolean; point: string }> {
  const settings = 'com.android.settings'
  await m.stopApp({ appId: settings })
  await m.launchApp({ appId: settings })
  for (const page of ['Accessibility', 'Color and motion']) {
    await m.scrollUntilVisible({
      element: { text: page },
      direction: 'DOWN',
      timeout: 20000
    })
    await m.tapOn({ text: page })
    await pause(1000)
  }
  await m.scrollUntilVisible({
    element: { text: 'Remove animations' },
    direction: 'DOWN',
    timeout: 20000
  })
  const found = animationsSwitch(await settled(m))
  if (found == null)
    throw new BlockedError('Settings shows no Remove animations switch')
  return found
}

/** Runs `action` with Remove animations on, and puts the switch back. */
async function withoutAnimations(
  stage: Stage,
  action: () => Promise<void>
): Promise<void> {
  const { m, appId } = stage
  const set = async (on: boolean): Promise<void> => {
    const found = await openAnimations(m)
    if (found.on !== on) await m.tapOn({ point: found.point })
    await pause(1000)
    const now = animationsSwitch(await settled(m))
    expect(now?.on, 'Remove animations').equals(on)
  }
  const before = await openAnimations(m)
  try {
    await set(true)
    await m.launchApp({ appId, stopApp: false })
    await action()
  } finally {
    await set(before.on)
    await m.launchApp({ appId, stopApp: false })
  }
}

/** The page faded out and in between two marks, and never slid. */
function faded(
  stage: Stage,
  recording: Recording,
  rows: Rows,
  from: string,
  to: string,
  what: string
): void {
  const { marks, pictures } = recording
  const read = fadeRead(between(pictures, marks[from], marks[to]), rows)
  stage.log.push(`${what}: ${JSON.stringify(read)}`)
  expect(read.faded, `${what}: frames with the page out`).greaterThan(0)
  expect(read.astray, `${what}: whole frames at neither place`).deep.equals([])
}

async function removeAnimations(ctx: HarnessContext): Promise<void> {
  const stage = await stageOf(ctx)
  const { m } = stage
  await openForm(stage)
  let keyboard: Box | undefined
  try {
    await withoutAnimations(stage, async () => {
      const recording = await record(stage, 'remove-animations', async mark => {
        mark('before')
        await tapAboveTabBar(m, 'Confirm new password')
        keyboard = await keyboardFrame(m)
        await pause(REST_MS)
        mark('raised')
        await type(m, NEW_PASSWORD)
        const field = fieldsOf(await settled(m)).at(-1)!
        expect(clearOf(field, keyboard), 'Confirm is clear').equals(true)
        await prove(ctx, m, 'remove-animations.png')
        mark('closing')
        await m.back()
        await keyboardGone(m)
        await pause(REST_MS)
        mark('after')
      })
      expectAtEnd(stage, await settled(m), 'after Back')
      const rows = pageRows(stage, recording, keyboard!.y)
      faded(stage, recording, rows, 'before', 'raised', 'the way up')
      faded(stage, recording, rows, 'closing', 'after', 'the way down')
      await ctx.checkpoint('faded-back', {
        expect: [{ text: 'CONFIRM NEW PASSWORD' }]
      })
    })
  } finally {
    keep(stage, 'remove-animations')
  }
}

async function removeAnimationsHeads(ctx: HarnessContext): Promise<void> {
  const stage = await stageOf(ctx)
  const { m, dp } = stage
  await m.setDarkMode({ enabled: false })
  const note = await openLastNote(stage)
  try {
    await withoutAnimations(stage, async () => {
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
      faded(stage, recording, page, 'before', 'raised', 'the way up')
      // The header's own rows, just over its foot and clear of its title.
      const foot = Math.round(heads.y * recording.scale)
      const strip = {
        top: foot - Math.round(8 * dp * recording.scale),
        bottom: foot - Math.round(3 * dp * recording.scale)
      }
      const { pictures, marks } = recording
      const read1 = between(pictures, marks.before, marks.after)
      const fill = (picture: Picture): number[] =>
        picture.columns.map(column => column[strip.top])
      const whole = contrastOf(read1[0], page) * 0.5
      const before = fill(read1[0])
      const off = Math.max(
        ...read1.map(picture =>
          Math.max(...fill(picture).map((v, i) => Math.abs(v - before[i])))
        )
      )
      stage.log.push(`the header's fill moves by at most ${off} levels`)
      expect(off, 'the header keeps its fill in every frame').lessThanOrEqual(6)
      const out = read1.filter(picture => contrastOf(picture, page) < whole)
      const lined = out.filter(({ columns }) => {
        const line = Array.from(columns[3].slice(foot - 4, foot + 4))
        return Math.max(...line) - Math.min(...line) >= 3
      })
      stage.log.push(
        `${lined.length} of ${out.length} faded frames have a line`
      )
      expect(lined.length, 'the header’s line while the page is out').equals(
        out.length
      )
      await expectSaved(stage, note)
    })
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
    'src/app/components/revealAboveKeyboard.ts',
    'src/app/components/Screen.tsx',
    'src/app/components/StickySectionLayout.native.tsx',
    'src/app/components/usePinnedHead.native.ts',
    'src/app/components/pinnedGlass.ts',
    'src/app/umpires/UmpireScheduleScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['team-with-roster', 'umpire-league', 'guardians', 'add-people'],
  exclusive: false,
  surfaces: {
    'android-app': {
      devices: [{ role: 'phone', needs: ['android-phone'], simulator: 'never' }]
    }
  },
  scenarioNeeds: {
    'remove-animations': ['appearance'],
    'remove-animations-heads': ['appearance']
  },
  services: [],
  apps: ['teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 8,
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
    'remove-animations': removeAnimations,
    'remove-animations-heads': removeAnimationsHeads
  }
})
