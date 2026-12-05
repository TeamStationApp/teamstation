import { expect } from 'chai'

import type { TeamStationClient } from '../common/api'
import type { EnrollmentDecision } from '../common/assessmentEnrollment'
import type { AssessmentPlayer } from '../common/leagueAssessments'

/** A two-batch import through the same messages and confirmations the app sends. */
export async function tessEnrollmentJourney(
  client: TeamStationClient,
  leagueId: string,
  assessmentId: string
): Promise<string[]> {
  const path = '/leagues/' + leagueId + '/assessments/' + assessmentId
  const screen = {
    title: 'Spring registration',
    path: '/groups/league/' + leagueId + '/assessments/' + assessmentId,
    stack: []
  }
  const file = await client.uploadTessAttachment({
    name: 'Spring registrations.json',
    mediaType: 'application/json',
    data: Buffer.from(
      JSON.stringify([
        { Bib: 43, Family: 'Stargell', Given: 'Willie' },
        { Given: 'Satchel', Bib: 24, Family: 'Paige' }
      ])
    ).toString('base64')
  })
  const players = async (): Promise<AssessmentPlayer[]> =>
    (await client.assessments.detail(leagueId, assessmentId)).players
  const before = await players()
  const initial = new Set(before.map(p => p.userId))
  let messages = await client.sendTessMessage(
    'Import the attached JSON into this assessment. Both people are new. Use Bib as the tryout number. Show only the first player for my confirmation now. Wait until I ask to continue before proposing the second player.',
    { screen, attachmentIds: [file.id] }
  )
  const enrolled: string[] = []
  for (const [index, expected] of [
    { firstName: 'Willie', lastName: 'Stargell', number: 43 },
    { firstName: 'Satchel', lastName: 'Paige', number: 24 }
  ].entries()) {
    if (index === 1)
      messages = await client.sendTessMessage(
        'Continue with the second registration from that file and show me the change to confirm.',
        { screen }
      )
    const pending = messages
      .flatMap(m => m.changes)
      .filter(c => c.status === 'pending')
    expect(pending, 'one reviewed change for this batch').length(1)
    const [change] = pending
    expect(change.method).eq('POST')
    expect(change.path).eq(path + '/enrollment/commit')
    const body = change.body as { rows: EnrollmentDecision[] }
    expect(body.rows).length(1)
    expect(body.rows[0]).includes({ ...expected, action: 'create' })
    expect(body.rows[0].review).to.be.a('string').and.have.length.greaterThan(0)
    expect(await players(), 'no addition before confirmation').length(
      before.length + index
    )
    const confirmed = await client.confirmTessChange(change.id)
    expect(confirmed.change.status).eq('done')
    expect(
      confirmed.messages.some(
        m => m.role === 'assistant' && m.text.trim() !== ''
      )
    ).eq(true)
    const next = (await players()).filter(
      p => !initial.has(p.userId) && !enrolled.includes(p.userId)
    )
    expect(next).length(1)
    expect(next[0].number).eq(expected.number)
    enrolled.push(next[0].userId)
  }
  return enrolled
}
