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

import { buildSync } from 'esbuild'
import { describe, it } from 'mocha'

import {
  assessmentSource,
  readBrowserEvidence
} from '../../scripts/assessment-browser-evidence.mjs'
import { mergeCoverage, writeCoverage } from '../core/coverage'
import type { Page } from '../core/web'

describe('assessment browser execution ranges', function () {
  it('credits a mapped hit and leaves skipped and tree-shaken lines uncovered in the same original', async function () {
    const dir = mkdtempSync(join(tmpdir(), 'league-browser-ranges-'))
    try {
      const dist = join(dir, 'dist')
      mkdirSync(join(dir, 'src'))
      const sourcePath = 'src/ratings.js'
      writeFileSync(
        join(dir, sourcePath),
        [
          'export function display() {',
          '  globalThis.present = true;',
          '  if (globalThis.extra) {',
          '    globalThis.skipped = true;',
          '  }',
          '}',
          'export function removed() {',
          '  globalThis.eliminated = true;',
          '}'
        ].join('\n')
      )
      writeFileSync(
        join(dir, 'src/main.js'),
        "import { display } from './ratings'; display()"
      )
      const git = (...args: string[]): void => {
        execFileSync('git', args, { cwd: dir })
      }
      git('init', '--quiet')
      git('add', 'src')
      git(
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=test@example.test',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '--quiet',
        '-m',
        'Coverage fixture'
      )
      const name = 'app-CURRENT.js'
      const file = join(dist, name)
      buildSync({
        absWorkingDir: dir,
        entryPoints: ['src/main.js'],
        outfile: file,
        bundle: true,
        sourcemap: 'external'
      })
      const text = readFileSync(file, 'utf8')
      assert(!text.includes('eliminated'))
      const start = text.indexOf('globalThis.present')
      const end = text.indexOf(';', start) + 1
      assert(start >= 0 && end > start)
      const hash = (path: string): string =>
        createHash('sha256').update(readFileSync(path)).digest('hex')
      const source = assessmentSource(dir)
      writeFileSync(
        join(dist, 'assessment-coverage-build.json'),
        JSON.stringify({
          source,
          assets: { [name]: { script: hash(file), map: hash(file + '.map') } }
        })
      )
      const page = {
        coverage: {
          stopJSCoverage: async () => [
            {
              url: 'https://example.test/' + name,
              text,
              ranges: [{ start, end }],
              rawScriptCoverage: {
                functions: [
                  {
                    functionName: '',
                    isBlockCoverage: true,
                    ranges: [
                      { startOffset: 0, endOffset: text.length, count: 1 }
                    ]
                  }
                ]
              }
            }
          ]
        }
      } as unknown as Page
      const output = join(dir, 'result.json')
      await writeCoverage([page], dist, 'https://example.test', output, dir)
      const report = readBrowserEvidence(
        JSON.parse(readFileSync(output, 'utf8')),
        source,
        dir
      )
      const lines = report.fileCoverageFor(sourcePath).getLineCoverage()
      assert.equal(lines[2], 1)
      assert.equal(lines[4], 0)
      assert.equal(lines[8], undefined)
      const generic = join(dir, 'generic')
      mkdirSync(generic)
      await writeCoverage(
        [page],
        dist,
        'https://example.test',
        join(generic, 'page.json')
      )
      const merged = join(dir, 'merged.json')
      assert.equal(mergeCoverage(generic, merged), 1)
      const map = JSON.parse(readFileSync(merged, 'utf8'))
      const original = map[join(dir, sourcePath)]
      assert.ok(original !== undefined)
      assert.ok(
        Object.values(original.s).some(
          count => typeof count === 'number' && count > 0
        )
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
