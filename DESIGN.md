# Dibs design notes

## Brief

- **Subject:** a desk-side spotter for people who buy figures and character merchandise (figures, keychains, acrylic stands, minifigures) in WhatsApp sale groups. Its world is table photos, baseplates, tiny plastic and the "sold" dot on a claimed item.
- **Audience:** a collector at their computer doing something else. A prompt card interrupts for a few seconds; the main window is opened now and then to tune what they collect and to look back at a lot.
- **Job:** the prompt card lets someone decide yes or no on one figure in seconds. The main window shows what came through and holds what they want.
- **Surface:** a working tool, so it stays quiet. On the prompt card the photo is the content and the chrome is minimal.

## Plan

**Colour** (tokens in `src/renderer/styles.css`, with a separate dark palette)

| Token | Role |
|---|---|
| `--bg` | baseplate grey window background |
| `--surface`, `--raised` | panels and things that float |
| `--ink`, `--muted` | text |
| `--line` | hairlines |
| `--match` | minifigure yellow. Only on the stud meter and the marker for a wanted figure |
| `--claim` | sold-dot red. Only on the send button, on items you claimed, and on the Missed stamp |
| `--sticker` | a paper price sticker on a photo. The same in light and dark, because it sits on the photo |
| `--on` | green for a switch that is on. Only on switches |

**Type:** two families, both bundled so nothing is fetched. Atkinson Hyperlegible Next for the interface: it was drawn to keep similar characters apart, and this app is mostly prices and figure numbers read at a glance (`1` against `l`, `0` against `O`). Shantell Sans for marks made by hand and nothing else: the figure numbers, the price on the sticker, the Missed stamp, and the wordmark, since calling dibs is the mark this app exists to make. Scale 12 / 13 / 15 / 18 / 24, tabular figures for times and the countdown.

**Layout:** a narrow rail and one content column. The feed is a contact sheet: each lot is a row of square photo tiles, the way a seller's lot looks in the chat. Feed, groups and activity belong to a WhatsApp account, so they sit under a row of account tabs with that account's Listening switch. What you collect and Settings belong to the computer and have no tabs; a rule in the rail separates the two kinds.

Every page starts at the same left edge, under its title. Nothing is centred. The feed uses the full width; the reading pages (groups, activity, what you collect, settings, linking) keep to a 680px column from that edge.

**Rows:** groups, accounts, series, settings and the accounts you can link are all the same list: hairlines, what it is on the left, its control on the right, anything more indented underneath. A switch is always at the right end of its row. A choice between two or three words is a segmented control. A choice that is better seen than read is a row of pictures with one outlined: the three small windows for appearance, the three stud meters for when to interrupt. The model is chosen the same way, from three cards that lead with what you trade (Fast, Balanced, Sharpest), then the model's name, then roughly what a thousand photos cost. Which company runs it is a segmented control above, and only that service's key and models are shown.

Controls end at one right edge. Number boxes are all the same width with the unit inside the box, so a column of them lines up. A section's one action (linking another account) sits level with its heading at that edge. A saved key is never shown again: its row offers Check, Replace and Remove, and the box to paste one appears only when there is none or it is being replaced.

```
┌─────────┬──────────────────────────────────────────────────┐
│ Dibs    │ Alex   Sam paused   + Link an account  (●) Listening │
│ Feed    ├──────────────────────────────────────┬───────────┤
│ Groups  │ Feed                  [Practice lot] │ selected  │
│ Activity│ Brick Bazaar · 8 figures · 21:14     │ photo and │
│ ─────── │ [▢][▢][▢][▢][▢][▢][▢][▢]             │ details   │
│ Collect │ Minifig Market · 4 figures           │           │
│ Settings│ [▢][▢][▢][▢]                         │           │
└─────────┴──────────────────────────────────────┴───────────┘
```

**Signature:** the stud meter. Confidence is four studs, like the top of a 1×4 brick, filled in minifigure yellow. The vision step reports four coarse levels, so the meter shows exactly what is known and no false precision. Claimed items carry a red sold dot.

**Marks:** everything else with character comes from how sellers already mark their photos, and is used only where it carries that meaning.

- A figure number is circled in yellow when it is on your list, struck through when it is taken or crossed out, and plain otherwise. The same marks appear on the card, in the feed tile and in the details.
- The price is a paper sticker on the corner of the photo, showing the caption as the seller wrote it.
- Missed is a stamp, pressed once when it lands. It is the one unprompted animation.
- A group or an account is a pin badge with its initials, pinned on slightly crooked. Colour and tilt come from the name, so a group keeps its badge. No profile pictures are fetched.
- Three photo frames, marked wanted, gone and plain, stand in where there is nothing to show yet: beside the title on the first screen and above an empty feed or activity list. They lie a little crooked, like photos put down by hand.
- What was sent carries the red sold dot in the activity list, and a practice reply the hollow one, as on the feed tiles.

**Replying later:** a photo that is still open can be answered from its details in the feed, after a skip or with no prompt at all. It opens the same reply box and goes through the same approval as a prompt; one photo still gets one reply, ever.

**Linking:** the first screen is a list of what can be linked: your WhatsApp, then the practice accounts. The code to scan sits on white paper in both themes, like the price sticker, because a phone camera has to read it. The three steps beside it are a real sequence, so they are numbered. The warning that Dibs is not an official WhatsApp app is on the screen before the code is requested, in plain text and not in a notice box, since it is something to know and not something that went wrong.

## What was changed from the defaults

- No percentage bars or confidence numbers: replaced by the stud meter.
- No cards around every section: lots are separated by space and a heading.
- Red is not used for errors here; it means "sold" only. Errors use ink text with a plain explanation.
- No coloured dot beside each account for its state. A paused account says "paused" in its tab, and the switch shows the rest.
- No left-accent callout boxes: a notice is a dashed outline, like a cut line.
- The reply is a text box, so the suggestion can be changed. There is no one-click claim button.
- No centred hero for the first screen and no centred empty states: they start at the left like every other page.
- No radio lists or dropdowns for the choices that have a picture (appearance, match level), and no dropdown of model ids: nobody should need to know what a model is called to pick one.
