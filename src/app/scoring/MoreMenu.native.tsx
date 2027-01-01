import React from 'react'

import { isSoftball } from '../../common/gameRules/types'
import { rulesOf } from '../../common/scoring/gameRules'
import { DisabledFade } from '../components/DisabledFade'
import { lstrings } from '../locales/strings'
import { useDropMenu } from './dropMenu'
import { DropMenuView } from './DropMenuView'
import {
  HIT_BATTER,
  MORE_GROUPS,
  moreEligibility,
  moreInputOf,
  moreShown
} from './moreActions'
import type { MoreMenuProps } from './moreMenuProps'
import { moreLabel } from './ruleLabels'
import {
  CONTROL_COLORS,
  ControlBackdrop,
  ControlFace,
  controlFrame
} from './ScoringControlAppearance'

const BASE = 'Put Batter on Base'
const BASES = ['First', 'Second', 'Third'] as const
const inputOf = moreInputOf

/** The phone's More: the web's menu, opened above the button (`DropMenuView`). */
export function MoreMenu({
  state,
  disabled,
  onActive,
  onChoose
}: MoreMenuProps): React.ReactElement {
  const rules = rulesOf(state.session).rules
  // Softball's hit batter opens Ball / Strike.
  const hitSubmenu = isSoftball(rules)
  const menu = useDropMenu({
    disabled,
    childKeys: hitSubmenu ? [BASE, HIT_BATTER] : [BASE],
    escape: true,
    onActive,
    canChoose: key => moreEligibility(state, inputOf(key).action) == null,
    onChoose: key => {
      const input = inputOf(key)
      onChoose(input)
    }
  })
  const rows = MORE_GROUPS.flatMap(group => group.actions)
    .filter(
      action =>
        moreShown(state, action) &&
        (!['Dropped Third Strike', BASE, 'Balk'].includes(action) ||
          moreEligibility(state, action) == null)
    )
    .map(action => ({
      key: action,
      label: moreLabel(action, rules),
      disabled: moreEligibility(state, action) != null
    }))
  return (
    // Around the button alone: the menu it opens is a modal of its own.
    <DisabledFade disabled={disabled} style={{ flex: 1 }}>
      <DropMenuView
        menu={menu}
        label="More"
        disabled={disabled}
        side="left"
        width={{ share: 0.5, less: 16, most: 300 }}
        rows={rows}
        submenus={{
          [BASE]: {
            rows: BASES.map((label, index) => ({
              key: String(index + 1),
              label
            })),
            label: 'Batter base'
          },
          ...(hitSubmenu
            ? {
                [HIT_BATTER]: {
                  rows: [
                    { key: 'hit-ball', label: lstrings.scoring_more_hit_ball },
                    {
                      key: 'hit-strike',
                      label: lstrings.scoring_more_hit_strike
                    }
                  ],
                  label: 'Pitch hit batter'
                }
              }
            : {})
        }}
        panelLabel="More scoring actions"
        dismissLabel="Dismiss More"
        triggerStyle={{
          ...controlFrame,
          flex: 1,
          borderColor: CONTROL_COLORS.more.border,
          backgroundColor: CONTROL_COLORS.more.bottom
        }}
      >
        <ControlBackdrop kind="more" />
        <ControlFace kind="more" />
      </DropMenuView>
    </DisabledFade>
  )
}
