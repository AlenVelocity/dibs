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

**Layout:** a narrow rail and one content column. The feed is a contact sheet: each lot is a row of square photo tiles, the way a seller's lot looks in the chat. It reads newest first, unlike the chat: the newest photo is the first tile of its lot, and the lot with the newest photo is on top, so whatever just arrived is where the eye lands. The time in a lot's heading is when its newest photo was posted. The feed is kept between launches, so a time that is not today says which day: "Yesterday, 23:51", then "12 Dec, 09:00". A photo from before the app was last closed looks like any other. Only when it could still be replied to does its panel add one line, that it may have gone since. Feed, groups and activity belong to a WhatsApp account, so they sit under a row of account tabs with that account's Listening switch. What you collect and Settings belong to the computer and have no tabs; a rule in the rail separates the two kinds.

Every page starts at the same left edge, under its title. Nothing is centred. The feed uses the full width; the reading pages (groups, activity, what you collect, settings, linking) keep to a 680px column from that edge.

**Rows:** groups, accounts, series, settings and the accounts you can link are all the same list: hairlines, what it is on the left, its control on the right, anything more indented underneath. A switch is always at the right end of its row. A choice between two or three words is a segmented control. A choice that is better seen than read is a row of pictures with one outlined: the three small windows for appearance, the three stud meters for when to interrupt. The model is chosen the same way, from three cards that lead with what you trade (Fast, Balanced, Sharpest), then the model's name, then roughly what a thousand photos cost. The services themselves are rows in the order they are tried, numbered, each opening to its own key and model cards the way a series opens in What you collect. "Move up" changes the order; a row says in a few words whether it is used first, a backup, not answering or has no key.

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
- A group, an account or a person is a pin badge with its initials, pinned on slightly crooked. Colour and tilt come from the name, so a group keeps its badge. Their WhatsApp profile picture fades in over the badge when there is one to show, and sits straight with a hairline edge. The initials stay for anyone who has no picture or hides it, so a list never has holes. The badge is 36px in rows and 24px in a lot heading or the people list. Pictures are fetched only for badges that are on screen.
- Three photo frames, marked wanted, gone and plain, stand in where there is nothing to show yet: beside the title on the first screen and above an empty feed or activity list. They lie a little crooked, like photos put down by hand.
- What was sent carries the red sold dot in the activity list, and a practice reply the hollow one, as on the feed tiles.

**Budgets:** a budget belongs to a series, and it is typed in the series' own row of the list, in one column, so setting ten of them is ten numbers and nine presses of Enter with nothing to open. Characters have no budget of their own. A box with no budget is quiet (no fill, a faint edge) so the series that do have one can be read down the column. The box takes a typed number and is saved when you leave it, never while typing, so 500 is never 5 on the way. Enter and the down arrow move to the next series, the up arrow to the one before. One switch directly under the list turns replying within budget off and keeps the numbers; its small print is the whole rule in one sentence. A reply that went out within budget looks like any other of yours in the feed: the red sold dot and "Yours". Its details say it went without asking, the activity log has a "Within budget" line with the price and the budget, and the computer's own notification says what was just claimed, since no card came up. When a budget applied and Dibs asked anyway, the details say why in one line.

**Item numbers:** the sticker on a photo is the price and only the price. When the caption began with the seller's item number, the details add one line, "Item 457, price 250", so it is plain which number was taken for which.

**Replying later:** a photo that is still open can be answered from its details in the feed, after a skip or with no prompt at all. It opens the same reply box and goes through the same approval as a prompt; one photo still gets one reply, ever.

**The card:** the window is the card, and the card takes the shape of its photo: a square photo fills the full width, a tall one makes the card narrower, a wide one makes it shorter. There is never a band beside the photo. Only a photo more extreme than the card can follow is trimmed. Under it are as few words as will do: who it is, then one muted line with what it is from and which group. With several figures the ones on your list are the name, with their numbers and prices, and the photo shows the rest. The reply box has no caption. The time left is the bar under the photo, not a number. Practice is one word on the photo and a hollow Send, like the hollow dot a practice reply leaves in the feed.

**Forwarding:** three buttons in one row: Forward, Skip, Send. Send stays the wide red one; Forward is plain, because passing a photo on is not the mark the red stands for. Pressing Forward swaps the reply box for a search box and a list, and the photo steps back to a strip to make room. An address book has hundreds of people, so they are found by typing, not by reading: the people forwarded to lately are on top until something is typed, each row is a tick box, a name and the number that tells two people of one name apart. The people ticked sit in the search box as an address line does. The list is only as tall as the people it shows, up to six and a half rows, and the card and its window grow and shrink with it. One ink button names who it goes to, and Back returns to the reply as it was. The feed's details use the same search.

**Linking:** the first screen is a list of what can be linked: your WhatsApp, then the practice accounts. The code to scan sits on white paper in both themes, like the price sticker, because a phone camera has to read it. The three steps beside it are a real sequence, so they are numbered. The warning that Dibs is not an official WhatsApp app is on the screen before the code is requested, in plain text and not in a notice box, since it is something to know and not something that went wrong.

## What was changed from the defaults

- No percentage bars or confidence numbers: replaced by the stud meter.
- No cards around every section: lots are separated by space and a heading.
- Red is not used for errors here; it means "sold" only. Errors use ink text with a plain explanation.
- No coloured dot beside each account for its state. A paused account says "paused" in its tab, and the switch shows the rest.
- No left-accent callout boxes: a notice is a dashed outline, like a cut line.
- The reply is a text box, so the suggestion can be changed. There is no one-click claim button.
- No "auto-buy" mode or master toggle that claims on a hunch. The only thing that replies unasked is a number you typed against a series.
- No centred hero for the first screen and no centred empty states: they start at the left like every other page.
- No radio lists or dropdowns for the choices that have a picture (appearance, match level), and no dropdown of model ids: nobody should need to know what a model is called to pick one.
