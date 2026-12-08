import { expect } from 'chai'
import { describe, it } from 'mocha'

import { Chat2UI } from './chat2Ui'

/** A Chat2UI on `surface` whose device and `open` record what they are asked, in order. */
function coldUi(surface: 'ios' | 'android' | 'web-wide'): {
  ui: Chat2UI
  calls: string[]
} {
  const calls: string[] = []
  const ui = Object.assign(Object.create(Chat2UI.prototype), {
    surface,
    native: surface !== 'web-wide',
    fixture: { appId: 'app.example.test', webUrl: 'https://stack.test/' },
    steps: [],
    device: {
      stopApp: async ({ appId }: { appId: string }) => {
        calls.push('stop ' + appId)
      },
      launchApp: async (args: { appId: string; environment?: object }) => {
        calls.push(
          'launch ' + args.appId + (args.environment == null ? '' : ' env')
        )
      },
      openLink: async ({ link }: { link: string }) => {
        await new Promise(resolve => setTimeout(resolve, 1))
        calls.push('link ' + link)
      }
    },
    open: async (path: string) => {
      calls.push('open ' + path)
    }
  }) as Chat2UI
  return { ui, calls }
}

/** An async callback that records itself only after a real wait. */
const slowly = (calls: string[]) => async () => {
  await new Promise(resolve => setTimeout(resolve, 5))
  calls.push('before')
}

describe('chat2 UI cold open', function () {
  it('awaits an async beforeLaunch between stopping and launching a phone app', async function () {
    const { ui, calls } = coldUi('ios')
    await ui.coldOpen('/chat/cnv_1', slowly(calls))
    expect(calls).deep.equals([
      'stop app.example.test',
      'before',
      'launch app.example.test env',
      'open /chat/cnv_1'
    ])
    expect(ui.steps).to.have.length(1)
    expect(ui.steps[0]).deep.include({
      name: 'Real cold workspace lifecycle',
      platform: 'ios',
      path: '/chat/cnv_1'
    })
  })

  it('awaits about:blank, then the callback, then the app URL in the browser', async function () {
    const { ui, calls } = coldUi('web-wide')
    await ui.coldOpen('/chat/cnv_2', slowly(calls))
    expect(calls).deep.equals([
      'link about:blank',
      'before',
      'link https://stack.test/chat/cnv_2'
    ])
  })

  it('still takes a synchronous beforeLaunch, or none', async function () {
    const { ui, calls } = coldUi('android')
    await ui.coldOpen('/chat', () => {
      calls.push('before')
    })
    await ui.coldOpen('/chat')
    expect(calls).deep.equals([
      'stop app.example.test',
      'before',
      'launch app.example.test',
      'open /chat',
      'stop app.example.test',
      'launch app.example.test',
      'open /chat'
    ])
  })

  it('stops the launch with a rejected beforeLaunch’s error', async function () {
    const { ui, calls } = coldUi('web-wide')
    let failure: unknown
    try {
      await ui.coldOpen('/chat', async () => {
        throw new Error('control refused')
      })
    } catch (error) {
      failure = error
    }
    expect(String(failure)).contains('control refused')
    expect(calls).deep.equals(['link about:blank'])
    expect(ui.steps).deep.equals([])
  })
})
