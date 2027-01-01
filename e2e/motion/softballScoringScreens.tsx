import React, { useState } from 'react'
import { AppRegistry, Pressable, Text, View } from 'react-native'

import { ModalPresenceProvider } from '../../src/app/components/modalPresence'
import { EXIT_MS } from '../../src/app/components/stateMotion'
import { useMotionPreference } from '../../src/app/components/useMotionPreference'
import { lstrings } from '../../src/app/locales/strings'
import { InstructionToast } from '../../src/app/scoring/InstructionToast'
import { RuleChoicesSheet } from '../../src/app/scoring/RuleChoicesSheet'
import { HistoryPopup } from '../../src/app/scoring/ScoringHistory'
import type { ScoringNotice } from '../../src/app/scoring/scoringNotice'
import { ScoringNoticeBar } from '../../src/app/scoring/ScoringNoticeBar'
import {
  HeldSheet,
  HeldSheets,
  useLeavingModal
} from '../../src/app/scoring/useHeldSheet'
import { ThemeProvider } from '../../src/app/theme/ThemeContext'
import { rulesForGame } from '../../src/common/gameRules/forGame'
import { ipride } from '../../src/test/softballRules'

/**
 * The page `softballScoring.ts` checks: the parts of the scoring screen that
 * softball brings, where they stand on a phone, over one control. The page's
 * own functions bring and take each; the first answer sent is refused.
 */
declare global {
  interface Window {
    scoring: {
      message: (which: 'choices' | 'pitcher' | null) => void
      sheet: (open: boolean) => void
      notice: (which: 'overLimit' | 'emptySpot' | null) => void
      history: (open: boolean) => void
    }
  }
}

const RULES = rulesForGame({
  homeRules: ipride({ homeRunLimit: 5 }),
  awayRules: ipride({ homeRunLimit: 3 }),
  between: 'choose'
})
const NOTICES: Record<'overLimit' | 'emptySpot', ScoringNotice> = {
  overLimit: {
    kind: 'rule',
    id: 'overLimit',
    text: 'Over the home-run limit — batter out.'
  },
  emptySpot: {
    kind: 'rule',
    id: 'emptySpot',
    text: 'Empty spot — automatic out. 2 outs.'
  }
}
const ROWS = ['Ball', 'Called Strike', 'Foul', 'Single'].map((title, at) => ({
  id: `row_${at}`,
  atBatIndex: 0,
  eventIndex: at,
  title,
  description: title,
  tag: null
}))
const STRIP = 74
const HEIGHT = 844
const WIDTH = 390
const idle = (): void => undefined
let refused = false

function Page(): React.ReactElement {
  const reducedMotion = useMotionPreference()
  const [message, setMessage] = useState<'choices' | 'pitcher' | null>(null)
  const [sheet, setSheet] = useState(false)
  const [notice, setNotice] = useState<'overLimit' | 'emptySpot' | null>(null)
  const [history, setHistory] = useState(false)
  const {
    drawn,
    visible,
    onDismiss: handleHistoryGone
  } = useLeavingModal(history, EXIT_MS)
  window.scoring = {
    message: setMessage,
    sheet: setSheet,
    notice: setNotice,
    history: setHistory
  }
  return (
    <View style={{ width: WIDTH, height: HEIGHT, overflow: 'hidden' }}>
      <InstructionToast
        instruction={
          message == null
            ? undefined
            : message === 'choices'
              ? lstrings.scoring_rule_choices_message
              : 'Assign a pitcher'
        }
        setup={
          message === 'choices'
            ? {
                onSetLineup: idle,
                actionLabel: lstrings.scoring_rule_choices_select
              }
            : undefined
        }
      />
      <Pressable
        testID="pitch-control"
        accessibilityRole="button"
        accessibilityLabel="Ball"
        style={{
          position: 'absolute',
          left: 12,
          right: 12,
          bottom: STRIP + 12,
          height: 56,
          backgroundColor: '#DDDDDD'
        }}
      >
        <Text>Ball</Text>
      </Pressable>
      <ScoringNoticeBar
        frame={{
          stripTop: HEIGHT - STRIP,
          stripHeight: STRIP,
          fieldWidth: WIDTH
        }}
        reducedMotion={reducedMotion}
        notice={notice == null ? null : NOTICES[notice]}
        onSettled={idle}
        onRuleDismiss={() => {
          setNotice(null)
        }}
      />
      <HeldSheet>
        {sheet ? (
          <RuleChoicesSheet
            rules={RULES}
            teams={{ home: 'Demo Hawks', away: 'Demo Eagles' }}
            gameId="game_demo"
            client={{
              answerHomeRunRule: async () => {
                await new Promise(resolve => setTimeout(resolve, 100))
                if (!refused) {
                  refused = true
                  throw new Error('That could not be saved. Try again.')
                }
                // Never answered: the sheet stands, its line gone.
                return await new Promise(() => undefined)
              }
            }}
            onClose={idle}
            onAnswered={idle}
          />
        ) : null}
      </HeldSheet>
      {drawn && (
        <HistoryPopup
          open={history}
          visible={visible}
          onDismiss={handleHistoryGone}
          viewport={{ width: WIDTH, height: HEIGHT }}
          fieldWidth={WIDTH}
          bounds={{ x: 12, y: HEIGHT - STRIP - 68, width: 120, height: 56 }}
          rows={ROWS}
          onSelect={idle}
          onClose={idle}
        />
      )}
    </View>
  )
}

function App(): React.ReactElement {
  return (
    <ThemeProvider>
      <ModalPresenceProvider>
        <HeldSheets>
          <Page />
        </HeldSheets>
      </ModalPresenceProvider>
    </ThemeProvider>
  )
}
AppRegistry.registerComponent('App', () => App)
AppRegistry.runApplication('App', {
  // On the web the root is the element itself, which the types don't say.
  rootTag: document.getElementById('root')
} as unknown as Parameters<typeof AppRegistry.runApplication>[1])
