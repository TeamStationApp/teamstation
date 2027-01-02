import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'
import ts from 'typescript'

/**
 * Ids and keys come from `secureUuid` (src/common/secureRandom.ts), never from
 * `Math.random`. What still uses it is listed in mathRandom.allow.json, each
 * with why it is no id. An entry is the whole line, so it covers no other use
 * in its file.
 */
interface Allowed {
  path: string
  line: string
  reason: string
}
interface Use {
  path: string
  at: number
  line: string
}

const ROOT = resolve('.')
const SKIPPED = new Set(['node_modules', 'Pods', 'build', 'dist', 'lib', 'e2e'])

function sourcesUnder(folder: string): string[] {
  return readdirSync(join(ROOT, folder), { withFileTypes: true }).flatMap(
    entry => {
      const path = `${folder}/${entry.name}`
      if (entry.isDirectory())
        return SKIPPED.has(entry.name) || path === 'src/test'
          ? []
          : sourcesUnder(path)
      return /\.[cm]?[jt]sx?$/.test(entry.name) &&
        !/\.(test|e2e)\.[cm]?[jt]sx?$/.test(entry.name)
        ? [path]
        : []
    }
  )
}

/**
 * Every use of `Math.random` in a source: called, passed on or taken out of
 * `Math`. In a file that says `random`, so is `Math` handed on whole.
 */
function usesIn(path: string, text: string): Use[] {
  if (!text.includes('random')) return []
  const source = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    /\.[cm]?ts$/.test(path) ? ts.ScriptKind.TS : ts.ScriptKind.TSX
  )
  const lines = text.split('\n')
  const uses: Use[] = []
  const isMath = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && node.text === 'Math') ||
    (ts.isPropertyAccessExpression(node) && node.name.text === 'Math')
  /** `Math` as anything but the object of another of its members. */
  const given = (node: ts.Node): ts.Node | undefined => {
    const { parent } = node
    if (ts.isPropertyAccessExpression(parent)) {
      if (parent.name === node) return undefined
      return parent.name.text === 'random' ? parent : undefined
    }
    if (ts.isElementAccessExpression(parent) && parent.expression === node)
      return ts.isStringLiteralLike(parent.argumentExpression) &&
        parent.argumentExpression.text !== 'random'
        ? undefined
        : parent
    return node
  }
  const visit = (node: ts.Node): void => {
    const use = isMath(node) ? given(node) : undefined
    if (use != null) {
      const at = source.getLineAndCharacterOfPosition(use.getEnd()).line
      uses.push({ path, at: at + 1, line: lines[at].trim() })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return uses
}

/** What is wrong: a use not listed, an entry of no use, one with no reason. */
function problemsOf(uses: Use[], allowed: Allowed[]): string[] {
  const left = [...uses]
  const problems: string[] = []
  for (const { path, line, reason } of allowed) {
    if (reason.trim() === '') problems.push(`${path}: no reason for: ${line}`)
    const at = left.findIndex(use => use.path === path && use.line === line)
    if (at < 0) problems.push(`${path}: listed, but not there: ${line}`)
    else left.splice(at, 1)
  }
  for (const { path, at, line } of left)
    problems.push(
      `${path}:${at}: Math.random makes no id or key, secureUuid does: ${line}`
    )
  return problems
}

describe('Math.random', function () {
  it('is used only where mathRandom.allow.json says why', function () {
    const allowed = JSON.parse(
      readFileSync(join(ROOT, 'src/test/mathRandom.allow.json'), 'utf8')
    ) as Allowed[]
    const paths = ['src', 'appletv'].flatMap(sourcesUnder)
    expect(paths).includes.members([
      'src/app/App.tsx',
      'src/server/socket/spread.ts',
      'appletv/index.js'
    ])
    const uses = paths.flatMap(path =>
      usesIn(path, readFileSync(join(ROOT, path), 'utf8'))
    )
    expect(problemsOf(uses, allowed)).deep.equals([])
  })

  it('is found however it is written, and nothing else is', function () {
    const found = (text: string): Array<[number, string]> =>
      usesIn('src/a.tsx', text).map(use => [use.at, use.line])
    expect(found('let a\n  const id = 1 + Math.random()')).deep.equals([
      [2, 'const id = 1 + Math.random()']
    ])
    for (const line of [
      'const next = Math.random',
      "const id = Math['random']()",
      'const id = globalThis.Math.random()',
      'const { random } = Math',
      'const { floor, random: next } = Math',
      'let random; ({ random } = Math)',
      'const pick = ({ random } = Math) => random()',
      'const m = Math; m.random()',
      'const id = (Math as { random: () => number }).random()',
      'const id = Math[name](random)',
      'const view = <Row key={Math.random()} />'
    ])
      expect(found(line), line).deep.equals([[1, line]])
    expect(found('const id = Math\n  .random()')).deep.equals([
      [2, '.random()']
    ])
    for (const line of [
      '// Math.random() made this',
      "const words = 'Math.random()'",
      'const at = seeded.random()',
      'const { random } = options',
      'const top = Math.max(random, 1)',
      "const top = Math['max'](random, 1)"
    ])
      expect(found(line), line).deep.equals([])
  })

  it('fails on a use not listed, and on an entry of no use or with no reason', function () {
    const colour = 'const tint = colours[Math.floor(Math.random() * 9)]'
    const entry = { path: 'src/a.ts', line: colour, reason: 'A colour' }
    const uses = usesIn('src/a.ts', colour)
    expect(problemsOf(uses, [entry])).deep.equals([])
    expect(
      problemsOf(
        usesIn('src/a.ts', `${colour}\nconst id = 'grp_' + Math.random()`),
        [entry]
      )
    ).deep.equals([
      "src/a.ts:2: Math.random makes no id or key, secureUuid does: const id = 'grp_' + Math.random()"
    ])
    // One entry, one use; and not one in another file.
    expect(
      problemsOf(usesIn('src/a.ts', `${colour}\n${colour}`), [entry])
    ).has.length(1)
    expect(problemsOf(usesIn('src/b.ts', colour), [entry])).has.length(2)
    expect(problemsOf([], [entry])).deep.equals([
      `src/a.ts: listed, but not there: ${colour}`
    ])
    expect(problemsOf(uses, [{ ...entry, reason: ' ' }])).deep.equals([
      `src/a.ts: no reason for: ${colour}`
    ])
  })
})
