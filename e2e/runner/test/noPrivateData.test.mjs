// The runner holds no private data: every git-tracked text file under
// e2e/runner (`git ls-files e2e/runner`, less this file and the vendored
// client archives, so the installed node_modules is never read) is scanned
// for the shapes below, and any hit fails. The patterns are written here and
// nothing is read from outside the repository. Each is spelled so that this
// file does not hold the text it looks for.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = execFileSync('git', ['-C', HERE, 'rev-parse', '--show-toplevel'], {
  encoding: 'utf8'
}).trim()
const SELF = relative(ROOT, fileURLToPath(import.meta.url))

/** What no file under e2e/runner may hold, each with what it is. */
export const PATTERNS = [
  { what: 'a home path', pattern: /\/Users\// },
  { what: 'a home path', pattern: /\.cursor\// },
  { what: 'the private repository', pattern: /teamstation-dev(?:o)ps/i },
  { what: 'a DigitalOcean token', pattern: /dop_v1_[0-9a-f]+/ },
  { what: 'a Mason key', pattern: /mason_v1_[0-9a-f]+/ },
  { what: 'an Anthropic key', pattern: /sk-ant-[A-Za-z0-9_-]{20,}/ },
  { what: 'an xAI key', pattern: /xai-[A-Za-z0-9_-]{20,}/ },
  { what: 'an AWS access key', pattern: /AKIA[A-Z0-9]{16}/ },
  { what: 'a private bucket', pattern: /-{2}dev-media/ },
  // A pool name's shape: the names themselves are Mason's address pairs (site.mjs).
  { what: 'a pool name', pattern: /\be2e-\d{2}\b/ }
]

/**
 * Infrastructure names, handed over by Mason (site.mjs) and never
 * committed, known here by their SHA-256 alone so this file spells none of
 * them: a line's every dotted name, and each run of its labels, is hashed
 * and looked up.
 */
export const NAME_DIGESTS = new Map([
  [
    '6567968158f98fae44525388dbf12b9c1165b7ecd0d74bfffab847febf6c0791',
    'the stack domain'
  ],
  [
    '7ff596a59c5c0588b844a301b98a3a68e77b6fe9b47ddc9b12df7db34a834b41',
    'the testing bucket'
  ],
  [
    'd41f28b004f4a5dc87d7f1dbde83432852c3234cbf8639e040f090856ea2c673',
    'a Mason address'
  ],
  [
    'ef0901b67eabdf07833d991b0e4187c5cc61d0760db0711dc4c820ed63edd751',
    'the test mailbox domain'
  ]
])

const sha256 = text => createHash('sha256').update(text).digest('hex')

/** Each name in `line` whose digest `digests` holds: every run of a word's dot-separated labels, either side of an `@`. */
export function namesIn(line, digests = NAME_DIGESTS) {
  const out = []
  for (const word of line.toLowerCase().match(/[a-z0-9][a-z0-9.@_-]*/g) ?? [])
    for (const part of word.split('@')) {
      const labels = part.split('.').filter(label => label !== '')
      for (let from = 0; from < labels.length; from++)
        for (let to = from + 1; to <= labels.length; to++) {
          const name = labels.slice(from, to).join('.')
          const what = digests.get(sha256(name))
          if (what != null) out.push({ what, match: name })
        }
    }
  return out
}

/** Each hit in `text`: `{ line, what, match }`, line numbers from 1. */
export function hits(text) {
  const out = []
  text.split('\n').forEach((line, index) => {
    for (const { what, pattern } of PATTERNS) {
      const found = pattern.exec(line)
      if (found != null) out.push({ line: index + 1, what, match: found[0] })
    }
    for (const { what, match } of namesIn(line))
      out.push({ line: index + 1, what, match })
  })
  return out
}

/** The tracked files under e2e/runner the scan reads: not this one, not a vendored archive. */
export function scanned() {
  return execFileSync('git', ['-C', ROOT, 'ls-files', '-z', 'e2e/runner'], {
    encoding: 'utf8'
  })
    .split('\0')
    .filter(file => file !== '')
    .filter(file => file !== SELF)
    .filter(
      file => !(file.startsWith('e2e/runner/vendor/') && file.endsWith('.tgz'))
    )
}

describe('noPrivateData', () => {
  it('catches each shape, and passes short redaction fixtures', () => {
    // Built from parts, so no whole shape sits in this file.
    const caught = [
      ['/Us', 'ers/someone/git'],
      ['~/.cur', 'sor/keys'],
      ['TeamStationApp/teamstation-dev', 'ops'],
      ['dop_v1_', 'a'.repeat(64)],
      ['mason_v1_', '0123abcd'],
      ['sk-ant-', 'A'.repeat(20)],
      ['xai-', 'b'.repeat(24)],
      ['AKIA', 'ABCDEFGH12345678'],
      ['app-example--dev', '-media/sfo3'],
      ['--name e2e', '-07']
    ].map(parts => parts.join(''))
    for (const text of caught)
      assert.equal(
        hits(`x ${text} y`).length,
        1,
        `not caught: ${text.length} characters`
      )
    for (const text of [
      ['sk-ant-', 'zz9'].join(''),
      ['sk-ant-', 'A'.repeat(19)].join(''),
      'xai-speech-key-value-77',
      'AKIA-short',
      'teamstation-e2e-stack',
      'e2e-fixtures/synthetic',
      '.config/teamstation-e2e',
      '--dev-space <bucket>/<region>'
    ])
      assert.deepEqual(hits(text), [], `caught: ${text}`)
    assert.deepEqual(hits(['a\n\nb ', '/Us', 'ers/x'].join('')), [
      { line: 3, what: 'a home path', match: ['/Us', 'ers/'].join('') }
    ])
  })

  it('finds a name by its digest alone, in a host, a URL, a bucket and after an @', () => {
    const digests = new Map([
      [sha256('stacks.example.test'), 'a domain'],
      [sha256('a-bucket'), 'a bucket'],
      [sha256('mail.example'), 'a mailbox domain']
    ])
    const found = line => namesIn(line, digests).map(hit => hit.what)
    assert.deepEqual(found('https://pool-01.stacks.example.test/x'), [
      'a domain'
    ])
    assert.deepEqual(found('s3://a-bucket.region.example/k'), ['a bucket'])
    assert.deepEqual(found('tester@mail.example'), ['a mailbox domain'])
    assert.deepEqual(found('example.test stacks.example a-buckets'), [])
    assert.equal(NAME_DIGESTS.size, 4)
    for (const digest of NAME_DIGESTS.keys())
      assert.match(digest, /^[0-9a-f]{64}$/)
  })

  it('reads only tracked files under e2e/runner: never node_modules, itself or a vendored archive', () => {
    const files = scanned()
    assert.ok(files.length > 50, `only ${files.length} files`)
    assert.ok(files.every(file => file.startsWith('e2e/runner/')))
    assert.ok(!files.some(file => file.includes('/node_modules/')))
    assert.ok(!files.includes(SELF))
    assert.ok(!files.some(file => file.endsWith('.tgz')))
    assert.ok(files.includes('e2e/runner/config.mjs'))
  })

  it('finds no private path, repository, key shape or bucket in e2e/runner', () => {
    const found = []
    for (const file of scanned()) {
      const bytes = readFileSync(join(ROOT, file))
      // A binary file (an image fixture) holds no text to scan.
      if (bytes.includes(0)) continue
      for (const hit of hits(bytes.toString('utf8')))
        found.push(`${file}:${hit.line}: ${hit.what}`)
    }
    assert.deepEqual(found, [])
  })
})
