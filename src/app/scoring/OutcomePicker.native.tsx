import React from 'react'

import { DisabledFade } from '../components/DisabledFade'
import { lstrings } from '../locales/strings'
import { outcomeAvailable } from './battedBall'
import { DOUBLE_PLAYS, type DoublePlayKind } from './doublePlay'
import { useDropMenu } from './dropMenu'
import { DropMenuView, type DropRow, type DropSubmenu } from './DropMenuView'
import { DOUBLE_PLAY, OUT_TYPES, PRIMARY_OUTCOMES } from './outcomeChoices'
import type { OutcomePickerProps } from './outcomePickerProps'
import type { Outcome } from './scoringContract'
import {
  CONTROL_COLORS,
  ControlBackdrop,
  ControlFace,
  controlFrame
} from './ScoringControlAppearance'
import { OutTypeHeader } from './ScoringMenuAppearance'

const OUT = 'Batter Out'

function isDoublePlay(key: string): key is DoublePlayKind {
  return (DOUBLE_PLAYS as readonly string[]).includes(key)
}

/**
 * The phone's Ball in Play control: the web's menu, opened above the button
 * (`DropMenuView`). Dragged up, the outcomes list bottom to top, nearest the
 * finger first, and Batter Out opens how he was put out to its left. Double
 * Play, after Error while the bases allow one (at the top when dragged),
 * opens the double plays to its left the same way.
 */
export function OutcomePicker({
  disabled,
  contactKind = 'swing',
  hasRunners = true,
  doublePlays = [],
  onChoose,
  onDoublePlay,
  onActive,
  fill = false
}: OutcomePickerProps & {
  /** The picker is the deck's only contact control: it fills the column. */
  fill?: boolean
}): React.ReactElement {
  const label = contactKind === 'bunt' ? 'Bunt in Play' : 'Swing in Play'
  const available = (value: string): boolean =>
    (contactKind !== 'bunt' || value !== 'Home Run') &&
    outcomeAvailable(value, hasRunners)
  const doubles = doublePlays.length > 0 && onDoublePlay != null
  const menu = useDropMenu({
    disabled,
    childKeys: doubles ? [OUT, DOUBLE_PLAY] : [OUT],
    escape: false,
    onActive,
    canChoose: key =>
      (OUT_TYPES as readonly string[]).includes(key) ||
      available(key) ||
      (doubles &&
        (key === DOUBLE_PLAY || doublePlays.some(row => row.key === key))),
    onChoose: key => {
      if (isDoublePlay(key)) onDoublePlay?.(key)
      else onChoose(key as Outcome)
    }
  })
  const rows: DropRow[] = PRIMARY_OUTCOMES.filter(available).map(value => ({
    key: value,
    label: value
  }))
  const submenus: Record<string, DropSubmenu> = {
    [OUT]: {
      rows: OUT_TYPES.map(value => ({ key: value, label: value })),
      label: 'Batter Out options',
      header: <OutTypeHeader />
    }
  }
  if (doubles) {
    rows.push({ key: DOUBLE_PLAY, label: lstrings.scoring_double_play })
    submenus[DOUBLE_PLAY] = {
      rows: doublePlays.map(row => ({ ...row })),
      label: lstrings.scoring_double_play_menu
    }
  }
  return (
    // Around the button alone: the menu it opens is a modal of its own.
    <DisabledFade disabled={disabled} style={fill ? { flex: 1 } : undefined}>
      <DropMenuView
        menu={menu}
        label={label}
        disabled={disabled}
        side="right"
        width={{ share: 0.46, less: 0, most: 230 }}
        rows={rows}
        submenus={submenus}
        panelLabel={`${label} outcomes`}
        dismissLabel="Dismiss outcomes"
        triggerStyle={{
          ...controlFrame,
          ...(fill ? { flex: 1 } : {}),
          borderColor: CONTROL_COLORS.contact.border,
          backgroundColor: CONTROL_COLORS.contact.bottom
        }}
      >
        <ControlBackdrop kind="contact" />
        <ControlFace kind="contact" contact={contactKind} />
      </DropMenuView>
    </DisabledFade>
  )
}
