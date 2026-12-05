import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, it } from 'mocha'

import {
  browserEvidence,
  mappedSourceHashes,
  normalizedCoverage,
  readBrowserEvidence,
  verifyBrowserScript
} from './assessment-browser-evidence.mjs'
import { coverageSource } from './coverage-source.mjs'

describe('assessment browser coverage', function () {
  const path = 'src/rating.ts'
  const text = 'one()\ntwo()\n'
  let root
  let generated
  let sources
  let asset

  function counts(file, first, second) {
    const location = line => ({
      start: { line, column: 0 },
      end: { line, column: 5 }
    })
    return {
      path: file,
      statementMap: { 0: location(1), 1: location(2) },
      s: { 0: first, 1: second },
      fnMap: {},
      f: {},
      branchMap: {},
      b: {}
    }
  }

  beforeEach(function () {
    root = mkdtempSync(join(tmpdir(), 'assessment-coverage-'))
    mkdirSync(join(root, 'src'))
    writeFileSync(join(root, path), text)
    generated = join(root, 'dist/app-CURRENT.js')
    sources = mappedSourceHashes(
      generated,
      { sources: ['../' + path], sourcesContent: [text] },
      root
    )
    asset = {
      'app-CURRENT.js': { script: '1'.repeat(64), map: '2'.repeat(64) }
    }
  })
  afterEach(function () {
    rmSync(root, { recursive: true, force: true })
  })

  it('identifies a staged tree across clones with different Git abbreviations', function () {
    const git = (...args) => execFileSync('git', args, { cwd: root })
    git('init', '--quiet')
    git('add', path)
    git(
      '-c',
      'user.name=Coverage Fixture',
      '-c',
      'user.email=test@example.test',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--quiet',
      '-m',
      'Baseline'
    )
    writeFileSync(join(root, path), 'changed()\n')
    git('add', path)
    git('config', 'core.abbrev', '8')
    const first = coverageSource(['src'], root)
    git('config', 'core.abbrev', '14')
    assert.equal(coverageSource(['src'], root), first)
    writeFileSync(join(root, path), 'changedAgain()\n')
    assert.notEqual(coverageSource(['src'], root), first)
  })

  it('merges disjoint node and browser hits under one original path', function () {
    const absolute = join(root, path)
    const node = normalizedCoverage(
      { [absolute]: counts(absolute, 1, 0) },
      root
    )
    const receipt = browserEvidence(
      'tested',
      asset,
      sources,
      { [absolute]: { path: absolute, toJSON: () => counts(absolute, 0, 2) } },
      root
    )
    node.merge(readBrowserEvidence(receipt, 'tested', root))
    assert.deepEqual(node.files(), [path])
    assert.deepEqual(
      { ...node.fileCoverageFor(path).getLineCoverage() },
      {
        1: 1,
        2: 2
      }
    )
  })

  it('rejects a copied old receipt and unbound legacy counters in the current directory', function () {
    const legacy = { [path]: counts(path, 1, 0) }
    const current = join(root, 'current.json')
    const old = browserEvidence('old', asset, sources, legacy, root)
    writeFileSync(current, JSON.stringify(old))
    assert.throws(
      () => readBrowserEvidence(JSON.parse(readFileSync(current)), 'new', root),
      /stale/
    )
    assert.throws(() => readBrowserEvidence(legacy, 'new', root), /Missing/)
    const previous = { ...old, format: 'assessment-browser-coverage-v1' }
    assert.throws(() => readBrowserEvidence(previous, 'old', root), /Missing/)
    old.measurement.source = 'new'
    assert.throws(() => readBrowserEvidence(old, 'new', root), /altered/)
  })

  it('rejects a stale script, source map and embedded original independently', function () {
    const name = 'app-CURRENT.js'
    const script = 'one()'
    const map = '{"version":3}'
    const digest = value => createHash('sha256').update(value).digest('hex')
    const build = {
      assets: { [name]: { script: digest(script), map: digest(map) } }
    }
    assert.equal(
      verifyBrowserScript(build, name, script, map),
      build.assets[name]
    )
    assert.throws(
      () => verifyBrowserScript(build, name, 'old()', map),
      /differs/
    )
    assert.throws(
      () => verifyBrowserScript(build, name, script, '{}'),
      /differs/
    )
    assert.throws(
      () =>
        mappedSourceHashes(
          generated,
          { sources: ['../' + path], sourcesContent: ['old()'] },
          root
        ),
      /differs/
    )
    const receipt = browserEvidence(
      'tested',
      asset,
      sources,
      { [path]: counts(path, 1, 0) },
      root
    )
    writeFileSync(join(root, path), 'edited()')
    assert.throws(
      () => readBrowserEvidence(receipt, 'tested', root),
      /original differs/
    )
  })
})
