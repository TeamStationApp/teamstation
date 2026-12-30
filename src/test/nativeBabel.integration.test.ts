import { type ChildProcess, execFileSync, fork } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

/** More processes than this gain little, and each loads a Babel of its own. */
const MAX_PROCESSES = 4

interface Outcome {
  /** How many files Babel gave an answer for. */
  checked: number
  /** Each file Babel refused, with the first line of its reason. */
  refused: string[]
}

/** Far more than any file needs, a process's start included. */
const FILE_LIMIT_MS = 60000

/**
 * Puts `files` through the phone app's Babel configuration in several
 * processes, each taking the next file as it ends one. Rejects, naming the
 * file, when a process stops early or a file takes longer than `limitMs`, and
 * leaves no process running.
 */
async function transformAll(
  files: string[],
  limitMs = FILE_LIMIT_MS,
  workerPath = join(__dirname, 'nativeBabelWorker.cjs')
): Promise<Outcome> {
  const outcome: Outcome = { checked: 0, refused: [] }
  const workers: ChildProcess[] = []
  const stop = (): void => {
    for (const worker of workers) worker.kill()
  }
  let next = 0
  const work = async (): Promise<void> => {
    // Under coverage V8 would measure Babel, which more than doubles the time.
    // The key stays present as undefined: Node copies it into a child whose
    // environment lacks it. A worker thread would be measured all the same.
    const worker = fork(workerPath, {
      env: { ...process.env, NODE_V8_COVERAGE: undefined }
    })
    workers.push(worker)
    let timer: NodeJS.Timeout | undefined
    try {
      await new Promise<void>((resolve, reject) => {
        let file: string | undefined
        const send = (): void => {
          clearTimeout(timer)
          file = files[next++]
          if (file == null) {
            resolve()
            return
          }
          timer = setTimeout(() => {
            reject(new Error(`No answer in ${limitMs} ms on ${file}`))
          }, limitMs)
          worker.send(file)
        }
        worker.on('message', (refusal: string | null) => {
          // An answer on its way as the work was given up starts no new timer.
          if (worker.killed) return
          outcome.checked++
          if (refusal != null) outcome.refused.push(`${file}: ${refusal}`)
          send()
        })
        worker.on('error', reject)
        worker.on('exit', (code, signal) => {
          reject(new Error(`A process stopped (${code ?? signal}) on ${file}`))
        })
        send()
      })
    } finally {
      clearTimeout(timer)
    }
  }
  const processes = Math.min(
    MAX_PROCESSES,
    availableParallelism(),
    files.length
  )
  // Mocha can end this process while a file still hangs. A process left behind
  // would hold the run's output open, and whoever reads it would wait for ever.
  process.on('exit', stop)
  try {
    await Promise.all(Array.from({ length: processes }, work))
  } finally {
    process.off('exit', stop)
    stop()
  }
  outcome.refused.sort()
  return outcome
}

/**
 * Every file the phone bundle can hold goes through the app's own Babel
 * configuration, worklets plugin included. Typecheck, ESLint and the mocha
 * suites never run that plugin, and it refuses some code they all accept
 * (a spread in a gesture hook's options once broke both phone builds), so
 * this is the one test that sees what Metro will.
 */
describe('the phone bundle’s Babel transform', function () {
  this.timeout(120000)

  it('takes every app and common file', async function () {
    const files = execFileSync(
      'git',
      ['ls-files', 'src/app/*.ts', 'src/app/*.tsx', 'src/common/*.ts'],
      { encoding: 'utf8' }
    )
      .trim()
      .split('\n')
      // The web twins and the tests never reach a phone.
      .filter(file => !/\.(test|e2e)\.tsx?$|\.web\.tsx?$/.test(file))
    expect(files.length).greaterThan(100)
    expect(await transformAll(files)).deep.equals({
      checked: files.length,
      refused: []
    })
  })

  it('names each file it refuses, and still checks the rest', async function () {
    const folder = mkdtempSync(join(tmpdir(), 'nativeBabel-'))
    try {
      const write = (name: string, source: string): string => {
        const file = join(folder, name)
        writeFileSync(file, source)
        return file
      }
      const twice = write('twice.ts', 'const a = 1\nconst a = 2\n')
      const spread = write(
        'spread.ts',
        'const more = {}\nusePanGesture({ ...more, onUpdate: () => {} })\n'
      )
      const sound = Array.from({ length: 12 }, (_, i) =>
        write(`sound${i}.ts`, `export const value: number = ${i}\n`)
      )
      const { checked, refused } = await transformAll([twice, ...sound, spread])
      expect(checked).equals(14)
      expect(refused).has.length(2)
      expect(refused[0]).contains(`${spread}: `)
      expect(refused[0]).contains("'SpreadElement'")
      expect(refused[1]).contains(`${twice}: `)
      expect(refused[1]).contains("Identifier 'a' has already been declared")
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  it('fails, naming the file, when a process stops early or hangs', async function () {
    const folder = mkdtempSync(join(tmpdir(), 'nativeBabel-'))
    try {
      const worker = join(folder, 'worker.cjs')
      writeFileSync(
        worker,
        `process.on('message', file => {
          if (file === 'stops.ts') process.exit(3)
          while (file === 'hangs.ts');
          process.send(null)
        })`
      )
      const failure = async (
        files: string[],
        limitMs?: number
      ): Promise<string> =>
        await transformAll(files, limitMs, worker).then(() => 'none', String)
      expect(await failure(['a.ts', 'stops.ts', 'b.ts'])).equals(
        'Error: A process stopped (3) on stops.ts'
      )
      expect(await failure(['hangs.ts'], 1000)).equals(
        'Error: No answer in 1000 ms on hangs.ts'
      )
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
})
