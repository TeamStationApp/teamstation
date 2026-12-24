import { badRequest } from './errors'
import { isRecord } from './groupCreation'
import { asRegistrationBirthDate } from './leagueAge'

export interface RegistrationRow {
  /** Stable across review and confirmation; usually the source line or JSON record position. */
  rowKey: string
  firstName: string
  lastName: string
  number: number | null
  /** Omission preserves the league registration. A reviewed null clears it. */
  birthDate?: string | null
  /** Optional suggested identity selected through returning-player search. */
  candidateId?: string
}

export interface EnrollmentDecision extends RegistrationRow {
  review: string
  action: 'match' | 'create' | 'skip'
  userId?: string
}

export interface EnrollmentMatch {
  sources?: string[]
  userId: string
  name: string
  enrolled: boolean
  number: number | null
}

export interface EnrollmentReview extends RegistrationRow {
  matches: EnrollmentMatch[]
  review: string
  numberInUse: boolean
  duplicateNumber: boolean
  duplicateName: boolean
}

export function registrationRows(raw: unknown): RegistrationRow[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 50)
    throw badRequest('Review 1 to 50 rows per request')
  const seen = new Set<string>()
  return raw.map((row: unknown) => {
    if (!isRecord(row))
      throw badRequest('Each registration row must be an object')
    if (
      typeof row.rowKey !== 'string' ||
      row.rowKey.trim() === '' ||
      row.rowKey.length > 120 ||
      seen.has(row.rowKey)
    )
      throw badRequest('Each registration row needs a unique source row key')
    seen.add(row.rowKey)
    const firstName = row.firstName ?? ''
    const lastName = row.lastName ?? ''
    if (
      typeof firstName !== 'string' ||
      typeof lastName !== 'string' ||
      firstName.length > 100 ||
      lastName.length > 100 ||
      (firstName.trim() === '' &&
        lastName.trim() === '' &&
        row.candidateId == null)
    )
      throw badRequest(
        'Give each registration a name or an eligible player identity'
      )
    const number = row.number ?? null
    if (
      number != null &&
      (typeof number !== 'number' ||
        !Number.isInteger(number) ||
        number < 0 ||
        number > 2147483647)
    )
      throw badRequest('Invalid tryout number on row ' + row.rowKey)
    if (
      row.candidateId != null &&
      (typeof row.candidateId !== 'string' ||
        row.candidateId.length > 120 ||
        row.candidateId === '')
    )
      throw badRequest('Invalid candidate on row ' + row.rowKey)
    return {
      rowKey: row.rowKey,
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      number,
      ...(row.birthDate !== undefined &&
        !(typeof row.birthDate === 'string' && row.birthDate.trim() === '') && {
          birthDate: asRegistrationBirthDate(row.birthDate)
        }),
      ...(row.candidateId == null ? {} : { candidateId: row.candidateId })
    }
  })
}

export function enrollmentDecisions(raw: unknown): EnrollmentDecision[] {
  const rows = registrationRows(raw)
  return rows.map((row, i) => {
    const item = (raw as Array<Record<string, unknown>>)[i]
    const action = item.action
    if (action !== 'skip' && action !== 'match' && action !== 'create')
      throw badRequest('Resolve each reviewed row')
    if (typeof item.review !== 'string' || !/^[a-f0-9]{64}$/.test(item.review))
      throw badRequest('Preview this row before committing it')
    if (
      action === 'match' &&
      (typeof item.userId !== 'string' || item.userId === '')
    )
      throw badRequest('Select an eligible match')
    if (action === 'create' && row.firstName === '' && row.lastName === '')
      throw badRequest('Enter the new player’s name')
    return {
      ...row,
      review: item.review,
      action,
      ...(action === 'match' ? { userId: item.userId as string } : {})
    }
  })
}

export interface PoolCandidate {
  id: string
  name: string
  sources: string[]
}
export interface PoolCandidatePage {
  items: PoolCandidate[]
  nextCursor: string | null
}
