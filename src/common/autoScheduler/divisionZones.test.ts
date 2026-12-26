import { expect } from 'chai'
import { describe, it } from 'mocha'

import { divisionFields, divisionZones } from './divisionZones'
import { division, field } from './fixtures.test'

describe('division timezone fallback', () => {
  it('selects compatible division fields in run order and deduplicates zones', () => {
    const east = field({ id: 'east' })
    const west = field({
      id: 'west',
      availability: { ...east.availability, timezone: 'America/Los_Angeles' }
    })
    expect(
      divisionZones(
        [east, west, { ...west, id: 'west2' }],
        division({ fieldIds: ['west2', 'west'] }).settings
      )
    ).deep.equals(['America/Los_Angeles'])
    expect(
      divisionZones(
        [east, west],
        division({ fieldIds: ['west'], fieldSize: '60/90' }).settings
      )
    ).deep.equals([east.availability.timezone])
    expect(divisionZones([east], { fieldSize: '50/70' })).deep.equals([
      east.availability.timezone
    ])
    expect(divisionZones([], division().settings)).deep.equals(['UTC'])
  })

  it('looks through a division’s chosen fields once, however many fields there are', () => {
    const fields = Array.from({ length: 200 }, (_, i) =>
      field({ id: `field ${i}` })
    )
    let read = 0
    const fieldIds = new Proxy(['field 150', 'field 3', 'gone', 'field 199'], {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) read++
        return Reflect.get(target, key, receiver)
      }
    })
    const { fieldSize } = division().settings
    // In the run's order, whatever order they were chosen in.
    expect(
      divisionFields(fields, { fieldIds, fieldSize }).map(({ id }) => id)
    ).deep.equals(['field 3', 'field 150', 'field 199'])
    expect(read).equals(4)
  })
})
