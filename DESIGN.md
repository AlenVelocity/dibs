# Dibs design notes

## Brief

- **Subject:** a desk-side spotter for people who buy figures and character merchandise (figures, keychains, acrylic stands, minifigures) in WhatsApp sale groups. Its world is table photos, baseplates, tiny plastic and the "sold" dot on a claimed item.
- **Audience:** a collector at their computer doing something else. A prompt card interrupts for a few seconds; the main window is opened now and then to tune what they collect and to look back at a lot.
- **Job:** the prompt card lets someone decide yes or no on one figure in seconds. The main window shows what came through and holds what they want.
- **Surface:** a working tool, so it stays quiet. On the prompt card the photo is the content and the chrome is minimal.

## Plan

**Colour** (tokens in `src/renderer/styles.css`, with a separate dark palette)

The palette is Pale slate: cool greys with a blue cast, quiet enough that the photos, the yellow and the red are the only colour on a page. The window is three planes. In light the rail is one step darker than the page, and panels and buttons step up from the page towards white. In dark the rail is the darkest plane, the page sits above it, and each surface above the page is a step lighter.

| Token | Role | Light | Dark |
|---|---|---|---|
| `--rail` | the rail, its own plane beside the page | `#d8dfe2` | `#0f151a` |
| `--bg` | the page | `#eef1f2` | `#172027` |
| `--surface` | panels: the details beside the feed, a chosen card | `#f8fafa` | `#212c35` |
| `--raised` | buttons, the selected item in the rail, things that float | `#ffffff` | `#2c3a45` |
| `--well` | what a box you type in sits on. In light it is the same white as a button. In dark it is below the page, so a box and a button stop looking alike | `--raised` | `#121a20` |
| `--ink`, `--muted` | text | `#131c23`, `#4c5963` | `#eaeff2`, `#a3b0b9` |
| `--line`, `--line-soft` | edges of controls, and hairlines between rows | `#c2cbd0`, `#dbe1e4` | `#3c4b57`, `#2a3640` |
| `--lip` | the lower edge of the selected item in the rail, so it reads as a tile lying on the rail | `#c2cbd0` | `#0d1317` |
| `--match` | minifigure yellow. Only on the stud meter and the marker for a wanted figure | | |
| `--claim` | sold-dot red. Only on the send button, on items you claimed, and on the Missed stamp | | |
| `--sticker` | a paper price sticker on a photo. The same in light and dark, because it sits on the photo | | |
| `--on` | green for a switch that is on. Only on switches | `#2f8a57` | `#3fa86f` |

Text keeps at least 4.5:1 on every plane it can sit on: the weakest pairs are `--muted` on the rail in light (5.3:1) and on `--raised` in dark (5.3:1). In dark, text and password boxes, number boxes, the token box and the track of a segmented control sit on `--well` with a `--line-soft` edge. The three small windows under Appearance are drawn with these same values, fixed, so each shows its theme whichever one is on.

**Type:** two families, both bundled so nothing is fetched. Atkinson Hyperlegible Next for the interface: it was drawn to keep similar characters apart, and this app is mostly prices and figure numbers read at a glance (`1` against `l`, `0` against `O`). Shantell Sans for marks made by hand and nothing else: the figure numbers, the price on the sticker, the Missed stamp, and the wordmark, since calling dibs is the mark this app exists to make. Scale 12 / 13 / 15 / 18 / 28, tabular figures for times and the countdown.

**Layout:** a narrow rail and one content column. The feed is a contact sheet: each lot is a row of square photo tiles, the way a seller's lot looks in the chat. It reads newest first, unlike the chat: the newest photo is the first tile of its lot, and the lot with the newest photo is on top, so whatever just arrived is where the eye lands. The time in a lot's heading is when its newest photo was posted. The feed is kept between launches, so a time that is not today says which day: "Yesterday, 23:51", then "12 Dec, 09:00". A photo from before the app was last closed looks like any other. Only when it could still be replied to does its panel add one line, that it may have gone since. Feed, groups and activity belong to a WhatsApp account, so they sit under a row of account tabs with that account's Listening switch. What you collect and Settings belong to the computer and have no tabs; a rule in the rail separates the two kinds.

Every page starts at the same left edge, under its title. Nothing is centred. The feed uses the full width; the reading pages (groups, activity, what you collect, settings, linking) keep to a 680px column from that edge.

**Rows:** groups, accounts, series, settings and the accounts you can link are all the same list: hairlines, what it is on the left, its control on the right, anything more indented underneath. A switch is always at the right end of its row. A choice between two or three words is a segmented control. A choice that is better seen than read is a row of pictures with one outlined: the three small windows for appearance, the three stud meters for when to interrupt. The model is chosen the same way, from three cards that lead with what you trade (Fast, Balanced, Sharpest), then the model's name, then roughly what a thousand photos cost. The services themselves are rows, each opening to its own key and model cards the way a series opens in What you collect. A row says in a few words where it stands: “Fast, Haiku 5.5. Key saved.”, “No key yet”, a backup, not answering. With one key there is no order to show. Once two services have a key the rows are numbered in the order they are tried and “Move up” changes it. How sure Dibs must be before it interrupts is with the other things about asking, under Settings, “Asking you”.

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
- The price is a paper sticker on the corner of the photo, showing the caption as the seller wrote it. It decides a reply, so on the card it is the biggest thing on the photo (26px), and in a photo's details it is title size. A figure's own price in the card's list is the largest number there.
- Whoever took something is named in muted text: under the figure's name in a list, beside "Taken by" in a photo's details, and as "Taken by …" in place of a tile's second line. A name and then the number, so two people of one name can be told apart. When one buyer took the whole photo it is said once, not on every figure.
- Missed is a stamp, pressed once when it lands. It is the one unprompted animation.
- A group, an account or a person is a pin badge with its initials, pinned on slightly crooked. Colour and tilt come from the name, so a group keeps its badge. Their WhatsApp profile picture fades in over the badge when there is one to show, and sits straight with a hairline edge. The initials stay for anyone who has no picture or hides it, so a list never has holes. The badge is 36px in rows and 24px in a lot heading or the people list. Pictures are fetched only for badges that are on screen.
- Three photo frames, marked wanted, gone and plain, stand in where there is nothing to show yet: beside the title on the first screen and above an empty feed or activity list. They lie a little crooked, like photos put down by hand.
- What was sent carries the red sold dot in the activity list, and a practice reply the hollow one, as on the feed tiles.

**Replying by itself:** the one thing Dibs does unasked sits in a strip above the list in What you collect, so the rule is read before the numbers that feed it. The strip is two rows: a switch, “Reply “Sold” by itself”, and a number, “Most to spend in a day”. The switch cannot be turned on until there is a price beside at least one series and a limit for the day, and its small print says which of the two is missing. Under them one line says where the day stands: what was spent and in how many replies, or, while the switch is off, what Dibs would have replied to among the photos already in the feed. “See them” opens the feed on those photos.

A price belongs to a series and is typed in the series’ own row, in one column headed “Up to”, so setting ten of them is ten numbers and nine presses of Enter with nothing to open. Characters have no price of their own. A box with no price is quiet (no fill, a faint edge) so the series that do have one can be read down the column. The box takes a typed number and is saved when you leave it, never while typing, so 500 is never 5 on the way. Enter and the down arrow move to the next series, the up arrow to the one before, and Escape puts back the number that was there.

Replying by itself can be stopped without touching the switch or the prices. The foot of the rail says which it is in a few words (replying by itself, asking you again, paused by you, stopped) with the one press that changes it: Pause, Reply by itself again, Start again. Dibs stops itself after a reply that may not have been posted, and asks about everything until it is started again.

Every photo a price applied to says why Dibs did what it did, in one line with the fact first: “Certain, 650, within your 800 for Final Fantasy VII.” or “650 is over your 600 for Final Fantasy VII.” The line is on the card above the reply, and in the photo’s details beside “Why”. A reply that went out by itself looks like any other of yours in the feed, the red sold dot and “Yours”; its details say it went by itself and when. The feed has a “By itself” filter beside All and Wanted, the activity log calls the line “Sent by itself”, and the computer’s own notification says what was just claimed and what the day has come to, since no card came up.

**What you collect:** one box adds and finds. Typing in it filters your own series, offers the series Dibs already knows with how many characters it can tell apart, and offers what was typed as a series of your own; arrows and Enter choose. A series opens in place to its name, what else it is called, whether you want everything or only some, who to leave out, the characters Dibs knows by sight and a hint. The row says the rule back in a few words: “Everything”, “Everything except …”, “Only …”. A second, shorter list under the first holds “Never these”: words that are never asked about, whatever series they turn up in. A line under the lists gives the order the rules are read in. A list added from a file is shown first as what it would add and what it would leave alone, and nothing changes until it is confirmed.

**Teaching from a photo:** a photo Dibs asked about wrongly is corrected where it is seen. “Not for me…” in its details offers the two things it could mean, not this character in this series or never this at all, and writes the rule into the list. A photo Dibs passed over offers “I collect this…”, which opens the add box with what the photo was seen as.

**Item numbers:** the sticker on a photo is the price and only the price. When the caption began with the seller's item number, the details add one line, "Item 457, price 250", so it is plain which number was taken for which.

**Replying later:** a photo that is still open can be answered from its details in the feed, after a skip or with no prompt at all. It opens the same reply box and goes through the same approval as a prompt; one photo still gets one reply, ever.

**The card:** the window is the card, and the card takes the shape of its photo: a square photo fills the full width, a tall one makes the card narrower, a wide one makes it shorter. There is never a band beside the photo. Only a photo more extreme than the card can follow is trimmed. Under it are as few words as will do: who it is, then one muted line with what it is from and which group. With several figures the ones on your list are the name, with their numbers and prices, and the photo shows the rest. The reply box has no caption. The time left is the bar under the photo, not a number. Practice is one word on the photo and a hollow Send, like the hollow dot a practice reply leaves in the feed. The word sits at the foot of the photo, as on a tile, so the price has the top to itself.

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
