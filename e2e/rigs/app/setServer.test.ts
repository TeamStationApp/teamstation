import { expect } from 'chai'
import { describe, it } from 'mocha'

import { runSetServerCli, type SetServerCliDeps } from './setServer'

describe('the setServer command line', function () {
  it('reaches a qualified id through the handed client by its daemon name, reading no settings, and shuts the daemon down', async function () {
    const seen: unknown[][] = []
    const deps: SetServerCliDeps = {
      connect: async name => {
        seen.push(['connect', name])
        return {
          attach: async () => ({}) as any,
          shutdown: async () => {
            seen.push(['shutdown'])
          }
        }
      },
      attach: async (_daemon, _runDir, options) => {
        seen.push(['attach', options])
        return {} as any
      },
      isSimulator: () => {
        throw new Error('a qualified id is never a simulator here')
      },
      point: async options => {
        seen.push(['point', options.hub, options.simulator])
      },
      log: line => seen.push(['log', line])
    }
    await runSetServerCli(
      [
        ...['--platform', 'ios', '--device', 'PHONE-UDID@node-a'],
        ...['--app-id', 'app.teamstation.develop', '--origin', 'clear'],
        ...['--daemon', 'set-1']
      ],
      deps
    )
    expect(seen).deep.equals([
      ['connect', 'set-1'],
      [
        'attach',
        { device: 'PHONE-UDID@node-a', appId: 'app.teamstation.develop' }
      ],
      ['point', true, false],
      ['shutdown'],
      [
        'log',
        'app.teamstation.develop on PHONE-UDID@node-a uses its own server from its next launch, and is launched'
      ]
    ])
  })
})
