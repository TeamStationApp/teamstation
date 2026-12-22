import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'
import ts from 'typescript'

/** What starts an ease and tells a callback of its end, but for `withTiming`. */
const EASES = new Set([
  'withFirstFrameTiming',
  'withPacedTiming',
  // `Reveal`'s own names for the one it was given.
  'timed',
  'timing'
])

/**
 * Each callback `source` gives to an ease of ours, and whether it says it is a
 * worklet.
 */
function callbacks(path: string, source: string): Array<[string, boolean]> {
  const found: Array<[string, boolean]> = []
  const file = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  )
  // Callbacks kept under a name first, for one ease or the other.
  const named = new Map<string, ts.Expression[]>()
  const learn = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer != null
    )
      named.set(node.name.text, [
        ...(named.get(node.name.text) ?? []),
        node.initializer
      ])
    ts.forEachChild(node, learn)
  }
  learn(file)
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      EASES.has(node.expression.text)
    )
      for (const given of node.arguments.flatMap(argument =>
        ts.isIdentifier(argument) ? (named.get(argument.text) ?? []) : argument
      )) {
        if (!ts.isArrowFunction(given) && !ts.isFunctionExpression(given))
          continue
        const first = ts.isBlock(given.body)
          ? given.body.statements.at(0)
          : undefined
        const { line } = file.getLineAndCharacterOfPosition(given.getStart())
        found.push([
          `${path}:${line + 1}`,
          first != null &&
            ts.isExpressionStatement(first) &&
            ts.isStringLiteral(first.expression) &&
            first.expression.text === 'worklet'
        ])
      }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return found
}

describe('the callbacks of an ease', () => {
  it('say they are worklets where the plugin does not see to it, as the phones run them on the UI thread', () => {
    expect(
      callbacks('a.tsx', 'timing(0, SIZE, done => { if (done) gone() })')
    ).deep.equals([['a.tsx:1', false]])
    expect(
      callbacks('a.tsx', 'const end = () => gone()\ntimed(0, SIZE, end)')
    ).deep.equals([['a.tsx:1', false]])
    const given = readdirSync('src/app', { recursive: true, encoding: 'utf8' })
      .filter(path => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path))
      .map(path => join('src/app', path))
      .flatMap(path => {
        const source = readFileSync(path, 'utf8')
        return /with(FirstFrame|Paced)Timing/.test(source)
          ? callbacks(path, source)
          : []
      })
    expect(given.length).greaterThan(1)
    expect(given.filter(([, worklet]) => !worklet)).deep.equals([])
  })
})
