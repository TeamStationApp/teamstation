import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { isLeaving, motionSettled } from '../../test/motionTesting'
import { ThemeProvider } from '../theme/ThemeContext'
import { WarningSheet } from './WarningSheet'

let root: Root | undefined
async function draw(
  message: string,
  actionLabel: string,
  eased?: readonly string[],
  detail?: string
): Promise<void> {
  if (root == null) {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <WarningSheet
          message={message}
          detail={detail}
          actionLabel={actionLabel}
          eased={eased}
          onAction={() => undefined}
          onClose={() => undefined}
        />
      </ThemeProvider>
    )
  })
}
/** Every sentence and button drawn, each with whether it is on its way out. */
const drawn = (): Array<[string, boolean]> =>
  [
    ...document.querySelectorAll(
      '[role="alert"], [role="button"]:not([aria-label])'
    )
  ].map(node => [node.textContent ?? '', isLeaving(node)])

describe('a warning sheet', () => {
  afterEach(async () => {
    await act(async () => root?.unmount())
    root = undefined
    document.body.replaceChildren()
  })

  it('changes its words at once without `eased`', async () => {
    await draw('Members only', 'Request')
    await draw('Request sent', 'Done', undefined, 'Wait for approval.')
    expect(drawn()).deep.equals([
      ['Request sent', false],
      ['Done', false]
    ])
    expect(document.body.textContent).contains('Wait for approval.')
  })

  it('cross-fades them with it, on one mounted button', async () => {
    const labels = ['Request', 'Done']
    await draw('Members only', 'Request', labels, 'Ask to join.')
    const button = [...document.querySelectorAll('[role="button"]')].at(-1)!
    await draw('Request sent', 'Done', labels)
    expect(drawn()).deep.include(['Members only', true])
    expect(drawn()).deep.include(['Request sent', false])
    await motionSettled()
    expect(drawn()).deep.equals([
      ['Request sent', false],
      ['Done', false]
    ])
    expect([...document.querySelectorAll('[role="button"]')].at(-1)).equals(
      button
    )
    expect(document.body.textContent).not.contains('Ask to join.')
  })
})
