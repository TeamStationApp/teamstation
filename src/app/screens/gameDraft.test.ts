import { expect } from 'chai'
import { describe, it } from 'mocha'

import { newEventSchedule } from '../../common/eventSchedule'
import { asGameIntent } from '../../common/gameApprovals'
import { asPublicGroup, type PublicGroup } from '../../common/publicGroups'
import {
  choosesExhibition,
  chooseTeam,
  draftProblem,
  type GameDraft,
  type GameFormMode,
  gameProposalFields,
  type LoadedGame,
  loadedGameDraft,
  newGameDraft,
  otherSide,
  replaceableSides,
  selectorAnchor,
  sideName,
  sideTeam,
  sideTeamId,
  sourceTeamId,
  swapSides,
  TBD,
  tbdSides,
  TEAM_GAME_NOTE
} from './gameDraft'
import type { TeamChoice } from './PlaceholderTeamForm'

const group = (id: string, kind: 'team' | 'division' = 'team'): PublicGroup =>
  asPublicGroup({
    id,
    kind,
    name: `Demo ${id}`,
    imageUrl: null,
    locality: null
  })
const choice = (id: string, canManage = true): TeamChoice => ({
  group: group(id),
  canManage
})
const hawks = choice('hawks')
const eagles = choice('eagles')
const owls = choice('owls')
const staged: TeamChoice = {
  ...choice('draft-key'),
  placeholder: {
    kind: 'team',
    name: 'Riverside Owls',
    external: true,
    custodian: { kind: 'team', id: 'hawks' },
    idempotencyKey: 'placeholder-key'
  }
}
const division = group('spring', 'division')
const fromTeam: Extract<GameFormMode, { kind: 'create' }> = {
  kind: 'create',
  source: { kind: 'team', id: 'hawks' }
}
const fromDivision: Extract<GameFormMode, { kind: 'create' }> = {
  kind: 'create',
  source: { kind: 'division', id: 'spring' }
}
const editing: GameFormMode = { kind: 'edit', gameId: 'game_demo' }
const loaded: LoadedGame = {
  game: asGameIntent({
    homeTeamId: 'hawks',
    awayTeamId: 'eagles',
    divisionId: 'spring',
    startAt: '2027-04-10T18:00:00.000Z',
    endAt: '2027-04-10T20:00:00.000Z',
    venue: 'Demo Field',
    address: '1 Demo Way',
    notes: 'Gate B',
    arrivalTimeDelta: 30,
    outsideTournament: null,
    exhibition: true,
    timezone: 'UTC',
    status: 'scheduled'
  }),
  version: 'a'.repeat(64),
  withdrawTeamIds: ['hawks'],
  canPropose: true
}
const ready = (draft: GameDraft): GameDraft => ({
  ...draft,
  schedule: newEventSchedule('2027-04-10T18:00:00.000Z', null, 'UTC', 'UTC')
})

describe('game draft rules', () => {
  it('starts a team game at home as an exhibition, and a division game in its division', () => {
    const team = newGameDraft(fromTeam, hawks)
    expect(team.home).equals(hawks)
    expect(team.away).equals(undefined)
    expect(team.division).equals(undefined)
    expect(team).includes({ arrival: '45', exhibition: true })
    const hosted = newGameDraft(fromDivision, {
      group: division,
      canManage: true
    })
    expect(hosted.home).equals(undefined)
    expect(hosted.division).equals(division)
    expect(hosted.exhibition).equals(false)
    expect(choosesExhibition(fromTeam)).equals(false)
    expect(choosesExhibition(fromDivision)).equals(true)
    expect(choosesExhibition(editing, loaded)).equals(true)
    expect(
      choosesExhibition(editing, {
        ...loaded,
        game: { ...loaded.game, divisionId: null }
      })
    ).equals(false)
    expect(choosesExhibition(editing)).equals(false)
    expect(TEAM_GAME_NOTE).equals(
      'Creating a game from within the team interface always creates a scrimmage/exhibition game. To create a game that counts for division standings within a division, create the game from the division interface.'
    )
    expect(sourceTeamId(fromTeam)).equals('hawks')
    expect(sourceTeamId(fromDivision)).equals(undefined)
    expect(sourceTeamId(editing)).equals(undefined)
    expect(otherSide('home')).equals('away')
    expect(otherSide('away')).equals('home')
  })

  it('loads a saved game into a draft', () => {
    const draft = loadedGameDraft(loaded, hawks, eagles)
    expect(draft).includes({
      venue: 'Demo Field',
      address: '1 Demo Way',
      notes: 'Gate B',
      arrival: '30',
      exhibition: true,
      outsideTournament: ''
    })
    const bare = loadedGameDraft(
      {
        ...loaded,
        game: asGameIntent({
          homeTeamId: 'hawks',
          awayTeamId: 'eagles',
          divisionId: null,
          startAt: '2027-04-10T18:00:00.000Z',
          venue: null,
          outsideTournament: 'Demo Classic',
          status: 'scheduled'
        })
      },
      hawks,
      eagles
    )
    expect(bare).includes({
      venue: '',
      address: '',
      notes: '',
      arrival: '',
      exhibition: false,
      outsideTournament: 'Demo Classic'
    })
  })

  it('keeps the source team’s side fixed, wherever a swap puts it', () => {
    const draft = { ...newGameDraft(fromTeam, hawks), away: eagles }
    expect(replaceableSides(draft, fromTeam)).deep.equals(['away'])
    const swapped = swapSides(draft)
    expect(swapped.home).equals(eagles)
    expect(swapped.away).equals(hawks)
    expect(replaceableSides(swapped, fromTeam)).deep.equals(['home'])
    expect(
      replaceableSides(
        newGameDraft(fromDivision, { group: division, canManage: true }),
        fromDivision
      )
    ).deep.equals(['home', 'away'])
    expect(replaceableSides(draft, editing, loaded)).deep.equals([
      'home',
      'away'
    ])
    expect(
      replaceableSides(draft, editing, { ...loaded, canPropose: false })
    ).deep.equals([])
    expect(replaceableSides(draft, editing)).deep.equals([])
  })

  it('refuses the same team on both sides, and replacing the source team', () => {
    const draft = newGameDraft(fromTeam, hawks)
    expect(chooseTeam(draft, 'away', owls, fromTeam).away).equals(owls)
    expect(() => chooseTeam(draft, 'away', hawks, fromTeam)).throws(
      'Choose two different teams.'
    )
    expect(() => chooseTeam(draft, 'home', owls, fromTeam)).throws(
      'Demo hawks must play in this game.'
    )
    expect(
      chooseTeam({ ...draft, away: eagles }, 'home', owls, editing).home
    ).equals(owls)
  })

  it('names the first thing stopping Save', () => {
    const empty = newGameDraft(fromDivision, {
      group: division,
      canManage: true
    })
    expect(draftProblem(empty, fromDivision)).equals(
      'Choose the home team or TBD'
    )
    expect(draftProblem({ ...empty, home: hawks }, fromDivision)).equals(
      'Choose the away team or TBD'
    )
    expect(
      draftProblem(
        { ...empty, home: hawks, away: choice('hawks') },
        fromDivision
      )
    ).equals('Choose two different teams')
    expect(
      draftProblem(
        { ...empty, home: owls, away: eagles },
        fromTeam,
        'Demo Hawks'
      )
    ).equals('Demo Hawks must play in this game')
    expect(
      draftProblem({ ...empty, home: owls, away: eagles }, fromTeam)
    ).equals('The team this game was created from must play in this game')
    expect(
      draftProblem({ ...empty, home: owls, away: hawks }, fromTeam)
    ).equals(undefined)
  })

  it('suggests around saved teams and the division, never a placeholder not made yet', () => {
    const team = newGameDraft(fromTeam, hawks)
    expect(selectorAnchor(team, 'away', fromTeam, undefined)).deep.equals({
      teamId: 'hawks'
    })
    const hosted = newGameDraft(fromDivision, {
      group: division,
      canManage: true
    })
    expect(selectorAnchor(hosted, 'home', fromDivision, 'spring')).deep.equals({
      divisionId: 'spring'
    })
    expect(
      selectorAnchor({ ...hosted, home: hawks }, 'away', fromDivision, 'spring')
    ).deep.equals({ teamId: 'hawks', divisionId: 'spring' })
    expect(
      selectorAnchor(
        { ...hosted, home: staged },
        'away',
        fromDivision,
        'spring'
      )
    ).deep.equals({ divisionId: 'spring' })
    expect(
      selectorAnchor({ ...hosted, home: staged }, 'away', fromDivision, null)
    ).deep.equals({})
    const edit = loadedGameDraft(loaded, hawks, eagles)
    expect(selectorAnchor(edit, 'away', editing, 'spring')).deep.equals({
      teamId: 'hawks',
      divisionId: 'spring'
    })
    expect(
      selectorAnchor({ ...edit, home: staged }, 'away', editing, null)
    ).deep.equals({ teamId: 'eagles' })
    expect(
      selectorAnchor(
        { ...edit, home: staged, away: staged },
        'away',
        editing,
        null
      )
    ).deep.equals({})
  })

  it('proposes a team page’s game as its team, always an exhibition in no division', () => {
    const draft = ready({
      ...newGameDraft(fromTeam, hawks),
      away: eagles,
      venue: ' North Field ',
      address: ' ',
      notes: ' Gate B ',
      arrival: '45',
      outsideTournament: ' Demo Classic ',
      exhibition: false
    })
    const outside = gameProposalFields(draft, fromTeam, hawks, eagles)
    expect(outside.sender).deep.equals({ kind: 'team', id: 'hawks' })
    expect(outside.initiatingTeamId).equals('hawks')
    expect(outside.game).deep.include({
      homeTeamId: 'hawks',
      awayTeamId: 'eagles',
      divisionId: null,
      venue: 'North Field',
      notes: 'Gate B',
      arrivalTimeDelta: 45,
      exhibition: true,
      outsideTournament: 'Demo Classic',
      startAt: '2027-04-10T18:00:00.000Z',
      status: 'scheduled'
    })
    expect(outside.game).not.have.property('address')
    // Even a draft carrying a division is never placed in it from a team page.
    const divisioned = gameProposalFields(
      { ...draft, division, address: '1 Demo Way' },
      fromTeam,
      owls,
      eagles
    )
    expect(divisioned.sender).deep.equals({ kind: 'team', id: 'hawks' })
    expect(divisioned).not.have.property('initiatingTeamId')
    expect(divisioned.game).deep.include({
      divisionId: null,
      exhibition: true,
      address: '1 Demo Way'
    })
  })

  it('proposes a division page’s game as the division, in the division, counting or exhibition', () => {
    const draft = ready({
      ...newGameDraft(fromDivision, { group: division, canManage: true }),
      home: hawks,
      away: eagles,
      venue: '',
      notes: '',
      arrival: ''
    })
    const hosted = gameProposalFields(draft, fromDivision, hawks, eagles)
    expect(hosted.sender).deep.equals({ kind: 'division', id: 'spring' })
    expect(hosted).not.have.property('initiatingTeamId')
    expect(hosted.game).deep.include({
      divisionId: 'spring',
      exhibition: false,
      outsideTournament: null,
      venue: null,
      notes: null,
      arrivalTimeDelta: null
    })
    expect(
      gameProposalFields(
        { ...draft, exhibition: true, outsideTournament: 'Demo Classic' },
        fromDivision,
        hawks,
        eagles
      ).game
    ).deep.include({
      divisionId: 'spring',
      exhibition: true,
      outsideTournament: null
    })
  })

  it('proposes a change as the first team the person may withdraw, clearing a moved address', () => {
    const draft = ready(loadedGameDraft(loaded, hawks, eagles))
    const same = gameProposalFields(draft, editing, eagles, hawks, loaded)
    expect(same).deep.include({
      sender: { kind: 'team', id: 'hawks' },
      initiatingTeamId: 'hawks',
      gameId: 'game_demo',
      expected: 'a'.repeat(64)
    })
    expect(same.game).deep.include({
      homeTeamId: 'eagles',
      awayTeamId: 'hawks',
      address: '1 Demo Way',
      divisionId: 'spring',
      exhibition: true
    })
    expect(same.game).not.have.property('latitude')
    const moved = gameProposalFields(
      { ...draft, address: '2 Demo Way' },
      editing,
      hawks,
      eagles,
      loaded
    )
    expect(moved.game).deep.include({
      address: '2 Demo Way',
      latitude: null,
      longitude: null
    })
    expect(() =>
      gameProposalFields(draft, editing, hawks, eagles, {
        ...loaded,
        game: { ...loaded.game, divisionId: null },
        withdrawTeamIds: []
      })
    ).throws('You need administrator access to a participating team.')
    // Withdrawing no team, the change is sent as the game's division.
    expect(
      gameProposalFields(draft, editing, hawks, eagles, {
        ...loaded,
        withdrawTeamIds: []
      })
    )
      .deep.include({ sender: { kind: 'division', id: 'spring' } })
      .and.not.have.property('initiatingTeamId')
    expect(() => gameProposalFields(draft, editing, hawks, eagles)).throws(
      'Game settings could not load.'
    )
  })

  describe('a side left TBD', () => {
    const openAway: LoadedGame = {
      ...loaded,
      game: { ...loaded.game, awayTeamId: null }
    }
    const bothOpen: LoadedGame = {
      ...loaded,
      game: { ...loaded.game, homeTeamId: null, awayTeamId: null },
      withdrawTeamIds: []
    }

    it('names a team side by its team, and TBD as TBD and as no team', () => {
      expect(sideTeamId(hawks)).equals('hawks')
      expect(sideTeamId(TBD)).equals(undefined)
      expect(sideTeamId(undefined)).equals(undefined)
      expect(sideName(hawks)).equals('Demo hawks')
      expect(sideName(TBD)).equals('TBD')
      expect(sideTeam(hawks)).equals(hawks)
      expect(sideTeam(TBD)).equals(undefined)
      expect(sideTeam(undefined)).equals(undefined)
    })

    it('may leave the opponent TBD from a team page, either side from a division page, and an open side when changing a game', () => {
      const team = newGameDraft(fromTeam, hawks)
      expect(tbdSides(team, fromTeam)).deep.equals(['away'])
      expect(tbdSides(swapSides({ ...team, away: TBD }), fromTeam)).deep.equals(
        ['home']
      )
      const hosted = newGameDraft(fromDivision, {
        group: division,
        canManage: true
      })
      expect(tbdSides(hosted, fromDivision)).deep.equals(['home', 'away'])
      const edit = loadedGameDraft(loaded, hawks, eagles)
      expect(tbdSides(edit, editing, loaded)).deep.equals([])
      expect(tbdSides(edit, editing)).deep.equals([])
      const open = loadedGameDraft(openAway, hawks, TBD)
      expect(tbdSides(open, editing, openAway)).deep.equals(['away'])
      // Swapped, the open side moves with the named team.
      expect(tbdSides(swapSides(open), editing, openAway)).deep.equals(['home'])
      expect(
        tbdSides(loadedGameDraft(bothOpen, TBD, TBD), editing, bothOpen)
      ).deep.equals(['home', 'away'])
      const openHome: LoadedGame = {
        ...loaded,
        game: { ...loaded.game, homeTeamId: null }
      }
      expect(
        tbdSides(loadedGameDraft(openHome, TBD, eagles), editing, openHome)
      ).deep.equals(['home'])
    })

    it('says what an unchosen side needs, and refuses TBD where it is not allowed', () => {
      const team = ready(newGameDraft(fromTeam, hawks))
      expect(draftProblem(team, fromTeam, 'Demo Hawks')).equals(
        'Choose the away team or TBD'
      )
      expect(draftProblem({ ...team, away: TBD }, fromTeam)).equals(undefined)
      // The team page's own side is never TBD.
      expect(draftProblem({ ...team, home: TBD, away: owls }, fromTeam)).equals(
        'Choose the home team'
      )
      expect(
        draftProblem({ ...team, home: TBD, away: undefined }, fromTeam)
      ).equals('Choose the home team')
      const hosted = newGameDraft(fromDivision, {
        group: division,
        canManage: true
      })
      expect(draftProblem({ ...hosted, home: TBD }, fromDivision)).equals(
        'Choose the away team or TBD'
      )
      expect(
        draftProblem({ ...hosted, home: TBD, away: TBD }, fromDivision)
      ).equals(undefined)
      expect(
        draftProblem({ ...hosted, home: hawks, away: TBD }, fromDivision)
      ).equals(undefined)
      // A change keeps a named side named.
      const edit = loadedGameDraft(loaded, hawks, eagles)
      expect(
        draftProblem({ ...edit, away: TBD }, editing, undefined, loaded)
      ).equals('Choose the away team')
      expect(
        draftProblem({ ...edit, away: undefined }, editing, undefined, loaded)
      ).equals('Choose the away team')
      const open = loadedGameDraft(openAway, hawks, TBD)
      expect(draftProblem(open, editing, undefined, openAway)).equals(undefined)
      expect(
        draftProblem({ ...open, away: owls }, editing, undefined, openAway)
      ).equals(undefined)
      expect(
        draftProblem({ ...open, home: TBD }, editing, undefined, openAway)
      ).equals('Choose the home team')
      expect(
        draftProblem({ ...open, away: undefined }, editing, undefined, openAway)
      ).equals('Choose the away team or TBD')
    })

    it('lets a host who administers neither team replace only the side the game’s named team does not hold', () => {
      const hosted: LoadedGame = { ...openAway, withdrawTeamIds: [] }
      const open = loadedGameDraft(hosted, hawks, TBD)
      expect(replaceableSides(open, editing, hosted)).deep.equals(['away'])
      // A team given to the open side may still be changed for another.
      const given = { ...open, away: owls }
      expect(replaceableSides(given, editing, hosted)).deep.equals(['away'])
      expect(
        replaceableSides({ ...open, away: staged }, editing, hosted)
      ).deep.equals(['away'])
      // Swapped, the named team keeps its row wherever it stands.
      expect(replaceableSides(swapSides(open), editing, hosted)).deep.equals([
        'home'
      ])
      expect(
        replaceableSides(loadedGameDraft(bothOpen, TBD, TBD), editing, {
          ...bothOpen,
          withdrawTeamIds: []
        })
      ).deep.equals(['home', 'away'])
      // An administrator of a team in the game replaces either.
      expect(replaceableSides(open, editing, openAway)).deep.equals([
        'home',
        'away'
      ])
      expect(
        replaceableSides(open, editing, { ...hosted, canPropose: false })
      ).deep.equals([])
    })

    it('keeps a TBD side replaceable from a team page, and never the other side’s team', () => {
      const team = { ...newGameDraft(fromTeam, hawks), away: TBD }
      expect(replaceableSides(team, fromTeam)).deep.equals(['away'])
      expect(replaceableSides(swapSides(team), fromTeam)).deep.equals(['home'])
      expect(chooseTeam(team, 'away', owls, fromTeam).away).equals(owls)
      expect(
        chooseTeam({ ...team, away: owls }, 'away', TBD, fromTeam).away
      ).equals(TBD)
      // TBD is never "the other side's team", and the source stays.
      const hosted = newGameDraft(fromDivision, {
        group: division,
        canManage: true
      })
      const both = chooseTeam(
        chooseTeam(hosted, 'home', TBD, fromDivision),
        'away',
        TBD,
        fromDivision
      )
      expect([both.home, both.away]).deep.equals([TBD, TBD])
      expect(() => chooseTeam(team, 'home', TBD, fromTeam)).throws(
        'Demo hawks must play in this game.'
      )
      const swapped = swapSides({ ...hosted, home: hawks, away: TBD })
      expect([swapped.home, swapped.away]).deep.equals([TBD, hawks])
    })

    it('suggests around the side’s own team or the source when the other side is TBD, else the division', () => {
      const team = { ...newGameDraft(fromTeam, hawks), away: TBD }
      expect(selectorAnchor(team, 'away', fromTeam, undefined)).deep.equals({
        teamId: 'hawks'
      })
      expect(
        selectorAnchor(swapSides(team), 'away', fromTeam, 'spring')
      ).deep.equals({ teamId: 'hawks', divisionId: 'spring' })
      const hosted = newGameDraft(fromDivision, {
        group: division,
        canManage: true
      })
      expect(
        selectorAnchor({ ...hosted, home: TBD }, 'away', fromDivision, 'spring')
      ).deep.equals({ divisionId: 'spring' })
      const open = loadedGameDraft(openAway, hawks, TBD)
      expect(selectorAnchor(open, 'home', editing, 'spring')).deep.equals({
        teamId: 'hawks',
        divisionId: 'spring'
      })
      expect(selectorAnchor(open, 'away', editing, null)).deep.equals({
        teamId: 'hawks'
      })
      expect(
        selectorAnchor(
          loadedGameDraft(bothOpen, TBD, TBD),
          'home',
          editing,
          'spring'
        )
      ).deep.equals({ divisionId: 'spring' })
    })

    it('sends TBD as null, creating and changing, and a both-open change as its division', () => {
      const team = ready({ ...newGameDraft(fromTeam, hawks), away: TBD })
      const created = gameProposalFields(team, fromTeam, hawks, TBD)
      expect(created.sender).deep.equals({ kind: 'team', id: 'hawks' })
      expect(created.initiatingTeamId).equals('hawks')
      expect(created.game).deep.include({
        homeTeamId: 'hawks',
        awayTeamId: null
      })
      const hosted = ready({
        ...newGameDraft(fromDivision, { group: division, canManage: true }),
        home: TBD,
        away: TBD
      })
      const both = gameProposalFields(hosted, fromDivision, TBD, TBD)
      expect(both.sender).deep.equals({ kind: 'division', id: 'spring' })
      expect(both.game).deep.include({
        homeTeamId: null,
        awayTeamId: null,
        divisionId: 'spring'
      })
      const open = ready(loadedGameDraft(openAway, hawks, TBD))
      const kept = gameProposalFields(open, editing, hawks, TBD, openAway)
      expect(kept).deep.include({ sender: { kind: 'team', id: 'hawks' } })
      expect(kept.game).deep.include({ homeTeamId: 'hawks', awayTeamId: null })
      const assigned = gameProposalFields(
        open,
        editing,
        hawks,
        eagles,
        openAway
      )
      expect(assigned.game).deep.include({
        homeTeamId: 'hawks',
        awayTeamId: 'eagles'
      })
      const swapped = gameProposalFields(open, editing, TBD, hawks, openAway)
      expect(swapped.game).deep.include({
        homeTeamId: null,
        awayTeamId: 'hawks'
      })
      const divisionChange = gameProposalFields(
        ready(loadedGameDraft(bothOpen, TBD, TBD)),
        editing,
        owls,
        TBD,
        bothOpen
      )
      expect(divisionChange.sender).deep.equals({
        kind: 'division',
        id: 'spring'
      })
      expect(divisionChange).not.have.property('initiatingTeamId')
      expect(divisionChange.game).deep.include({
        homeTeamId: 'owls',
        awayTeamId: null
      })
    })
  })
})
