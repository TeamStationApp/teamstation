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

const ALLOWLIST = 'src/test/divisionWord.allow.json'

/** A line that says the word. */
export interface Mention {
  path: string
  line: number
  text: string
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
 * Whether an allowlist entry keeps a mention: an entry is a file's path, a
 * glob (`src/migrate/migrations/**`), or `path:line` for that line alone.
 */
export function allowedBy(
  entries: readonly string[]
): (mention: Mention) => boolean {
  const lines = new Set<string>()
  const files = new Set<string>()
  const globs: string[] = []
  for (const entry of entries) {
    if (/:\d+$/.test(entry)) lines.add(entry)
    else if (/[*?[{]/.test(entry)) globs.push(entry)
    else files.add(entry)
  }
  return ({ path, line }) =>
    files.has(path) ||
    lines.has(`${path}:${line}`) ||
    globs.some(glob => matchesGlob(path, glob))
}

/** How a mention prints: `path:line: text`. */
export function described({ path, line, text }: Mention): string {
  return `${path}:${line}: ${text}`
}

describe('the word division', () => {
  describe('allowlist', () => {
    const mention = (path: string, line: number): Mention => ({
      path,
      line,
      text: 'the season'
    })

    it('finds each line that says the word, in any case', () => {
      expect(
        mentions('src/a.ts', 'one\nA Season starts\r\nthree\nSEASONS')
      ).deep.equals([
        { path: 'src/a.ts', line: 2, text: 'A Season starts' },
        { path: 'src/a.ts', line: 4, text: 'SEASONS' }
      ])
      expect(described(mention('src/a.ts', 2))).equals('src/a.ts:2: the season')
    })

    it('fails a line no entry names', () => {
      const allowed = allowedBy(['src/b.ts', 'src/a.ts:3', 'src/old/**'])
      expect(allowed(mention('src/a.ts', 2))).equals(false)
      expect(allowed(mention('src/oldish.ts', 1))).equals(false)
    })

    it('passes every line of a listed file', () => {
      const allowed = allowedBy(['src/a.ts'])
      expect(allowed(mention('src/a.ts', 1))).equals(true)
      expect(allowed(mention('src/a.ts', 90))).equals(true)
      expect(allowed(mention('src/a.tsx', 1))).equals(false)
    })

    it('passes the files under a listed glob', () => {
      const allowed = allowedBy(['src/migrate/migrations/**'])
      expect(allowed(mention('src/migrate/migrations/001init.ts', 4))).equals(
        true
      )
      expect(
        allowed(mention('src/migrate/migrations/deep/fixture.sql', 9))
      ).equals(true)
      expect(allowed(mention('src/migrate/runner.ts', 4))).equals(false)
    })

    it('passes the listed line of a file and no other', () => {
      const allowed = allowedBy(['e2e/core/modules.ts:41'])
      expect(allowed(mention('e2e/core/modules.ts', 41))).equals(true)
      expect(allowed(mention('e2e/core/modules.ts', 42))).equals(false)
    })
  })

  it('names the group of teams in every line the allowlist does not keep', function () {
    this.timeout(60000)
    const allowed = allowedBy(
      JSON.parse(readFileSync(ALLOWLIST, 'utf8')) as string[]
    )
    const found = ROOTS.flatMap(textFiles)
      .sort()
      .flatMap(path => mentions(path, readFileSync(path, 'utf8')))
      .filter(mention => !allowed(mention))
    if (found.length > 0)
      expect.fail(
        `${found.length} lines say "season" outside ${ALLOWLIST}:\n` +
          found.map(described).join('\n')
      )
  })
})
