# Dibs

A desktop app (Mac and Windows) that watches WhatsApp sale groups for the figures and merchandise you collect (figures, keychains, acrylic stands, minifigures) and asks before it claims one. You list the series and characters you want. When a posted photo matches, a small card appears with the reply already written ("Sold", or "Sold 1 2" for numbered figures). You can change the text, then send it as a reply to that exact item, forward the photo to a friend, or skip and send nothing. Dibs claims by itself only where you gave it a price and a limit for the day, and never forwards on its own.

## How it works

**No sign-in.** The app opens straight away. What you collect, your API key and the general settings belong to the computer and can be set up before any account exists.

**WhatsApp accounts are linked inside the app.** You can link more than one. Each gets a tab with its own groups, feed and activity, its own practice or live setting, and a Listening switch. An account that is switched off reads nothing and asks nothing; the others carry on. Removing an account deletes its group settings and activity from the computer and leaves your collection and key alone.

**Photos with a price caption.** Sellers post a photo with the price as the caption. Dibs reads:

- one figure, one price: `650`
- the seller's own item number in front of the price: `457 - 250`, `457- 250`, `#457 250`, `No. 457 Rs 250`. That is item 457 at 250. The item number is never taken for the price.
- several numbered figures with a price each: `550/220/650` or `1) 550 2) 220 3) 650`
- several figures sold together: `2000 for all`
- a figure crossed out in the photo, which is no longer for sale

A number counts as the item's when the seller marks it (`#`, `No.`, `Item`) or sets it apart from a price that follows (`-`, `:`, `)`). Two bare numbers, `457 250`, are read the same way as a guess. A lone number that carries on the seller's numbering (`459` after item 458) is taken as the item number with no price given. The details of a photo in the feed say how its caption was read: "Item 457, price 250".

**Summaries are not sales.** After a sale a seller often posts a summary: one sheet of everything that went, with buyers' names and totals, captioned like `Summary of 18th December (Lot 2612/075)`. A caption that opens with "Summary" or "Recap", or says "summary of", is kept in the feed as "Not a sale" and is never looked at, asked about or replied to, by you or by Dibs. A picture with another caption that turns out to be a summary, a screenshot or a notice is not asked about either; that one can still be replied to by hand from its details, in case Dibs was wrong.

For each figure it works out whether it is on your list. The suggested reply names only the wanted numbers that are still available, and it changes if another buyer takes one while the card is up.

**Replying by itself.** Under "What you collect", each series has a box in its row, "Up to": the most you would pay for anything from it. Enter saves a price and moves to the next series, so they can be typed down the list in one go. Above the list is the rule that uses them: a switch, "Reply "Sold" by itself", and "Most to spend in a day". The switch needs a price beside at least one series and a limit for the day, and goes off again if either is taken away. With both set, when a photo shows something from a series with a price, Dibs replies without asking if all of this holds:

- it is certain of the figure (four studs), not merely likely
- the caption is nothing but the price, with or without an item number: `457 - 250`, `₹250`, `250 fixed`. A caption that says more (`2 pcs 250`, a name and a number) is asked about, because the number may not be the price
- the price is at or under the series' price
- the reply fits in what is left of the day's limit
- in a photo of several: the seller wrote the numbers on the photo and priced each figure. Dibs claims the ones that fit ("Sold 1 3") and asks you about the rest
- it is not a set

Anything else is asked about as before, and the card and the photo's details say why in one line ("650 is over your 600 for Final Fantasy VII"). The day's limit counts only what Dibs replied to by itself, on every account together, from midnight to midnight; a reply you send yourself never counts, and practice replies are counted apart from real ones. When the limit is reached Dibs asks about everything until the next day and says so once. A reply sent by itself goes through the same checks as one you send: the item must still be unclaimed, replies are spaced out, and they count against the daily claim limit in Settings. The computer shows a notification each time, and the activity log has a "Sent by itself" line with the price and what it was within. In practice mode nothing is posted; the feed shows what Dibs would have replied.

It can be stopped without losing anything. "Pause" at the foot of the rail makes Dibs ask about everything until you press "Reply by itself again". If a reply may not have been posted, Dibs stops by itself and waits for "Start again". While the switch is off, the strip says what Dibs would have replied to among the photos already in your feed, which is the way to try a set of prices before trusting them. Prices and the day's limit are left out of a list you save for a friend, and a list you add from a file cannot bring any in.

A list from before the day's limit existed is brought over as it was. If it was replying within budgets, the limit is filled in as 3,000 and the page asks you to keep or change it; the old file is kept beside the new one as `interests.before-v2.json`.

A price is looked at once, when the photo has been checked. If the seller edits the price down afterwards, Dibs still asks.

**Your list.** A series is everything from it, or only the characters you name, with anyone you leave out. "Never these" is a short list of words Dibs never asks about, whatever series they turn up in. A series can carry the characters Dibs should know by sight, each with a line on how to spot them, and a hint for the series as a whole. The rules are read in one order: a series that is off, Never these, the series' own exceptions, how sure Dibs is, then the price. A photo Dibs got wrong can be corrected from its details in the feed: "Not for me…" writes the exception or the Never word for you, and "I collect this…" starts a new series from what the photo was seen as.

**Missed, and who took it.** If another buyer claims something you wanted before you answered, the item is marked Missed in the feed. Whenever someone else claims a photo or a numbered figure in it, the feed says who: the name they are saved under on your phone, else the name they set on WhatsApp, and their number. The tile names them, the photo's details give the name and number beside "Taken by", and a figure taken by its number has them under its name, on the card too. Only the first claim counts. WhatsApp hides some senders behind an id with no number; for those Dibs shows what it can, and nothing when it knows neither.

**Replying later.** Skipped a photo, or Dibs never asked about it? Select it in the feed and press "Reply to this photo". The same reply box opens, and nothing is sent until you press Send. It works while the item is still open, listening is on, and you have not already replied to it.

**Forwarding.** The card has a third choice beside Send and Skip: Forward. It opens a search over your WhatsApp contacts, with the people you forwarded to lately on top. Type a few letters of a name, tick up to five people, and press the forward button. Each of them gets that photo, caption included, in a private chat, the same as forwarding it from WhatsApp, and the question closes without a reply to the group. Any photo in the feed can be passed on the same way, including ones Dibs never asked about. Someone who is not in your contacts can be added under Settings with a name and a full number. A photo can be forwarded while Dibs still holds the original message, which means the photos that arrived since the app was last opened.

## Where it stands

Built and tested on made-up data:

- The whole flow with practice accounts: lots arrive in demo groups, photos and captions are checked against your list, the card asks, and your answer is recorded.
- Your list: series, everything or only some characters, who to leave out, Never these, how sure Dibs must be before it interrupts you. Export as a file to share with friends; a file you add is shown first as what it would add, and nothing changes until you confirm.
- Replying by itself: in a practice sale, a certain match at a price within its series' price and the day's limit is answered without a card. The second practice seller numbers their items (`212- 450`), so the item-number reading can be seen there too.
- Several linked accounts at once, each listening or not.
- Per-group settings: which groups to watch, the claim word for each, the words other buyers use.
- An activity log of every prompt, answer, send and forward, per account.
- The feed is kept between launches, with its photos: the latest 600 per account, newest first. Nothing from an earlier launch is asked about again, but an older photo can still be replied to or forwarded from the feed.
- Light, dark or automatic appearance, under Settings.
- A choice of who recognises the photos: Claude, OpenAI or Gemini, each with its own API key and a fast, a balanced and a sharpest model. They are tried in the order you set, so a second service takes over when the first runs out of credit or does not answer.
- A test runner that measures a vision model on photos you have sorted.

Built, and so far only partly tried for real:

- **Linking a WhatsApp account.** "Link with a QR code" shows a code from WhatsApp, and scanning it with the phone (Linked devices, Link a device) adds the account as a tab. It has been done once with a real account: the account linked, its groups were listed, and a photo posted in a watched group came up as a prompt. The automated tests use a stand-in connection (`tests/core/baileys-transport.test.ts`).
- **Reading groups.** A linked account reads only the groups you switch on under Groups, and every group starts switched off. Photos posted in those groups from then on go to the service chosen in Settings, with your key. Earlier messages, other chats and groups that are off are never downloaded or sent anywhere. The photos that are read stay in that account's folder on this computer, so the feed is still there the next time Dibs is opened. A photo is deleted when you clear the feed, when newer ones push it out, or when you remove the account. Photos posted while Dibs was closed are not fetched afterwards.
- **Posting.** A linked WhatsApp account starts in practice, where nothing is posted. Under Settings, each account has a Practice / Live choice; in Live, pressing Send on a prompt posts your reply to that item in the group, and so does a figure within a price you set, while replying by itself is on. A reply sent by itself has not yet been posted to a real group, and the item-number reading is built from two real captions (`457- 250`, `458- 250`), so run a sale in practice with your prices first and read the activity log. The automated tests post through a stand-in connection. A reply has not yet been posted to a real group from Dibs, so make the first one where a stray "Sold" does no harm.
- **Forwarding.** Tested through the stand-in connection only. In practice nothing is forwarded; in Live, pressing the forward button sends the photo to the people ticked. No photo has been forwarded to a real number from Dibs yet, so try the first one on a friend who will tell you what arrived.
- **Profile pictures.** Groups, your own account and the people you can forward to show their WhatsApp profile picture. A picture is asked for the first time its badge is on screen, one at a time, and kept in that account's folder for a week before it is checked again. It comes from WhatsApp's own servers and goes nowhere else. Someone with no picture, or who hides it from you, keeps their initials. Looking at a picture sends nothing to the group or the person.
- **Contacts.** When a WhatsApp account connects, Dibs asks WhatsApp for the contacts saved on the phone: names and numbers, nothing else. They are kept in that account's folder on this computer, used only for the search when you forward, and never sent to the service that recognises photos or anywhere else. This is built from how the WhatsApp connection library reports contacts and tested with a stand-in.

Dibs connects with [Baileys](https://github.com/WhiskeySockets/Baileys), the way WhatsApp Web does. It is not an official WhatsApp client, and WhatsApp can restrict accounts that use unofficial ones. Dibs does not show the account as online, does not mark messages as read and does not ask for message history.

## Run it

```sh
npm install
npm start            # build and open the app
npm test             # core tests
npm run test:e2e     # opens the real app and clicks through it
npm run typecheck
```

In the app, press "Add all 8" under "What you collect", add a practice account on the Feed, then press "Run a practice lot".

To watch a real group: save an API key in Settings, press "Link with a QR code" on the Feed, scan it from the phone, then switch the sale group on under Groups.

## Installers

```sh
npm run dist        # both, into dist/
npm run dist:mac    # Dibs-<version>-mac.dmg, for Apple silicon and Intel
npm run dist:win    # Dibs-<version>-windows-setup.exe, 64-bit
```

Both can be built on a Mac. Neither is signed with a paid developer certificate, so each system asks once before opening a copy that was downloaded:

- **Mac:** open the .dmg and drag Dibs to Applications. The first time, macOS refuses to open it. Go to System Settings, Privacy & Security, scroll to the message about Dibs and press "Open Anyway".
- **Windows:** run the setup file. SmartScreen says it does not recognise the app: press "More info", then "Run anyway". It installs for the current user and needs no administrator rights.

The Mac build has been opened and run through a practice sale. The Windows build is made on a Mac and has not been run on Windows yet.

The icon is drawn by `npm run icon` into `build/icon.png`.

## Test the vision model on real photos

Save photos from the group into two folders:

```
my-photos/
  wanted/    figures you would want to be asked about
  other/     figures you would not
```

If the photos are a mixed pile, `python3 -I scripts/labelling-page.py <folder>` builds a page (`label.html` in that folder, from its `manifest.json`) where each photo gets a tick and a note. It saves the answers as `dibs-labels.json`.

A folder inside `wanted/` named after an interest id (`wanted/ff7/`, `wanted/pokemon/`) also checks that the right series was picked. Around 30 of each gives a useful first reading.

```sh
npm run eval -- my-photos --dry-run                    # lists what would be sent, sends nothing
ANTHROPIC_API_KEY=... npm run eval -- my-photos        # about $1 per 1,000 busy photos on Haiku
npx electron scripts/eval-with-app-key.cjs my-photos   # the same, with the key and list saved in the app
```

Options: `--profile interests.json` (a list exported from the app; the starter pack is used otherwise), `--service openai` or `--service google` (Claude otherwise; the key is read from `OPENAI_API_KEY` or `GEMINI_API_KEY`), `--model claude-sonnet-5-5`, `--limit 20`, `--concurrency 4`. Results are printed and saved as `dibs-eval-report.json` in the folder. The second form takes `--service` too and uses that service's key from the app.

## Who recognises the photos

Settings, "Recognising photos". The three services are a list. Open one to paste its API key and pick its model. Once two of them have a key they are numbered, and "Move up" sets the order.

| Service | Fast | Balanced | Sharpest |
| --- | --- | --- | --- |
| Claude | Haiku 5.5 | Sonnet 5.5 | Opus 5.5 |
| OpenAI | GPT-6 Luna | GPT-6.1 Terra | GPT-6.2 Sol |
| Gemini | Gemini 3.5 Flash-Lite | Gemini 4 Hydrogen | Gemini 4 Carbon |

Each service keeps its own key and its own choice of model. A photo goes to the first service in the list that has a key. If that one cannot be used (the key is refused, the account is out of credit, it is limiting requests, it does not answer within 30 seconds) or will not give a verdict on that photo, the same photo goes to the next one with a key. A service with no key is skipped, so with one key nothing changes.

A service that could not be used is passed over for two minutes, so the photos that follow go straight to the backup and do not each wait for it. While that lasts, the feed and its row in Settings say what went wrong. Every service you give a key to may be sent photos. The price on each model card is a rough figure for a thousand busy photos at the list price in December 2026 (`src/core/vision/models.ts`); the two cheaper Gemini models can also be used free within Google's limits.

Claude has been measured on real sale photos: Haiku 5.5 came to about $1.13 per 1,000 photos and around six seconds a photo. OpenAI and Gemini are written from their published API references and tested against stand-in answers (`tests/core/vision-services.test.ts`). They have not yet been run against the real services, so press Check after saving a key, and run the test above with `--service` before relying on one in a sale.

A key is encrypted with the system keychain and stored in the app's data folder: `vision-key.bin` for Claude, `vision-key-openai.bin`, `vision-key-google.bin`. It is saved once and used for every account linked on that computer. Each person uses their own keys.

## How claiming is kept safe

- Reading and sending are separate halves of the WhatsApp connection. The part that watches groups cannot send. Two pieces hold the sending half: the one that posts a claim and the one that forwards a photo.
- A real WhatsApp account can post only while it is set to Live in Settings. In practice the connection itself refuses to send. Starting the app with `DIBS_WHATSAPP_SEND=0` removes the Live choice for every real account.
- A send needs a one-use approval. Two things can create one: pressing Send (or Enter in the reply box), and a price you set with replying by itself switched on. The first carries the exact text you saw, is tied to one item on one account, and expires with the prompt. The second is made only for a photo that has just been checked, by the rule in `src/core/budget.ts`, and is logged with the price and what it was within.
- With the switch off, or no price or no limit for the day, nothing is ever posted without your press. With them, what Dibs can commit you to is bounded by the series' price for each figure, by the most you said it may spend in a day, and by the daily claim limit. The amount is set aside before the reply goes, so two photos at once cannot both spend the last of the day.
- If a reply sent by itself may not have been posted, Dibs stops replying by itself until you start it again.
- Switching an account's listening off closes whatever it was asking, so a stale card cannot be answered.
- A group that is closed, where only admins can post, gets no reply: Dibs checks just before sending and refuses, so nothing is tried. Nothing is kept to send when the group opens. A reply that was refused or that failed is never sent again by Dibs; the photo can be answered by hand once the group is open.
- Before sending, Dibs checks again that the item is still there and unclaimed, and that the daily limit has not been reached.
- Every account starts in practice mode, where saying yes is recorded and nothing is sent.
- A forward happens only when you tick people and press the forward button. A window can only name people from the account's contacts or the list in Settings, so a photo cannot go to a number from nowhere. It goes to at most five people at a time, to each person once per photo, and at most 40 times a day. If WhatsApp gives no clear answer about a forward, Dibs does not send it again; check the chat.
- A test fails if any other file starts calling the send, forward, approve or budget functions (`tests/core/send-path.test.ts`).

## Layout

```
src/core/       rules with no Electron in them: engine, approval, interests, vision, mock group
src/whatsapp/   the WhatsApp connection (Baileys) and QR linking
src/main/       Electron main process: storage, windows, IPC
src/renderer/   the two windows (main app and prompt card)
src/eval/       vision test runner
scripts/        the photo labelling page
tests/core/     Vitest
tests/e2e/      Playwright driving the built app
```

Settings for development: `DIBS_USER_DATA` (data folder), `DIBS_PRACTICE_SPEED` (speed up practice lots), `DIBS_QUIET=1` (no sound), `DIBS_ALLOW_LIVE_PRACTICE=1` (lets live mode post to the mock group, for tests), `DIBS_WHATSAPP_SEND=0` (no linked WhatsApp account can post), `DIBS_DEBUG=1` (prints connection warnings).

## Where things are kept

In the app's data folder (`DIBS_USER_DATA` if set):

```
interests.json        what you collect, your prices and the most to spend in a day
interests.before-v2.json  the list as it was before it was brought over to the new rules, if it was
spend.json            what Dibs has replied to by itself today, held against the day's limit
settings.json         prompts, limits, the order of the services and a model for each, people added by hand to forward to
vision-key*.bin       the API keys, encrypted, one file per service
accounts.json         which accounts are linked and whether each is listening
accounts/<id>/        one folder per account: settings.json (groups, practice or live), activity.jsonl,
                      people.json (the account's contacts, and who you forwarded to lately),
                      claims.json (when its replies went out, for the daily claim limit)
accounts/<id>/feed.json  the account's feed: what each photo was, its price and where it stands
accounts/<id>/photos/    the photos in that feed, one file each
accounts/<id>/originals/ a WhatsApp account only: the message each photo arrived as, which is what
                      WhatsApp needs to reply to it or forward it after a restart
accounts/<id>/pictures/  profile pictures of the account's groups and people, as fetched
accounts/<id>/auth/   a WhatsApp account's session, so it stays linked between launches
```

The `auth` folder is what keeps a WhatsApp account linked. It is readable only by your user, and it is not encrypted yet, so anyone who can copy it can act as that linked device until you remove the device on your phone. Removing the account in Settings unlinks it and deletes the folder.
