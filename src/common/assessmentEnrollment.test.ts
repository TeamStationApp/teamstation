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
  it('preserves only reviewed calendar values, distinguishing omission from a clear', () => {
    for (const birthDate of [null, '2012-02-29']) {
      expect(registrationRows([{ ...row, birthDate }])[0]).to.have.property(
        'birthDate',
        birthDate
      )
      expect(
        enrollmentDecisions([
          { ...row, birthDate, review, action: 'create' }
        ])[0]
      ).to.have.property('birthDate', birthDate)
    }
    for (const birthDate of [undefined, '  '])
      expect(registrationRows([{ ...row, birthDate }])[0]).not.to.have.property(
        'birthDate'
      )
    for (const birthDate of ['14/08/2014', '2013-02-29', '9999-01-01', 0])
      expect(() => registrationRows([{ ...row, birthDate }])).to.throw()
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
