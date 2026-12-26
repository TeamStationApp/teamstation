import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { AppStates } from '../push/activeConversation'
import { createModalPresence } from './modalPresence'
import { noticeCovers } from './noticeCovers'

describe('what covers a screen’s notices', function () {
  it('is the app out of the foreground, a modal on show, and one that claims the screen', function () {
    const listeners = new Set<(state: string) => void>()
    const app: AppStates = {
      currentState: 'active',
      addEventListener: (_type, listener) => {
        listeners.add(listener)
        return { remove: () => listeners.delete(listener) }
      }
    }
    const modals = createModalPresence()
    let under = 0
    const covers = noticeCovers(modals, () => under, app)
    const heard: boolean[] = []
    const stop = covers.subscribe(() => heard.push(covers.covered()))
    const turn = (state: string): void => {
      app.currentState = state
      for (const listener of [...listeners]) listener(state)
    }
    expect(covers.covered()).equals(false)
    turn('inactive')
    turn('background')
    turn('active')
    expect(heard.splice(0)).deep.equals([true, true, false])
    const close = modals.show()
    expect(heard.splice(0)).deep.equals([true])
    under = 1
    expect(covers.covered(), 'in front of the one').equals(false)
    under = 0
    close()
    const release = modals.claim()
    release()
    expect(heard.splice(0)).deep.equals([false, true, false])
    stop()
    turn('background')
    modals.show()
    expect(heard).deep.equals([])
    expect(listeners.size).equals(0)
  })
})
