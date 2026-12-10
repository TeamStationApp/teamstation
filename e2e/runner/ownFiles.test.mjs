import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import { GOG_KEYRING_FILE, HANDOVER_FILE, writeHandover } from './handover.mjs'
import { removeOwnFile, removeOwnFiles } from './ownFiles.mjs'

let dir
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'e2e-own-files-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** A run directory holding a secret-bearing file of its own. */
const runWith = (name, file = HANDOVER_FILE) => {
  const run = join(dir, name)
  mkdirSync(run, { recursive: true })
  writeFileSync(join(run, file), `${name}'s secret`, { mode: 0o600 })
  return run
}

const readdirOf = path => readdirSync(path).sort()

const refused = pattern => error =>
  error.name === 'HarnessFault' && pattern.test(error.message)

describe("the runner's own secret-bearing files (the approved exception)", () => {
  it('removes the file it wrote, by its plain name in its own directory, and answers whether it did', () => {
    const run = runWith('run-a')
    assert.equal(removeOwnFile(run, HANDOVER_FILE), true)
    assert.equal(existsSync(join(run, HANDOVER_FILE)), false)
    assert.equal(removeOwnFile(run, HANDOVER_FILE), false)
    assert.equal(removeOwnFile(join(dir, 'never-made'), HANDOVER_FILE), false)
    // A trailing slash on the directory is the same directory.
    const again = runWith('run-b')
    assert.equal(removeOwnFile(`${again}/`, HANDOVER_FILE), true)
  })

  it("refuses a name escaping its directory by .., a nested path, a glob's worth of names, or none, and removes nothing", () => {
    const run = runWith('run-a')
    const other = runWith('run-b')
    for (const name of [
      `../run-b/${HANDOVER_FILE}`,
      '..',
      '.',
      '',
      `run-b/${HANDOVER_FILE}`,
      '*',
      undefined
    ]) {
      if (name === '*') {
        // A glob is a name like any other: only a file of that very name would go, and there is none.
        assert.equal(removeOwnFile(run, name), false)
        continue
      }
      assert.throws(
        () => removeOwnFile(run, name),
        refused(/the runner removes only a plain file name it wrote there/)
      )
    }
    assert.equal(
      readFileSync(join(other, HANDOVER_FILE), 'utf8'),
      "run-b's secret"
    )
    assert.equal(
      readFileSync(join(run, HANDOVER_FILE), 'utf8'),
      "run-a's secret"
    )
  })

  it("refuses a directory reached through .., a relative one, or a link into another run's directory", () => {
    const run = runWith('run-a')
    const other = runWith('run-b')
    assert.throws(
      () =>
        removeOwnFile(
          join(run, '..', 'run-b').replace(/run-b$/, '../run-b'),
          HANDOVER_FILE
        ),
      refused(/not an absolute directory without \. or \.\./)
    )
    assert.throws(
      () => removeOwnFile(`${run}/../run-b`, HANDOVER_FILE),
      refused(/not an absolute directory without \. or \.\./)
    )
    assert.throws(
      () => removeOwnFile('run-b', HANDOVER_FILE),
      refused(/not an absolute directory/)
    )
    const linked = join(dir, 'run-c')
    symlinkSync(other, linked)
    assert.throws(
      () => removeOwnFile(linked, HANDOVER_FILE),
      refused(/a symbolic link, not a directory the runner made/)
    )
    // A file where its directory should be.
    assert.throws(
      () => removeOwnFile(join(run, HANDOVER_FILE), HANDOVER_FILE),
      refused(/not a directory, not a directory the runner made/)
    )
    assert.equal(
      readFileSync(join(other, HANDOVER_FILE), 'utf8'),
      "run-b's secret"
    )
  })

  it("refuses a file that is a link to another run's file, or a directory, never following or removing either", () => {
    const run = join(dir, 'run-a')
    mkdirSync(run)
    const other = runWith('run-b')
    symlinkSync(join(other, HANDOVER_FILE), join(run, HANDOVER_FILE))
    assert.throws(
      () => removeOwnFile(run, HANDOVER_FILE),
      refused(/a symbolic link, never followed/)
    )
    assert.equal(
      readFileSync(join(other, HANDOVER_FILE), 'utf8'),
      "run-b's secret"
    )
    assert.equal(
      readFileSync(join(run, HANDOVER_FILE), 'utf8'),
      "run-b's secret"
    )
    mkdirSync(join(run, GOG_KEYRING_FILE))
    assert.throws(
      () => removeOwnFile(run, GOG_KEYRING_FILE),
      refused(/not a regular file/)
    )
    assert.equal(existsSync(join(run, GOG_KEYRING_FILE)), true)
  })

  it("lets a handover's remove take its two files from its own run directory alone", () => {
    const run = join(dir, 'run-a')
    mkdirSync(run)
    const other = runWith('run-b', GOG_KEYRING_FILE)
    const written = writeHandover({
      runDir: run,
      target: undefined,
      tools: { ffprobe: '/bin/ffprobe' },
      config: {},
      secrets: { gogKeyring: 'GOG_KEYRING_PASSWORD=x' }
    })
    assert.equal(existsSync(written.file), true)
    assert.equal(existsSync(written.keyringFile), true)
    written.remove()
    written.remove()
    assert.equal(existsSync(written.file), false)
    assert.equal(existsSync(written.keyringFile), false)
    assert.equal(
      readFileSync(join(other, GOG_KEYRING_FILE), 'utf8'),
      "run-b's secret"
    )
    // Swapped for a link to another run's keyring before the run ended: refused, and the other run's kept.
    const swapped = writeHandover({
      runDir: run,
      target: undefined,
      tools: { ffprobe: '/bin/ffprobe' },
      config: {},
      secrets: { gogKeyring: 'GOG_KEYRING_PASSWORD=y' }
    })
    renameSync(swapped.keyringFile, join(dir, 'moved-keyring'))
    symlinkSync(join(other, GOG_KEYRING_FILE), swapped.keyringFile)
    assert.throws(
      () => swapped.remove(),
      refused(/a symbolic link, never followed/)
    )
    assert.equal(
      readFileSync(join(other, GOG_KEYRING_FILE), 'utf8'),
      "run-b's secret"
    )
  })

  it('takes every name from a directory it was handed through a link, attempting each whatever became of the one before, and answers each refusal', () => {
    const run = runWith('run-a')
    writeFileSync(join(run, GOG_KEYRING_FILE), 'keyring', { mode: 0o600 })
    symlinkSync(run, join(dir, 'linked-run'))
    assert.deepEqual(
      removeOwnFiles(join(dir, 'linked-run'), [
        HANDOVER_FILE,
        GOG_KEYRING_FILE
      ]),
      []
    )
    assert.deepEqual(
      [
        existsSync(join(run, HANDOVER_FILE)),
        existsSync(join(run, GOG_KEYRING_FILE))
      ],
      [false, false]
    )
    // The first refused (a link to another run's file): the second still goes, and the other run's file stays.
    const other = runWith('run-b')
    writeFileSync(join(run, GOG_KEYRING_FILE), 'keyring', { mode: 0o600 })
    symlinkSync(join(other, HANDOVER_FILE), join(run, HANDOVER_FILE))
    const refusals = removeOwnFiles(run, [HANDOVER_FILE, GOG_KEYRING_FILE])
    assert.equal(refusals.length, 1)
    assert.match(refusals[0], /a symbolic link, never followed/)
    assert.equal(existsSync(join(run, GOG_KEYRING_FILE)), false)
    assert.equal(
      readFileSync(join(other, HANDOVER_FILE), 'utf8'),
      "run-b's secret"
    )
    // A directory that is gone holds nothing; one that cannot be resolved refuses each name.
    assert.deepEqual(
      removeOwnFiles(join(dir, 'never-made'), [HANDOVER_FILE]),
      []
    )
    const unresolved = removeOwnFiles(join(other, HANDOVER_FILE, 'below'), [
      HANDOVER_FILE,
      GOG_KEYRING_FILE
    ])
    assert.equal(unresolved.length, 2)
    assert.match(
      unresolved[1],
      new RegExp(`^refused to remove ${GOG_KEYRING_FILE} from `)
    )
  })

  it("lets a handover's remove take both files from a linked run directory, and try the keyring when handover.json is refused, then throw naming it", () => {
    const run = join(dir, 'run-a')
    mkdirSync(run)
    symlinkSync(run, join(dir, 'linked-run'))
    const handed = writeHandover({
      runDir: join(dir, 'linked-run'),
      target: undefined,
      tools: { ffprobe: '/bin/ffprobe' },
      config: {},
      secrets: { gogKeyring: 'GOG_KEYRING_PASSWORD=z' }
    })
    handed.remove()
    assert.deepEqual(readdirOf(run), [])
    const other = runWith('run-b')
    const swapped = writeHandover({
      runDir: run,
      target: undefined,
      tools: { ffprobe: '/bin/ffprobe' },
      config: {},
      secrets: { gogKeyring: 'GOG_KEYRING_PASSWORD=w' }
    })
    renameSync(swapped.file, join(dir, 'moved-handover'))
    symlinkSync(join(other, HANDOVER_FILE), swapped.file)
    assert.throws(
      () => swapped.remove(),
      refused(/a symbolic link, never followed/)
    )
    assert.equal(existsSync(swapped.keyringFile), false)
    assert.equal(
      readFileSync(join(other, HANDOVER_FILE), 'utf8'),
      "run-b's secret"
    )
  })
})
