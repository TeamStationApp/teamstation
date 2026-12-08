import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { localSigning, wdaTeamId } from '../../mobile/test/maestroD'

describe("the WebDriverAgent team of a phone on this machine's own daemon", function () {
  it('is MASON_TEAM_ID, else the app client config, and none for a device on a Mason target', function () {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-wda-team-'))
    const config = join(dir, 'clientConfig.json')
    writeFileSync(config, JSON.stringify({ appleTeamId: 'TEAMCONFIG1' }))
    expect(wdaTeamId(config, { MASON_TEAM_ID: 'TEAMENV1' })).equals('TEAMENV1')
    expect(wdaTeamId(config, { MASON_TEAM_ID: '' })).equals('TEAMCONFIG1')
    expect(wdaTeamId(undefined, {})).equals(undefined)
    expect(wdaTeamId(join(dir, 'none.json'), {})).equals(undefined)
    writeFileSync(config, JSON.stringify({}))
    expect(wdaTeamId(config, {})).equals(undefined)
    // A USB phone by its hardware UDID gets the team; a Mason target's device, signed by its master, none.
    expect(
      localSigning('UDID-USB-1', undefined, { MASON_TEAM_ID: 'TEAMENV1' })
    ).deep.equals({ teamId: 'TEAMENV1' })
    expect(
      localSigning('UDID-1@node-a', undefined, { MASON_TEAM_ID: 'TEAMENV1' })
    ).deep.equals({})
    expect(localSigning('UDID-USB-1', undefined, {})).deep.equals({})
  })
})
