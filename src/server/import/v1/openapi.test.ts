import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  PLAYER_FIELDS,
  PLAYERS_FIELDS,
  STAND_IN_FIELDS
} from '../../../common/scoring/actions'
import { SETUP_PLAYER_FIELDS } from '../../../common/scoring/importBody'
import { routesOf } from '../../../test/routeTable'
import type { PooledDatabase } from '../../db/database'
import snapshot from './fixtures/openapi.v1.snapshot.json'
import { importOpenApiDocument } from './openapi'
import { importRoutes } from './routes'

type Schema = Record<string, unknown>
const document = importOpenApiDocument() as {
  info: { description: string }
  paths: Record<string, Record<string, unknown>>
  components: {
    schemas: Record<string, Schema>
    securitySchemes: Record<string, { description: string }>
  }
}
const schemas = document.components.schemas
const REF = (name: string): string => `#/components/schemas/${name}`

/** Which v1 reference a schema is, through arrays, `oneOf` and nulls. */
function refKind(schema: unknown): 'player' | 'fielder' | null {
  if (schema == null || typeof schema !== 'object') return null
  const held = schema as Schema
  if (held.$ref === REF('PlayerRefV1')) return 'player'
  if (held.$ref === REF('FielderRefV1')) return 'fielder'
  if (held.items != null) return refKind(held.items)
  if (Array.isArray(held.oneOf))
    for (const each of held.oneOf) {
      const kind = refKind(each)
      if (kind != null) return kind
    }
  return null
}

/**
 * Every property, at any depth below `schema`, the document types as a
 * player or a fielder: its name, as `mapPlayers` calls it (a route step's
 * `id` as `fieldingRoute.id`).
 */
function typedFields(
  schema: unknown,
  out: Map<string, Set<'player' | 'fielder'>>,
  parent = ''
): void {
  if (schema == null || typeof schema !== 'object') return
  const held = schema as Schema
  if (held.items != null) typedFields(held.items, out, parent)
  const properties = held.properties as Record<string, unknown> | undefined
  for (const [name, property] of Object.entries(properties ?? {})) {
    const kind = refKind(property)
    const field =
      parent === 'fieldingRoute' && name === 'id' ? 'fieldingRoute.id' : name
    if (kind != null) {
      const kinds = out.get(field) ?? new Set()
      kinds.add(kind)
      out.set(field, kinds)
    }
    typedFields(property, out, name)
  }
}

describe('import API v1 document', function () {
  it('lists exactly the routes the router answers', function () {
    const mounted = routesOf(
      importRoutes({} as unknown as PooledDatabase)
    ).sort()
    const documented = Object.entries(document.paths)
      .flatMap(([path, entry]) =>
        Object.keys(entry).map(method => `${method.toUpperCase()} ${path}`)
      )
      .sort()
    expect(documented).deep.equals(mounted)
    expect(mounted).deep.equals(
      [
        'GET /openapi.json',
        'GET /games',
        'POST /games',
        'GET /people',
        'GET /teams/{teamId}/people',
        'POST /games/{gameId}/people',
        'PUT /games/{gameId}/plays',
        'POST /games/{gameId}/plays'
      ].sort()
    )
  })

  it('says which API keys may call it', function () {
    for (const said of [
      document.info.description,
      document.components.securitySchemes.bearer.description
    ])
      expect(said)
        .to.match(/`import:read`/)
        .and.to.match(/`import:write`/)
    expect(document.info.description).to.match(
      /any other key is refused with 403/
    )
  })

  it('names no source app and has no field of one', function () {
    const text = JSON.stringify(document)
    for (const word of ['gamechanger', 'GameChanger', 'gc', 'gcEvent'])
      expect(text, word).not.to.match(new RegExp(`\\b${word}\\b`))
  })

  it('types a player or fielder in exactly the fields mapPlayers walks', function () {
    const fields = new Map<string, Set<'player' | 'fielder'>>()
    for (const name of Object.keys(schemas))
      if (name.endsWith('ActionV1') && name !== 'ScoringActionV1')
        typedFields(schemas[name], fields)
    const walked = new Set<string>([
      ...PLAYER_FIELDS,
      ...PLAYERS_FIELDS,
      'fieldingRoute.id'
    ])
    expect([...fields.keys()].sort()).deep.equals([...walked].sort())
    // A position is offered only where a stand-in may stand.
    for (const [field, kinds] of fields)
      if (kinds.has('fielder'))
        expect(
          STAND_IN_FIELDS.has(field) || field === 'fieldingRoute.id',
          field
        ).equals(true)
    for (const field of STAND_IN_FIELDS)
      expect(fields.get(field)?.has('fielder'), field).equals(true)
  })

  it("types a player in every field of a roster action's setup", function () {
    const names = (schema: unknown): string[] => {
      const found = new Map<string, Set<'player' | 'fielder'>>()
      typedFields(schema, found)
      return [...found.keys()]
    }
    const naming = (schema: Schema): string[] =>
      Object.entries(schema.properties as Schema)
        .filter(
          ([, property]) =>
            refKind(property) != null ||
            names({ properties: { x: property } }).length > 0
        )
        .map(([name]) => name)
        .sort()
    // Its `players` are `SetupPlayerV1`s, each naming its `player`.
    expect(naming(schemas.SetupV1)).deep.equals([...SETUP_PLAYER_FIELDS.setup])
    expect(naming(schemas.SetupPlayerV1)).deep.equals(['player'])
    expect(naming(schemas.SetupSideV1)).deep.equals(
      [...SETUP_PLAYER_FIELDS.side].sort()
    )
    // The defense names a player at every position.
    const defense = (schemas.SetupSideV1.properties as Schema).defense as Schema
    for (const position of Object.values(defense.properties as Schema))
      expect(refKind(position)).equals('player')
  })

  it('lists keepBases on an override: runners kept when it leaves out the bases', function () {
    const flow = schemas.GameFlowActionV1.properties as Record<
      string,
      { type?: string; description?: string }
    >
    expect(flow.keepBases.type).equals('boolean')
    expect(flow.keepBases.description).to.match(
      /leaves out `bases` keeps the runners/
    )
    expect(flow.keepBases.description).to.match(/empties the bases/)
  })

  it('keeps its promise: the document is the snapshot taken at v1', function () {
    // Changing this snapshot is a v2 decision: v1 stays as it is beside it.
    expect(JSON.parse(JSON.stringify(document))).deep.equals(snapshot)
  })
})
