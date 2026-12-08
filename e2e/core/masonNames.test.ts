import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

/**
 * maestro-d's names and shapes that Mason replaced, as code: a variable
 * name, the module specifier, an install path, a binary fallback or the
 * client's key prefix. Prose that names maestro-d as Mason's predecessor is
 * not matched. This map is the only place they may appear.
 */
const OLD: Array<[string, RegExp]> = [
  [
    'a maestro-d variable name',
    /\b(?:TS_MAESTRO_D_CLIENT|MAESTRO_D(?:_[A-Z]+)*|MAESTRO_TEAM_ID|MAESTRO_IOS_TEAM_ID|MAESTRO_RUNNER_HOME|MAESTRO_DEVICE)\b/
  ],
  ['the maestro-d client class', /\bMaestroD\b/],
  ["the module specifier 'maestro-d'", /(['"`])maestro-d\1/],
  ['a ~/.maestro-d path', /\.maestro-d['"/]/],
  ["a binary fallback ?? 'maestro-d'", /\?\?\s*['"]maestro-d['"]/],
  ["the 'MAESTRO_' key prefix", /['"]MAESTRO_['"]/]
]

const ROOT = join(__dirname, '..', '..')
const TREES = ['e2e', 'src', 'mobile', 'appletv', 'scripts']
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'DerivedData',
  'Pods',
  'build',
  'dist',
  'coverage',
  '.gradle'
])
const TEXT = /\.(?:[cm]?[jt]sx?|json|md|sh|ya?ml)$/
const SELF = relative(ROOT, __filename)

/** The repository's tracked files under the trees, else every text file there. */
function files(): string[] {
  try {
    return execFileSync(
      'git',
      ['ls-files', '-z', '--', ...TREES, 'AGENTS.md'],
      {
        cwd: ROOT,
        encoding: 'utf8',
        maxBuffer: 256 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore']
      }
    )
      .split('\0')
      .filter(file => TEXT.test(file))
  } catch {
    const found = ['AGENTS.md']
    const walk = (dir: string): void => {
      for (const entry of readdirSync(join(ROOT, dir), {
        withFileTypes: true
      })) {
        const path = join(dir, entry.name)
        if (entry.isDirectory()) {
          if (!SKIP_DIRS.has(entry.name)) walk(path)
        } else if (TEXT.test(entry.name)) found.push(path)
      }
    }
    for (const tree of TREES) walk(tree)
    return found
  }
}

describe("Mason's names in TeamStation", function () {
  this.timeout(120_000)

  it('leaves no maestro-d name or shape in e2e, src, mobile, appletv, scripts or AGENTS.md', function () {
    const left: string[] = []
    const checked = files().filter(file => file !== SELF)
    expect(checked.length).greaterThan(100)
    for (const file of checked) {
      let text: string
      try {
        if (statSync(join(ROOT, file)).size > 4 * 1024 * 1024) continue
        text = readFileSync(join(ROOT, file), 'utf8')
      } catch {
        continue
      }
      const lines = text.split('\n')
      lines.forEach((line, index) => {
        for (const [what, pattern] of OLD) {
          if (pattern.test(line))
            left.push(`${file}:${index + 1} ${what}: ${line.trim()}`)
        }
      })
    }
    expect(left, left.join('\n')).deep.equals([])
  })

  it('matches each old shape and passes its Mason form', function () {
    const old = [
      'process.env.MAESTRO_D_BIN',
      'MAESTRO_D=web',
      'TS_MAESTRO_D_CLIENT',
      'MAESTRO_TEAM_ID',
      'MAESTRO_RUNNER_HOME',
      'const { MaestroD } = client',
      "require('maestro-d')",
      "import { MaestroD } from 'maestro-d'",
      "join(homedir(), '.maestro-d', 'bin', 'maestro-d')",
      '~/.maestro-d/bin/maestro-d',
      "process.env.MASON_CLI_BIN ?? 'maestro-d'",
      "key.startsWith('MAESTRO_')"
    ]
    const mason = [
      'process.env.MASON_CLI_BIN',
      'MASON_DAEMON=web',
      'MASON_CLI_ROOT',
      'const { Mason } = client',
      "require('@edge.app/mason-cli')",
      'type MaestroDevice and MaestroDaemon stay',
      'maestro-d 3.2.0 changed web taps',
      "`maestro-d's recording carries no sound`",
      "key.startsWith('MASON_')"
    ]
    const hits = (line: string): boolean =>
      OLD.some(([, pattern]) => pattern.test(line))
    expect(old.filter(line => !hits(line))).deep.equals([])
    expect(mason.filter(hits)).deep.equals([])
  })
})
