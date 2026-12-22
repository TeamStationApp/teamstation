import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'

import type { FixtureManifest } from '../../../core/fixtures'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type HarnessScenario
} from '../../../core/spec'
import { type FocusNode, focusOf, noKeyboard } from '../../../core/typeInto'
import { stackSql } from '../../../rigs/coach/coachApp'
import { safeSwipe } from '../../../rigs/scoring/phoneScorer'
import {
  type Book,
  bookReader,
  flat,
  holdRequests,
  listOf,
  literal,
  type Node,
  openScorer,
  pause,
  type Scorer,
  SCORER_ROLE,
  SIGN_IN_HEADING,
  textOf,
  timing,
  until
} from '../../../rigs/scoring/scorerSheets'
import { playerSheetTop } from '../../../rigs/scoring/sheetHeader'
import { tapPoint } from '../../../rigs/tapPoint'

/**
 * The scorekeeper's roster editor on the scoring screen, on Safari on an
 * iPhone and in the develop app on one: the lineup and its drag, Defense,
 * the team's roster and each player's settings (jersey, positions, names),
 * a save the server refuses or holds, a roster that fails to refresh or
 * comes back empty, a scorekeeper whose role is taken away, and the
 * game-only players the editor makes. What the editor saved is read back
 * from the stack's database and API, and the scored pitch must survive
 * every visit.
 */

const WORLD = 'roster-edit'

export interface Roster {
  ctx: HarnessContext
  s: Scorer
  world: FixtureManifest
  game: string
  teams: { away: string; home: string }
  users: { away: string[]; home: string[] }
  gumbos: { away: number[]; home: number[] }
  book: () => Promise<Book>
}

/** The scenario's own roster-edit world and its scorer, signed in. */
export async function beginRoster(ctx: HarnessContext): Promise<Roster> {
  const world = await ctx.fixture(WORLD)
  const s = await openScorer(ctx)
  const read = bookReader(ctx, world.accounts.scorer)
  const game = world.ids.game
  return {
    ctx,
    s,
    world,
    game,
    teams: { away: world.ids.rosterAwayTeam, home: world.ids.rosterHomeTeam },
    users: {
      away: listOf(world.ids, 'rosterAwayUsers'),
      home: listOf(world.ids, 'rosterHomeUsers')
    },
    gumbos: {
      away: listOf(world.ids, 'rosterAwayGumbos').map(Number),
      home: listOf(world.ids, 'rosterHomeGumbos').map(Number)
    },
    book: async () => await read(game)
  }
}

/** Every play of the book, the open at-bat last. */
export function playsOf(book: Book): any[] {
  return [
    ...book.plays,
    ...(book.currentPlay == null ? [] : [book.currentPlay])
  ]
}

async function hasPitch(run: Roster): Promise<boolean> {
  const { storedRecordOf } =
    await import('../../../../src/common/scoring/gumbo')
  return playsOf(await run.book()).some(
    play =>
      storedRecordOf(play)?.actions.some(action => action.type === 'pitch') ===
      true
  )
}

/** A player's names and jersey on a team, as the server keeps them. */
async function stored(
  run: Roster,
  side: 'away' | 'home',
  index: number
): Promise<{
  first: string
  last: string
  jersey: string | null
  positions: string[]
}> {
  const { rows } = await stackSql(
    run.ctx,
    'select u.first_name as first, u.last_name as last, m.jersey, m.positions from users u join memberships m on m.user_id = u.id where u.id = $1 and m.team_id = $2',
    [run.users[side][index], run.teams[side]]
  )
  assert.equal(rows.length, 1, 'The player is on the team once')
  return rows[0] as {
    first: string
    last: string
    jersey: string | null
    positions: string[]
  }
}

export async function shown(run: Roster, label: string): Promise<void> {
  // A player's settings can take a while to open on a cold phone.
  await run.s.shown(
    literal(label),
    label === 'JERSEY NUMBER' ? 60000 : undefined
  )
}

/** Every node on screen, Safari's own and the keyboard's too. */
async function screenNodes(run: Roster): Promise<Node[]> {
  return flat((await run.s.m.hierarchy()) as Node)
}

/**
 * Presses `label` as a scorekeeper would: the Roster, Lineup or Defense tab
 * rather than a heading that reads the same, a roster row by its
 * edit-settings entry, else the last button or field of that name.
 */
export async function press(run: Roster, label: string): Promise<void> {
  const { s } = run
  await s.m.waitForAnimationToEnd({ timeout: 3000 })
  const matches = (await s.nodes()).filter(node => {
    const text = textOf(node)
    return (
      node.bounds != null &&
      (text === label ||
        node.id === label ||
        text?.startsWith(label + ',') === true)
    )
  })
  const node =
    (['Roster', 'Lineup', 'Defense'].includes(label)
      ? matches.find(node => node.type !== 'StaticText')
      : undefined) ??
    matches.find(node => textOf(node)?.endsWith(', edit settings') === true) ??
    matches
      .filter(node => node.type === 'Button' || node.type === 'TextField')
      .at(-1)
  if (node?.bounds == null) {
    await s.tap(label)
    return
  }
  await s.point(
    node.bounds.x + node.bounds.width / 2,
    node.bounds.y + node.bounds.height / 2
  )
}

/**
 * The page's own Back (the app header's chevron, AppHeader's "Back"), never
 * Safari's toolbar Back. `Scorer.tap('Back')` takes Safari's node of that
 * name whenever the page's is missing from the one snapshot it reads, with
 * no wait, and Safari's goes back through the browser's history: past the
 * scoring screen the score link opened, to Your Home (sweep 11, names, after
 * Jose Altuve's Save). In the app, Back is the header's alone.
 */
export async function pageBack(s: Scorer): Promise<void> {
  if (s.native) {
    await s.tap('Back')
    return
  }
  await s.m.waitForAnimationToEnd({ timeout: 3000 })
  // `Scorer.find` reads the WebView's nodes only when the snapshot has a
  // WebView; one without it hands back Safari's toolbar Back (id
  // BackButton, at the foot of the screen), which goes back through the
  // browser's history past the score link to Your Home (sweep 12, names,
  // after Jose Altuve's Save). Only a Back inside the WebView and in the
  // top half of the screen, where AppHeader draws it, is the page's.
  const back = await until(
    async () => {
      const all = flat((await s.m.hierarchy()) as Node)
      const page = all.find(node => node.type === 'WebView')
      const height =
        all.find(node => node.type === 'Window')?.bounds?.height ??
        page?.bounds?.height
      if (page == null || height == null) return undefined
      return flat(page).find(
        node =>
          node.id !== 'BackButton' &&
          (textOf(node) === 'Back' || node.id === 'Back') &&
          node.bounds != null &&
          node.bounds.width > 0 &&
          node.bounds.y + node.bounds.height / 2 < height / 2
      )
    },
    node => node?.bounds != null,
    "the page's own Back",
    15000
  )
  const bounds = back!.bounds!
  await s.point(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
}

const CREATE_ACTIONS = [
  'Create Placeholder Player',
  'Create Player',
  'Save Player'
]

/**
 * Scrolls until `label` sits clear of what covers the list: the app's
 * bottom navigation, the roster's Save Rosters footer, the header of the
 * player form's sheet and, in the app, the Roster / Lineup / Defense tabs a
 * row scrolls behind (a press there lands on the header or the tab). It
 * scrolls back up when `label` is above that strip.
 */
async function reach(run: Roster, label: string): Promise<void> {
  const { s } = run
  for (let attempt = 0; attempt < 8; attempt++) {
    await closeDictationSheet(run)
    const nodes = await screenNodes(run)
    const screen = nodes.find(node => node.type === 'Window')?.bounds
    assert(screen != null, 'The screen has a window')
    const target = nodes
      .filter(node => {
        const text = textOf(node)
        return (
          text === label ||
          node.id === label ||
          text?.startsWith(label + ',') === true
        )
      })
      .at(-1)?.bounds
    const bottomNavigation = nodes.find(
      node =>
        textOf(node) === 'Home' &&
        node.type === 'Button' &&
        node.bounds != null &&
        node.bounds.y > screen.height * 0.5
    )?.bounds
    const rosterFooter = nodes.find(
      node => textOf(node) === 'Save Rosters' && node.bounds != null
    )?.bounds
    const playerForm = nodes.some(
      node => textOf(node) === 'First Name' && node.type === 'TextField'
    )
    const nativePlayerRow =
      s.native &&
      nodes.some(node => {
        const text = textOf(node)
        return (
          text?.startsWith(label + ',') === true &&
          text.endsWith(', edit settings')
        )
      })
    const limit = Math.min(
      screen.height -
        (CREATE_ACTIONS.includes(label) ? (s.native ? 12 : 100) : 120),
      bottomNavigation == null || playerForm
        ? screen.height
        : bottomNavigation.y - 4,
      rosterFooter == null || playerForm ? screen.height : rosterFooter.y - 4
    )
    const segment = nativePlayerRow
      ? nodes.find(node => textOf(node) === 'Lineup' && node.bounds != null)
          ?.bounds
      : undefined
    // The roster's list scrolls under its pinned "Tap player to edit." hint:
    // a row whose middle is still behind it takes a tap on the hint (Safari,
    // Jose Ramirez's row at y 171-249 under a hint ending at 220).
    const hint = playerForm
      ? undefined
      : nodes.find(
          node => textOf(node) === 'Tap player to edit.' && node.bounds != null
        )?.bounds
    const lower = Math.max(
      130,
      (segment?.y ?? 0) + (segment?.height ?? 0) + 8,
      (playerForm ? playerSheetTop(nodes) : undefined) ?? 0,
      (hint?.y ?? 0) + (hint?.height ?? 0) + 8
    )
    const centre = target == null ? undefined : target.y + target.height / 2
    if (centre != null && centre > lower && centre < limit - 8) return
    const above = centre != null && centre <= lower
    // A short drag doesn't move the list in the app or in Safari on the
    // iPhone, so a target well out of reach is brought near with a full
    // swipe first.
    const far = centre == null || centre > limit + 100 || centre < lower - 100
    if (far || (s.native && !nativePlayerRow)) {
      await s.m.swipe({
        start: above ? '65%,35%' : '65%,75%',
        end: above ? '65%,75%' : '65%,35%',
        duration: 400
      })
      continue
    }
    if (playerForm && !s.native) {
      // In Safari a flick that starts on the sheet's Create Player button
      // leaves the sheet where it is: a slower drag from the Throws or Bats
      // label scrolls it.
      const handle = nodes.find(
        node =>
          ['Bats', 'Throws'].includes(textOf(node) ?? '') &&
          node.type === 'StaticText' &&
          node.bounds != null
      )?.bounds
      const fromY = Math.round(
        handle == null ? screen.height * 0.5 : handle.y + handle.height / 2
      )
      const toY = above
        ? Math.min(fromY + 250, screen.height - 140)
        : Math.max(fromY - 250, 140)
      // In points, kept clear of the screen's edges.
      const handleX = Math.round(handle?.x ?? 24) + 8
      await safeSwipe(
        s.m,
        { x: handleX, y: fromY },
        { x: handleX, y: toY },
        { duration: 450, screenHeight: screen.height }
      )
      await pause()
      continue
    }
    // A short drag, so a row moves clear of the tabs without overshooting;
    // a flick across the player form.
    const x = Math.round(screen.width * (playerForm ? 0.65 : 0.25))
    const travel = Math.round(
      Math.min(
        120,
        Math.max(
          50,
          Math.abs((centre ?? limit + 100) - (lower + limit) / 2) / 2
        )
      )
    )
    const fromY = playerForm
      ? above
        ? 270
        : Math.round(screen.height - 200)
      : Math.round(screen.height * (above ? 0.35 : 0.62))
    const toY = playerForm
      ? above
        ? Math.round(screen.height - 200)
        : 270
      : fromY + (above ? travel : -travel)
    await safeSwipe(
      s.m,
      { x, y: fromY },
      { x, y: toY },
      { duration: playerForm ? 100 : 450, screenHeight: screen.height }
    )
    await pause()
    if (nativePlayerRow) await s.m.waitForAnimationToEnd({ timeout: 3000 })
  }
  assert.fail(`Action must be reachable: ${label}`)
}

/** A player's row on the roster, once the roster has loaded and he is clear. */
export async function tapPlayer(run: Roster, label: string): Promise<void> {
  const loading = async (): Promise<boolean> =>
    (await run.s.nodes()).some(
      node =>
        textOf(node) === 'Loading team roster' ||
        node.id === 'Loading team roster'
    )
  await until(loading, busy => !busy, 'the roster to finish loading', 30000)
  await run.s.m.waitForAnimationToEnd({ timeout: 3000 })
  await reach(run, label)
  await press(run, label)
}

/**
 * iOS's Siri, Dictation & Privacy sheet, which a press on the keyboard's
 * dictation corner opens over Safari and hides the page from every later
 * look (sweep 3's names runs ended under it). It is kept as evidence, then
 * closed.
 */
async function closeDictationSheet(run: Roster): Promise<void> {
  const nodes = await screenNodes(run)
  if (!nodes.some(node => textOf(node) === 'Siri, Dictation & Privacy')) return
  await run.s.capture('dictation-sheet')
  const close = nodes.find(
    node =>
      textOf(node) === 'close' && node.type === 'Button' && node.bounds != null
  )?.bounds
  assert(close != null, 'The Siri, Dictation & Privacy sheet has its close')
  await run.s.point(close.x + close.width / 2, close.y + close.height / 2)
  await run.s.m.waitForAnimationToEnd({ timeout: 3000 })
}

/** Whether the keyboard is still up, looked at until it settles. */
async function keyboardSettles(run: Roster, ms = 2500): Promise<boolean> {
  const end = Date.now() + ms
  for (;;) {
    if (!(await screenNodes(run)).some(node => node.type === 'Keyboard'))
      return true
    if (Date.now() > end) return false
    await pause(250)
  }
}

/**
 * Puts the keyboard away with its toolbar's Done, in the app as in Safari.
 * Hiding the app's keyboard sends Return, which moves to the next field:
 * from First name to Last name to Jersey number, whose number pad has no
 * Return and stays up over Save, so a press on Save typed an 8 into the
 * jersey. That walk takes two presses before Done can take the third, and
 * the keyboard is a moment going: each press is given time to land.
 */
async function keyboardGone(run: Roster): Promise<void> {
  const { s } = run
  for (let attempt = 0; attempt < 6; attempt++) {
    await closeDictationSheet(run)
    const nodes = await screenNodes(run)
    if (!nodes.some(node => node.type === 'Keyboard')) return
    const done = nodes
      .filter(
        node =>
          textOf(node) === 'Done' &&
          node.type === 'Button' &&
          node.bounds != null &&
          node.bounds.height > 0
      )
      .at(-1)?.bounds
    if (done != null)
      await s.point(done.x + done.width / 2, done.y + done.height / 2)
    else if (s.native) await s.m.hideKeyboard()
    else await s.m.tapOn({ text: '^Done$', timeout: 10000 })
    if (await keyboardSettles(run, 1500)) return
  }
  assert(await keyboardSettles(run), 'The keyboard went away')
}

/** Presses of a field, the first included, before typing into it gives up. */
const FIELD_PRESSES = 3

/**
 * Types `value` into the field named `label`. A field with its own Clear is
 * emptied by it, as its text set from outside the page comes back on the
 * next render; and on iOS a whole string typed at once can lose letters
 * ("Jose" arrived as "Je" and "Jse"), so it is typed a key at a time.
 *
 * After the refused save ("Enter a player name.") no field may hold focus
 * though one was pressed (L99), so focus is confirmed before the first key:
 * where the tree reports focus, a press it says landed elsewhere is made
 * again; where it reports none (Safari), the first keyboard call is the
 * check, and a "no keyboard appeared" refusal presses the field again and
 * retries the erase and every key. Each is tried up to two more presses.
 */
async function typeInto(
  run: Roster,
  label: string,
  value: string
): Promise<void> {
  const { s } = run
  const isField = (node: FocusNode): boolean =>
    (textOf(node) === label || node.id === label) &&
    /TextField|EditText|textbox/i.test(node.type ?? 'TextField')
  // Presses the field (its Clear first, when drawn); whether it must be
  // erased, having no Clear: TextField draws Clear only for a value.
  const press = async (): Promise<boolean> => {
    const nodes = await s.nodes()
    const field = nodes.filter(isField).at(-1)?.bounds
    if (field == null) throw new Error(`No field ${label}`)
    const clear = nodes.find(
      node => textOf(node) === `Clear ${label}` && node.bounds != null
    )?.bounds
    if (clear != null)
      await s.point(clear.x + clear.width / 2, clear.y + clear.height / 2)
    await s.point(field.x + field.width / 2, field.y + field.height / 2)
    return clear == null
  }
  const focusTiming = { focusMs: timing.focus, anyFocusMs: timing.anyFocus }
  // Presses until the tree does not say another field holds focus.
  const focused = async (): Promise<boolean> => {
    for (let presses = 1; ; presses++) {
      const erase = await press()
      if ((await focusOf(s.m, isField, focusTiming)) !== 'elsewhere')
        return erase
      if (presses >= FIELD_PRESSES)
        throw new Error(
          `${label} never took focus in ${presses} presses: another field kept it`
        )
    }
  }
  for (let attempt = 1; ; attempt++) {
    const erase = await focused()
    try {
      if (erase) await s.m.eraseText({ characters: 200 })
      for (const key of value) await s.m.inputText({ text: key })
      return
    } catch (error) {
      if (!noKeyboard(error)) throw error
      if (attempt >= FIELD_PRESSES)
        throw new Error(
          `${label} never took focus in ${attempt} presses: no keyboard came up (${
            error instanceof Error ? error.message : String(error)
          })`
        )
    }
  }
}

/** Types into a settings field, then puts the keyboard away. */
async function input(run: Roster, label: string, value: string): Promise<void> {
  await reach(run, label)
  // Safari scrolls the form again as the keyboard opens: the field itself is
  // pressed, never its label, so this cannot type into a neighbouring field.
  await typeInto(run, label, value)
  await keyboardGone(run)
}

/** Safari's own Back or Forward. */
export async function browserStep(
  run: Roster,
  direction: 'Back' | 'Forward'
): Promise<void> {
  const target = flat((await run.s.m.hierarchy()) as Node).find(
    node => node.id === direction + 'Button'
  )?.bounds
  assert(target != null, `Safari's ${direction} is there`)
  await run.s.point(target.x + target.width / 2, target.y + target.height / 2)
}

async function keyboardAway(run: Roster): Promise<void> {
  await keyboardGone(run)
}

/** The open game's scoring screen and its Set Team Rosters. */
export async function openRosters(run: Roster): Promise<void> {
  const { s } = run
  await s.open(`games/${run.game}/score`)
  try {
    await s.shown('Open scoring menu', 60000)
  } catch (error) {
    // Sweep 8 (names-persisted, Safari): the score link opened on the
    // sign-in form, moments after the password form signed the scorer in.
    if ((await s.find(SIGN_IN_HEADING)) != null)
      throw new Error(
        'The score link opened signed out, after the scorer had signed in',
        { cause: error }
      )
    throw error
  }
  await pause(1500)
}

export async function menuRosters(run: Roster): Promise<void> {
  const { s } = run
  for (let attempt = 0; attempt < 6; attempt++) {
    if ((await s.find('Set Team Rosters')) != null) break
    await s.tap('Open scoring menu')
  }
  await s.tap('Set Team Rosters')
}

/** One pitch scored and saved: what every later visit must leave alone. */
async function scoreOnePitch(run: Roster): Promise<void> {
  const { s } = run
  const end = Date.now() + 45000
  const accepted = async (): Promise<boolean> =>
    (await s.texts()).some(text => text.startsWith('Undo Ball'))
  while (!(await hasPitch(run)) && Date.now() < end)
    if (await accepted()) await pause()
    else {
      await s.tap('Ball')
      // An accepted pitch may wait for its debounced save: only a warm-start
      // tap that was ignored is tried again.
      const persisted = Date.now() + 5000
      while (
        !(await hasPitch(run)) &&
        !(await accepted()) &&
        Date.now() < persisted
      )
        await pause()
    }
  assert(await hasPitch(run), 'A scored pitch is required for continuity')
  const { storedRecordOf } =
    await import('../../../../src/common/scoring/gumbo')
  const pitches = playsOf(await run.book()).flatMap(play =>
    (storedRecordOf(play)?.actions ?? []).filter(
      action => action.type === 'pitch'
    )
  )
  assert.equal(pitches.length, 1, 'Continuity starts with exactly one pitch')
}

/** The last roster setup the book holds. */
/** Every roster setup the book holds, oldest first. */
async function rosterSetups(run: Roster): Promise<any[]> {
  const { recordOf } = await import('../../../../src/common/scoring/gumbo')
  const actions = playsOf(await run.book()).flatMap(
    play =>
      recordOf(play, {
        away: { id: run.teams.away },
        home: { id: run.teams.home }
      })?.actions ?? []
  )
  return actions
    .filter(
      (action: any) => action.type === 'lineup' && action.kind === 'roster'
    )
    .map((action: any) => action.setup)
    .filter(setup => setup != null)
}

async function latestSetup(run: Roster): Promise<any> {
  const setup = (await rosterSetups(run)).at(-1)
  assert(setup != null, 'The book holds a roster setup')
  return setup
}

/** Names: a persisted player's names, validated, refused, then saved. */
async function names(run: Roster, persistedOnly: boolean): Promise<void> {
  const { s, ctx } = run
  await press(run, 'Roster')
  await tapPlayer(run, 'Mookie Betts')
  await shown(run, 'FIRST NAME')
  await input(run, 'First name', '')
  await input(run, 'Last name', '')
  await input(run, 'Jersey number', '14')
  await reach(run, 'Save')
  await s.tap('Save')
  await shown(run, 'Enter a player name.')
  // Safari's tree names a field by its label, never its value: the screen
  // is the only record of what the refused form held.
  await s.capture('names-refused')
  for (let count = 0; count < 2; count++)
    await s.m.swipe({ start: '65%,35%', end: '65%,75%', duration: 400 })
  await input(run, 'First name', 'Paul')
  await input(run, 'Last name', 'Goldschmidt')
  // The jersey again, beside the names: on Safari a key typed one at a time
  // can be lost ("Jose" arrived as "Je"), and sweep-20261130 saved the
  // names with the seeded jersey 1 still in its field.
  await input(run, 'Jersey number', '14')
  // The server refuses the save.
  const setFault = ctx.stack.setFault
  if (setFault == null)
    throw new BlockedError('needs a stack whose fault server can be set')
  await reach(run, 'Save')
  await setFault('api-500')
  try {
    await s.tap('Save')
    await shown(run, 'The server answered 500')
    await s.capture('names-error')
  } finally {
    await setFault(null)
  }
  await s.tap('Save')
  await shown(run, 'Saved.')
  let last: Awaited<ReturnType<typeof stored>> | undefined
  try {
    await until(
      async () => (last = await stored(run, 'away', 0)),
      row =>
        row.first === 'Paul' &&
        row.last === 'Goldschmidt' &&
        row.jersey === '14',
      'the names and jersey saved on the server'
    )
  } catch (error) {
    // Which half arrived says whether the save or the typing failed.
    throw new Error(
      `${(error as Error).message}: the server holds ${JSON.stringify(last)}` +
        (last?.first === 'Paul' && last.last === 'Goldschmidt'
          ? ', the names saved and the jersey did not ("Saved." shows only once the form matches the saved entry, so the form held that jersey)'
          : ''),
      { cause: error }
    )
  }
  for (let count = 0; count < 2; count++)
    await s.m.swipe({ start: '65%,35%', end: '65%,75%', duration: 400 })
  await shown(run, 'Paul Goldschmidt')
  await s.capture('names-settings')
  await pageBack(s)
  await shown(run, 'Paul Goldschmidt')
  await reach(run, 'Paul Goldschmidt')
  await s.capture('names-roster')
  assert(
    await hasPitch(run),
    'Editing a persisted name must preserve the scored pitch'
  )
  if (persistedOnly) return

  // Create Player ends the roster list, below the Save Rosters footer and
  // past the screen's bottom once the list holds every player (sweep 5:
  // y 1096 on an 844-point phone): scrolled to first, as everywhere else.
  await reach(run, 'Create Player')
  await s.tap('Create Player')
  await input(run, 'First Name', 'Jose')
  await input(run, 'Last Name', 'Ramirez')
  await input(run, 'Jersey Number', '11')
  await reach(run, 'Create Player')
  await s.tap('Create Player')
  await shown(run, 'Jose Ramirez')
  await reach(run, 'Jose Ramirez')
  await s.capture('local-card')
  await s.tap('Save Rosters')
  // The events API names a play's players as the public reads them, from
  // their accounts: his setup entry reads "Jose R" (no-names-stored reads its
  // guest as "Willie M"), his full name only in readerNames. So he is known
  // by his first name and initial.
  const named = (player: any, initial: string): boolean =>
    new RegExp(`^Jose ${initial}`).test(player?.fullName ?? '')
  const hasJose = async (): Promise<boolean> => {
    try {
      return Object.values((await latestSetup(run)).players).some(
        (player: any) => named(player, 'R')
      )
    } catch {
      return false
    }
  }
  await until(
    hasJose,
    found => found,
    'creation to persist the created player in the game',
    30000
  )
  const before = await latestSetup(run)
  const original = Object.values(before.players).find((player: any) =>
    named(player, 'R')
  ) as any
  // A scorekeeper manages the rosters of the teams he scores (managesRoster,
  // src/common/roles.ts), so Create Player makes a team roster player
  // (POST /teams/:teamId/roster-players, createRosterPlayer), not a guest of
  // this game: his setup entry is local: false (addRosteredPlayer,
  // src/app/scoring/playerDraft.ts), and his name, hands, jersey and
  // positions are his account's and his membership's, edited on his
  // settings page as Mookie Betts's are. He is the one created here when his
  // scoring id is an account that cannot sign in, named Jose Ramirez, a
  // player of the team whose side lists him, and no guest of this game.
  const team =
    before.sides.away.players.includes(original.id) === true
      ? run.teams.away
      : run.teams.home
  const account = async (): Promise<Record<string, unknown> | undefined> =>
    (
      await stackSql(
        ctx,
        'select u.first_name as first, u.last_name as last, u.login_enabled as login, u.bats, u.throws, m.is_player as player, m.jersey, m.positions from gumbo_ids g join users u on u.id = g.user_id join memberships m on m.user_id = u.id and m.team_id = $2 where g.gumbo_id = $1',
        [original.id, team]
      )
    ).rows[0]
  const made = await account()
  assert.deepEqual(
    {
      first: made?.first,
      last: made?.last,
      login: made?.login,
      player: made?.player
    },
    { first: 'Jose', last: 'Ramirez', login: false, player: true },
    `Jose R (${String(original.id)}) is the player created as Jose Ramirez, on his team's roster: ${JSON.stringify(made)}`
  )
  const { rows: game } = await stackSql(
    ctx,
    'select guests from games where id = $1',
    [run.game]
  )
  assert(
    !Object.values((game[0]?.guests ?? {}) as Record<string, unknown[]>)
      .flat()
      .includes(original.id),
    'The created player is on the team roster, not a guest of this game'
  )
  assert.deepEqual(before.players[original.id], original)
  assert(
    before.sides.away.players.includes(original.id) === true ||
      before.sides.home.players.includes(original.id) === true,
    'The created player belongs to a game roster under his scoring identity'
  )
  const reopen = async (): Promise<void> => {
    await s.shown('Open scoring menu')
    await menuRosters(run)
    await press(run, 'Roster')
  }
  // His row, once the roster read again behind the reopened sheet lists
  // him: by his account (a team roster row, never "game-only player").
  const rowOf = async (label: string): Promise<string> =>
    (await until(
      async () =>
        (await s.texts()).find(
          text =>
            text.startsWith(`${label}, `) && text.endsWith(', edit settings')
        ),
      text => text != null,
      `${label}'s row on the roster`,
      30000
    ))!
  await reopen()
  const row = await rowOf('Jose Ramirez')
  assert(
    !row.includes('game-only player'),
    `Jose Ramirez's row is a team roster player's: ${row}`
  )
  // A name typed and left unsaved: Back keeps the saved one.
  await tapPlayer(run, 'Jose Ramirez')
  await shown(run, 'JERSEY NUMBER')
  await shown(run, 'FIRST NAME')
  await input(run, 'Last name', 'Altuve')
  await pageBack(s)
  await shown(run, 'Tap player to edit.')
  await rowOf('Jose Ramirez')
  assert(
    !(await s.texts()).some(text => text.startsWith('Jose Altuve,')),
    'Back without Save keeps the name'
  )
  assert.equal((await account())?.last, 'Ramirez', 'Nothing unsaved was sent')
  // His name, jersey, hands and position, saved from his settings.
  await tapPlayer(run, 'Jose Ramirez')
  await shown(run, 'JERSEY NUMBER')
  await shown(run, 'FIRST NAME')
  await input(run, 'Last name', 'Altuve')
  // The jersey beside the name, as for Mookie Betts above.
  await input(run, 'Jersey number', '00')
  await reach(run, 'Throws Left')
  await s.tap('Throws Left')
  await reach(run, 'Bats Switch')
  await s.tap('Bats Switch')
  await reach(run, 'Player position DH')
  await s.tap('Player position DH')
  await s.capture('names-local')
  await reach(run, 'Save')
  await s.tap('Save')
  await shown(run, 'Saved.')
  let saved: Record<string, unknown> | undefined
  try {
    saved = await until(
      account,
      row =>
        row?.first === 'Jose' &&
        row.last === 'Altuve' &&
        row.jersey === '00' &&
        row.throws === 'left' &&
        row.bats === 'switch' &&
        JSON.stringify(row.positions) === JSON.stringify(['DH']),
      'his corrected name, jersey, hands and position saved on the server'
    )
  } catch (error) {
    throw new Error(
      `${(error as Error).message}: the server holds ${JSON.stringify(await account())}`,
      { cause: error }
    )
  }
  // Back up to his name in short strokes, and only while it is out of view.
  for (let count = 0; count < 3; count++) {
    if ((await screenNodes(run)).some(node => textOf(node) === 'Jose Altuve'))
      break
    await s.m.swipe({ start: '65%,40%', end: '65%,55%', duration: 400 })
  }
  await shown(run, 'Jose Altuve')
  await s.capture('names-local-saved')
  await pageBack(s)
  // The page's Back is App.tsx `pop` -> `backFromScoringPlayer`
  // (navigation/useAddressBar.ts): it steps to the scoring screen this visit
  // opened from, whose roster editor is still open, as the page holds a pull
  // down while the visit lasts (`usePullContained`). The scoring screen with
  // the editor closed means a pull reloaded the page: the wait below ends at
  // its limit there, and its message says so. Your Home means the visit lost
  // its way back to scoring, so it is named, not read as a missing roster.
  const landed = await until(
    async () => {
      const texts = await s.texts()
      if (texts.includes('Tap player to edit.')) return 'roster'
      if (texts.includes('Your Home')) return 'home'
      return undefined
    },
    where => where != null,
    'the roster (or Your Home) after Back from the saved settings; the scoring screen with the roster editor closed means the page was reloaded',
    30000
  )
  if (landed === 'home') {
    await s.capture('names-local-back-home')
    throw new Error(
      "The page's own Back from Jose Altuve's saved settings landed on Your Home, not on the open roster editor: the visit lost its way back to scoring, App.tsx pop / backFromScoringPlayer on the web (see names-local-saved and names-local-back-home)"
    )
  }
  await shown(run, 'Tap player to edit.')
  await shown(run, 'Jose Altuve, jersey 00, bats switch, throws left')
  await reach(run, 'Jose Altuve')
  await s.capture('names-local-roster')
  // The book names him from his account: the same player, under the same
  // id and assignments, reads by his corrected name.
  await until(
    async () => await latestSetup(run),
    setup => named(setup.players[original.id], 'A'),
    'the same created player to read by his corrected name',
    30000
  )
  const after = await latestSetup(run)
  assert.deepEqual(after.sides, before.sides)
  assert.deepEqual(after.tagOrder, before.tagOrder)
  assert.equal(after.players[original.id].id, original.id)
  assert(
    await hasPitch(run),
    "Editing the created player's settings must retain the scored pitch"
  )
  await s.tap('Cancel')
  await reopen()
  await rowOf('Jose Altuve')
  await tapPlayer(run, 'Jose Altuve')
  await shown(run, 'JERSEY NUMBER')
  await shown(run, 'Jose Altuve')
  writeFileSync(
    ctx.artifact(`${s.surface}-names-report.json`),
    JSON.stringify(
      {
        id: original.id,
        player: after.players[original.id],
        account: saved,
        retainedPitch: await hasPitch(run),
        assignmentsUnchanged: true
      },
      null,
      2
    )
  )
}

/**
 * The scenarios that each run one of the settings visits on a fresh world,
 * after the roster has been staged: `after-return` the other team's
 * same-name player, `pending-save` a held save, `failed-save` a refused one,
 * and `permissions` a revoked role and an empty roster.
 */
const AFTER_RETURN = [
  'after-return',
  'pending-save',
  'failed-save',
  'permissions'
]

/**
 * Mookie Betts's settings beside each team, saved, held, refused and
 * revoked: every visit in turn for `all`, else the one the scenario names.
 * Answers true when the scenario has passed and nothing follows.
 */
async function settings(run: Roster, name: string): Promise<boolean> {
  const { s, ctx } = run
  const all = name === 'all'
  const afterReturn = AFTER_RETURN.includes(name)
  if (!afterReturn) {
    const bookBefore = JSON.stringify(await run.book())
    await tapPlayer(run, 'Mookie Betts')
    await shown(run, 'JERSEY NUMBER')
    await shown(run, 'Mookie Betts')
    await s.capture('player-settings-after')
    await input(run, 'Jersey number', '12')
    await reach(run, 'Player position P')
    await s.tap('Player position P')
    await reach(run, 'Player position SS')
    await s.tap('Player position SS')
    // Settings beside a team edits the jersey and positions; how a player bats
    // and throws is edited away from a team.
    await reach(run, 'Save')
    await s.tap('Save')
    await until(
      async () => await stored(run, 'away', 0),
      row =>
        row.jersey === '12' &&
        JSON.stringify(row.positions) === JSON.stringify(['SS']),
      "the away team's jersey 12 and position SS saved"
    )
    await pageBack(s)
    await shown(run, 'Tap player to edit.')
    await shown(run, 'Mookie Betts, jersey 12, bats right, throws right')
    assert.equal(
      JSON.stringify(await run.book()),
      bookBefore,
      'Settings typing and saves must not change scoring events'
    )
    await reach(run, 'Mookie Betts')
    await s.capture('roster-return')
  }
  if (s.native && all) {
    await tapPlayer(run, 'Mookie Betts')
    await shown(run, 'JERSEY NUMBER')
    await s.tap('Stats')
    await pageBack(s)
    await shown(run, 'Tap player to edit.')
  }
  if (all || name === 'after-return') {
    // Forward can reopen the child; its own tabs remain part of the visit.
    if (!s.native && all) {
      await browserStep(run, 'Forward')
      await shown(run, 'JERSEY NUMBER')
      await browserStep(run, 'Back')
      await shown(run, 'Tap player to edit.')
      await browserStep(run, 'Forward')
      await shown(run, 'JERSEY NUMBER')
      await s.tap('Stats')
      await pageBack(s)
      await shown(run, 'Tap player to edit.')
    }
    await s.tap('Home Team')
    await shown(run, 'Mookie Betts, jersey 1, bats right, throws right')
    await s.tapStarts('Mookie Betts, jersey 1, bats right, throws right,')
    await shown(run, 'JERSEY NUMBER')
    await input(run, 'Jersey number', '0')
    await reach(run, 'Save')
    await s.tap('Save')
    await until(
      async () => await stored(run, 'home', 0),
      row => row.jersey === '0',
      "the home team's jersey 0 saved"
    )
    await pageBack(s)
    await shown(run, 'Mookie Betts, jersey 0')
    await s.tap('Away Team')
    await reach(run, 'Mookie Betts')
    if (name === 'after-return') {
      // The away player keeps the jersey he was saved with.
      await shown(run, 'Mookie Betts, jersey 12')
      return true
    }
  }
  if (!afterReturn || name === 'pending-save') {
    // A save the server holds: Back returns to the roster at once, and the
    // roster shows the jersey once the save lands.
    await tapPlayer(run, 'Mookie Betts')
    await shown(run, 'JERSEY NUMBER')
    await input(run, 'Jersey number', '14')
    const kept = (await stored(run, 'away', 0)).jersey
    const settingsPath = `/api/v1/teams/${run.teams.away}/players/${run.users.away[0]}/settings`
    await holdRequests(ctx, settingsPath, 8000)
    try {
      await reach(run, 'Save')
      await s.tap('Save')
      assert.equal(
        (await stored(run, 'away', 0)).jersey,
        kept,
        'The held save has not reached the server'
      )
      await pageBack(s)
      await shown(run, 'Tap player to edit.')
    } finally {
      await holdRequests(ctx, null)
    }
    await s.shown(literal('Mookie Betts, jersey 14'), 45000)
    await reach(run, 'Mookie Betts')
    if (name === 'pending-save') return true
  }
  if (!afterReturn || name === 'failed-save') {
    // A refused save stays on the form; Back keeps the draft, and a roster
    // that cannot refresh says so until it is retried.
    const setFault = ctx.stack.setFault
    if (setFault == null)
      throw new BlockedError('needs a stack whose fault server can be set')
    await tapPlayer(run, 'Mookie Betts')
    await shown(run, 'JERSEY NUMBER')
    await input(run, 'Jersey number', '13')
    await reach(run, 'Save')
    await setFault('api-500')
    try {
      await s.tap('Save')
      await shown(run, 'The server answered 500')
      await s.capture('settings-save-error')
      await pageBack(s)
      await shown(run, 'Unable to refresh the roster.')
      await s.capture('roster-refresh-error')
    } finally {
      await setFault(null)
    }
    await s.tap('Retry loading roster')
    // A scenario of its own keeps the world's jersey; `all` keeps the 14
    // the held save wrote.
    await shown(
      run,
      `Mookie Betts, jersey ${name === 'failed-save' ? '1,' : '14,'}`
    )
    await until(
      async () =>
        (await s.nodes()).some(
          node =>
            textOf(node) === 'Loading team roster' ||
            node.id === 'Loading team roster'
        ),
      busy => !busy,
      'the roster refresh to finish before the draft is saved'
    )
    // The cleared right field is still staged after every player visit.
    await press(run, 'Defense')
    await shown(run, 'Assign RF')
    await s.tap('Save Rosters')
    await until(
      async () => await s.nodes(),
      nodes =>
        !nodes.some(
          node => textOf(node) === 'Save Rosters' || node.id === 'Save Rosters'
        ) && nodes.some(node => textOf(node)?.startsWith('Undo ') === true),
      'the roster sheet to close before Undo'
    )
    await s.tapStarts('Undo ')
    await s.tapStarts('Undo ')
    await shown(run, 'Nothing to undo')
    await until(
      async () => await hasPitch(run),
      pitched => !pitched,
      'Undo to clear the pitch after undoing the roster change',
      15000
    )
    if (name === 'failed-save') return true
    await s.tap('Open scoring menu')
    await s.tap('Set Team Rosters')
    await press(run, 'Roster')
  }
  // The scorekeeper's role taken away: settings and the full name go.
  await reach(run, 'Mookie Betts')
  await stackSql(ctx, 'delete from scope_roles where user_id = $1', [
    run.world.accounts.scorer.userId
  ])
  await tapPlayer(run, 'Mookie Betts')
  await shown(run, 'Videos')
  // The player's page is denied too. In the app its navigation must finish
  // before its Back arrow can pop.
  if (s.native) await shown(run, 'Profile not available')
  await until(
    async () => await s.nodes(),
    nodes =>
      !nodes.some(
        node =>
          textOf(node) === 'Player settings' ||
          node.id === 'Player settings' ||
          textOf(node)?.includes('JERSEY NUMBER') === true ||
          node.id === 'JERSEY NUMBER' ||
          textOf(node)?.includes('Mookie Betts') === true
      ),
    'revoked Settings and private full name to be gone',
    30000
  )
  await pageBack(s)
  await shown(run, 'Player settings are unavailable for this team.')
  assert(
    !(await s.texts()).some(text => text.includes('Mookie Betts')),
    'Revoked full names are removed'
  )
  await s.capture('permission-revoked')
  const { makeId } = await import('../../../../src/common/ids')
  for (const team of [run.teams.away, run.teams.home])
    await stackSql(
      ctx,
      "insert into scope_roles (id, user_id, scope_type, scope_id, role, granted_at) values ($1, $2, 'team', $3, 'scorekeeper', now())",
      [makeId('scopeRole'), run.world.accounts.scorer.userId, team]
    )
  await s.tap('Cancel')
  await s.tap('Open scoring menu')
  await s.tap('Set Team Rosters')
  await press(run, 'Roster')
  await shown(run, 'Mookie Betts, jersey 14')
  await tapPlayer(run, 'Mookie Betts')
  await shown(run, 'JERSEY NUMBER')
  // The team's roster set aside: it comes back with nobody on it.
  await stackSql(
    ctx,
    'update memberships set team_id = $1 where team_id = $2',
    [run.world.ids.spareTeam, run.teams.away]
  )
  try {
    await pageBack(s)
    await shown(run, 'No players on this team.')
    await s.capture('roster-empty')
  } finally {
    await stackSql(
      ctx,
      'update memberships set team_id = $1 where team_id = $2',
      [run.teams.away, run.world.ids.spareTeam]
    )
  }
  return name === 'permissions'
}

/** What the fault server's event gate answers a scoring edit it refuses. */
const SCORING_REFUSED = 'The fault server refused this scoring edit'

/**
 * Has the fault server refuse the game's scoring edits with a 400, as a
 * server refuses an edit it will not take, or lets them through again.
 */
async function refuseScoring(run: Roster, refused: boolean): Promise<void> {
  const control = run.ctx.stack.control
  if (control == null)
    throw new BlockedError('this stack has no control routes to refuse a save')
  const gate = `event-gate/${run.game}`
  if (!refused) {
    await control.call('DELETE', gate)
    return
  }
  try {
    await control.call('PUT', gate, { mode: 'refuse' })
  } catch (error) {
    if (!String(error).includes('Expected hold or stale')) throw error
    throw new BlockedError(
      "the fault server's event gate (e2e/faults/standIns.ts) only holds a game's scoring edits or answers them stale; it has no mode that refuses one with a 400, which the scoring screen's refused-edit recovery needs"
    )
  }
}

/**
 * The lineup's drag, Defense's clear and drop, the placeholder picker, a
 * game-only player, the history's tags and an exit with an edit refused.
 */
async function regressions(run: Roster): Promise<void> {
  const { s, ctx } = run
  // Earlier Settings visits can move this player below the first viewport;
  // a standalone run gets the same ordering, so it scrolls too.
  await stackSql(
    ctx,
    "update memberships set jersey = '14' where user_id = $1 and team_id = $2",
    [run.users.away[0], run.teams.away]
  )
  await openRosters(run)
  await s.tap('Open scoring menu')
  await s.tap('Set Team Rosters')
  await press(run, 'Lineup')
  // The scorer keeps score for both teams, so the editor, its Defense bench
  // and the team roster name the players in full.
  const nodes = await s.nodes()
  const from = nodes.find(node => textOf(node) === 'Drag Mike Trout')?.bounds
  const to = nodes.find(node => textOf(node) === 'Reorder Mookie Betts')?.bounds
  assert(from != null && to != null)
  await s.m.dragAndDrop({
    from: {
      point: `${Math.round(from.x + from.width / 2)},${Math.round(from.y + from.height / 2)}`
    },
    to: { point: `${Math.round(to.x + to.width / 2)},${Math.round(to.y + 6)}` },
    holdDuration: 700,
    duration: 1000
  })
  const order = [
    ...new Set((await s.texts()).filter(text => text.startsWith('Reorder ')))
  ]
  assert.deepEqual(order.slice(0, 2), [
    'Reorder Mike Trout',
    'Reorder Mookie Betts'
  ])
  await press(run, 'Defense')
  await shown(run, 'CF')
  await press(run, 'Roster')
  await reach(run, 'Create Player')
  await s.tap('Create Player')
  await keyboardAway(run)
  await reach(run, 'Create Placeholder Player')
  await s.tap('Create Placeholder Player')
  await shown(run, 'Select number of players to create')
  await s.tap('Cancel')
  await input(run, 'First Name', 'Jose')
  await input(run, 'Last Name', 'Ramirez')
  await input(run, 'Jersey Number', '11')
  await reach(run, 'Create Player')
  await s.tap('Create Player')
  await reach(run, 'Jose Ramirez')
  await shown(run, 'Jose Ramirez, jersey 11')
  await reach(run, 'Create Player')
  await s.tap('Create Player')
  await keyboardAway(run)
  await reach(run, 'Create Placeholder Player')
  await s.tap('Create Placeholder Player')
  await s.tap('Create')
  // A placeholder saved returns straight to the roster.
  await shown(run, 'game-only player')
  await press(run, 'Defense')
  await s.tap('Clear P')
  await shown(run, 'Assign P')
  const defenders = await s.nodes()
  const pitcher = defenders.find(
    node => textOf(node) === 'Mookie Betts'
  )?.bounds
  const place = defenders.find(node => textOf(node) === 'Assign P')?.bounds
  assert(pitcher != null && place != null)
  await s.m.dragAndDrop({
    from: {
      point: `${Math.round(pitcher.x + pitcher.width / 2)},${Math.round(pitcher.y + pitcher.height / 2)}`
    },
    to: {
      point: `${Math.round(place.x + place.width / 2)},${Math.round(place.y + place.height / 2)}`
    },
    holdDuration: 700,
    duration: 1000
  })
  await shown(run, 'Clear P')
  await s.tap('Cancel')
  // The server refuses the pitch: the screen says so and keeps it to undo.
  await refuseScoring(run, true)
  try {
    await s.tap('Ball')
    await shown(run, SCORING_REFUSED)
    await shown(run, 'Undo Ball')
    await s.tap('Open scoring menu')
    await s.tap('Set Team Rosters')
    await press(run, 'Roster')
    await tapPlayer(run, 'Mookie Betts')
    await shown(run, 'JERSEY NUMBER')
    await s.tap('Home')
    await shown(run, 'Discard and Exit')
    await s.capture('pending-exit')
    await s.tap('Cancel')
    await shown(run, 'JERSEY NUMBER')
    await pageBack(s)
    await shown(run, 'Tap player to edit.')
  } finally {
    await refuseScoring(run, false)
  }
  // When the Undo strip does not read Ball, the book is kept to show what was
  // recorded after the pitch.
  const keepBook = async (): Promise<void> => {
    writeFileSync(
      run.ctx.artifact('undo-ball-book.json'),
      JSON.stringify(await run.book(), null, 2)
    )
  }
  const undoBall = async (): Promise<void> => {
    try {
      await shown(run, 'Undo Ball')
    } catch (error) {
      await keepBook()
      throw error
    }
  }
  await s.tap('Cancel')
  await undoBall()
  await s.tap('Undo Ball')
  await shown(run, 'Nothing to undo')
  await s.tap('Ball')
  await until(
    async () => await run.book(),
    book => book.currentPlay != null,
    'the pitch scored again to reach the server',
    15000
  )
  await undoBall()
  await s.m.waitForAnimationToEnd({ timeout: 3000 })
  const undo = (await s.nodes()).find(
    node => textOf(node) === 'Undo Ball'
  )?.bounds
  if (undo == null) await keepBook()
  assert(undo != null, 'The Undo strip still reads Ball once at rest')
  await s.m.tapOnPoint({
    ...tapPoint({ x: undo.x + undo.width / 2, y: undo.y + undo.height / 2 }),
    longPress: true,
    duration: 650
  })
  await shown(run, 'Tap event to assign a tag.')
  await s.capture('history-continuity')
  await s.tap('Dismiss scoring history')
  await s.tapStarts('Undo ')
  await shown(run, 'Nothing to undo')
  await s.capture('undo-spent')
}

/** The team's roster page, and a player's settings from his row there. */
async function teamPlayerSettings(run: Roster): Promise<void> {
  const { s } = run
  await s.open(`teams/${run.teams.away}?tab=roster`)
  await shown(run, 'Mookie Betts')
  await reach(run, 'Mookie Betts')
  await s.tapStarts('Mookie Betts')
  await s.tap('Player settings')
  await shown(run, 'JERSEY NUMBER')
  await shown(run, 'Mookie Betts')
  await pageBack(s)
}

/** A direct link to a player's settings beside his away team. */
async function linkedPlayerSettings(run: Roster): Promise<void> {
  // A player's page is addressed by his account, not his scoring id.
  await run.s.open(
    `players/${run.users.away[0]}?tab=settings&onTeam=${run.teams.away}`
  )
  await shown(run, 'JERSEY NUMBER')
  await shown(run, 'Mookie Betts')
}

function section(name: string): HarnessScenario {
  return async ctx => {
    const run = await beginRoster(ctx)
    const { s } = run
    if (name === 'lineup-regressions') {
      await regressions(run)
      return
    }
    if (name === 'links') {
      await teamPlayerSettings(run)
      await linkedPlayerSettings(run)
      return
    }
    const fullRoster = name === 'all' || AFTER_RETURN.includes(name)
    if (name === 'after-return' || name === 'permissions')
      // The remaining Settings round trips start from the jersey and
      // position the earlier visits saved.
      await stackSql(
        ctx,
        'update memberships set jersey = $3, positions = $4 where user_id = $1 and team_id = $2',
        [
          run.users.away[0],
          run.teams.away,
          name === 'permissions' ? '14' : '12',
          ['SS']
        ]
      )
    await openRosters(run)
    if (fullRoster || ['names-persisted', 'names'].includes(name))
      await scoreOnePitch(run)
    await menuRosters(run)
    await shown(run, 'Lineup')
    if (name === 'names' || name === 'names-persisted') {
      await names(run, name === 'names-persisted')
      return
    }
    await press(run, 'Lineup')
    await s.capture('lineup')
    await press(run, 'Defense')
    // A staged change every later player visit must keep.
    if (fullRoster) {
      await s.tap('Clear RF')
      await shown(run, 'Assign RF')
    }
    await s.capture('defense')
    await press(run, 'Roster')
    await s.capture('edit-roster')
    await shown(run, 'Mookie Betts')
    await shown(run, 'bats right, throws right')
    await s.tap('Home Team')
    await shown(run, 'Mookie Betts')
    await s.tap('Away Team')
    if (name !== 'm1' && (await settings(run, name))) return
    await s.tap('Cancel')
    if (name === 'all') await teamPlayerSettings(run)
    await linkedPlayerSettings(run)
    if (name === 'm1') await s.capture('player-settings')
    if (name === 'all') await regressions(run)
  }
}

const SECTIONS = [
  'all',
  'names',
  'names-persisted',
  'm1',
  'links',
  ...AFTER_RETURN,
  'lineup-regressions'
]

export default defineHarness({
  id: 'scoring/roster-edit/player-settings',
  title:
    "A scorekeeper edits the roster and players' settings from the scoring screen without losing the book",
  kind: 'e2e',
  covers: [
    'src/app/field/useFieldSurface.ts',
    'src/app/navigation/scoringPlayerReturn.ts',
    'src/app/navigation/useAddressBar.ts',
    'src/app/scoring/ScoringScreen.tsx',
    'src/app/scoring/scoringRosterEdit.ts',
    'src/app/scoring/PlayerEntrySheet.tsx',
    'src/app/screens/PlayerSettingsTab.tsx',
    'src/server/routes/players.ts',
    'src/server/routes/teams.ts'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  // Its refused saves set the stack's API to answer 500 (api-500), which
  // every scenario on the stack sees.
  exclusive: true,
  surfaces: {
    // The scoring screen draws the field in 3D: a GPU, so a physical iPhone.
    'web-safari-ios': {
      devices: [
        { role: SCORER_ROLE, needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    },
    'ios-app': {
      devices: [
        { role: SCORER_ROLE, needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 20,
  guards: [],
  // The scenarios set and clear `api-500` themselves, as setup.
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: Object.fromEntries(SECTIONS.map(name => [name, section(name)]))
})
