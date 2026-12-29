import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

const ROOT = join(__dirname, '../../..')

/**
 * The scoring folders other lanes keep, and the shared scoring rig lane 0
 * keeps: their typing is theirs to bring under the rule.
 */
const NOT_LANE_B = [
  'e2e/tests/scoring/modals/',
  'e2e/tests/scoring/sheet-flows/',
  'e2e/tests/scoring/phone-web/',
  'e2e/rigs/scoring/scorerSheets.ts'
]

/**
 * Where a raw `inputText` may stay, and why. Anywhere else a field is typed
 * into through `typeIntoField` (e2e/core) or the scorer sheets' `input`,
 * which tap, clear, type and read the field back: on iOS 27 a field just
 * tapped drops the keys of a raw `inputText`. `typeIntoField` taps a field
 * by its id (the app's testID; e2e/rigs/appFieldIds.ts lists the player
 * and walk-up fields' ids), else by its label as a text field's id, else
 * by its label's text, and catches a dropped key where the tree reports
 * the field's value. A file stays below only for typing a tapped field
 * cannot take (into whatever has focus, or a payload too long to retype),
 * or for desktop Chrome, where keys do not drop.
 */
const ALLOWED: Record<string, string> = {
  // Puppeteer-style keyboard adapters for a web page: they type at whatever
  // has focus, as page.keyboard.type does, not into a field they tap.
  'e2e/rigs/scoring/webScorer.ts': 'a page keyboard adapter',
  // Its subject is keyboard focus movement: after the tapped First Name,
  // typed through typeIntoField in the app (in Safari pressed where it lies
  // and typed raw, until a web-safari-ios run proves typeIntoField on that
  // sheet), it types into the field the keyboard's
  // Next or Enter, or the form's reset, has just focused, which a tap
  // would move. On iOS the tree it reads gives those fields no value, so
  // it types them a key at a time.
  'e2e/tests/scoring/roster-field/defense-and-player-entry.e2e.ts':
    'keyboard focus movement: Next, Enter and the reset focus the field typed',
  // A QR payload of hundreds of characters, typed in 48-character runs on
  // iOS and Safari into its field (testID lineupQrPayload): whole, it can
  // lose a character, and typeIntoField's key-at-a-time retry, 2.5 s a
  // key, would take minutes. Android sets it by its id.
  'e2e/tests/scoring/lineup-qr/share-import.e2e.ts':
    'a long payload in runs: a key-at-a-time retry would take minutes; Android sets it by its id',
  // Desktop Chrome only, where keys do not drop.
  'e2e/rigs/scoring/practiceGame.ts': 'web-chromium only',
  'e2e/tests/scoring/coach-game/added-notice.e2e.ts': 'web-chromium only',
  'e2e/tests/scoring/existing-player/add-from-rosters.e2e.ts':
    'web-chromium only',
  'e2e/tests/scoring/defensive-setup/current-setup.e2e.ts': 'web-chromium only',
  'e2e/tests/scoring/defensive-sheet/sheet-layout.e2e.ts': 'web-chromium only',
  'e2e/tests/scoring/event-info/attendance.e2e.ts': 'web-chromium only',
  'e2e/tests/scoring/event-info/game-info.e2e.ts': 'web-chromium only',
  'e2e/tests/scoring/game-form/create-game.e2e.ts': 'web-chromium only',
  'e2e/tests/scoring/game-plan/coaching-screen.e2e.ts': 'web-chromium only',
  'e2e/tests/scoring/player-names/no-names-stored.e2e.ts': 'web-chromium only',
  'e2e/tests/scoring/server-sync/scored-into-server.e2e.ts': 'web-chromium only'
}

/** The source with its comments blanked out, line breaks kept. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, comment =>
    comment.replace(/[^\n]/g, ' ')
  )
}

/**
 * The lines of `source` that type raw: each `.inputText(` call, unless its
 * argument sets the field by its id (`{ text, id }`, on one line or many),
 * and each `inputText` used any other way (destructured, by a string key,
 * passed along), which could type raw under another name.
 */
export function rawTypingLines(source: string): number[] {
  const code = withoutComments(source)
  const lineOf = (at: number): number => code.slice(0, at).split('\n').length
  const lines: number[] = []
  for (const use of code.matchAll(/inputText/g)) {
    const at = use.index
    const call = /^\.inputText\(\s*(\{[^}]*\})?/.exec(code.slice(at - 1))
    if (code[at - 1] === '.' && call != null) {
      if (call[1] == null || !/\bid\s*:/.test(call[1])) lines.push(lineOf(at))
    } else lines.push(lineOf(at))
  }
  return [...new Set(lines)]
}

function sources(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory()
      ? sources(join(dir, entry.name))
      : entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')
        ? [join(dir, entry.name)]
        : []
  )
}

/** Each raw `inputText` in lane B's scoring specs and rigs the rule forbids. */
export function rawTyping(): string[] {
  return ['e2e/tests/scoring', 'e2e/rigs/scoring']
    .flatMap(sources)
    .filter(file => !NOT_LANE_B.some(prefix => file.startsWith(prefix)))
    .filter(file => ALLOWED[file] == null)
    .flatMap(file =>
      rawTypingLines(readFileSync(join(ROOT, file), 'utf8')).map(
        line => `${file}:${line}`
      )
    )
}

describe('lane B scoring specs type through typeIntoField or input()', function () {
  it('call no raw inputText outside the allow-list', function () {
    expect(rawTyping()).deep.equals([])
  })

  it('allow only files that exist and still type raw', function () {
    for (const file of Object.keys(ALLOWED))
      expect(
        rawTypingLines(readFileSync(join(ROOT, file), 'utf8')),
        file
      ).not.deep.equals([])
  })

  it('reads whole calls, aliases and comments as the rule means them', function () {
    expect(rawTypingLines("await m.inputText({ text: 'Alex' })")).deep.equals([
      1
    ])
    // A field set by its id types no keys, however the call is wrapped.
    expect(
      rawTypingLines("await m.inputText({ text, id: 'payload' })")
    ).deep.equals([])
    expect(
      rawTypingLines(
        "await m.inputText({\n  text,\n  id: 'lineupQrPayload'\n})"
      )
    ).deep.equals([])
    // Under another name it still types raw.
    expect(
      rawTypingLines('const { inputText } = m\nawait inputText({ text })')
    ).deep.equals([1, 2])
    expect(rawTypingLines("await m['inputText']({ text })")).deep.equals([1])
    // Words in a comment are not a call.
    expect(
      rawTypingLines('// no raw inputText here\n/* nor m.inputText( */')
    ).deep.equals([])
  })
})
