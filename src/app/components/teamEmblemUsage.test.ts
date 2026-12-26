import { readFileSync } from 'node:fs'

import { expect } from 'chai'
import { describe, it } from 'mocha'

/**
 * Guard the audited group identity boundaries: every team, league and division
 * tile is drawn by `TeamEmblem` or `GroupEmblem` (directly, or through
 * `ListRow`'s `group`), from the group's id, and no row picks a colour of its
 * own.
 */
describe('group identity composition boundaries', () => {
  for (const [file, mode] of [
    ['components/GameHeroCard.tsx', '<TeamEmblem teamId={props.teamId}'],
    ['screens/TeamScreen.tsx', '<TeamEmblem\n            teamId={team.id}'],
    ['screens/DivisionStandings.tsx', 'teamId={row.teamId}'],
    ['screens/SearchScreen.tsx', '<SearchResultRow'],
    [
      'components/SearchResultRow.tsx',
      '<GroupEmblem\n              kind={result.kind}\n              id={result.id}'
    ],
    [
      'components/GroupSearchCard.tsx',
      'group={{\n            kind: group.kind,'
    ],
    [
      'screens/TeamSelectorScene.tsx',
      "kind: 'team',\n                    id: row.id,"
    ],
    [
      'screens/GameFormScreen.tsx',
      "kind: 'team',\n          id: choice.group.id,"
    ],
    [
      'screens/HomeScreen.tsx',
      "kind: 'team',\n                      id: row.id,"
    ],
    [
      'screens/HomeScreen.tsx',
      "kind: 'division',\n                      id: row.id,"
    ],
    [
      'screens/HomeScreen.tsx',
      "kind: 'league',\n                      id: row.id,"
    ],
    // A started assessment's or draft's row, under its league's emblem.
    [
      'screens/HomeScreen.tsx',
      "kind: 'league',\n                    id: run.leagueId,"
    ],
    ['screens/HomeScreen.tsx', 'id: game.homeTeamId,'],
    ['screens/HomeScreen.tsx', 'leagueUri: group.leaguePictureUrl'],
    ['screens/PlayerTeamsTab.tsx', 'id: team.teamId,'],
    [
      'screens/FollowTeamScreen.tsx',
      "kind: 'team',\n                        id: team.id,"
    ],
    [
      'screens/GroupSettingsScreen.tsx',
      'leagueUri: detail.group.leaguePictureUrl'
    ],
    ['screens/CreateGroupScreen.tsx', 'group={{ kind: groupKind, id: null }}'],
    ['screens/PlaceholderTeamForm.tsx', "group={{ kind: 'team', id: null }}"],
    ['screens/LeaguePage.tsx', '<GroupRelationshipRow'],
    ['screens/LeaguePage.tsx', '<GroupEmblem\n              kind="league"'],
    ['screens/DivisionPresentation.tsx', '<GroupRelationshipRow'],
    ['screens/DivisionPresentation.tsx', 'leagueUri={leagueMark}'],
    ['screens/ParentChooser.tsx', 'leagueUri={division.leaguePictureUrl}'],
    [
      'screens/GroupRelationshipRow.tsx',
      '<GroupEmblem\n          kind={group.kind}'
    ],
    [
      'umpires/UmpireRequirementsScreen.tsx',
      'leagueUri: division.leaguePictureUrl'
    ],
    [
      'umpires/UmpireScheduleScreen.tsx',
      '<GroupEmblem\n                    kind="league"'
    ],
    ['chat/chatIdentityModel.ts', 'tint: groupTint(group),']
  ])
    it(`${file} uses its explicit group identity boundary`, () => {
      expect(readFileSync(`src/app/${file}`, 'utf8')).includes(mode)
    })

  it('names no team by its name for a colour', () => {
    for (const file of [
      'components/TeamEmblem.tsx',
      'components/GroupEmblem.tsx',
      'components/ListRow.tsx',
      'chat/chatIdentityModel.ts'
    ])
      expect(readFileSync(`src/app/${file}`, 'utf8')).not.match(
        /teamTint\((name|normalized|props\.name)/
      )
    expect(readFileSync('src/app/components/ListRow.tsx', 'utf8')).not.includes(
      'teamName'
    )
  })
})
