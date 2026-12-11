# Phase 44 — Channel Sets

Requested 2026-12-08 by a user of a multiplexed image: group channels, such
as tissue structure (ch1, ch3, ch5), immune (ch2, ch3, ch4) and macrophage
(ch1, ch9), to compare them and turn each group on and off at once. The same
channel can be in several groups.

Before this the Image section switched channels one at a time. `Search
channels` and `Active only` shorten a long list but turn nothing on, a link's
`channels=` keeps one selection, a manifest's `channels` opens with one, and
`Show beside` (plan 30-D8) shows the image again with its own channels.
Saved gene sets (`Save Set`, `geneSets=`) group genes the same way.

Current behaviour is documented in
[`docs/ui-reference/layer-panel.md`](../../ui-reference/layer-panel.md#image-channel-controls)
and the [user guide](../../user-guide.md).

## Decisions

- **DECISION:** A `Channel sets` block heads the image's channel list, with
  two or more channels: a row per set and a `Save Set` form. It is part of
  `MorphologyChannelControls`, so the main view and a panel's `Channels`
  popover have the same block.
- **DECISION (user, 2026-12-08):** A set is its channels and nothing else:
  no colours or contrast. A channel has one colour, which every set it is in
  shows.
- **DECISION:** A set lists its channels as a link's and a manifest's
  `channels` do, by name (any case) or ID, and matches every channel of the
  image that has that ID or name. `Save Set` writes a channel's name, or its
  ID when another channel of the image has the same name, so a set saved on
  one section matches the same stains on the others.
- **DECISION:** Each row has a checkbox: ticked when every channel of the
  set that the image has is on, a dash when some are. Ticking it turns the
  set's channels on, auto-contrasting those that still have their default
  window, as turning one on does. `Only` turns the set's channels on and
  every other channel off. `x` removes the set and offers Undo. A set none
  of whose channels the image has is listed, disabled, "No channels here".
- **DECISION (user, 2026-12-08):** Unticking a set turns off its channels
  except those another ticked set holds: with Tissue (1, 3, 5) and Immune
  (2, 3, 4) both ticked, unticking Tissue leaves 2, 3 and 4 on. A set with a
  dash does not hold its channels, since its channels may be on only through
  the set being turned off.
- **DECISION:** `Save Set` saves the channels that are on, under the typed
  name or, without one, the first three channel names ("CD3, CD8, CD45 +2"),
  numbered where a set of other channels has that name. A typed name
  replaces the saved set of that name, as for gene sets. New sets go first.
- **DECISION:** The sets are the app's, not the image's: a panel's popover
  lists the same sets, turns the panel's own channels on and off with them,
  and can save and remove sets. They are kept until another dataset opens,
  which starts from its manifest's and collection's sets, or the link's.
- **DECISION (user, 2026-12-08):** A dataset manifest's and a collection's
  `defaults` can name sets: `"channelSets": { "Immune": ["CD3", "CD8"] }`,
  in the order written. A collection's set replaces the manifest's of the
  same name (any case); the manifest's others come first. Names of channels
  the image lacks are listed in the log, as `channelSettings`' are.
- **DECISION:** The link keeps the sets as `channelSets=`, written only when
  they differ from those the dataset opens with (`channelSets=` empty when
  the user removed the manifest's). Each set is `name|channels`, the sets
  joined by `;` and the channels by `,`, escaped as `geneSets=` is.

## Tasks

- A. `channelSets.ts` (`src/features/morphology/`): the set type and ID,
  matching, the row state, toggling (with sets that hold channels), Only,
  names for Save Set, Undo's place, the link format, merging and reading
  manifest sets, unmatched names.
- B. The block in `MorphologyChannelControls` (`ChannelSetControls`), its
  styles, and the `channelSets` model the main view and panels pass.
- C. State: `savedChannelSets` in `useAppDomainState`, restored on load from
  the link or the manifest and collection, the link (`shareableState`,
  `useShareableUrlHash`, `shareableDefaults`), and the panels'
  `LinkedSections` prop.
- D. Manifest and collection: `defaults.channelSets` in the parsers and the
  JSON schemas; the collection registry; the unmatched-name log.
- E. Tests: the model, the controls, the link, the manifest and collection
  parsers, App tests for save, toggle, Only and the link, and a panel.
- F. Docs: UI reference, user guide, manifest, collections, share links, the
  plan.

## Status

Built 2026-12-08 on `claude/channel-grouping-bfccc7`.

## Validation

Done 2026-12-08 in the dev server, on a synthetic 9-channel OME-TIFF (DAPI,
CD3, PanCK, CD8, Vimentin, CD68, CD45, aSMA, CD163) served with Range:

- Tissue (DAPI, CD3, PanCK, CD45) and Immune (CD3, CD8, CD45) saved and both
  ticked; unticking Tissue left CD3, CD8 and CD45 on, with a dash on Tissue.
- A reload restored both sets from `channelSets=`. In a `Show beside` panel,
  `Only` on Tissue showed Tissue's channels there while the main view kept
  Immune's; `compareChannels=` followed.
- Remove and Undo put a set back in its place.
- An `explorer.json` with three sets (one naming a channel the image lacks,
  one a name in another case) opened them with the manifest's `channels`,
  left them out of the link, and wrote `channelSets=` once all were
  removed; reloading that link opened with none.
- Tests: the model, the controls, the link, the manifest, collection and
  schema, and App tests for a collection's sets and a link's sets in a
  panel.

## Known Gaps

- [x] Sets saved by hand were dropped when another dataset opened,
      including another section of a collection. Since 2026-12-11 a section
      opened from another section of the collection keeps the sets as they
      are, as a link's `channelSets` open, so those saved or removed by hand
      carry over; another dataset still starts from its own. DECISION
      (Claude, 2026-12-11): the list carries whole, removals too, and
      replaces the new section's manifest sets as a link's would, rather than
      merging them, which would bring back a set the user removed.
- [x] No way to rename or reorder a set, or edit its channels, other than
      saving it again under its name. Since 2026-12-11 each set's pencil
      opens an Edit strip under its row: `Name`, `Move Up`, `Move Down`,
      `Use Channels On` and `Done` (`ChannelSetEditor`). DECISION (Claude,
      2026-12-11): one strip per set rather than more buttons on each row,
      which already holds the checkbox, count, `Only` and remove; a name
      another set has is refused, as saving under it would replace that
      set.
