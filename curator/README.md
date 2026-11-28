# Wiki poetics curator

This tool is now preserved under `curator/` and served at **http://127.0.0.1:3000/curator/** by the project's root `npm start` command. Shared `data/`, `assets/`, and API caches remain at the project root. The personal website is a separate frontend at `/`. Run importer commands from the project root; after further curation, run `npm run prepare:images` to update the personal site's compact image manifest.

A local curation draft for the personal website. All images, provenance, and curation choices live in this folder. No dependencies need installing.

Requires Node.js 22+ and Python 3.10+ (Python is only needed for importing).

## Open the collection

```sh
npm start
```

Open **http://127.0.0.1:3000**. To use another port: `PORT=3001 npm start`.

The initial pool contains 200 downloaded screenshots sampled across the wiki-poetics channel. Images with known Wikipedia or Wikimedia Commons sources are included, along with missing-source screenshots flagged with a question mark. Other identified sources are excluded.

- Click an image to enlarge it, read its embedded caption, and follow its source links.
- Hover or focus an image to reveal **Remove**. On touch screens, the control is always visible.
- **Removed** contains excluded images; **Restore** returns them to the selection.
- **Undo** reverses the latest change in the current session. Choices persist across reloads and server restarts, while the Undo history lasts for the current page session.
- **New** shows the latest import round separately. **Selected** includes both earlier keepers and the latest candidates.
- Escape closes the enlarged view; left and right arrow keys browse images.

## Files and saved choices

- `data/catalog.json`: image catalog with source links, local asset paths, and original Are.na metadata.
- `data/selection.json`: saved removed IDs, created on the first curation change. Every other catalog image is selected. Writes are serialized and atomic; removals retain all original files.
- `assets/originals/` and `assets/previews/`: local images. Previews preserve the original aspect ratio. Captions embedded in screenshots remain intact.
- `data/import-report.json`: saved count, unresolved links, shortfall, and failed downloads.
- `.cache/arena/`: cached API responses for the resumable import. It is deliberately a snapshot, so rerunning does not replace your pool with newly added images.

The browser reads `GET /api/catalog` and saves with `PUT /api/selection/:id` and a JSON body such as `{"selected": false}`. The server accepts localhost requests only, rejects cross-origin access, and exposes only the frontend and image assets as static files.

## Import or resume

```sh
ARENA_CONTACT='your-contact-email-or-URL' npm run import
```

The contact is sent in the request headers only. An API key is not required. The importer samples at most 36 spaced pages of 24 blocks, keeps at most 200 images, and reports a shortfall if that bounded sample cannot fill the pool. It never traverses linked channels. It spaces API reads, honors retry timing on rate limits, and retries temporary network failures. It downloads four images at a time, caches responses, checkpoints each saved record, and skips completed assets when resumed. Temporary `.part` files are overwritten on retry; existing curation choices are untouched.

The catalog stores provided caption text when available; a description containing only a source URL is not treated as a caption. There is no OCR or automatic guess at a missing article link. Not every Wikipedia screenshot is necessarily an independently verified Commons asset; source metadata is retained for later review.

## Further curation rounds

```sh
ARENA_CONTACT='your-contact-email-or-URL' npm run next-round
```

**This command permanently deletes images currently in Removed**, including their originals, previews, cached block records, and prior QA screenshots. It keeps only their IDs in `data/rejected-ids.json` to prevent future imports from restoring them. Your other images remain untouched. Run it only after finishing a curation pass.

The command then samples unseen blocks, reads linked Wikipedia article introductions/descriptions/categories or Commons file descriptions/categories, and prioritizes history, nature/landscapes, and art. Topic suggestions are inferred from article context; they are not a visual classification of each cropped screenshot. Source context and matched terms are stored alongside each new image. It balances the three subjects where candidates permit; if there are fewer than 200 topic matches, other eligible images fill the remainder for your review.

The new round appears in the **New** tab by default after reloading. Previously selected images remain accessible under **Selected**. Round state is checkpointed in `data/round-state.json`; rerunning an incomplete round resumes it. Rerunning after a completed round begins another round of 200 images. This process keeps the original limit of 36 sampled channel pages and caches article metadata under `.cache/wiki/`.

To preserve all existing files and removal choices, emphasize art/landscapes/weather, and reserve 10% of the new round for random picks:

```sh
ARENA_CONTACT='your-contact-email-or-URL' npm run next-round -- --keep-removed --focus art-landscape --random-fraction 0.1
```

This chooses 20 random candidates from the unseen eligible pool, then 180 candidates prioritizing art and landscapes/weather, with broader nature as a secondary preference. Random selection does not depend on topic scores and can include on-theme images by chance. Each image records its selection method, and the round stores its random seed and quota. Further rounds prefer channel pages not sampled previously, while keeping a maximum of 36 pages per round.

## Checks

```sh
npm test
```

Tests cover source filtering, spaced sampling, deduplication, interrupted downloads, rate-limit timing, persistent curation, invalid requests, and failed writes. Test files and temporary data remain inside `.cache/tests/` and are cleaned up after each run.

With Chromium installed, `npm run test:browser` also checks the actual desktop and mobile layouts, hover/focus/touch controls, enlarged images, Undo, reload persistence, and recovery from a simulated disk failure. It uses isolated selection data, leaves your curation untouched, and saves screenshots in `.cache/preview-desktop.png` and `.cache/preview-mobile.png`. Set `CHROMIUM_BIN` if the executable has a different name.

This draft is local only. No site has been registered or deployed.
