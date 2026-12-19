import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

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
