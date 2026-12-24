#!/usr/bin/env node
// The placeholder teams' logos as data URLs, for both the web and phone apps:
//
//   node scripts/practiceLogos.mjs
//
// Run it after changing a logo in src/app/assets/practice/.
import { readFileSync, writeFileSync } from 'node:fs'

const source = new URL('../src/app/assets/practice/', import.meta.url)
const output = new URL(
  '../src/app/practice/practiceLogos.json',
  import.meta.url
)

const logos = {}
for (const name of ['pineValleyHerons', 'copperHillFoxes']) {
  const png = readFileSync(new URL(`${name}.png`, source))
  logos[name] = `data:image/png;base64,${png.toString('base64')}`
}
writeFileSync(output, JSON.stringify(logos, null, 2) + '\n')
