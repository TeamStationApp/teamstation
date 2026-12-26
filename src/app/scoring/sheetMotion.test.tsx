import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform, Text } from 'react-native'

import { Modal } from '../components/Modal'
import { DISMISS_MS } from '../components/modalPresence'
import { SharedMotionPreference } from '../components/useMotionPreference'
import { WarningSheet } from '../components/WarningSheet'
import { ThemeProvider } from '../theme/ThemeContext'
import { createDevelopmentSession } from './developmentSession'
import { EventTagEditor } from './EventTagEditor'
import { HelpSheet } from './HelpSheet'
import { gameFixture } from './isUnscoredGame.test'
import { lineupQrFixture4 } from './lineupQr.fixtures'
import type { LineupQrResult } from './lineupQrImport'
import { LineupShareSheet } from './LineupShareSheet'
import { createGuest } from './lineupShareSheet.test'
import type { QrScannerProps } from './qrScannerProps'
import {
  KeptWhileLeaving,
  ScoringSheet,
  SheetListItem,
  swipeCloses
} from './ScoringSheet'

let root: Root | undefined

async function draw(node: React.ReactNode): Promise<void> {
  if (root == null) {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(<ThemeProvider>{node}</ThemeProvider>)
  })
}
async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}
const text = (): string => String(document.body.textContent)
const node = (label: string): HTMLElement =>
  document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.innerHTML = ''
})

/** A camera whose last props a test reads a code through. */
const camera: { props?: QrScannerProps } = {}
function Camera(props: QrScannerProps): null {
  camera.props = props
  return null
}

describe('how a sheet of the scoring screen closes', function () {
  it('keeps a help sheet and a warning drawn as they leave, then draws nothing', async function () {
    const sheets = (of: string | undefined): React.ReactElement => (
      <>
        <KeptWhileLeaving of={of}>
          {(help, visible) => (
            <HelpSheet
              visible={visible}
              text={help}
              onClose={() => undefined}
            />
          )}
        </KeptWhileLeaving>
        <KeptWhileLeaving of={of}>
          {(message, visible) => (
            <WarningSheet
              visible={visible}
              message={`Careful: ${message}`}
              actionLabel="OK"
              onAction={() => undefined}
              onClose={() => undefined}
            />
          )}
        </KeptWhileLeaving>
      </>
    )
    await draw(sheets('Hold a card to move it.'))
    expect(text()).includes('Careful: Hold a card')
    await draw(sheets(undefined))
    expect(
      document.querySelector('[data-testid="Help sheet text"]')
    ).not.equals(null)
    expect(text()).includes('Careful: Hold a card')
    await wait(DISMISS_MS + 60)
    expect(text()).equals('')
  })

  it('slides, and under Reduce Motion fades in place', async function () {
    /** The classes of the boxes a modal's own animation holds `testID` in. */
    const animation = (testID: string): string => {
      let at = document.querySelector(`[data-testid="${testID}"]`)!
      while (at.getAttribute('aria-modal') == null) at = at.parentElement!
      const boxes: string[] = []
      while (at.parentElement !== document.body) {
        at = at.parentElement!
        boxes.push(at.className)
      }
      return boxes.join(' / ')
    }
    const drawn = new Set<string>()
    for (const reduced of [false, true]) {
      await draw(
        <SharedMotionPreference.Provider value={reduced}>
          <HelpSheet
            key={String(reduced)}
            visible
            text="Hold"
            onClose={() => undefined}
          />
          <Modal
            key={`${reduced} modal`}
            transparent
            visible
            animationType={reduced ? 'fade' : 'slide'}
          >
            <Text testID="modal">Modal</Text>
          </Modal>
        </SharedMotionPreference.Provider>
      )
      await wait(10)
      expect(animation('Help sheet text'), String(reduced)).equals(
        animation('modal')
      )
      drawn.add(animation('modal'))
    }
    expect([...drawn], 'one slides, one fades').has.length(2)
  })

  it('takes the items of its lists away with it, none left fading over the page', async function () {
    const sheet = (open: boolean): React.ReactElement => (
      <KeptWhileLeaving of={open ? 'Kershaw' : undefined}>
        {(name, visible) => (
          <ScoringSheet
            visible={visible}
            title="Assign"
            onClose={() => undefined}
          >
            <SheetListItem>
              <Text testID="item">{name}</Text>
            </SheetListItem>
          </ScoringSheet>
        )}
      </KeptWhileLeaving>
    )
    const items = (): number =>
      document.querySelectorAll('[data-testid="item"]').length
    // jsdom lays nothing out, so it knows no `offsetParent`, where a browser
    // draws the copy of an item that has an exit.
    const page = window.HTMLElement.prototype
    const unknown = Object.getOwnPropertyDescriptor(page, 'offsetParent')!
    Object.defineProperty(page, 'offsetParent', {
      configurable: true,
      get(this: HTMLElement) {
        return this.parentElement
      }
    })
    const reactAct = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    try {
      await draw(sheet(true))
      await wait(DISMISS_MS)
      expect(items()).equals(1)
      await draw(sheet(false))
      // As a browser draws it: `act` would run the commit and the removal of
      // the sheet's portal in one batch, where no copy is ever drawn.
      reactAct.IS_REACT_ACT_ENVIRONMENT = false
      let left = 0
      for (let waited = 0; waited < DISMISS_MS + 200; waited += 10) {
        await new Promise(resolve => setTimeout(resolve, 10))
        if (!text().includes('Assign')) left = Math.max(left, items())
      }
      expect(text()).not.includes('Assign')
      expect(left).equals(0)
      expect(items()).equals(0)
    } finally {
      reactAct.IS_REACT_ACT_ENVIRONMENT = true
      Object.defineProperty(page, 'offsetParent', unknown)
    }
  })

  it('is kept on iOS until the sheet closed with it, over it, has gone first', async function () {
    const previous = Platform.OS
    const sheet = (of: string | undefined): React.ReactElement => (
      <KeptWhileLeaving of={of}>
        {(value, visible) => <Text>{`${value} ${visible}`}</Text>}
      </KeptWhileLeaving>
    )
    try {
      Platform.OS = 'ios'
      await draw(sheet('Create Player'))
      await draw(sheet(undefined))
      await wait(DISMISS_MS + 60)
      expect(text()).equals('Create Player false')
      await wait(DISMISS_MS + 60)
      expect(text()).equals('')
    } finally {
      Platform.OS = previous
    }
  })

  it('reports a tag that fails to save once its editor is closed', async function () {
    const failed: string[] = []
    let refuse: (error: Error) => void = () => undefined
    const editor = (open: boolean): React.ReactElement => (
      <KeptWhileLeaving of={open ? { id: 1, tag: null } : undefined}>
        {(target, visible) => (
          <EventTagEditor
            visible={visible}
            target={
              target as unknown as React.ComponentProps<
                typeof EventTagEditor
              >['target']
            }
            loadChoices={async () => ({ recent: ['bunt'], popular: [] })}
            saveTag={async () => {
              await new Promise<void>((resolve, reject) => {
                refuse = reject
              })
            }}
            onClose={() => undefined}
            onFailed={message => failed.push(message)}
          />
        )}
      </KeptWhileLeaving>
    )
    await draw(editor(true))
    await wait(0)
    const input = document.querySelector('input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value'
      )!.set!.call(input, 'great pitch')
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    await act(async () => {
      node('Save tag').click()
    })
    await draw(editor(false))
    await act(async () => {
      refuse(new Error('No connection'))
    })
    expect(failed).has.length(1)
    await wait(DISMISS_MS + 60)
    expect(document.querySelector('input')).equals(null)
  })

  it('loads nothing from a code read after Cancel', async function () {
    const loaded: LineupQrResult[] = []
    const share = (visible: boolean): React.ReactElement => (
      <LineupShareSheet
        visible={visible}
        side="away"
        offer="scan"
        draft={createDevelopmentSession(gameFixture, [], [])}
        roster={[]}
        scanner={Camera}
        scannerSupported
        onCreateGuest={createGuest}
        onImport={result => loaded.push(result)}
        onClose={() => undefined}
      />
    )
    await draw(share(true))
    const read = camera.props!.onCode
    await draw(share(false))
    await act(async () => {
      read(lineupQrFixture4.text)
    })
    await wait(20)
    expect(loaded).deep.equals([])
    // Nor does one it cannot read open a warning over what has closed.
    await act(async () => {
      read('not a lineup')
    })
    expect(document.querySelectorAll('[aria-modal="true"]').length).at.most(1)
  })

  it('keeps the handle inside the header that takes the pull', async function () {
    await draw(<HelpSheet text="How it works" onClose={() => undefined} />)
    const handle = node('Pull down to close')
    // Drawn above its header's edge, a press on it would pull nothing.
    expect(handle.style.marginTop).equals('')
    expect(handle.parentElement!.style.marginTop).equals('-6px')
  })

  it('closes on a long pull or a quick one, and not on a short slow one', function () {
    expect(swipeCloses(121, 0)).equals(true)
    expect(swipeCloses(60, 1)).equals(true)
    expect(swipeCloses(60, 0.2)).equals(false)
    expect(swipeCloses(10, 2)).equals(false)
  })
})
