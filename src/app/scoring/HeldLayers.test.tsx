import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { Text } from 'react-native'

import {
  mount,
  preferMotion,
  press,
  settle,
  unmount
} from '../../test/gameFormDom'
import { onSteadyClock } from '../../test/steadyClock'
import { Button } from '../components/Button'
import {
  createModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
import { HeldLayers } from './HeldLayers'
import { ScoringSheet } from './ScoringSheet'
import { HeldSheet, HeldSheets } from './useHeldSheet'

let set: (key: string) => void
let changes: string[] = []
/** A sheet takes four times this to go where no animation ends. */
const presence = createModalPresence(50)

/** A screen's content that opens a sheet of its own. */
function Content({ name }: { name: string }): React.ReactElement {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Text>{`content ${name}`}</Text>
      <Button
        label={`Open ${name}`}
        onPress={() => {
          changes.push(name)
          setOpen(true)
        }}
      />
      <HeldSheet>
        {open && (
          <ScoringSheet
            title={`Sheet ${name}`}
            onClose={() => {
              setOpen(false)
            }}
          >
            <Text>{`inside ${name}`}</Text>
          </ScoringSheet>
        )}
      </HeldSheet>
    </>
  )
}
function Page(): React.ReactElement {
  const [key, setKey] = useState('one')
  set = setKey
  return (
    <ModalPresenceProvider presence={presence}>
      <HeldSheets>
        <HeldLayers layerKey={key}>
          <Content key={key} name={key} />
        </HeldLayers>
      </HeldSheets>
    </ModalPresenceProvider>
  )
}
const text = (): string => String(document.body.textContent)

describe('layers whose contents open sheets', function () {
  onSteadyClock()
  let restore: () => void
  beforeEach(function () {
    changes = []
    restore = preferMotion(false)
  })
  afterEach(async function () {
    await unmount()
    restore()
  })

  it('fades into the next content at once with no sheet open', async function () {
    await mount(<Page />)
    await act(async () => {
      set('two')
    })
    expect(text()).includes('content one').and.includes('content two')
    await settle()
    expect(text()).not.includes('content one')
  })

  it('sends the open sheet away first, and only then gives way', async function () {
    await mount(<Page />)
    await press('Open one')
    await settle(500)
    expect(text()).includes('inside one')
    await act(async () => {
      set('two')
    })
    await settle(30)
    expect(text()).includes('inside one').and.includes('content one')
    expect(text()).not.includes('content two')
    await settle(900)
    expect(text()).includes('content two')
    expect(text()).not.includes('inside one')
    expect(text()).not.includes('content one')
    // The next content's sheets open as ever.
    await press('Open two')
    await settle(500)
    expect(text()).includes('inside two')
    expect(changes).deep.equals(['one', 'two'])
  })

  it('gives way to what is wanted by the time the sheet has gone', async function () {
    await mount(<Page />)
    await press('Open one')
    await settle(500)
    await act(async () => {
      set('two')
    })
    await settle(30)
    await act(async () => {
      set('three')
    })
    await settle(900)
    expect(text()).includes('content three')
    expect(text()).not.includes('content two')
  })
})
