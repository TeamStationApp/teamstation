// Each of the runner's programs decides whether to run its main by comparing
// process.argv[1] with its own path, so it runs at any path: run here by its
// path in e2e/runner, with an argument it does not know, each prints its
// usage error and exits non-zero.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const HERE = fileURLToPath(new URL('.', import.meta.url))

const ENTRIES = [
  ['cli.mjs', /^usage: npm run e2e -- run <file>/, 2],
  ['stacks/pool.mjs', /^usage: npm run e2e-stack -- up/, 2],
  ['tools/tesseract.mjs', /^usage: tesseract <image> stdout/, 2],
  [
    'fixtures/synthetic.mjs',
    /^e2e-fixtures wants render, upload or verify, not --no-such-flag/,
    1
  ]
]

const runEntry = (file, home) =>
  spawnSync(process.execPath, [file, '--no-such-flag'], {
    encoding: 'utf8',
    env: { ...process.env, HOME: home },
    timeout: 30_000
  })

describe("the runner's programs", () => {
  for (const [entry, usage, code] of ENTRIES) {
    it(`${entry} runs as a program at its path in e2e/runner, and through a link to it`, () => {
      const home = mkdtempSync(join(tmpdir(), 'entries-'))
      try {
        const direct = runEntry(join(HERE, entry), home)
        assert.equal(direct.status, code, direct.stderr)
        assert.match(`${direct.stdout}${direct.stderr}`.trim(), usage)
        // The guard compares real paths, so a link to the program runs it too.
        const link = join(home, 'linked.mjs')
        symlinkSync(join(HERE, entry), link)
        const linked = runEntry(link, home)
        assert.equal(linked.status, code, linked.stderr)
        assert.match(`${linked.stdout}${linked.stderr}`.trim(), usage)
      } finally {
        rmSync(home, { recursive: true, force: true })
      }
    })
  }
})
