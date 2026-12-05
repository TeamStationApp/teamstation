import { expect } from 'chai'
import { describe, it } from 'mocha'

import { enrollmentDecisions, registrationRows } from './assessmentEnrollment'
const row = { rowKey: '2', firstName: ' Tim ', lastName: ' Raines ', number: 0 }
const review = 'a'.repeat(64)
describe('registration review input', () => {
  it('normalizes source names with stable keys and preserves true zero', () => {
    expect(registrationRows([row])).deep.eq([
      { ...row, firstName: 'Tim', lastName: 'Raines' }
    ])
    expect(
      registrationRows([{ rowKey: '1', candidateId: 'player' }])[0]
    ).deep.eq({
      rowKey: '1',
      candidateId: 'player',
      firstName: '',
      lastName: '',
      number: null
    })
    for (const action of ['skip', 'create', 'match']) {
      const result = enrollmentDecisions([
        { ...row, review, action, userId: 'player' }
      ])[0]
      expect(result.action).eq(action)
      expect(result.userId).eq(action === 'match' ? 'player' : undefined)
    }
  })
  it('rejects malformed, duplicate, oversized and unresolved registration rows', () => {
    for (const input of [
      null,
      [],
      Array(51).fill(row),
      [null],
      [{ ...row, rowKey: '' }],
      [row, row],
      [{ ...row, firstName: 1 }],
      [{ ...row, lastName: 'a'.repeat(101) }],
      [{ rowKey: '0' }],
      [{ ...row, number: -1 }],
      [{ ...row, number: 0.1 }],
      [{ ...row, number: '2' }],
      [{ ...row, candidateId: '' }],
      [{ ...row, candidateId: 6 }]
    ]) {
      expect(() => registrationRows(input)).to.throw()
    }
    for (const fields of [
      { review, action: 'edit' },
      { action: 'match', review: 'stale' },
      { action: 'match', review },
      {
        action: 'create',
        firstName: '',
        lastName: '',
        candidateId: 'p',
        review
      }
    ]) {
      expect(() => enrollmentDecisions([{ ...row, ...fields }])).to.throw()
    }
  })
})
