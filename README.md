# Gian Paredes — personal website

Run `npm start` and open **http://127.0.0.1:3000**. The personal website is at `/`; the original image-curation website is preserved at **http://127.0.0.1:3000/curator/**, with its source in `curator/`.

The landing page shows the sun figure from Nicholas Georgescu-Roegen's Wikipedia article on each browser's first visit. Once that image has loaded and faded in, `localStorage` records `personal-site:intro-image-seen:v1 = 1`. Later visits and reloads pick random curated images, avoiding immediate repeats where session storage is available. The die always picks from the curated collection. Clicking an image opens its associated Wikipedia or Commons page. All screenshots remain uncropped. If the default cannot load, a random image is tried without marking the introduction as seen; unavailable storage makes each load a fresh visit without breaking rerolls. A linked sun figure remains available without JavaScript.

The die button picks another image without reloading the page. Its 320 ms roll matches the outgoing image's fade; the new image then fades in over 480 ms. Images fit a larger, stable display area using their actual dimensions, giving portraits more height. Failed rerolls preserve the current image and source link and show a retry message. Reduced-motion preferences disable these animations.

## Content and files

- `public/index.html`: biography, placeholders, section links, footer, and thesis link.
- `public/style.css`: matte off-white background, centered layout, Libertinus Serif, responsive section navigation, and reduced-motion-aware arrow fades.
- `public/app.js`: feature setup, arrow reveal, and Polyring neighbor links.
- `public/images.js`: random image selection, aspect-ratio sizing, image fades, and the die button.
- `public/section-scroll.js`: section navigation and bounded scrolling with wheel, touch, and keyboard support.
- `public/images.json`: compact manifest of the 561 linked images; the personal frontend does not load the curator's full metadata or selection interface.
- `public/images/`: the independent first-visit sun figure and its attribution; regenerating the curator manifest does not change this asset. The matching image and caption were retrieved from Wikipedia because the chat attachment was not available as a local file.
- `assets/`: shared, curated image originals and previews. `data/` retains their source provenance and curation state.
- `public/documents/collapse-of-civilizations.pdf`: the uploaded thesis, renamed without spaces.
- `public/fonts/`: self-hosted Libertinus Serif files and their OFL license, downloaded through Google Fonts. No external font request is needed when viewing the site.
- `curator/`: preserved curation frontend, server, importer scripts, tests, and original documentation.

Fourteen images with neither a Wikipedia nor a Commons link were permanently removed, leaving 561 linked images. Their IDs remain excluded from future imports. To regenerate the compact manifest after further curation, run `npm run prepare:images`. The source catalog is the source of truth; future curator changes take effect on the personal site after regenerating the manifest.

The desktop section helper is visible at 1200px and wider, with three entries: home, about me, and hobbies. The current line is highlighted. On narrower screens, the down-arrow links provide navigation. The three-line homepage bio remains an intentional placeholder. Hobbies contains the supplied introduction and four-item list, with the bonsai beneath them. About and Hobbies center their content vertically when it fits, expanding naturally on shorter screens.

Scrolling allows a small amount of movement near each section's edge before advancing to the next section. The longer About section scrolls through its full content first. Trackpad momentum cannot skip multiple sections in one gesture, and the final section includes access to the footer. Scrollbars, Home/End keys, text controls, and pinch zoom retain browser behavior.

## Live bonsai

The bonsai below the hobbies text runs the actual [cbonsai](https://gitlab.com/jallbrit/cbonsai) C program in `--live` mode, using pinned, unmodified upstream source under `vendor/cbonsai/` with its GPL license and commit metadata. `npm start` builds it into `.cache/cbonsai/` if needed; building requires a C compiler, pkg-config, and ncursesw/panelw development files. Python 3 provides a pseudo-terminal, and `@xterm/headless` converts the terminal output into plain text streamed to the browser. Nothing is installed system-wide.

The tree starts growing when it first becomes visible and continues to completion when you scroll away or switch tabs. Its finished form stays in the page until reload; returning to the tree or changing motion preferences does not replace it. Reduced-motion mode shows a completed tree without growth frames. Navigating away closes any unfinished stream. The original ASCII tree remains a fallback if streaming is unavailable. The display uses the page's existing monochrome style and has no terminal controls or shell access.

This feature requires the Node/Python server and native cbonsai binary; it cannot run from static-file hosting alone. The stream endpoint is `GET /api/bonsai`, uses fixed terminal dimensions and growth options, and limits concurrent sessions and session duration. Disconnected clients have their native processes cleaned up.

## Polyring

The small text banner uses a local snapshot of the public member list and follows the official banner's previous/next neighbor selection. On localhost or an unregistered domain, it uses the last and first members as the default neighbors. Joining the ring still requires submitting your published domain through [Polyring's registration process](https://polyring.ch/); this task does not register or publish the site. Refresh `public/polyring-members.json` when membership changes.

## Verification

`npm test` checks personal-page routing, the image manifest, PDF types/ranges, and the preserved curator's persistence and import behavior. `npm run test:browser` uses the installed Chromium to check desktop/mobile layout, random-image/source pairing, section navigation, font loading, reduced motion, and curator interactions using isolated curation data.

Everything remains local. No site has been published.
