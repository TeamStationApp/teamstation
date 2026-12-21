import React, { useState } from 'react'
import { Platform, Text, TextInput, View } from 'react-native'

import {
  type RatingDefinition,
  validReading
} from '../../common/assessmentRubric'
import { Button } from '../components/Button'
import { Expanding } from '../components/Expanding'
import { PickerDialog } from '../components/PickerDialog'
import { Wheel } from '../components/Wheel'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { wheelIndex, wheelLimit, wheelValue } from './ratingWheelGesture'

interface Props {
  rating: RatingDefinition
  label: string
  value: number | null
  onCommit: (value: number | null) => void
}

export function AssessmentWheel({
  rating,
  label,
  value,
  onCommit
}: Props): React.ReactElement {
  const styles = getStyles(useTheme())
  const [entry, setEntry] = useState<string | null>(null)
  const [invalid, setInvalid] = useState(false)
  const open = (): void => {
    setInvalid(false)
    setEntry(value == null ? '' : String(value))
  }
  const finish = (): void => {
    if (entry == null) return
    const text = entry.trim()
    const selected = text === '' ? null : Number(text)
    if (
      (text !== '' && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) ||
      !validReading(rating, selected)
    ) {
      setInvalid(true)
      return
    }
    setEntry(null)
    if (selected !== value) onCommit(selected)
  }
  return (
    <>
      <Wheel
        orientation="horizontal"
        label={label}
        index={wheelIndex(rating, value)}
        maximumIndex={wheelLimit(rating)}
        format={i => String(wheelValue(rating, i) ?? 'N/A')}
        onChange={i => {
          onCommit(wheelValue(rating, i))
        }}
        onActivate={open}
      />
      {entry != null && (
        <PickerDialog
          onClose={() => {
            setEntry(null)
          }}
          maxWidthRem={22}
        >
          <Text accessibilityRole="header" style={styles.heading}>
            {label}
          </Text>
          <Text style={styles.hint}>
            {rating.minimum} – {rating.maximum} ·{' '}
            {rating.type === 'integer' ? 'Whole numbers' : 'Steps of 0.1'}
          </Text>
          <TextInput
            accessibilityLabel="Enter rating"
            autoFocus
            selectTextOnFocus
            value={entry}
            placeholder="N/A"
            keyboardType={
              Platform.OS === 'ios' ? 'numbers-and-punctuation' : 'numeric'
            }
            returnKeyType="done"
            onChangeText={text => {
              setEntry(text)
              setInvalid(false)
            }}
            onSubmitEditing={finish}
            style={styles.input}
          />
          <Expanding testID="assessment-rating-invalid" open={invalid}>
            <Text accessibilityRole="alert" style={styles.hint}>
              Enter a value within the displayed range and increment.
            </Text>
          </Expanding>
          <View style={styles.actions}>
            <Button
              label="Cancel"
              kind="text"
              onPress={() => {
                setEntry(null)
              }}
            />
            <Button label="Done" onPress={finish} />
          </View>
        </PickerDialog>
      )}
    </>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  heading: {
    fontSize: theme.rem(1.1),
    fontFamily: theme.semiBoldTextFont,
    color: theme.primaryTextColor
  },
  hint: {
    color: theme.secondaryTextColor,
    fontSize: theme.rem(0.9),
    marginVertical: theme.rem(0.5)
  },
  input: {
    borderWidth: 1,
    borderColor: theme.defaultBorderColor,
    color: theme.primaryTextColor,
    padding: theme.rem(0.7),
    fontSize: theme.rem(1)
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: theme.rem(0.5),
    marginTop: theme.rem(0.6)
  }
}))
