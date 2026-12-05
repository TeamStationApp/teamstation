import {
  type AssessmentResult,
  type AssessmentResults,
  resultColumnKey,
  type ResultQuery,
  selectAssessmentResults
} from '../../common/leagueAssessments'

type ExportRow = AssessmentResult & { rank: number | null }
interface ExportColumn {
  id: string
  label: string
  read: (row: ExportRow) => number | string | null
}

/** RFC 4180 quoting plus spreadsheet-safe handling of editable labels and notes. */
function csvCell(value: number | string | null): string {
  if (value == null) return 'N/A'
  if (typeof value === 'number') return String(value)
  const safe = /^[\t\r\n]|^\s*[=+@-]/u.test(value) ? "'" + value : value
  return '"' + safe.replace(/"/g, '""') + '"'
}

/** Export the same visible identities, ordering, ranks and observations as the sheet. */
export function assessmentCsv(
  results: AssessmentResults,
  query: ResultQuery,
  columns?: readonly string[]
): string {
  const { assessment } = results
  const authors = new Map(
    assessment.assessors.map(assessor => [assessor.userId, assessor.name])
  )
  const available: ExportColumn[] = [
    { id: 'rank', label: 'Rank', read: row => row.rank },
    { id: 'number', label: 'Player #', read: row => row.number },
    { id: 'firstName', label: 'First name', read: row => row.firstName },
    { id: 'lastName', label: 'Last name', read: row => row.lastName }
  ]
  for (const rating of assessment.rubric) {
    if (rating.type === 'text') {
      available.push({
        id: 'rating/' + rating.id,
        label: rating.name,
        read: row => {
          const notes = row.observations.filter(
            obs =>
              obs.note != null &&
              obs.note !== '' &&
              (query.mine == null || obs.assessorId === query.mine)
          )
          return notes.length === 0
            ? null
            : notes
                .map(
                  obs =>
                    (authors.get(obs.assessorId) ?? 'Assessor') +
                    ': ' +
                    obs.note
                )
                .join('\n')
        }
      })
    } else {
      available.push(
        {
          id: 'rating/' + rating.id,
          label: rating.name,
          read: row => {
            const value = row.combined[rating.id]?.value
            if (value != null) return value
            const zeroDivisor = row.observations.some(
              obs =>
                (query.mine == null
                  ? obs.included
                  : obs.assessorId === query.mine) &&
                obs.scores[rating.id]?.reason === 'zero'
            )
            return zeroDivisor ? 'N/A · divisor is zero' : null
          }
        },
        {
          id: 'count/' + rating.id,
          label: rating.name + ' contributors',
          read: row => row.combined[rating.id]?.contributors ?? 0
        }
      )
    }
  }
  available.push({
    id: 'observed',
    label: 'Skills observed',
    read: row => row.observed
  })
  const selected =
    columns == null ? null : new Set(columns.map(resultColumnKey))
  const visible =
    selected == null ? available : available.filter(col => selected.has(col.id))
  const lines = [visible.map(col => csvCell(col.label)).join(',')]
  for (const row of selectAssessmentResults(results, query))
    lines.push(visible.map(col => csvCell(col.read(row))).join(','))
  return lines.join('\r\n') + '\r\n'
}
