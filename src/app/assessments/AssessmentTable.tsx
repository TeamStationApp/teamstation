import React, { useRef } from 'react'
import { ScrollView, View } from 'react-native'

interface Props {
  fixedHeading: React.ReactNode
  headings: React.ReactNode
  fixedRows: React.ReactNode
  rows: React.ReactNode
  onScrollBeginDrag?: () => void
  children?: React.ReactNode
}

/** The label column stays in place as the data columns pan. Both halves
 * share one vertical scroller so partially visible rows always line up. */
export function AssessmentTable({
  fixedHeading,
  headings,
  fixedRows,
  rows,
  onScrollBeginDrag,
  children
}: Props): React.ReactElement {
  const heading = useRef<React.ComponentRef<typeof ScrollView>>(null)
  return (
    <View style={{ flex: 1 }}>
      <View style={{ flexDirection: 'row' }}>
        {fixedHeading}
        <ScrollView
          testID="assessment-column-headings"
          ref={heading}
          horizontal
          scrollEnabled={false}
          showsHorizontalScrollIndicator={false}
        >
          {headings}
        </ScrollView>
      </View>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        onScrollBeginDrag={onScrollBeginDrag}
        style={{ flex: 1 }}
      >
        <View style={{ flexDirection: 'row' }}>
          <View>{fixedRows}</View>
          <ScrollView
            testID="assessment-column-data"
            horizontal
            keyboardShouldPersistTaps="handled"
            directionalLockEnabled
            scrollEventThrottle={16}
            onScroll={e =>
              heading.current?.scrollTo({
                x: e.nativeEvent.contentOffset.x,
                animated: false
              })
            }
          >
            <View>{rows}</View>
          </ScrollView>
        </View>
        {children}
      </ScrollView>
    </View>
  )
}
