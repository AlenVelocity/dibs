"""Builds the page where test photos are marked as wanted or not.

Usage: python3 -I scripts/labelling-page.py <photos-folder>

The folder holds manifest.json, a list of {file, site, pageUrl, title, ...}, with
the photos beside it. The page is written to <photos-folder>/label.html and
opens straight from disk. Nothing is uploaded: answers stay in the browser until
"Save labels" downloads them as dibs-labels.json.
"""

import json
import pathlib
import sys

PAGE = r"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Dibs: which of these would you want?</title>
<style>
@font-face {
  font-family: "Atkinson Hyperlegible Next Variable";
  src: url("__FONTS__/atkinson-hyperlegible-next/files/atkinson-hyperlegible-next-latin-wght-normal.woff2") format("woff2");
  font-weight: 200 800;
}
@font-face {
  font-family: "Shantell Sans Variable";
  src: url("__FONTS__/shantell-sans/files/shantell-sans-latin-wght-normal.woff2") format("woff2");
  font-weight: 300 800;
}
:root {
  color-scheme: light dark;
  --paper: #e9edef; --card: #f6f8f8; --ink: #18222b; --quiet: #55626d; --line: #cfd6da;
  --mark: #b23a26; --yes: #1f6f4a; --yes-wash: #dcefe4; --sticker: #f6d24a;
  --ui: "Atkinson Hyperlegible Next Variable", system-ui, sans-serif;
  --hand: "Shantell Sans Variable", "Bradley Hand", cursive;
}
@media (prefers-color-scheme: dark) {
  :root { --paper: #141a1f; --card: #1d252c; --ink: #e8edf0; --quiet: #9aa7b1; --line: #2f3a43; --mark: #e8705a; --yes: #6fd0a0; --yes-wash: #1c3a2c; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--paper); color: var(--ink); font: 16px/1.5 var(--ui); }
header.top {
  position: sticky; top: 0; z-index: 5; display: flex; flex-wrap: wrap; align-items: center; gap: 12px 24px;
  padding: 12px 24px; background: var(--paper); border-bottom: 1px solid var(--line);
}
.brand { display: flex; align-items: center; gap: 8px; font-weight: 700; }
.brand i { width: 10px; height: 10px; border-radius: 50%; background: var(--mark); }
.tally { color: var(--quiet); font-variant-numeric: tabular-nums; }
.tally b { color: var(--ink); }
.spacer { flex: 1; }
button, .btn {
  font: inherit; font-weight: 600; padding: 8px 16px; border-radius: 8px; border: 1px solid var(--line);
  background: var(--card); color: var(--ink); cursor: pointer;
}
button:hover { border-color: var(--quiet); }
button:active { transform: translateY(1px); }
button.strong { background: var(--ink); color: var(--paper); border-color: var(--ink); }
:focus-visible { outline: 2px solid var(--mark); outline-offset: 2px; }
main { max-width: 1240px; margin: 0 auto; padding: 24px; }
.intro { max-width: 68ch; margin-bottom: 24px; }
.intro h1 { margin: 0 0 8px; font-size: 28px; line-height: 1.2; }
.intro p { margin: 0 0 8px; color: var(--quiet); }
.grid { display: grid; gap: 16px; grid-template-columns: repeat(auto-fill, minmax(270px, 1fr)); }
.item {
  display: flex; flex-direction: column; background: var(--card); border: 1px solid var(--line); border-radius: 12px; overflow: hidden;
}
.item.want { border-color: var(--yes); box-shadow: 0 0 0 1px var(--yes); }
.photo { position: relative; display: block; padding: 0; border: 0; border-radius: 0; background: #fff; cursor: zoom-in; }
.photo img { display: block; width: 100%; aspect-ratio: 1; object-fit: contain; }
.no { position: absolute; left: 8px; top: 8px; padding: 0 8px; border-radius: 6px; background: rgb(24 34 43 / 0.8); color: #fff; font: 600 13px/22px var(--ui); font-variant-numeric: tabular-nums; }
.stamp {
  position: absolute; right: 10px; bottom: 10px; padding: 2px 10px; background: var(--sticker); color: #18222b;
  font: 700 17px/1.4 var(--hand); transform: rotate(-4deg); border-radius: 3px; display: none;
}
.item.want .stamp { display: block; }
.body { display: grid; gap: 8px; padding: 12px; }
.title { margin: 0; font-size: 13px; line-height: 1.4; color: var(--quiet); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.title a { color: inherit; }
.check { display: flex; align-items: center; gap: 10px; min-height: 40px; padding: 0 10px; border-radius: 8px; font-weight: 600; cursor: pointer; }
.item.want .check { background: var(--yes-wash); }
.check input { width: 20px; height: 20px; accent-color: var(--yes); }
textarea {
  width: 100%; min-height: 44px; resize: vertical; padding: 8px 10px; border-radius: 8px; border: 1px solid var(--line);
  background: var(--paper); color: var(--ink); font: 15px/1.4 var(--ui);
}
textarea::placeholder { color: var(--quiet); }
.overall { margin-top: 32px; max-width: 68ch; display: grid; gap: 8px; }
.overall label { font-weight: 700; }
.overall textarea { min-height: 96px; }
.done { margin: 16px 0 64px; display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
.said { color: var(--quiet); }
dialog { padding: 0; border: 0; background: transparent; max-width: 96vw; max-height: 96vh; }
dialog::backdrop { background: rgb(0 0 0 / 0.8); }
dialog img { display: block; max-width: 96vw; max-height: 96vh; cursor: zoom-out; background: #fff; }
@media (max-width: 640px) {
  header.top { position: static; padding: 12px 16px; }
  .spacer { display: none; }
  main { padding: 16px; }
}
</style>
</head>
<body>
<header class="top">
  <span class="brand"><i></i>Dibs test photos</span>
  <span class="tally" aria-live="polite"><b id="wanted">0</b> wanted · <b id="noted">0</b> with a note · <span id="total"></span> photos</span>
  <span class="spacer"></span>
  <span class="said" id="said" role="status"></span>
  <button type="button" id="copy">Copy labels</button>
  <button type="button" class="strong" id="save">Save labels</button>
</header>
<main>
  <div class="intro">
    <h1>Which of these would you want?</h1>
    <p>Tick a photo if you would want Dibs to ask you about it. Leave the rest unticked. Use the box under a photo to say which items in it you want and why, or why not if it is a near miss. Click a photo to see it larger.</p>
    <p>Your answers are kept in this browser as you go. When you are done, press Save labels and tell me. It downloads a file called dibs-labels.json.</p>
  </div>
  <div class="grid" id="grid"></div>
  <div class="overall">
    <label for="overall">Anything else about how you decide</label>
    <textarea id="overall" placeholder="For example: only the main cast, never bootleg-looking prints, any Pokémon is fine."></textarea>
  </div>
  <div class="done">
    <button type="button" class="strong" id="save2">Save labels</button>
    <span class="said">Saves to your Downloads folder as dibs-labels.json.</span>
  </div>
</main>
<dialog id="zoom"><img alt=""></dialog>
<script id="manifest" type="application/json">__MANIFEST__</script>
<script>
const items = JSON.parse(document.getElementById('manifest').textContent);
const KEY = 'dibs.labels.v1:' + __SET__;
let saved = {};
try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { saved = {}; }
saved.photos ||= {};
const keep = () => { try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch {} };
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const grid = document.getElementById('grid');
const zoom = document.getElementById('zoom');
zoom.addEventListener('click', () => zoom.close());

const tally = () => {
  const answers = items.map((item) => saved.photos[item.file] || {});
  document.getElementById('wanted').textContent = answers.filter((a) => a.want).length;
  document.getElementById('noted').textContent = answers.filter((a) => (a.note || '').trim()).length;
};
document.getElementById('total').textContent = items.length;

items.forEach((item, index) => {
  const answer = (saved.photos[item.file] ||= { want: false, note: '' });
  const number = index + 1;
  const img = el('img', { src: item.src, alt: `Photo ${number}`, loading: 'lazy' });
  const photo = el('button', { type: 'button', className: 'photo', title: 'Look closer' }, img,
    el('span', { className: 'no', textContent: `#${number}` }), el('span', { className: 'stamp', textContent: 'want' }));
  photo.addEventListener('click', () => { zoom.querySelector('img').src = item.src; zoom.showModal(); });

  const box = el('input', { type: 'checkbox', checked: Boolean(answer.want) });
  const note = el('textarea', { rows: 2, value: answer.note || '', placeholder: 'Which ones, and why. For example: 2 and 5, not the rest.' });
  note.setAttribute('aria-label', `Notes for photo ${number}`);
  const card = el('article', { className: 'item' });
  const paint = () => card.classList.toggle('want', box.checked);
  box.addEventListener('change', () => { answer.want = box.checked; paint(); keep(); tally(); });
  note.addEventListener('input', () => { answer.note = note.value; keep(); tally(); });

  const title = el('p', { className: 'title' });
  if (item.title) {
    const where = item.site ? `${item.site}: ` : '';
    if (/^https?:\/\//.test(item.pageUrl || '')) title.append(el('a', { href: item.pageUrl, target: '_blank', rel: 'noreferrer noopener', textContent: where + item.title }));
    else title.textContent = where + item.title;
    title.title = item.title;
  }
  card.append(photo, el('div', { className: 'body' }, el('label', { className: 'check' }, box, 'I’d want this'), note, title));
  paint();
  grid.append(card);
});

const overall = document.getElementById('overall');
overall.value = saved.overall || '';
overall.addEventListener('input', () => { saved.overall = overall.value; keep(); });
tally();

const result = () => JSON.stringify({
  savedAt: new Date().toISOString(),
  overall: (saved.overall || '').trim(),
  photos: items.map((item, index) => ({
    number: index + 1,
    file: item.file,
    want: Boolean(saved.photos[item.file]?.want),
    note: (saved.photos[item.file]?.note || '').trim(),
  })),
}, null, 2);
const say = (text) => { document.getElementById('said').textContent = text; };
const save = () => {
  const link = el('a', { href: URL.createObjectURL(new Blob([result()], { type: 'application/json' })), download: 'dibs-labels.json' });
  document.body.append(link); link.click(); link.remove();
  say('Saved to Downloads as dibs-labels.json.');
};
document.getElementById('save').addEventListener('click', save);
document.getElementById('save2').addEventListener('click', save);
document.getElementById('copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(result()); say('Copied. Paste it into the chat.'); }
  catch { say('Could not copy. Use Save labels.'); }
});
</script>
</body>
</html>
"""


def main() -> None:
    folder = pathlib.Path(sys.argv[1]).resolve()
    manifest = json.loads((folder / "manifest.json").read_text())
    items = []
    for entry in manifest:
        name = str(entry["file"])
        path = next((p for p in (folder / name, folder / "unsorted" / name) if p.is_file()), None)
        if path is None:
            print(f"skipped {name}: no such photo")
            continue
        items.append(
            {
                "file": path.relative_to(folder).as_posix(),
                "src": path.relative_to(folder).as_posix(),
                "title": str(entry.get("title") or ""),
                "site": str(entry.get("site") or "").replace("-", " ").capitalize(),
                "pageUrl": str(entry.get("pageUrl") or ""),
            }
        )
    fonts = pathlib.Path(__file__).resolve().parent.parent / "node_modules" / "@fontsource-variable"
    # "<" is escaped so no listing title can close the script element early.
    data = json.dumps(items, ensure_ascii=False).replace("<", "\\u003c")
    page = PAGE.replace("__MANIFEST__", data).replace("__FONTS__", fonts.as_uri()).replace("__SET__", json.dumps(folder.name))
    out = folder / "label.html"
    out.write_text(page)
    print(f"{len(items)} photos -> {out}")


main()
