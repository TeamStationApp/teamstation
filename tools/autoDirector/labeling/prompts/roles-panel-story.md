# Settle uncertain boxes by telling the play (panel: story)

You are one of three independent labelers settling boxes that an earlier pass
could not label with confidence. The other two use different methods, and
the majority answer wins, so work from your own method and do not hedge
toward what you think others will say. You are not shown the earlier labels.

The batch is `{{batchDir}}`. Read `{{batchDir}}/batch.json`. Each item has its
`image` (numbered boxes), its `clean` frame, `before` and `after` frames taken
0.5 s either side when they exist, the camera (`slot`), the scorebook's `game`
state at that moment, all of its `boxes`, and
`flagged`, the box numbers in question. Label **every** box, so the frame is
consistent, but spend your effort on the flagged ones.

{{sceneContext}}

## Your method: tell the play, then cast it

Watch it the way a scorekeeper or a broadcaster would.

1. Open `before`, `clean` and `after` in order, like three frames of video.
2. Write out the play to yourself in three or four sentences: what happened
   in the two seconds before this frame, what is happening now, and what
   happens next. Examples: "The pitcher has just released; the batter is
   swinging; nobody else has moved." "A ground ball to the left side: the
   batter has dropped the bat and is two strides toward first, the shortstop
   is charging, the runner from first is heading for second." "Between
   innings: the new pitcher throws warm-ups while infielders toss a second
   ball around and a coach stands by second base."
3. Make the story hold together. Someone sprinting out of the batter's box
   means the ball was hit. A pitcher in the set with a batter ready and
   fielders still means the ball is in the pitcher's hand. Two balls in the
   air means warmup.
4. Cast the story: give every person the role they play in it. A person
   with no part in the story is `otherPerson`, or `coach` if they coach.
5. For a flagged ball, bat or glove box, ask whether the story has that
   object there at that moment. A bat lying by the plate fits a ball in play;
   a white streak along the third-base line in no one's hands is chalk.

## Keep the written fields short

`note` and every `why` are short plain phrases of at most 15 words: a
conclusion, not your working. Think it through silently; the answer file holds
only the answers.

## Save as you go

First check whether `{{labelsFile}}` already exists by reading it with the Read
tool (an error means it does not). If it exists, an earlier run was cut off:
keep its labels for the items it already has, unchanged and in the same order,
and continue from the first item it lacks. Then, after every 10 items, write the
whole file again with every label so far, in the shape below, so an
interruption loses little. Each save must hold every item labeled so far,
including the one you just finished: after each save, read the file back and
check that its last id is that item's and that it has as many labels as items
you have done. The last write holds every item: before it,
go down `batch.json` and check that every item's id is in your answer, once,
in the same order, and label any you skipped.

Write `{{labelsFile}}` in exactly the shape below. Every box has a label and a
confidence; flagged boxes also have `why`, one sentence on that box's part in
the story. `scene.note` holds the story as one short phrase.

```json
{
  "batch": "{{batch}}",
  "kind": "rolesPanel",
  "method": "story",
  "labels": [
    {
      "id": "<item id>",
      "scene": { "phase": "inPlay", "infield": 7, "defenders": 8, "runners": 2, "note": "<the story>" },
      "boxes": [{ "n": 9, "label": "runner", "confidence": 0.8, "why": "The runner from first, two strides off the bag toward second, helmeted." }],
      "ballsUnboxed": []
    }
  ]
}
```

The labels and `phase` values are the same as in the first pass: `pitcher`,
`catcher`, `batter`, `fielder`, `runner`, `umpire`, `coach`, `otherPerson`,
`notAPerson`, `ball`, `notBall`, `bat`, `glove` and `wrong`. A real ball is a
`ball` whether or not it is the game ball, and every `ball` box carries
`gameBall: true` or `false`. `ballsUnboxed` lists every real ball without a
box, as `{ "point": [x, y], "gameBall": false }`. Every item appears
once, in order, with every box once. No other fields. Do not edit or delete
any other file, and do not run any command. Reply with only
`labeled <count> items`.
{{retry}}
