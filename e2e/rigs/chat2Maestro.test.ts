import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  appBack,
  type Args,
  type Chat2Device,
  flattenPublicHierarchy,
  type PublicNode,
  tapSelectAll
} from './chat2Maestro'

interface Toolbar {
  taps: string[]
  device: Pick<Chat2Device, 'assertVisible' | 'tapOn'>
}

/** A device whose selection toolbar shows `shown` until More options opens `opened`. */
function toolbar(shown: string[], opened: string[] = []): Toolbar {
  let visible = shown
  const taps: string[] = []
  const missing = (): Error =>
    Object.assign(new Error('Element not visible'), { code: 'COMMAND_FAILED' })
  const label = (args: Args): string =>
    String(args.text).replace(/^\^/, '').replace(/\$$/, '')
  return {
    taps,
    device: {
      assertVisible: async (args: Args) => {
        if (!visible.includes(label(args))) throw missing()
        return {}
      },
      tapOn: async (args: Args) => {
        const name = label(args)
        if (!visible.includes(name)) throw missing()
        taps.push(name)
        if (name === 'More options') visible = opened
        return {}
      }
    }
  }
}

describe('Select all in an Android text field', function () {
  it('taps Select all where the selection toolbar shows it', async function () {
    const { device, taps } = toolbar(['Cut', 'Copy', 'Select all'])
    await tapSelectAll(device)
    expect(taps).to.deep.equal(['Select all'])
  })

  it('opens More options first where Select all sits behind it, as on a Galaxy', async function () {
    const { device, taps } = toolbar(
      ['Cut', 'Copy', 'Translate', 'More options'],
      ['Select all', 'Paste', 'Share']
    )
    await tapSelectAll(device)
    expect(taps).to.deep.equal(['More options', 'Select all'])
  })

  it('fails naming the missing action when the toolbar never offers it', async function () {
    const { device, taps } = toolbar(['Cut', 'Copy'])
    let failure: unknown
    try {
      await tapSelectAll(device, 50)
    } catch (error) {
      failure = error
    }
    expect(String(failure)).to.include('Select all')
    expect(taps).to.deep.equal([])
  })

  it('passes on a driver error that is not a missing element', async function () {
    const device = {
      assertVisible: async () => {
        throw Object.assign(new Error('session lost'), { code: 'DEVICE_ERROR' })
      },
      tapOn: async () => ({})
    }
    let failure: unknown
    try {
      await tapSelectAll(device)
    } catch (error) {
      failure = error
    }
    expect(String(failure)).to.include('session lost')
  })
})

describe("the app's own Back", function () {
  const bounds = { x: 0, y: 100, width: 80, height: 60 }
  const systemBack: PublicNode = {
    id: 'com.android.systemui:id/back',
    text: 'Back',
    bounds: { x: 300, y: 2300, width: 100, height: 100 }
  }

  it("finds the app's Back beside the three-button navigation bar's", function () {
    const app: PublicNode = { text: 'Back', bounds }
    expect(appBack([systemBack, app])).to.equal(app)
  })

  it("finds nothing when only the system's Back is on screen, as at the app's root on a Galaxy", function () {
    expect(appBack([systemBack, { text: 'Chat', bounds }])).to.equal(undefined)
  })

  it('finds nothing on a gesture-navigation phone at the root', function () {
    expect(appBack([{ text: 'Chat', bounds }])).to.equal(undefined)
  })
})

describe("reading a Galaxy's screen", function () {
  it("leaves out the three-button navigation bar's buttons and keeps the status bar", function () {
    const nodes = flattenPublicHierarchy({
      type: 'Root',
      children: [
        { id: 'com.android.systemui:id/status_bar', type: 'FrameLayout' },
        { id: 'app-header-back', label: 'Back', type: 'Button' },
        {
          id: 'com.android.systemui:id/back',
          label: 'Back',
          type: 'ImageView'
        },
        {
          id: 'com.android.systemui:id/home',
          label: 'Home',
          type: 'ImageView'
        },
        {
          id: 'com.android.systemui:id/recent_apps',
          label: 'Recents',
          type: 'ImageView'
        }
      ]
    })
    expect(nodes.map(node => node.id)).to.deep.equal([
      undefined,
      'com.android.systemui:id/status_bar',
      'app-header-back'
    ])
  })
})
