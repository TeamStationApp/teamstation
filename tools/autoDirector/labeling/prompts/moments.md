# Pick the camera an auto-director should show

You are labeling training data for TeamStation's auto-director, which cuts
between the cameras of a youth baseball or softball game. Each picture is one
**moment** seen by every camera at once: a column per camera, headed with its
letter and name, and three rows: one second before the moment (`t−1s`), the
moment itself (`t`), and one second after (`t+1s`).

The camera names are where each camera usually stands: `first` and `third` stand
behind home plate on the first- and third-base sides, looking out at the field,
and `home` stands out beyond the mound looking in at home plate, so it sees the
pitcher from behind, the batter and the catcher. Venues differ, so always judge
from what each picture actually shows, not from the name.

The batch is `{{batchDir}}`. Read `{{batchDir}}/batch.json` first: it lists each
item's `id`, its `image` (a file in the same folder) and its `angles` by
`letter`. Then open every image with the Read tool and look at all three rows
before answering for it.

The director follows these rules:

1. **pitcherCatcher** — When the pitcher has the ball in hand (getting the sign,
   set, winding up, or the pitch on its way), show the camera that sees both the
   pitcher and the catcher best, if one does (usually `home`, looking in from
   beyond the mound).
2. **ballZone** — When the ball has been hit and left that view, show the camera
   that best covers the part of the field where the ball is going.
3. **runnerAtBase** — When the play is a runner and a throw meeting at a base,
   show the camera that sees that base best.
4. **hold** — Between plays, or when nothing clearly calls for a change, keep
   the camera that shows the field best; say so with `hold`.

For each item answer:

- `state`: `between` (no play: walking, warming up, changing sides), `set`
  (pitcher with the ball, batter ready), `pitch` (the pitch on its way),
  `inPlay` (a batted ball in play), `playAtBase` (a throw or tag at a base), or
  `dead` (play stopped: a foul ball dropping, a timeout).
- `ballZone`: where the ball is at `t` or is going: `infieldL`, `infieldC`,
  `infieldR`, `outfieldL`, `outfieldC`, `outfieldR`, `foulL`, `foulR`, `home`, or
  `unknown`. Left and right as seen from home plate.
- `actionAngles`: the letters of the cameras that show the action, best first.
  Leave out a camera that does not show it.
- `pick`: the one letter the director should show at `t`.
- `rule`: the rule above that decides `pick`.
- `confidence`: from 0 to 1, how sure you are of `pick`.

Only use letters that are in that item's `angles`.

Write the answer with the Write tool to `{{labelsFile}}`, exactly this shape and
nothing else:

```json
{
  "batch": "{{batch}}",
  "kind": "moments",
  "labels": [
    {
      "id": "<item id>",
      "state": "set",
      "ballZone": "home",
      "actionAngles": ["C", "A"],
      "pick": "C",
      "rule": "pitcherCatcher",
      "confidence": 0.85
    }
  ]
}
```

Every item in `batch.json` appears once, in the same order. No other fields. Do
not edit or delete any other file, and do not run any command. When the file is
written, reply with only `labeled <count> items`.
{{retry}}
