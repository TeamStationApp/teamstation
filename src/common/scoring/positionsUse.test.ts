import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'
import ts from 'typescript'

import { F } from '../../test/scoringGames'
import { POSITION_FIELDS, positionsNamed, type ScoringAction } from './actions'

const ROOT = resolve('.')

/**
 * The modules that keep importing the nine `POSITIONS`: baseball fixtures,
 * dev worlds, the offered baseball lists and the app's re-export. Every other
 * site reads `ALL_POSITIONS`, the game's `positionsFor` or a record's
 * `positionsIn`.
 */
const NINE_USERS = [
  'e2e/fixtures/scoringModalsFixture.ts',
  'e2e/fixtures/scoringRosterEditFixture.ts',
  'e2e/motion/scoringPromptScreen.tsx',
  'src/app/scoring/scoringTypes.ts',
  'src/common/playerSettings.ts',
  'src/server/dev/fixtures/coachGame.ts',
  'src/server/dev/fixtures/fieldGames.ts',
  'src/server/dev/fixtures/scoringPreview.ts',
  'src/server/dev/fixtures/scoringSheets.ts',
  'src/server/dev/lineupFixture.ts',
  'src/server/dev/namesFixture.ts',
  'src/test/priorRunnerFixture.ts'
]
const POSITIONS_FROM = new Set([
  'src/common/scoring/state',
  'src/app/scoring/scoringTypes'
])

/** Every module under `dir`, tests, end-to-end specs and copies left out. */
function modules(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.refoldBase') continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) out.push(...modules(path))
    else if (/\.tsx?$/.test(name) && !/\.(test|e2e)\./.test(name))
      out.push(path)
  }
  return out
}

/** Whether a module imports (or re-exports) the value `POSITIONS` from the library. */
function importsPositions(path: string): boolean {
  const text = readFileSync(path, 'utf8')
  if (!text.includes('POSITIONS')) return false
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest)
  return source.statements.some(statement => {
    if (!(
      ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)
    ))
      return false
    const spec = statement.moduleSpecifier
    if (spec == null || !ts.isStringLiteral(spec) || !spec.text.startsWith('.'))
      return false
    const from = relative(ROOT, resolve(dirname(path), spec.text)).replace(
      /\.tsx?$/,
      ''
    )
    if (!POSITIONS_FROM.has(from)) return false
    const clause = ts.isImportDeclaration(statement)
      ? statement.importClause
      : undefined
    const typeOnly = ts.isImportDeclaration(statement)
      ? clause?.isTypeOnly === true
      : statement.isTypeOnly
    if (typeOnly) return false
    const bindings = ts.isImportDeclaration(statement)
      ? clause?.namedBindings
      : statement.exportClause
    if (
      bindings == null ||
      !(ts.isNamedImports(bindings) || ts.isNamedExports(bindings))
    )
      return false
    return bindings.elements.some(
      item =>
        !item.isTypeOnly &&
        (item.propertyName ?? item.name).text === 'POSITIONS'
    )
  })
}

// ---------------------------------------------------------------------------
// The action fields whose cleaners take a position.

const LIBRARY = 'src/common/scoring'
const POSITION_CLEANERS = new Set(['asFielderRef', 'asPosition'])

const sources = new Map<string, ts.SourceFile>()
function sourceOf(path: string): ts.SourceFile {
  let source = sources.get(path)
  if (source == null) {
    source = ts.createSourceFile(
      path,
      readFileSync(path, 'utf8'),
      ts.ScriptTarget.Latest,
      true
    )
    sources.set(path, source)
  }
  return source
}

/** A relative import's file, or undefined for a package. */
function moduleFile(from: string, spec: string): string | undefined {
  if (!spec.startsWith('.')) return undefined
  const base = resolve(dirname(from), spec)
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find(path =>
    existsSync(path)
  )
}

/**
 * The top-level declaration `name` is in `path`, or in the module it is
 * imported from relatively: a variable's initializer, or a function.
 */
function declarationOf(
  path: string,
  name: string
): { key: string; path: string; node: ts.Node } | undefined {
  const source = sourceOf(path)
  for (const statement of source.statements) {
    if (ts.isVariableStatement(statement))
      for (const declaration of statement.declarationList.declarations)
        if (
          ts.isIdentifier(declaration.name) &&
          declaration.name.text === name &&
          declaration.initializer != null
        )
          return {
            key: `${path}:${name}`,
            path,
            node: declaration.initializer
          }
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === name)
      return { key: `${path}:${name}`, path, node: statement }
  }
  for (const statement of source.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier)
    )
      continue
    const bindings = statement.importClause?.namedBindings
    if (bindings == null || !ts.isNamedImports(bindings)) continue
    const item = bindings.elements.find(element => element.name.text === name)
    if (item == null) continue
    const file = moduleFile(path, statement.moduleSpecifier.text)
    return file == null
      ? undefined
      : declarationOf(file, (item.propertyName ?? item.name).text)
  }
  return undefined
}

/**
 * Every `<action type>.<path>` whose cleaner reaches `asFielderRef` or
 * `asPosition`, following calls, arrows, spreads and the declarations an
 * identifier names; an object literal's property extends the path.
 */
function positionCleanerPaths(): string[] {
  const actions = join(ROOT, LIBRARY, 'actions.ts')
  const source = sourceOf(actions)
  let cleaners: ts.Expression | undefined = declarationOf(
    actions,
    'actionCleaners'
  )?.node as ts.Expression | undefined
  while (
    cleaners != null &&
    (ts.isSatisfiesExpression(cleaners) ||
      ts.isAsExpression(cleaners) ||
      ts.isParenthesizedExpression(cleaners))
  )
    cleaners = cleaners.expression
  if (cleaners == null || !ts.isObjectLiteralExpression(cleaners))
    throw new Error('No actionCleaners object in actions.ts')

  const found = new Set<string>()
  for (const property of cleaners.properties) {
    if (!ts.isPropertyAssignment(property)) continue
    const type = property.name.getText(source)
    const visited = new Set<string>()
    const visit = (node: ts.Node, path: string, file: string): void => {
      if (ts.isTypeNode(node)) return
      if (ts.isIdentifier(node)) {
        if (POSITION_CLEANERS.has(node.text)) {
          found.add(path)
          return
        }
        const declaration = declarationOf(file, node.text)
        if (declaration == null || visited.has(declaration.key)) return
        visited.add(declaration.key)
        visit(declaration.node, path, declaration.path)
        return
      }
      if (ts.isPropertyAccessExpression(node)) {
        visit(node.expression, path, file)
        return
      }
      if (ts.isPropertyAssignment(node)) {
        const name = node.name.getText(node.getSourceFile())
        visit(node.initializer, `${path}.${name}`, file)
        return
      }
      if (ts.isShorthandPropertyAssignment(node)) {
        visit(node.name, `${path}.${node.name.text}`, file)
        return
      }
      if (ts.isVariableDeclaration(node) || ts.isParameter(node)) {
        if (node.initializer != null) visit(node.initializer, path, file)
        return
      }
      ts.forEachChild(node, child => {
        visit(child, path, file)
      })
    }
    visit(property.initializer, type, actions)
  }
  return [...found].sort()
}

describe('positions in use', function () {
  it('leaves the nine POSITIONS to baseball fixtures, offers and the re-export', function () {
    this.timeout(20000)
    const importers = ['src', 'e2e', 'tools']
      .flatMap(dir => modules(join(ROOT, dir)))
      .filter(importsPositions)
      .map(path => relative(ROOT, path))
      .sort()
    expect(importers).deep.equals(NINE_USERS)
  })

  it('lists in POSITION_FIELDS every action field a position cleaner takes', function () {
    this.timeout(20000)
    const listed = Object.entries(POSITION_FIELDS)
      .flatMap(([type, paths]) =>
        (paths as readonly string[]).map(path => `${type}.${path}`)
      )
      .sort()
    expect(listed).deep.equals([
      'ballInPlay.fielder',
      'fieldingPlay.error',
      'fieldingPlay.fielders',
      'lineup.position',
      'pitch.beforeAdvances.error',
      'pitch.beforeErrors.error',
      'runnerMovement.error',
      'runnerMovement.fielders',
      'runnerMovement.fieldingRoute.id'
    ])
    expect(positionCleanerPaths()).deep.equals(listed)
  })

  it('reads the positions an action names in those fields', function () {
    const named: Array<[ScoringAction, ScoringAction]> = [
      [
        { type: 'ballInPlay', contact: 'swing', fielder: 'SF' },
        { type: 'ballInPlay', contact: 'swing', fielder: F.SS }
      ],
      [
        { type: 'fieldingPlay', fielders: [F.SS, 'SF'] },
        { type: 'fieldingPlay', fielders: [F.SS, F['1B']] }
      ],
      [
        { type: 'fieldingPlay', fielders: [F.SS], error: 'SF' },
        { type: 'fieldingPlay', fielders: [F.SS], error: F.SS }
      ],
      [
        { type: 'runnerMovement', runner: 1, to: '2B', error: 'SF' },
        { type: 'runnerMovement', runner: 1, to: '2B', error: F.SS }
      ],
      [
        {
          type: 'runnerMovement',
          runner: 1,
          to: '2B',
          out: true,
          fielders: [F.C, 'SF']
        },
        {
          type: 'runnerMovement',
          runner: 1,
          to: '2B',
          out: true,
          fielders: [F.C, F['2B']]
        }
      ],
      [
        {
          type: 'runnerMovement',
          runner: 1,
          to: '2B',
          fieldingRoute: [
            { id: F.C, point: { x: 0, z: 0 } },
            { id: 'SF', point: { x: 1, z: 1 } }
          ]
        },
        {
          type: 'runnerMovement',
          runner: 1,
          to: '2B',
          fieldingRoute: [
            { id: F.C, point: { x: 0, z: 0 } },
            { id: F['2B'], point: { x: 1, z: 1 } }
          ]
        }
      ],
      [
        {
          type: 'lineup',
          kind: 'position',
          side: 'home',
          position: 'SF',
          player: F.RF
        },
        { type: 'lineup', kind: 'battingOrder', side: 'home', order: [F.RF] }
      ]
    ]
    for (const [withSF, withIds] of named) {
      expect(positionsNamed(withSF), JSON.stringify(withSF)).deep.equals(['SF'])
      expect(positionsNamed(withIds), JSON.stringify(withIds)).deep.equals([])
    }
    expect(positionsNamed({ type: 'pitch', call: 'B' })).deep.equals([])
  })
})
