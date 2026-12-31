import {
  closeSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync
} from 'node:fs'
import { join, matchesGlob } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

/**
 * The group of teams that play together is a division (TeamStation 2.0).
 * "Season" is left only where an entry of the allowlist keeps it: the old
 * migrations and their tests, the 1.x shapes the server still answers, and
 * English time spans ("the whole season").
 */
const WORD = /season/i

/** The trees the word is looked for in. */
const ROOTS = ['src', 'scripts', 'tools', 'native/scheduler', 'e2e', 'docs']

/** Dependencies and build output, never sources. */
const SKIPPED = new Set(['node_modules', 'build'])

/** How far into a file a NUL byte marks it binary, as git decides. */
const BINARY_PROBE = 8000

/**
 * What may say the word. To let a new line in, copy its text from the failure,
 * without the `path:line: ` before it and the `(1 allowed in this file)` after
 * it. Put a backslash before each `"` and `\` in it, as JSON asks, and add it
 * under its path as `"<text>": 1`, or raise the number that is there. Only a
 * line that means the word belongs in it.
 */
const ALLOWLIST = 'src/test/divisionWord.allow.json'

/** What may say the word: whole files, and lines by what they say. */
export interface Allowlist {
  /** A file's path, or a glob (`src/migrate/migrations/**`). */
  files: readonly string[]
  /** For each path, how often a trimmed line may stand in it at most. */
  lines: Readonly<Record<string, Readonly<Record<string, number>>>>
}

/** A line that says the word. */
export interface Mention {
  path: string
  line: number
  text: string
}

/** A mention the allowlist does not keep. */
export interface Refused extends Mention {
  /** How many lines like it its file may hold. */
  allowed: number
}

/** Whether the start of the file at `path` holds a NUL byte. */
function binary(path: string): boolean {
  const probe = Buffer.alloc(BINARY_PROBE)
  const fd = openSync(path, 'r')
  try {
    return probe.subarray(0, readSync(fd, probe)).includes(0)
  } finally {
    closeSync(fd)
  }
}

/**
 * Every text file under `dir`, as a `/`-separated path from the checkout. A
 * unit test starts no child process, so this reads the tree itself rather
 * than asking `git grep`.
 */
function textFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    if (entry.isDirectory())
      return SKIPPED.has(entry.name) ? [] : textFiles(path)
    return entry.isFile() && !binary(path) ? [path.split('\\').join('/')] : []
  })
}

/** The lines of `text` that say the word, in any case. */
export function mentions(path: string, text: string): Mention[] {
  return text
    .split(/\r?\n/)
    .flatMap((line, index) =>
      WORD.test(line) ? [{ path, line: index + 1, text: line.trim() }] : []
    )
}

/**
 * The mentions, given in page order, that the allowlist does not keep. A line
 * may stand anywhere in its file, but no more often than its number.
 */
export function notAllowed(
  { files, lines }: Allowlist,
  found: readonly Mention[]
): Refused[] {
  const whole = new Set(files)
  const globs = files.filter(entry => /[*?[{]/.test(entry))
  // Maps, since a path or a text can be a name every object has.
  const most = new Map(
    Object.entries(lines).map(([path, texts]) => [
      path,
      new Map(Object.entries(texts))
    ])
  )
  const counts = new Map<string, Map<string, number>>()
  return found.flatMap(mention => {
    const { path, text } = mention
    if (whole.has(path)) return []
    const seen = counts.get(path) ?? new Map<string, number>()
    counts.set(path, seen)
    const count = (seen.get(text) ?? 0) + 1
    seen.set(text, count)
    const number = most.get(path)?.get(text)
    const allowed = typeof number === 'number' ? number : 0
    return count <= allowed || globs.some(glob => matchesGlob(path, glob))
      ? []
      : [{ ...mention, allowed }]
  })
}

/** How a mention prints: `path:line: text`. */
export function described({ path, line, text }: Mention): string {
  return `${path}:${line}: ${text}`
}

/** How a refused mention prints: with the number, if its text has one. */
function refusal(refused: Refused): string {
  const { allowed } = refused
  return (
    described(refused) +
    (allowed > 0 ? ` (${allowed} allowed in this file)` : '')
  )
}

describe('the word division', () => {
  describe('allowlist', () => {
    /** What the list says of these files, given as their texts. */
    const refusals = (
      list: Partial<Allowlist>,
      texts: Array<[path: string, text: string]>
    ): string[] =>
      notAllowed(
        { files: [], lines: {}, ...list },
        texts.flatMap(([path, text]) => mentions(path, text))
      ).map(refusal)
    const once = { lines: { 'src/a.ts': { 'the season': 1 } } }
    const twice = { lines: { 'src/a.ts': { 'the season': 2 } } }

    it('finds each line that says the word, in any case', () => {
      expect(
        mentions('src/a.ts', 'one\nA Season starts\r\nthree\nSEASONS')
      ).deep.equals([
        { path: 'src/a.ts', line: 2, text: 'A Season starts' },
        { path: 'src/a.ts', line: 4, text: 'SEASONS' }
      ])
      expect(
        described({ path: 'src/a.ts', line: 2, text: 'the season' })
      ).equals('src/a.ts:2: the season')
    })

    it('passes every line of a listed file', () => {
      const text = 'the season\nthe season\nSeasons'
      const list = { files: ['src/a.ts'] }
      expect(refusals(list, [['src/a.ts', text]])).deep.equals([])
      expect(refusals(list, [['src/a.tsx', 'the season']])).deep.equals([
        'src/a.tsx:1: the season'
      ])
    })

    it('passes the files under a listed glob', () => {
      expect(
        refusals({ files: ['src/old/**'] }, [
          ['src/old/001init.ts', 'the season\nthe season'],
          ['src/old/deep/fixture.sql', 'the season'],
          ['src/oldish.ts', 'the season']
        ])
      ).deep.equals(['src/oldish.ts:1: the season'])
    })

    it('passes a listed line wherever it stands in its file', () => {
      for (const text of [
        'the season',
        '\nthe season',
        'one\ntwo\nthe season\r\n',
        '    the season  '
      ])
        expect(refusals(once, [['src/a.ts', text]]), text).deep.equals([])
    })

    it('fails a line no entry names', () => {
      expect(
        refusals(once, [
          ['src/a.ts', 'the season\na season'],
          ['src/b.ts', 'one\na season']
        ])
      ).deep.equals(['src/a.ts:2: a season', 'src/b.ts:2: a season'])
    })

    it('fails a listed line with one word changed, or in another file', () => {
      expect(
        refusals(once, [
          ['src/a.ts', 'this season'],
          ['src/b.ts', 'the season']
        ])
      ).deep.equals(['src/a.ts:1: this season', 'src/b.ts:1: the season'])
    })

    it('fails each copy of a line past its number, and says the number', () => {
      expect(
        refusals(once, [['src/a.ts', 'the season\none\n  the season']])
      ).deep.equals(['src/a.ts:3: the season (1 allowed in this file)'])
      const copy = 'the season\n'
      expect(refusals(twice, [['src/a.ts', copy.repeat(2)]])).deep.equals([])
      expect(refusals(twice, [['src/a.ts', copy.repeat(4)]])).deep.equals([
        'src/a.ts:3: the season (2 allowed in this file)',
        'src/a.ts:4: the season (2 allowed in this file)'
      ])
    })

    it('passes fewer copies of a line than its number, or none', () => {
      expect(refusals(twice, [['src/a.ts', 'the season']])).deep.equals([])
      expect(refusals(twice, [['src/a.ts', 'one']])).deep.equals([])
    })

    it('counts the copies in each file apart', () => {
      const lines = { ...once.lines, 'src/b.ts': { 'the season': 1 } }
      const text = 'the season'
      expect(
        refusals({ lines }, [
          ['src/a.ts', text],
          ['src/b.ts', text]
        ])
      ).deep.equals([])
    })

    it('knows no path or line by a name every object has', () => {
      const read = (json: string): Partial<Allowlist> =>
        JSON.parse(json) as Partial<Allowlist>
      const texts: Array<[string, string]> = [
        ['constructor', 'the season'],
        ['__proto__', 'the season']
      ]
      expect(refusals({}, texts)).deep.equals([
        'constructor:1: the season',
        '__proto__:1: the season'
      ])
      expect(
        refusals(
          read(
            '{"lines":{"constructor":{"the season":1},"__proto__":{"the season":1}}}'
          ),
          texts
        )
      ).deep.equals([])
      // A text too: the scan finds no such line, but the list may be handed one.
      const named = ['constructor', '__proto__'].map(text => ({
        path: 'src/a.ts',
        line: 1,
        text
      }))
      const none = { files: [], lines: { 'src/a.ts': {} } }
      expect(notAllowed(none, named)).length(2)
      const both =
        '{"files":[],"lines":{"src/a.ts":{"constructor":1,"__proto__":1}}}'
      expect(notAllowed(JSON.parse(both) as Allowlist, named)).length(0)
    })

    it('allows no more than the last of an entry given twice, and nothing by what is no number', () => {
      const text = 'the season\nthe season'
      for (const [json, first] of [
        ['{"src/a.ts":{"the season":2,"the season":1}}', 2],
        ['{"src/a.ts":{"the season":2},"src/a.ts":{"the season":1}}', 2],
        ['{"src/a.ts":{"the season":2},"src/a.ts":{}}', 1],
        ['{"src/a.ts":{"the season":"2"}}', 1],
        ['{"src/a.ts":{"the season":true}}', 1],
        ['{"src/a.ts":{"the season":null}}', 1]
      ] as Array<[string, number]>) {
        const lines = JSON.parse(json) as Allowlist['lines']
        const refused = notAllowed(
          { files: [], lines },
          mentions('src/a.ts', text)
        )
        expect(refused[0]?.line, json).equals(first)
      }
    })
  })

  it('names the group of teams in every line the allowlist does not keep', function () {
    this.timeout(60000)
    const list = JSON.parse(readFileSync(ALLOWLIST, 'utf8')) as Allowlist
    const found = notAllowed(
      list,
      ROOTS.flatMap(textFiles)
        .sort()
        .flatMap(path => mentions(path, readFileSync(path, 'utf8')))
    )
    if (found.length > 0)
      expect.fail(
        `${found.length} lines say "season" outside ${ALLOWLIST}:\n` +
          found.map(refusal).join('\n')
      )
  })
})
