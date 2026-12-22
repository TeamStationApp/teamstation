import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import {
  fieldRef,
  PLAYER_ENTRY,
  PLAYER_FORM,
  recordFieldNodes,
  WALK_UP_SEARCH
} from './appFieldIds'

const ROOT = join(__dirname, '../..')

/** Each app source and the ids its fields carry. */
const SOURCES: Array<[string, string[]]> = [
  [
    'src/app/scoring/PlayerEntrySheet.tsx',
    Object.values(PLAYER_ENTRY).map(field => field.id)
  ],
  [
    'src/app/components/PlayerForm.tsx',
    Object.values(PLAYER_FORM).map(field => field.id)
  ],
  ['src/app/walkup/WalkUpSongScreen.tsx', [WALK_UP_SEARCH.id]]
]

describe('appFieldIds', function () {
  let dir: string | undefined
  afterEach(function () {
    if (dir != null) rmSync(dir, { recursive: true, force: true })
    dir = undefined
  })

  it('names each id as the app source spells it, a quoted string', function () {
    for (const [file, ids] of SOURCES) {
      const source = readFileSync(join(ROOT, file), 'utf8')
      for (const id of ids)
        expect(
          source.includes(`'${id}'`) || source.includes(`"${id}"`),
          `${file} ${id}`
        ).equals(true)
    }
  })

  it("gives a listed label's id, and any other label as its own id", function () {
    expect(fieldRef('First Name')).deep.equals({
      id: 'playerEntryFirstName',
      name: 'First Name'
    })
    expect(fieldRef('Jersey number')).deep.equals({
      id: 'playerFormJersey',
      name: 'Jersey number'
    })
    expect(fieldRef('Search')).deep.equals({
      id: 'walkUpSongSearch',
      name: 'Search'
    })
    expect(fieldRef('Nickname')).deep.equals({
      id: 'Nickname',
      name: 'Nickname'
    })
    // A copy, so a caller cannot change the map.
    expect(fieldRef('First Name')).not.equals(fieldRef('First Name'))
  })

  it('records the nodes matched by id, label as id and text, with what each reads back', async function () {
    dir = mkdtempSync(join(tmpdir(), 'field-nodes-'))
    const path = join(dir, 'field-nodes.json')
    const device = {
      hierarchy: async () => ({
        children: [
          { text: 'First Name', type: 'StaticText' },
          {
            id: 'playerEntryFirstName',
            accessibilityText: 'First Name',
            type: 'TextField',
            bounds: { x: 0, y: 0, width: 1, height: 1 }
          },
          { id: 'Jersey Number', type: 'TextField' },
          { id: 'Other', text: 'Other', type: 'TextField' }
        ]
      }),
      hierarchyRaw: async () =>
        '<XCUIElementTypeStaticText name="First Name" value="First Name"/>' +
        '<XCUIElementTypeTextField name="playerEntryFirstName" value="Jose"/>' +
        '<XCUIElementTypeTextField name="Jersey Number" value="11"/>'
    }
    const written = await recordFieldNodes(
      device,
      [PLAYER_ENTRY.firstName, PLAYER_ENTRY.jersey, PLAYER_ENTRY.lastName],
      path
    )
    expect(JSON.parse(readFileSync(path, 'utf8'))).deep.equals(written)
    expect(written).deep.equals([
      {
        field: { id: 'playerEntryFirstName', name: 'First Name' },
        value: 'Jose',
        nodes: [
          { type: 'StaticText', text: 'First Name' },
          {
            id: 'playerEntryFirstName',
            type: 'TextField',
            accessibilityText: 'First Name'
          }
        ]
      },
      {
        field: { id: 'playerEntryJersey', name: 'Jersey Number' },
        value: '11',
        nodes: [{ id: 'Jersey Number', type: 'TextField' }]
      },
      {
        field: { id: 'playerEntryLastName', name: 'Last Name' },
        nodes: []
      }
    ])
  })

  it('records no value where the surface reads none back', async function () {
    dir = mkdtempSync(join(tmpdir(), 'field-nodes-'))
    const path = join(dir, 'field-nodes.json')
    const written = await recordFieldNodes(
      {
        hierarchy: async () => ({
          id: 'First Name',
          type: 'textbox',
          children: [{ id: 'First Name', type: 'StaticText' }]
        })
      },
      [PLAYER_ENTRY.firstName],
      path
    )
    expect(written).deep.equals([
      {
        field: { id: 'playerEntryFirstName', name: 'First Name' },
        nodes: [
          { id: 'First Name', type: 'textbox' },
          { id: 'First Name', type: 'StaticText' }
        ]
      }
    ])
  })
})
