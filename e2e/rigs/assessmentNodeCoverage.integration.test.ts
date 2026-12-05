import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { describe, it } from 'mocha'

describe('assessment coverage from an esbuild test bundle', function () {
  this.timeout(120000)
  it('keeps removed and skipped executable lines at zero until another real test runs them', function () {
    const root = mkdtempSync(join(tmpdir(), 'league-node-ranges-'))
    try {
      const path = 'src/ratings.ts'
      mkdirSync(join(root, 'src'))
      for (const link of ['scripts', 'node_modules', 'src/test'])
        symlinkSync(resolve(link), join(root, link), 'dir')
      writeFileSync(
        join(root, '.gitignore'),
        '/scripts\n/node_modules\n/src/test\n/lib\n/coverage\n'
      )
      const git = (...args: string[]): string =>
        execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
      git('init', '--quiet')
      git('add', '.gitignore')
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
        'Fixture base'
      )
      const base = git('rev-parse', 'HEAD')
      writeFileSync(
        join(root, path),
        [
          'export function visible(flag: boolean) {',
          '  const record = { ratings: [1, 2, 3, 5] }',
          '  const ratings = record.ratings',
          '  let total = 0',
          '  for (const rating of ratings) {',
          '    total += rating',
          '  }',
          '  const adjusted = total - 2',
          '  if (flag) {',
          '    return adjusted',
          '  }',
          '  return total',
          '}',
          'export function removed() {',
          '  return 53',
          '}'
        ].join('\n')
      )
      writeFileSync(
        join(root, 'src/ratings.test.tsx'),
        "import assert from 'node:assert/strict'\nimport {visible} from './ratings'\nit('runs the visible path',()=>assert.equal(visible(false),11))\n"
      )
      const run = (): {
        status: number | null
        text: string
        file: { covered: number[]; uncovered: number[] }
      } => {
        const result = spawnSync(
          process.execPath,
          ['scripts/assessments-draft-coverage.mjs', 'unit'],
          {
            cwd: root,
            encoding: 'utf8',
            env: { ...process.env, TS_COVERAGE_BASE: base }
          }
        )
        const text = result.stdout + result.stderr
        const report = join(
          root,
          'coverage/assessments-draft/unit/changed-lines.json'
        )
        assert.equal(result.error, undefined)
        assert.match(text, /unit [\d.]+%/, text)
        return {
          status: result.status,
          text,
          file: JSON.parse(readFileSync(report, 'utf8')).files[path]
        }
      }
      const bundled = run()
      assert.doesNotMatch(
        readFileSync(join(root, 'lib/assessment-draft-unit.cjs'), 'utf8'),
        /return 53/
      )
      assert.equal(bundled.status, 1, bundled.text)
      assert.ok(bundled.file.covered.includes(12))
      assert.ok(bundled.file.uncovered.includes(10))
      assert.ok(bundled.file.uncovered.includes(15))
      writeFileSync(
        join(root, 'src/other.test.ts'),
        "import assert from 'node:assert/strict'\nimport {visible,removed} from './ratings'\nit('runs both other paths',()=>{assert.equal(visible(true),9);assert.equal(removed(),53)})\n"
      )
      const both = run()
      assert.equal(both.status, 0, both.text)
      assert.ok(both.file.covered.includes(10))
      assert.ok(both.file.covered.includes(15))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
