import { appendFileSync, existsSync, readFileSync } from 'node:fs'

import { currentRun, runVar } from './runScope'

/**
 * The Mason shortfalls a scenario met while it ran: each tool it ran that
 * Mason does not give it (`gog`, the seat command, `swift`). The runner adds
 * them to the ones it derives before the run, under `runner.shortfalls`, and
 * ends `run.log` with them.
 */
export interface Shortfall {
  step: string
  tool: string
  why: string
  /** A suggested Mason issue title. */
  issue: string
}

/**
 * The file a process outside a run appends its shortfalls to, one JSON row
 * a line: the legacy sweep names one (its results file's
 * `.shortfalls`) for itself and every process it starts.
 */
export const SHORTFALLS_FILE_ENV = 'TS_E2E_SHORTFALLS'

/** The legacy sweep's shortfalls file: its results file's name with this added. */
export const SHORTFALLS_SUFFIX = '.shortfalls'

/** A row's step and tool, what a shortfall is noted once by. */
const keyOf = (row: Shortfall): string => `${row.step}\u0000${row.tool}`

/** The rows this process appended outside a run, by file, step and tool: each once. */
const appended = new Set<string>()

/**
 * Notes a shortfall once per step and tool, for the run that is going
 * (`runScope.ts`); outside a run, once per process to the file
 * TS_E2E_SHORTFALLS names (a legacy script that polls the mailbox notes gog
 * once, not at every poll), else nowhere.
 */
export function noteShortfall(row: Shortfall): void {
  const noted = currentRun()?.shortfalls
  if (noted == null) {
    const file = runVar(SHORTFALLS_FILE_ENV)
    if (file == null || file === '') return
    const key = `${file}\u0000${keyOf(row)}`
    if (appended.has(key)) return
    appended.add(key)
    appendShortfalls([row])
    return
  }
  if (noted.some(seen => keyOf(seen) === keyOf(row))) return
  noted.push(row)
}

/** Appends `rows` to the file TS_E2E_SHORTFALLS names, when it names one. */
export function appendShortfalls(rows: Shortfall[]): void {
  const file = runVar(SHORTFALLS_FILE_ENV)
  if (file == null || file === '' || rows.length === 0) return
  appendFileSync(file, rows.map(row => `${JSON.stringify(row)}\n`).join(''))
}

/** The rows a shortfalls file holds, once per step and tool; none when it is absent. */
export function readShortfalls(file: string): Shortfall[] {
  if (!existsSync(file)) return []
  const rows = new Map<string, Shortfall>()
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (line.trim() === '') continue
    const row = JSON.parse(line) as Shortfall
    if (!rows.has(keyOf(row))) rows.set(keyOf(row), row)
  }
  return [...rows.values()]
}

/** The shortfalls this run noted since the last `takeShortfalls`, and clears them. */
export function takeShortfalls(): Shortfall[] {
  return currentRun()?.shortfalls.splice(0) ?? []
}

/** The rows the harness's own tools note. */
export const SHORTFALL = {
  gog: {
    step: 'mail',
    tool: 'gog',
    why: 'reads the test mailbox (mail.ts)',
    issue: 'Mason reads a test mailbox for a scenario'
  },
  seatCommand: {
    step: 'seat',
    tool: 'seatCommand',
    why: 'seeds a world on a tester seat and reads its log (allowed exception: seats are outside Mason, still listed)',
    issue: 'Mason seeds a tester seat'
  },
  swift: {
    step: 'video',
    tool: 'swift',
    why: 'reads frames with ocrFrames.swift (video.ts)',
    issue: 'Mason reads text in recorded frames'
  }
} satisfies Record<string, Shortfall>
