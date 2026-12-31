import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { find, preferMotion, text } from '../../test/gameFormDom'
import { ThemeProvider } from '../theme/ThemeContext'
import { WarningSheet, type WarningSheetProps } from './WarningSheet'

let root: Root | undefined
let restore: () => void = () => undefined

async function draw(element: React.ReactElement): Promise<void> {
  if (root == null) {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
  })
}

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

const sheet = (props: Partial<WarningSheetProps> = {}): React.ReactElement => (
  <WarningSheet
    message="Members only"
    actionLabel="Request"
    onAction={() => undefined}
    onClose={() => undefined}
    {...props}
  />
)

const alerts = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('[role="alert"]')
]

beforeEach(() => {
  restore = preferMotion(false)
})
afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.replaceChildren()
  restore()
})

describe('the warning sheet', function () {
  it('is up without being told, says what it is given, and acts from its button', async () => {
    let acted = 0
    await draw(
      sheet({
        detail: 'Ask first.',
        onAction: () => {
          acted++
        }
      })
    )
    await wait(400)
    expect(alerts().map(node => node.textContent)).deep.equals(['Members only'])
    expect(text()).includes('Ask first.')
    await act(async () => {
      find('Request')!.click()
    })
    expect(acted).equals(1)
  })

  it('stays drawn as it slides away, then is gone', async () => {
    await draw(sheet({ visible: true }))
    await wait(400)
    await draw(sheet({ visible: false }))
    expect(text()).includes('Members only')
    await wait(400)
    expect(text()).not.includes('Members only')
  })

  it('cross-fades new words, the old out of a screen reader’s way, and brings a detail in', async () => {
    await draw(sheet())
    await wait(400)
    await draw(sheet({ message: 'Request sent', detail: 'Wait for a yes.' }))
    const [now, old] = alerts()
    expect(now.textContent).equals('Request sent')
    expect(old.textContent).equals('Members only')
    expect(old.closest('[aria-hidden="true"]')).not.equals(null)
    await wait(500)
    expect(alerts()).length(1)
    expect(text()).includes('Wait for a yes.')
    await draw(sheet({ message: 'Request sent' }))
    await wait(500)
    expect(text()).not.includes('Wait for a yes.')
  })

  it('only fades with Reduce Motion on: a new detail alone, a new message with the detail under it', async () => {
    restore()
    restore = preferMotion(true)
    const going = (): string[] =>
      [...document.querySelectorAll('[aria-hidden="true"]')].map(node =>
        String(node.textContent)
      )
    await draw(sheet({ detail: 'Choose a team.' }))
    await wait(400)
    const [message] = alerts()
    await draw(sheet({ detail: 'You chose none.' }))
    // The message has not changed, so it stands as it was.
    expect(alerts()).deep.equals([message])
    expect(message.closest('[aria-hidden="true"]')).equals(null)
    expect(going()).includes('Choose a team.')
    await wait(400)
    expect(text()).includes('You chose none.')
    expect(text()).not.includes('Choose a team.')
    await draw(sheet({ message: 'Request sent', detail: 'Wait for a yes.' }))
    expect(going()).includes('Members onlyYou chose none.')
    await wait(400)
    expect(alerts().map(node => node.textContent)).deep.equals(['Request sent'])
    expect(text()).includes('Wait for a yes.')
    expect(text()).not.includes('You chose none.')
  })
})
