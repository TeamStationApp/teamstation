#!/usr/bin/env node
// The runner's tesseract: the command-line form TeamStation's video.ts runs,
//
//   tesseract <image> stdout [--psm <n>] [-c tessedit_char_whitelist=<chars>]
//
// answered by tesseract.js with the English data of @tesseract.js-data/eng,
// read from the runner's own node_modules (never a CDN: no network is asked),
// its cache under the runner's state directory. The text goes to stdout; an
// image it cannot read, or a command line it does not take, exits non-zero
// with the reason on stderr. Handed to the harness as TS_E2E_TESSERACT
// (tools.mjs, handover.mjs).
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { stateDirOf } from '../config.mjs'

const required = createRequire(import.meta.url)

/** The English data's directory and whether it is gzipped: the package's own, on disk. */
export const ENGLISH = required('@tesseract.js-data/eng')

/** What the command line asks: `{ image, psm, whitelist }`, or a usage error. */
export function parseTesseractArgs(argv) {
  const [image, output, ...rest] = argv
  if (image == null || output == null)
    throw new Error(
      'usage: tesseract <image> stdout [--psm <n>] [-c tessedit_char_whitelist=<chars>]'
    )
  if (output !== 'stdout')
    throw new Error(`this tesseract writes only to stdout, not ${output}`)
  const options = { image }
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]
    const value = rest[i + 1]
    if (arg === '--psm' && /^\d+$/.test(value ?? '')) {
      options.psm = value
      i++
    } else if (arg === '-c' && /^tessedit_char_whitelist=/.test(value ?? '')) {
      options.whitelist = value.slice('tessedit_char_whitelist='.length)
      i++
    } else
      throw new Error(
        `this tesseract takes --psm <n> and -c tessedit_char_whitelist=<chars>, not ${arg}${value == null ? '' : ` ${value}`}`
      )
  }
  return options
}

/** The text tesseract.js reads in `image`, offline. `cachePath` is under the runner's state directory. */
export async function readImage(
  { image, psm, whitelist },
  { cachePath, createWorker = required('tesseract.js').createWorker } = {}
) {
  if (!existsSync(image)) throw new Error(`no image at ${image}`)
  mkdirSync(cachePath, { recursive: true })
  // OEM 1: LSTM only, which the package's data holds.
  const worker = await createWorker('eng', 1, {
    langPath: ENGLISH.langPath,
    gzip: ENGLISH.gzip,
    cachePath,
    errorHandler: () => {}
  })
  try {
    const parameters = {
      ...(psm == null ? {} : { tessedit_pageseg_mode: psm }),
      ...(whitelist == null ? {} : { tessedit_char_whitelist: whitelist })
    }
    if (Object.keys(parameters).length > 0)
      await worker.setParameters(parameters)
    const { data } = await worker.recognize(image)
    return data.text
  } finally {
    await worker.terminate()
  }
}

/** One command line; answers its exit code. */
export async function main(
  argv,
  {
    env = process.env,
    write = text => process.stdout.write(text),
    fail = text => process.stderr.write(text),
    read = readImage
  } = {}
) {
  let options
  try {
    options = parseTesseractArgs(argv)
  } catch (error) {
    fail(`${error.message}\n`)
    return 2
  }
  try {
    const cachePath = join(stateDirOf(env.HOME ?? homedir()), 'tesseract')
    write(await read(options, { cachePath }))
    return 0
  } catch (error) {
    fail(
      `tesseract could not read ${options.image}: ${error instanceof Error ? error.message : String(error)}\n`
    )
    return 1
  }
}

if (
  process.argv[1] != null &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  main(process.argv.slice(2)).then(code => process.exit(code))
}
