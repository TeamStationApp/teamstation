import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { LandingEvidence } from './landing'
import type { StepVerdict } from './verdict'

export interface RunReport {
  target: string
  content: string
  /** The command line that produced it, shown as `$ …` in the Markdown. */
  command: string
  startedAt: string
  finishedAt: string
  steps: Array<StepVerdict & { evidence?: unknown }>
  /**
   * A live row's teardown: how many of its cameras it ended, and every line
   * of what it could not stop or end, or what was still live when the wait
   * ran out. Unset on a recorded row, which makes no camera.
   */
  teardown?: { ended: number; problems: string[] }
}

/** `report-<target>-<content>.json` and `.md` in `dir`; returns the Markdown path. */
export function writeReport(dir: string, report: RunReport): string {
  mkdirSync(dir, { recursive: true })
  const base = join(
    dir,
    `report-${report.target}-${report.content.replace('+', 'plus')}`
  )
  writeFileSync(`${base}.json`, JSON.stringify(report, null, 2) + '\n')
  writeFileSync(`${base}.md`, markdownOf(report))
  return `${base}.md`
}

/** A Markdown table cell's text: a backslash, then a pipe, escaped. */
function cell(text: string): string {
  // A backslash first, so the pipe's escape is not undone by one before it.
  return text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|')
}

/** A step's `evidence.landing`, where its evidence has one. */
function landingOf(evidence: unknown): LandingEvidence | null {
  if (evidence == null || typeof evidence !== 'object') return null
  const landing = (evidence as { landing?: unknown }).landing
  if (landing == null || typeof landing !== 'object') return null
  const { wantSec, toleranceSec, terms } = landing as Partial<LandingEvidence>
  return typeof wantSec === 'number' &&
    typeof toleranceSec === 'number' &&
    terms != null
    ? (landing as LandingEvidence)
    : null
}

/** Seconds to one decimal, with its unit. */
function sec(value: number): string {
  return `${value.toFixed(1)} s`
}

/**
 * Each live scrub's landing (want, got, error, tolerance and what the
 * tolerance is made of), then the largest error: the precision reached.
 * Nothing where no step has a landing.
 */
function landingLines(report: RunReport): string[] {
  const rows = report.steps.flatMap(step => {
    const landing = landingOf(step.evidence)
    return landing == null ? [] : [{ step: step.step, landing }]
  })
  if (rows.length === 0) return []
  const lines = [
    '',
    '## Landing',
    '',
    '| Step | Want | Got | Error | Tolerance | Track / edge / read / window |',
    '| --- | --- | --- | --- | --- | --- |'
  ]
  let largest: { error: number; toleranceSec: number } | null = null
  for (const { step, landing } of rows) {
    const { wantSec, gotSec, toleranceSec, terms } = landing
    const error = gotSec == null ? null : gotSec - wantSec
    if (
      error != null &&
      (largest == null || Math.abs(error) > Math.abs(largest.error))
    )
      largest = { error, toleranceSec }
    lines.push(
      `| ${cell(step)} | ${sec(wantSec)} | ${gotSec == null ? '—' : sec(gotSec)} | ${error == null ? '—' : `${error >= 0 ? '+' : ''}${sec(error)}`} | ${sec(toleranceSec)} | ${terms.trackSec.toFixed(2)} / ${terms.edgeSec.toFixed(2)} / ${terms.readSec.toFixed(2)} / ${terms.windowSec.toFixed(2)} s |`
    )
  }
  lines.push(
    '',
    largest == null
      ? 'largest error: — (no scrub said where it landed)'
      : `largest error: ${sec(Math.abs(largest.error))} (tolerance ${sec(largest.toleranceSec)} at that step)`
  )
  return lines
}

export function markdownOf(report: RunReport): string {
  const passed = report.steps.filter(step => step.pass).length
  const unmeasured = report.steps.filter(
    step => !step.pass && step.reasons.length === 0
  ).length
  const lines = [
    `# Playback reliability — ${report.target}, ${report.content}`,
    '',
    `$ ${report.command}`,
    '',
    `${report.startedAt} → ${report.finishedAt}: ${passed} of ${report.steps.length} steps passed${unmeasured > 0 ? `, ${unmeasured} not measured` : ''}.`,
    '',
    '| Step | Result | Start | Why |',
    '| --- | --- | --- | --- |'
  ]
  for (const step of report.steps) {
    const why = cell(
      [
        ...step.reasons,
        ...(step.unmeasured ?? []),
        ...step.notes.map(note => `note: ${note}`)
      ].join('; ')
    )
    lines.push(
      `| ${step.step} | ${step.pass ? 'pass' : step.reasons.length === 0 ? 'not measured' : '**FAIL**'} | ${step.startMs == null ? '—' : `${step.startMs} ms`} | ${why} |`
    )
  }
  lines.push(...landingLines(report))
  if (report.teardown != null) {
    const { ended, problems } = report.teardown
    lines.push(
      '',
      '## Teardown',
      '',
      `ended ${ended} camera${ended === 1 ? '' : 's'}${problems.length === 0 ? '; none live' : ''}`
    )
    for (const problem of problems) lines.push(`- ${cell(problem)}`)
  }
  return lines.join('\n') + '\n'
}
