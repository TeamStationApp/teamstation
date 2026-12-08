import { currentRun } from './runScope'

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
 * Notes a shortfall once per step and tool, for the run that is going
 * (`runScope.ts`): outside a run nothing collects it.
 */
export function noteShortfall(row: Shortfall): void {
  const noted = currentRun()?.shortfalls
  if (noted == null) return
  if (noted.some(seen => seen.step === row.step && seen.tool === row.tool))
    return
  noted.push(row)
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
