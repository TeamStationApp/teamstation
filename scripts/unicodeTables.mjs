// Writes src/common/unicode/normalizeTables.ts from two files of the Unicode
// Character Database, UnicodeData.txt and CompositionExclusions.txt:
//
//   node scripts/unicodeTables.mjs <directory holding the two files>
//
// It is kept to show where the tables came from. They are never regenerated
// from another Unicode version: see the header it writes.
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const VERSION = '18.0.0'
const SOURCE = `https://www.unicode.org/Public/${VERSION}/ucd`

const base36 = value => value.toString(36)

/** The fields of each line that holds data, without its comment. */
function rows(text) {
  return text
    .split('\n')
    .map(line => line.replace(/#.*/, '').trim())
    .filter(line => line !== '')
    .map(line => line.split(';').map(field => field.trim()))
}

/**
 * The normalizer's two strings, from the text of the two files. Every number
 * is in base 36, and entries are separated by a space.
 *
 * `decompositions`: `<gap>,<first>[,<second>[!]]` for each character with a
 * canonical decomposition, `gap` being its distance from the entry before (the
 * first entry's, from 0). `!` marks a pair that is never composed again.
 *
 * `classes`: `<gap>,<length>,<class>` for each run of characters that share a
 * combining class other than 0, `gap` being the distance from the end of the
 * run before.
 */
export function unicodeTables(unicodeData, compositionExclusions) {
  const excluded = new Set(
    rows(compositionExclusions).map(([code]) => parseInt(code, 16))
  )
  const characters = rows(unicodeData)
    .map(fields => ({
      code: parseInt(fields[0], 16),
      combiningClass: Number(fields[3]),
      // A decomposition with a <tag> is a compatibility one.
      parts:
        fields[5] === '' || fields[5].startsWith('<')
          ? []
          : fields[5].split(' ').map(part => parseInt(part, 16))
    }))
    .sort((a, b) => a.code - b.code)
  const classOf = new Map(
    characters.map(({ code, combiningClass }) => [code, combiningClass])
  )

  const decompositions = []
  let previous = 0
  for (const { code, combiningClass, parts } of characters) {
    if (parts.length === 0) continue
    // Besides those listed, a pair is not composed when it or its first
    // character is a combining mark (Full_Composition_Exclusion).
    const kept =
      parts.length === 2 &&
      (excluded.has(code) ||
        combiningClass !== 0 ||
        (classOf.get(parts[0]) ?? 0) !== 0)
    decompositions.push(
      [code - previous, ...parts].map(base36).join(',') + (kept ? '!' : '')
    )
    previous = code
  }

  const runs = []
  for (const { code, combiningClass } of characters) {
    if (combiningClass === 0) continue
    const last = runs.at(-1)
    if (
      last != null &&
      last.combiningClass === combiningClass &&
      last.start + last.length === code
    )
      last.length++
    else runs.push({ start: code, length: 1, combiningClass })
  }
  let end = 0
  const classes = runs.map(({ start, length, combiningClass }) => {
    const entry = [start - end, length, combiningClass].map(base36).join(',')
    end = start + length
    return entry
  })

  return {
    decompositions: decompositions.join(' '),
    classes: classes.join(' ')
  }
}

function fileText({ decompositions, classes }, license) {
  const notice = license
    .trim()
    .split('\n')
    .map(line => ` * ${line}`.trimEnd())
    .join('\n')
  return `/**
 * The canonical decompositions, composition exclusions and combining classes
 * of Unicode ${VERSION}, which \`normalize.ts\` reads.
 *
 * **These tables never change, not even for a newer Unicode version.** A
 * password is hashed from the form they give it, so a changed entry gives a
 * stored password other bytes and locks its owner out. A test holds their
 * SHA-256.
 *
 * Written by \`scripts/unicodeTables.mjs\`, which describes the format, from:
 *
 * - ${SOURCE}/UnicodeData.txt
 * - ${SOURCE}/CompositionExclusions.txt
 *
 * Those files are used under this licence:
 *
${notice}
 */
export const DECOMPOSITIONS =
  '${decompositions}'

export const COMBINING_CLASSES =
  '${classes}'
`
}

if (
  process.argv[1] != null &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const directory = process.argv[2]
  if (directory == null) {
    console.error('usage: node scripts/unicodeTables.mjs <directory>')
    process.exit(2)
  }
  const root = join(fileURLToPath(import.meta.url), '../..')
  const read = name => readFileSync(join(directory, name), 'utf8')
  const exclusions = read('CompositionExclusions.txt')
  if (!exclusions.startsWith(`# CompositionExclusions-${VERSION}.txt`))
    throw new Error(`The tables are of Unicode ${VERSION} only`)
  writeFileSync(
    join(root, 'src/common/unicode/normalizeTables.ts'),
    fileText(
      unicodeTables(read('UnicodeData.txt'), exclusions),
      readFileSync(join(root, 'src/test/unicode/LICENSE'), 'utf8')
    )
  )
}
