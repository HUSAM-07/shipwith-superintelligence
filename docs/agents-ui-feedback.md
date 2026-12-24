# agentsUI: what we ran into

For whoever works on [components.ihusam.tech](https://components.ihusam.tech). Found while putting
these into shipwith, in the classic style: Fallback Chain, Decision Card, Memory Panel, Change
Summary, Comments Panel, Approval Card, Agent Recap, and the Files screens (Folders overview and
detail). Each item says what happens, why it hurts in a real product, and what would fix it.

## Fix first

1. **Sample data appears when a prop is missing.** Fallback Chain (`DEFAULT_FALLBACK_ATTEMPTS`),
   Change Summary (`DEFAULT_CHANGES`) and Memory Panel (`DEFAULT_MEMORIES`) draw made-up content if
   `attempts`, `changes` or `memories` is undefined. While data loads, a person sees someone else's
   memories or a failure that never happened. *Fix:* make the data prop required, and keep samples
   in the docs' examples.
2. **The Files screens can't be used with real data.** They take no props for files, upload, rename,
   move or delete, bring their own app sidebar, find folders by name rather than id, and always
   show a "File templates" section. *Fix:* export the parts (folder card, file tile, page art, drop
   overlay) and a screen that takes `folders`, `files` and callbacks, without the sidebar.
3. **Saving can't fail.** Memory Panel's callbacks return nothing, so a new memory gets an id made in
   the browser, a draft is gone if the save fails, and `onForget` fires after the row has folded away
   with no way back. *Fix:* let callbacks return a promise; keep the draft and show an error when it
   rejects; use the id the save returns.
4. **Fallback Chain doesn't install cleanly.** It imports `../../lib/brands`, which the registry entry
   neither lists nor installs. *Fix:* list the file, or take the logo as a prop.
5. **Fallback Chain reads backwards on a phone.** Under 520 px, Response is drawn above Request
   (`order: -1` on the last node). *Fix:* remove that rule.

## Every component

- **Colours bypass the tokens.** Raw hex and `rgba()` sit in Approval Card (`--_strong: #171717`),
  Decision Card (the key's `#f2f2f2`, shadows), Comments Panel (gradient button, `#fff`), Fallback
  Chain (blues, oranges, greens, `#fff`), Memory Panel (`--_on`, tags, the switch knob), the folder
  blue and tag colours, and the classic card shadows (`rgba(0,0,0,.06)`). A theme can't reach them,
  and dark mode needs a second override for each. *Fix:* one `--aui-*` token per role.
- **Classic has to be set on an ancestor.** `data-aui-style="classic"` on the component itself does
  nothing. *Fix:* match the root element too, or offer a `variant` prop, and say so in the docs.
- **Text can't be changed or translated.** "Request", "Response", status words and most labels are
  fixed. *Fix:* a `labels` prop with English defaults.
- **Optional features are always drawn.** *Fix:* draw a control only when its callback is given.
  Examples are below.

## By component

**Fallback Chain**
- Cost is always shown, and a failed attempt without one says $0. Leave it out when unknown.
- Without a time limit it assumes 5 seconds and fills 40 blocks against it. Leave the bar out.
- Times over a minute read "340.0s". Use minutes.
- `now` starts at 0, so the first frame shows a wrong elapsed time.
- There's no "stopped" status for a run the person cancelled.
- Why an attempt failed is only in a hover popover, out of reach on touch.

**Decision Card**
- About 150 lines of demo-only CSS ship with it (`.aui-dcc-demo`, `.aui-dcc-mock`), including rules
  for another component (`.aui-cc`).

**Memory Panel**
- "Use memory" and the pause buttons always show, even with nothing behind them.
- Using the per-item callbacks still needs an empty `onChange`.
- Undo adds the memory again rather than holding back the delete, so it comes back with a new id.
- It is 300 px wide at least and 380 to 400 at most, so it doesn't fit a resizable panel.

**Comments Panel**
- Nowhere to say what a comment is about (file and line, in a code review).
- Comments can be resolved but not removed.
- Tabs, sorting, `/edit` and the composer can't be turned off.

**Change Summary**
- The classic title uses the accent colour, so it looks like a link.

**Agent Recap**
- "1 need you" should be "1 needs you".
- The count-up starts from zero, so for 1.8 seconds it says nothing happened.
- There's only a `logo`, with no slot for an agent's own face.

**Approval Card**
- The buttons' corner radius can't be set.

**Files screens**
- Only doc, sheet and PDF are drawn. Anything else (images, video, code) is tagged DOC. Take the tag
  from the extension and accept a thumbnail.
- Folder cards are a fixed 239 px wide.
- The cards/list switch changes the folders but leaves the files as cards.

## The registry and docs

- `/r/registry.json` and `/registry.json` answer 200 with an HTML page; only `/r/index.json` works.
  An installer can't tell it asked for the wrong thing. *Fix:* serve the JSON, or a 404.
- The docs generate imports that aren't valid JavaScript, such as `import { Folders/Overview }`.

## What worked well

The structure is easy to adapt: one `.tsx` and one `.css` each, no runtime dependencies beyond React,
class names that don't collide, sensible reduced-motion rules, and good keyboard support in Decision
Card (number keys and arrows).
