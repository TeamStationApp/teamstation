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
import { afterEach, beforeEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { lockHash, RUNNER_ROOT, STAMP, writeStamp } from './installStamp.mjs'

describe('the install stamp', () => {
  let dir
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'install-stamp-'))
    mkdirSync(join(dir, 'node_modules'))
    writeFileSync(join(dir, 'package-lock.json'), '{"lockfileVersion":3}\n')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it("writes the lockfile's SHA-256 into node_modules/.installed-lock", () => {
    const expected = createHash('sha256')
      .update('{"lockfileVersion":3}\n')
      .digest('hex')
    assert.equal(lockHash(dir), expected)
    assert.equal(writeStamp(dir), expected)
    assert.equal(readFileSync(join(dir, STAMP), 'utf8'), `${expected}\n`)
  })

  it('is the runner directory by default, and stamps it when run as a program', () => {
    assert.equal(RUNNER_ROOT, fileURLToPath(new URL('.', import.meta.url)))
    const out = execFileSync(
      process.execPath,
      [fileURLToPath(new URL('./installStamp.mjs', import.meta.url))],
      { encoding: 'utf8' }
    )
    assert.match(
      out,
      /^the runner's packages are installed \(lockfile [0-9a-f]{12}\)\n$/
    )
    assert.equal(
      readFileSync(join(RUNNER_ROOT, STAMP), 'utf8'),
      `${lockHash()}\n`
    )
  })
})
