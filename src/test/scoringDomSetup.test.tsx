import { expect } from 'chai'
import { describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'

describe('the page the app’s tests share', function () {
  it('keeps no timing of what React renders, which would fill the heap', async function () {
    const host = document.createElement('div')
    const root = createRoot(host)
    const before = performance.getEntriesByType('measure').length
    for (const text of ['one', 'two', 'three'])
      await act(async () => {
        root.render(<Text>{text}</Text>)
      })
    expect(host.textContent).equals('three')
    expect(performance.getEntriesByType('measure').length).equals(before)
    await act(async () => {
      root.unmount()
    })
  })
})

function Text({ children }: { children: string }): React.ReactElement {
  return <span>{children}</span>
}
