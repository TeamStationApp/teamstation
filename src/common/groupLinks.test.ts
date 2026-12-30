import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  asParentActions,
  asParentPreview,
  noticeWithoutEffects,
  startsPlaying
} from './groupLinks'

const division = { kind: 'division', id: 'div_regular' }
const league = { kind: 'league', id: 'lea_metro' }
const team = { kind: 'team', id: 'tem_hawks' }
const attach = { operation: 'attach', child: division, parent: league }

function refusal(read: () => unknown): string {
  try {
    read()
  } catch (error) {
    return (error as Error).message
  }
  return 'accepted'
}

describe('parent actions', () => {
  it('keeps the season of a division joining a league', () => {
    expect(
      asParentActions([{ ...attach, seasonId: 'szn_spring' }])
    ).deep.equals([{ ...attach, seasonId: 'szn_spring' }])
  })

  it('leaves the season out when none is sent', () => {
    const [plain] = asParentActions([attach])
    expect(plain).deep.equals(attach)
    expect('seasonId' in plain).equals(false)
    const [nulled] = asParentActions([{ ...attach, seasonId: null }])
    expect('seasonId' in nulled).equals(false)
  })

  it('refuses a season anywhere but a division joining a league', () => {
    const elsewhere = 'A season applies only to a division joining a league'
    expect(
      refusal(() =>
        asParentActions([
          { ...attach, operation: 'detach', seasonId: 'szn_spring' }
        ])
      )
    ).equals(elsewhere)
    expect(
      refusal(() =>
        asParentActions([
          {
            operation: 'attach',
            child: team,
            parent: division,
            seasonId: 'szn_spring'
          }
        ])
      )
    ).equals(elsewhere)
    expect(
      refusal(() =>
        asParentActions([
          {
            operation: 'attach',
            child: team,
            parent: league,
            seasonId: 'szn_spring'
          }
        ])
      )
    ).equals(elsewhere)
  })

  it('refuses a season that is not a season id', () => {
    for (const seasonId of ['div_regular', 'szn_', 7, `szn_${'x'.repeat(97)}`])
      expect(
        refusal(() => asParentActions([{ ...attach, seasonId }])),
        String(seasonId)
      ).equals('Choose a season of this league')
  })

  it('keeps the season on a preview’s actions', () => {
    const preview = asParentPreview({
      actions: [{ ...attach, seasonId: 'szn_spring' }],
      effects: [{ ...attach }],
      expected: {
        'division:div_regular': '',
        'season:szn_spring': 'lea_metro'
      },
      explanation: ['Regular joins Metro']
    })
    expect(preview.actions).deep.equals([{ ...attach, seasonId: 'szn_spring' }])
    expect(preview.effects).deep.equals([attach])
    expect(preview.expected['season:szn_spring']).equals('lea_metro')
  })
})

describe('the notice of a batch that changed no parent', () => {
  const dates =
    'Regular reference time frame: Mar 1, 2027 – May 31, 2027 (UTC).'
  const kept = 'Rosters, games and results are preserved.'

  it('says which teams now play in the division', () => {
    const hawks = startsPlaying('Hawks', 'Regular')
    expect(hawks).equals('Hawks also plays in Regular.')
    expect(noticeWithoutEffects([hawks, kept, dates])).equals(hawks)
    expect(
      noticeWithoutEffects([hawks, startsPlaying('Owls', 'Regular'), kept])
    ).equals('Hawks also plays in Regular. Owls also plays in Regular.')
  })

  it('says nothing changed when no team starts playing', () => {
    for (const explanation of [
      [],
      [
        'Only management permissions change. Competition memberships, rosters, games and results are preserved.',
        dates
      ]
    ])
      expect(noticeWithoutEffects(explanation)).equals(
        'No management connections changed'
      )
  })
})
