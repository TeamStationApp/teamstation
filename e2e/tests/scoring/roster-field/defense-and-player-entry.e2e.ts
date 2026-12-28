import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import {
  defineHarness,
  type HarnessContext,
  type SurfaceNeeds
} from '../../../core/spec'
import { typeIntoField } from '../../../core/typeInto'
import { PLAYER_ENTRY } from '../../../rigs/appFieldIds'
import {
  type Bounds,
  centre,
  heldDrag,
  keyboardShown,
  labelOf,
  type Node,
  openPhoneScorer,
  type PhoneScorer,
  pointOf,
  safeSwipe,
  scorePath,
  screenHeightOf,
  sleep,
  until
} from '../../../rigs/scoring/phoneScorer'
import { backFromRosters } from '../../../rigs/scoring/rosterFooter'

/**
 * The roster editor's defense and its player form on a phone, in the app
 * and in Safari: a held drag up to an empty position fills it and a tap on
 * the whole card clears it; a drop on a filled position replaces its
 * player; the draft survives team and mode switches; Save, reopen and Undo;
 * a lower roster card scrolled into view drags up to the field; Cancel
 * restores the defense; and Create Player takes first name, last name and
 * jersey one after another from the keyboard, Save and Create Another
 * resets and refocuses the form, and placeholders return to the roster.
 * The world's game has fourteen players a side (`roster-players`).
 */

/**
 * A position action's label without the player it names. Android names an
 * empty position by its text, "P, Unassigned", not by its "Assign P" label
 * (the card has no action there): both read as "Assign P".
 */
const label = (node: Node): string =>
  labelOf(node)
    .replace(/^([A-Z0-9]{1,2}), Unassigned$/, 'Assign $1')
    .replace(/^(Clear|Assign) ([^,]+),.*$/, '$1 $2')
const actionPattern = (text: string): string => {
  const empty = /^Assign ([A-Z0-9]{1,2})$/.exec(text)
  if (empty != null) return `^(?:${text}(?:, .*)?|${empty[1]}, Unassigned)$`
  return `^${text}${/^(Clear|Assign) /.test(text) ? '(?:, .*)?' : ''}$`
}

async function acceptance(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('roster-players')
  const app: PhoneScorer = await openPhoneScorer(ctx, 'scorer')
  const { m, platform, browser } = app
  const prefix = browser ? 'safari' : platform
  // On iOS the tree this spec reads gives a text field no value, in Safari
  // and the app alike: what the keyboard typed is judged from the roster
  // row the form saves and on the screen, not the field.
  const valueless = platform === 'ios'
  const lines: string[] = []
  const log = (line: string): void => {
    lines.push(line)
  }
  const all = async (): Promise<Node[]> => await app.nodes()
  /** The largest visible node labelled text, if any: an enabled one, unless `dimmed`. */
  const shown = async (
    text: string,
    dimmed = false
  ): Promise<Bounds | undefined> =>
    (await all())
      .filter(
        node =>
          label(node) === text &&
          node.visible !== false &&
          (dimmed || node.enabled !== false) &&
          (node.bounds?.width ?? 0) > 0 &&
          (node.bounds?.height ?? 0) > 0
      )
      .sort(
        (a, b) =>
          (b.bounds?.width ?? 0) * (b.bounds?.height ?? 0) -
          (a.bounds?.width ?? 0) * (a.bounds?.height ?? 0)
      )[0]?.bounds
  const bounds = async (text: string): Promise<Bounds> => {
    const found = await shown(text)
    expect(found, `${text} is visible`).to.not.equal(undefined)
    return found!
  }
  /** Save Rosters, whose top is the list's foot: dimmed until something changes. */
  const footerBounds = async (): Promise<Bounds> => {
    const found = await shown('Save Rosters', true)
    expect(found, 'Save Rosters is on screen').to.not.equal(undefined)
    return found!
  }
  const noRosterCard = async (name: string): Promise<void> => {
    // Only the "Roster players" column counts: Android also lists a filled
    // position's player name as its own text node ("Player 1", 278x45 px
    // inside "Clear C, #1 Player 1"), which is on the field, not the grid.
    const column = await bounds('Roster players')
    expect(
      !(await all()).some(
        node =>
          label(node) === name &&
          node.bounds != null &&
          node.bounds.y >= column.y &&
          node.bounds.y < column.y + column.height &&
          node.bounds.width >= 80 &&
          node.bounds.height >= 32
      ),
      `${name} left the roster grid`
    ).to.equal(true)
  }
  const tap = async (text: string): Promise<void> => {
    if (!browser) {
      const warning = (await all()).find(
        node =>
          label(node).includes('Open debugger to view warnings') &&
          node.bounds != null
      )
      if (warning?.bounds != null) {
        const b = warning.bounds
        await m.tapOn({
          point: pointOf({ x: b.x + b.width - 22, y: b.y + b.height / 2 })
        })
        await sleep(300)
      }
      await m.assertVisible({ text: actionPattern(text), timeout: 15000 })
      // A sheet still sliding in, or a tab row still sizing its pill (the
      // editor reopened on Roster moves Defense 29 px on a Pixel 8), moves
      // the action under the tap: press once two reads 400 ms apart agree.
      const same = (a: Bounds, b: Bounds): boolean =>
        a.x === b.x &&
        a.y === b.y &&
        a.width === b.width &&
        a.height === b.height
      let previous = await bounds(text)
      let fresh = previous
      let settled = false
      for (let attempt = 0; attempt < 12 && !settled; attempt++) {
        await sleep(400)
        fresh = await bounds(text)
        settled = same(fresh, previous)
        previous = fresh
      }
      expect(
        settled,
        `${text} frame settled (last read ${JSON.stringify(fresh)})`
      ).to.equal(true)
      await m.tapOn({ point: pointOf(centre(fresh)) })
    } else
      await m.tapOn({
        text: actionPattern(text),
        enabled: true,
        timeout: 15000
      })
    await sleep(500)
  }
  const shot = async (name: string): Promise<void> => {
    await m.takeScreenshot({ path: ctx.artifact(`${prefix}-${name}.png`) })
    writeFileSync(
      ctx.artifact(`${prefix}-${name}-hierarchy.json`),
      JSON.stringify(await m.hierarchy(), null, 2)
    )
  }
  const drag = async (fromName: string, toName: string): Promise<void> => {
    await heldDrag(
      m,
      centre(await bounds(fromName)),
      centre(await bounds(toName))
    )
    await sleep(400)
  }
  /**
   * Android's keyboard action key ("Next", "Done"), tapped at its place in
   * the hierarchy: it is the keyboard, so maestro-d's text selectors refuse
   * it as covered by the keyboard.
   */
  const keyboardKey = async (name: string): Promise<Node | undefined> =>
    (await all()).find(
      node =>
        label(node) === name &&
        node.bounds != null &&
        node.bounds.width > 0 &&
        node.bounds.height > 0
    )
  const showsKey = async (name: string): Promise<void> => {
    await until(
      async () => (await keyboardKey(name)) != null,
      `The keyboard shows no ${name} key`,
      15000
    )
  }
  const tapKey = async (name: string): Promise<void> => {
    await showsKey(name)
    const key = (await keyboardKey(name))!.bounds!
    await m.tapOn({ point: pointOf(centre(key)) })
    await sleep(500)
  }
  /**
   * Types `text` into the field the keyboard or the reset just focused,
   * which no tap may move. On iOS WebDriverAgent drops keys when a
   * controlled field redraws under a whole string ("Alex" saved as "Ax",
   * "42" as "4" on an iPhone 15), and the tree this spec reads gives the
   * field no value to read back and retype: one key at a time, as
   * e2e/core/typeInto types a miss.
   */
  const type = async (text: string): Promise<void> => {
    if (platform !== 'ios') {
      await m.inputText({ text })
      return
    }
    await sleep(400)
    for (const character of text) {
      await m.inputText({ text: character })
      await sleep(150)
    }
  }
  /** Whether a field or text node on screen holds exactly `value`. */
  const holds = async (value: string): Promise<boolean> =>
    (await all()).some(node => node.text === value || node.value === value)
  try {
    await app.open(scorePath(world.ids.game))
    await m.assertVisible({ text: '^Open scoring menu$', timeout: 30000 })
    if ((await all()).some(node => label(node) === 'Close')) await tap('Close')
    await tap('Open scoring menu')
    await tap('Set Team Rosters')
    await shot('lineup')
    await tap('Defense')
    await m.assertVisible({ text: '^Defense help$' })
    await m.assertVisible({ text: '^Roster players$' })
    await shot('defense')
    await tap('Clear P')
    await m.assertVisible({ text: actionPattern('Assign P') })

    await drag('Player 1', 'Assign P')
    await m.assertVisible({ text: actionPattern('Clear P') })
    await tap('Clear P')
    await m.assertVisible({ text: actionPattern('Assign P') })
    log('PASS held upward defensive drag and whole-card clear')
    await drag('Player 1', 'Clear C')
    await noRosterCard('Player 1')
    await m.assertVisible({ text: '^Player 2$' })
    await drag('Player 2', 'Assign P')
    await tap('Home Team')
    await tap('Away Team')
    await tap('Lineup')
    await tap('Defense')
    await m.assertVisible({ text: actionPattern('Clear P') })
    log('PASS occupied-target replacement and draft across team/mode switches')
    await tap('Save Rosters')
    // The save is this screen's own: its Undo names it, before and after the
    // editor is reopened and cancelled. Checked on both sides, a lost Undo
    // history shows which step dropped it.
    await m.assertVisible({
      text: actionPattern('Undo Set team roster'),
      timeout: 15000
    })
    await shot('saved')
    await tap('Open scoring menu')
    await tap('Set Team Rosters')
    await tap('Defense')
    await m.assertVisible({ text: actionPattern('Clear P') })
    await backFromRosters(m)
    await shot('reopened-cancelled')
    await tap('Undo Set team roster')
    log('PASS Save/reopen and Undo')
    await tap('Open scoring menu')
    await tap('Set Team Rosters')
    await tap('Defense')
    for (const position of ['P', 'C', '1B', '2B', 'SS'])
      await tap(`Clear ${position}`)
    // Swiped by the tree's own label: Maestro's text match misses the card
    // on some Android phones, whose tree splits its text as "#14 Player"
    // and "14" under a card labelled "Player 14" (Galaxy S23, Android 16).
    const roster = await bounds('Roster players')
    let visible = false
    for (let attempt = 0; attempt < 16; attempt++) {
      const player = (await all()).find(
        node => label(node) === 'Player 14'
      )?.bounds
      visible =
        player != null &&
        player.y >= roster.y &&
        player.y + player.height <= roster.y + roster.height
      if (visible) break
      // Move the card towards the list's middle, at most 60% of it a
      // stroke. A slow stroke keeps iOS momentum from overshooting this
      // short list: maestro-d has no hold before the release.
      const middle = roster.y + roster.height / 2
      const offset =
        player == null ? roster.height : player.y + player.height / 2 - middle
      const travel =
        Math.sign(offset) * Math.min(Math.abs(offset), roster.height * 0.6)
      const x = roster.x + roster.width / 2
      await safeSwipe(
        m,
        { x, y: middle + travel / 2 },
        { x, y: middle - travel / 2 },
        { duration: 1100, screenHeight: screenHeightOf(await all()) }
      )
      await sleep(500)
    }
    expect(visible, 'Lower roster card scrolled into view').to.equal(true)
    await drag('Player 14', 'Assign P')
    await m.assertVisible({ text: actionPattern('Clear P') })
    await noRosterCard('Player 14')
    log('PASS scroll lower roster and drag upward to field')
    // Cancel puts the defense back in the sheet, which stays open.
    await tap('Cancel')
    await backFromRosters(m)
    await tap('Open scoring menu')
    await tap('Set Team Rosters')
    await tap('Defense')
    await m.assertVisible({ text: actionPattern('Clear P') })
    log('PASS Cancel restores original defense')

    await tap('Roster')
    /**
     * Scrolls the roster until Create Player, below its last row, is in
     * view. The roster's list does not keep its place across the player
     * form: after Save and Create Another and Cancel it is back at its top.
     */
    const revealCreatePlayer = async (): Promise<void> => {
      if (browser && platform === 'ios') {
        // Safari's page scrolls under the tabs and the footer: swipe the
        // roster until Create Player sits between them.
        const footer = await footerBounds()
        const tabs = await bounds('Roster')
        const yTop = tabs.y + tabs.height + 24
        const yBottom = footer.y - 24
        for (let attempt = 0; attempt < 10; attempt++) {
          const create = await bounds('Create Player')
          if (create.y >= yTop && create.y + create.height <= footer.y) break
          const x = create.x + create.width / 2
          await safeSwipe(
            m,
            { x, y: yBottom },
            { x, y: yTop },
            { duration: 350, screenHeight: screenHeightOf(await all()) }
          )
          await sleep(400)
        }
      } else {
        // Swipe the roster up until the row is in the tree above the
        // footer. scrollUntilVisible is not used: once Save and Create
        // Another has added a player, the row ends the list partly under
        // the footer, and iOS's scroll reports it not found there, 2 of 2
        // runs on an iPhone 15 (iOS 27.3).
        // The row counts only as bounds() reads it, visible and enabled:
        // on Android a looser match stopped the swipes on a row bounds()
        // then refused (Pixel 10, Android 17).
        // Android moves the list about half a swipe's length: seven swipes
        // of 320 px went five rows down a fifteen-player roster (Pixel 10,
        // Android 17), so Android swipes farther and more often.
        const tries = platform === 'android' ? 14 : 8
        const lift = platform === 'android' ? 600 : 320
        for (let attempt = 0; attempt < tries; attempt++) {
          const footer = await footerBounds()
          const create = await shown('Create Player')
          if (create != null && create.y < footer.y) break
          if (attempt === tries - 1) await shot('create-player-unrevealed')
          const x = footer.x - 120
          await safeSwipe(
            m,
            { x, y: footer.y - 60 },
            { x, y: footer.y - 60 - lift },
            { duration: 600, screenHeight: screenHeightOf(await all()) }
          )
          await sleep(400)
        }
        // The row's top edge shows first, at the list's foot: its centre,
        // where tap() presses, is then under the footer (on iOS the
        // Dictation mic, whose Push to talk shows instead of the form).
        // Nudge the list up until the whole row sits above it.
        for (let attempt = 0; attempt < 4; attempt++) {
          const footer = await footerBounds()
          const create = await bounds('Create Player')
          const overlap = create.y + create.height - (footer.y - 12)
          if (overlap <= 0) break
          // Left of the mic's Push to talk label, which floats over the
          // list's foot.
          const x = create.x + 60
          const from = footer.y - 40
          await safeSwipe(
            m,
            { x, y: from },
            { x, y: from - Math.min(overlap + 48, 320) },
            { duration: 600, screenHeight: screenHeightOf(await all()) }
          )
          await sleep(400)
        }
      }
    }
    await revealCreatePlayer()
    await tap('Create Player')
    await m.assertVisible({ text: '^First Name$' })
    /** Scrolls the player form `direction` until `name` is in view. */
    const revealPlayerAction = async (
      name: string,
      direction: 'up' | 'down'
    ): Promise<void> => {
      if (browser && platform === 'ios') {
        const header = await bounds('Create Player, web dialog')
        const upper = header.y + header.height * 0.35
        const lower = header.y + header.height * 0.85
        const x = header.x + header.width / 2
        for (let attempt = 0; attempt < 5; attempt++) {
          const item = (await all()).find(
            node =>
              label(node) === name &&
              node.bounds != null &&
              node.bounds.width > 100
          )?.bounds
          if (
            item != null &&
            item.y >= header.y + 80 &&
            item.y + item.height < header.y + header.height - 8
          )
            break
          const from = direction === 'up' ? upper : lower
          const to = direction === 'up' ? lower : upper
          await safeSwipe(
            m,
            { x, y: from },
            { x, y: to },
            { duration: 350, screenHeight: screenHeightOf(await all()) }
          )
          await sleep(350)
        }
      } else
        await m.scrollUntilVisible({
          element: { text: actionPattern(name) },
          direction: direction === 'up' ? 'UP' : 'DOWN',
          timeout: 15000
        })
      await m.assertVisible({ text: actionPattern(name) })
    }
    /**
     * Closes the player form with its own Cancel, in the sheet's header
     * beside the Create Player title. The roster editor's Cancel stays in the
     * iOS tree behind the sheet and is the larger of the two, so tap('Cancel')
     * presses its place, which the form covers (its Bats switch). A tap the
     * form did not take is made again on a fresh read.
     */
    const cancelPlayerForm = async (): Promise<void> => {
      for (let attempt = 1; ; attempt++) {
        const found = await all()
        const title = found
          .filter(
            node =>
              label(node) === 'Create Player' &&
              node.bounds != null &&
              node.bounds.height > 0
          )
          .sort((a, b) => a.bounds!.y - b.bounds!.y)[0]?.bounds
        const header =
          browser || title == null
            ? undefined
            : found.find(
                node =>
                  label(node) === 'Cancel' &&
                  node.bounds != null &&
                  node.bounds.width > 0 &&
                  node.bounds.height > 0 &&
                  Math.abs(
                    centre(node.bounds).y - (title.y + title.height / 2)
                  ) < 40
              )?.bounds
        if (header == null) await tap('Cancel')
        else {
          await m.tapOn({ point: pointOf(centre(header)) })
          await sleep(500)
        }
        try {
          await m.assertNotVisible({ text: '^First Name$', timeout: 5000 })
          return
        } catch (error) {
          if (attempt >= 3) throw error
        }
      }
    }
    await revealPlayerAction('Create Placeholder Player', 'down')
    await revealPlayerAction('First Name', 'up')
    if (platform === 'ios')
      expect(
        await keyboardShown(m),
        'Creating a player does not open the keyboard automatically'
      ).to.equal(false)
    // The tapped field is typed by its id and read back where the raw tree
    // values it; the fields after it are the ones Next, Enter and the reset
    // focus, which is this spec's subject, so they are typed raw. In Safari
    // the field is pressed where it lies and typed raw, the press this
    // sheet was proven with (iPhone 15, iOS 27.3), until a web-safari-ios
    // run proves typeIntoField here.
    if (browser) {
      await m.tapOn({ point: pointOf(centre(await bounds('First Name'))) })
      await type('Alex')
    } else await typeIntoField(m, PLAYER_ENTRY.firstName, 'Alex')
    if (platform === 'android') {
      await tapKey('Next')
      await showsKey('Next')
    } else await m.pressKey({ key: 'Enter' })
    await sleep(700)
    await type('Demo')
    if (platform === 'android') {
      await tapKey('Next')
      await showsKey('Done')
    } else await m.pressKey({ key: 'Enter' })
    await sleep(700)
    await type('42')
    if (platform === 'android') {
      await tapKey('Done')
      await until(
        async () => (await keyboardKey('Done')) == null,
        'The keyboard stayed after Done'
      )
    } else await m.pressKey({ key: 'Enter' })
    await sleep(700)
    // On iOS what the keyboard typed is read back from the roster row the
    // form saves, after Save and Create Another below.
    if (!valueless)
      for (const value of ['Alex', 'Demo', '42'])
        expect(await holds(value), `Field contains ${value}`).to.equal(true)
    if (platform === 'ios')
      expect(
        await keyboardShown(m),
        'Keyboard dismissed after jersey submit'
      ).to.equal(false)
    await shot('player')
    await revealPlayerAction('Create Placeholder Player', 'down')
    log('PASS sequential keyboard entry and placeholder action available')
    await revealPlayerAction('Save and Create Another Player', 'down')
    await tap('Save and Create Another Player')
    await m.assertVisible({ text: '^First Name$' })
    if (valueless)
      // Behind the sheet, the tree keeps the roster's rows: the player
      // the keyboard entered is a new one, named and numbered. Create Player
      // on a saved game makes him a team player with an account, so his row
      // has no "game-only player" (editRosterLabel in scoringRosterEdit.ts).
      await until(
        async () =>
          (await all()).some(node =>
            /^Alex Demo, jersey 42, .*edit settings$/.test(labelOf(node))
          ),
        'The roster has no row for Alex Demo, jersey 42'
      )
    // On iOS no field shows its value in the tree: the reset is judged
    // with the focus, at the checkpoint below.
    await shot('player-reset')
    log('PASS Save and Create Another resets and refocuses form')
    await type('Mookie')
    if (valueless)
      // Neither the reset nor the focus is in the iOS tree (no field
      // values): both are judged on the screen.
      await ctx.checkpoint(
        `${prefix}-player-reset`,
        {
          expect: [{ text: '^First Name$' }],
          compare: 'ai',
          prompt:
            'In the Create Player sheet, the First Name field reads Mookie, and the Last Name and Jersey Number fields are empty.'
        },
        m
      )
    await cancelPlayerForm()
    await revealCreatePlayer()
    await tap('Create Player')
    await revealPlayerAction('Create Placeholder Player', 'down')
    await tap('Create Placeholder Player')
    await m.assertVisible({ text: '^Select number of players to create.$' })
    await tap('Create')
    await m.assertNotVisible({ text: '^First Name$' })
    await m.assertVisible({ text: '^Save Rosters$' })
    log('PASS placeholder addition closes player entry and returns to roster')
  } finally {
    writeFileSync(
      ctx.artifact(`${prefix}-field-acceptance.log`),
      lines.join('\n') + '\n'
    )
  }
}

const phone = (needs: string): SurfaceNeeds => ({
  // The scoring screen's field draws in 3D: a GPU, so a physical phone.
  devices: [
    { role: 'device', needs: [needs, 'gpu'], simulator: 'never' as const }
  ]
})

export default defineHarness({
  id: 'scoring/roster-field/defense-and-player-entry',
  title: 'Held drags fill the defense and the player form takes the keyboard',
  kind: 'e2e',
  covers: [
    'src/app/scoring/RosterEditor.tsx',
    'src/app/scoring/RosterSelector*.tsx',
    'src/app/scoring/PlaceholderPlayersSheet.tsx',
    'src/app/scoring/playerDraft.ts'
  ],
  stack: 'isolated',
  fixtures: ['roster-players'],
  exclusive: false,
  surfaces: {
    'ios-app': phone('ios-phone'),
    'android-app': phone('android-phone'),
    'web-safari-ios': phone('ios-phone')
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  // One AI checkpoint on iOS, in Safari or the app.
  costUsd: 0.05,
  minutes: 15,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'defense-and-player-entry': acceptance
  }
})
