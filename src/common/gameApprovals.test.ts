import { expect } from 'chai'
import { it } from 'mocha'

import { asGameScheduling, systemCancelled } from './gameApprovals'

it('recognizes a cleared game anywhere the game can be edited, replaced or withdrawn', () => {
  for (const reason of ['cleared', 'rescheduled', 'replacement', 'withdrawal'])
    expect(systemCancelled(reason)).equals(true)
  for (const reason of ['weather', '', null, undefined])
    expect(systemCancelled(reason)).equals(false)
})

it('reads whether a game field’s venue alone names it, false from a server that does not say', () => {
  const scheduling = {
    game: {
      homeTeamId: 'tem_a',
      awayTeamId: 'tem_b',
      divisionId: 'sea_a',
      startAt: '2027-03-02T18:00:00.000Z',
      timezone: 'UTC',
      exhibition: false,
      venue: 'Example Park',
      outsideTournament: null,
      status: 'scheduled'
    },
    version: 'a'.repeat(64),
    canPropose: true,
    withdrawTeamIds: []
  }
  const field = {
    venueId: 'ven_a',
    venueName: 'Example Park',
    fieldId: 'fld_main',
    fieldName: 'Main field',
    size: '50/70',
    address: '1 Example Way, Demo City'
  }
  expect(
    asGameScheduling({ ...scheduling, field: { ...field, byVenue: true } })
      .field?.byVenue
  ).equals(true)
  expect(asGameScheduling({ ...scheduling, field }).field?.byVenue).equals(
    false
  )
  expect(asGameScheduling({ ...scheduling, field: null }).field).equals(null)
})

it('reads a crossover’s other division, none from a server that does not say', () => {
  const scheduling = {
    game: {
      homeTeamId: 'tem_a',
      awayTeamId: 'tem_b',
      divisionId: 'sea_a',
      startAt: '2027-03-02T18:00:00.000Z',
      timezone: 'UTC',
      exhibition: false,
      venue: 'Example Park',
      outsideTournament: null,
      status: 'scheduled'
    },
    version: 'a'.repeat(64),
    canPropose: true,
    withdrawTeamIds: []
  }
  expect(
    asGameScheduling({ ...scheduling, crossDivisionId: 'sea_b' })
      .crossDivisionId
  ).equals('sea_b')
  expect(asGameScheduling(scheduling)).not.property('crossDivisionId')
})

it('offers a reopen only as a server that knows it says it', () => {
  const scheduling = {
    game: {
      homeTeamId: 'tem_a',
      awayTeamId: 'tem_b',
      divisionId: null,
      startAt: '2027-03-02T18:00:00.000Z',
      venue: null,
      outsideTournament: null,
      status: 'scheduled'
    },
    version: 'a'.repeat(64),
    canPropose: true,
    withdrawTeamIds: []
  }
  const reopen = { effect: 'deletePlays', atBats: 5, innings: 2 }
  expect(asGameScheduling({ ...scheduling, reopen }).reopen).deep.equals(reopen)
  // An older server, no offer, or an effect of a newer server.
  for (const other of [
    {},
    { reopen: null },
    { reopen: { ...reopen, effect: 'rewind' } }
  ])
    expect(asGameScheduling({ ...scheduling, ...other }).reopen).equals(
      undefined
    )
})
