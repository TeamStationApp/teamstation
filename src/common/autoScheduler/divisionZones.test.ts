import { expect } from 'chai'
import { describe, it } from 'mocha'

import { divisionZones } from './divisionZones'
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
})
