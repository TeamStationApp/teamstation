import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { readBatch, WHY_BELOW } from './labels'
import {
  check,
  initLedger,
  loadLedger,
  nextBatches,
  renderPrompt,
  saveLedger,
  summary
} from './ledger'
import { panelBatches, sceneReport, vote } from './panel'

/**
 * `autodirector labeling …`: the ledger the labeling run is driven from.
 *
 * `next` hands out batches and writes each one's prompt to
 * `<labels>/prompts/<batch>.md`; the run gives each prompt to a subagent and,
 * when it answers, runs `check` on that batch.
 */

const PROMPTS = join(__dirname, 'prompts')

/**
 * The prompt file for a batch: the scene-first pass for roles, the panel
 * batch's own method, and the kind's name for the rest.
 */
export function templateName(batchDir: string, kind: string): string {
  if (kind === 'roles') return 'roles-scene.md'
  if (kind === 'rolesPanel')
    return `roles-panel-${String(readBatch(batchDir).method)}.md`
  return `${kind}.md`
}

function value(args: string[], name: string, fallback?: string): string {
  const at = args.indexOf(`--${name}`)
  const found = at < 0 ? fallback : args[at + 1]
  if (found == null || found.startsWith('--'))
    throw new Error(`--${name} is required`)
  return found
}

export function runLabeling(
  command: string | undefined,
  rest: string[],
  print: (line: unknown) => void,
  prompts = PROMPTS
): number {
  const batches = value(rest, 'batches')
  const labels = value(rest, 'labels')
  mkdirSync(labels, { recursive: true })
  const ledger = loadLedger(labels)
  switch (command) {
    case 'init': {
      print({ added: initLedger(ledger, batches) })
      break
    }
    case 'status': {
      print({ status: summary(ledger) })
      break
    }
    case 'next': {
      const sceneContext = readFileSync(join(prompts, 'scene-context.md'), 'utf8')
      const count = Number(value(rest, 'count', '4'))
      const names = nextBatches(ledger, count, rest.includes('--reclaim'))
      mkdirSync(join(labels, 'prompts'), { recursive: true })
      for (const name of names) {
        const entry = ledger.batches[name]
        const template = readFileSync(
          join(prompts, templateName(join(batches, name), entry.kind)),
          'utf8'
        )
        const file = join(labels, 'prompts', `${name}.md`)
        writeFileSync(
          file,
          renderPrompt(template, name, batches, labels, entry, sceneContext)
        )
        print({
          batch: name,
          kind: entry.kind,
          prompt: file,
          retry: entry.errors.length > 0
        })
      }
      if (names.length === 0) print({ next: 'nothing left to hand out' })
      break
    }
    case 'check': {
      const names = rest.includes('--all')
        ? Object.keys(ledger.batches).filter(
            name => ledger.batches[name].status === 'out'
          )
        : [rest[0]]
      for (const name of names) {
        const entry = check(ledger, name, batches, labels)
        print({
          batch: name,
          status: entry.status,
          errors: entry.errors.slice(0, 5),
          errorCount: entry.errors.length
        })
      }
      break
    }
    case 'panel': {
      const below = Number(value(rest, 'below', String(WHY_BELOW)))
      if (!(below > 0 && below <= 1))
        throw new Error('--below must be a confidence from 0 to 1')
      print({ panel: panelBatches(batches, labels, below) })
      print({ added: initLedger(ledger, batches) })
      break
    }
    case 'vote': {
      print({ vote: vote(batches, labels) })
      break
    }
    case 'scenecheck': {
      print({ sceneCheck: sceneReport(batches, labels) })
      break
    }
    default:
      print({
        usage:
          'autodirector labeling init|status|next|check|panel|vote|scenecheck'
      })
      return 2
  }
  saveLedger(labels, ledger)
  return 0
}
