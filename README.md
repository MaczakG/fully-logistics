# Fully Logistics website

Marketing site for a fulfillment and contract logistics company: one Hungarian landing page at fully.hu, plain HTML, CSS and JavaScript, no framework and no runtime dependencies.

The staff and client app (warehouse management, partners, billing) lives in [`app/`](app/README.md) and runs at app.fully.hu. The landing links to it from the header, the hero and the portal section.

The page is `dist/index.html`, built from `src/pages/index.html` and the text in `src/i18n/hu.json`. Its sections, each with an anchor for the header menu:

| Section | Anchor |
| --- | --- |
| Hero with the quote and portal buttons | top |
| Services (átvétel, raktározás, kiszedés, feladás) | `#szolgaltatasok` |
| The six steps of the goods | `#folyamat` |
| Client portal (what the client sees and gets by email) | `#portal` |
| Webshop, courier and billing integrations | `#integraciok` |
| Pricing structure, no figures | `#arazas` |
| FAQ | `#gyik` |
| Quote request form and contact details | `#ajanlat` |

The earlier pages (`/about`, `/contact`, `/solutions/*`) and the six other languages (`/de/` ... `/ro/`) are gone; `_redirects` sends their old addresses to the landing with a 301.

## Run it

The pages are generated from `src/` into `dist/`. Build, then serve that folder (opening `dist/index.html` straight from disk also works, but logs a harmless font-preload notice in the console):

```bash
node build.mjs
python -m http.server 4173 --directory dist
```

Then visit http://localhost:4173. `npm run build` and `npm run serve` do the same. The `screenshots/` folder (local review captures, kept out of git) and `.claude/launch.json` (a preview shortcut for Claude Code) are not part of the site.

## Deploy

Only `dist/` is ever published. It is rebuilt from scratch on every build and is not committed to git.

**Cloudflare (Workers with static assets).** `wrangler.jsonc` already points at `dist/`. In the project's build settings use:

- Build command: `npm run build`
- Deploy command: `npx wrangler deploy`

Keep the assets directory on `dist/`, never the repository root. The root contains `src/` and `.git`, and any `node_modules` in it would break the deploy, because Cloudflare rejects files over 25 MiB.

**Any other static host** (Netlify, Vercel, GitHub Pages, cPanel): run `node build.mjs` and upload the contents of `dist/`.

## Edit it

Edit the sources, then rebuild with `node build.mjs`. The header, footer, icons, responsive images and FAQ live in one place and stay identical on every page. The build needs only Node 18+. It also lints the output: every link, image and anchor must resolve inside `dist/`, no em or en dashes may appear in the markup, and no deployed file may exceed 25 MiB.

```
src/pages/           page structure; text is referenced as {{t.home.hero.lead}} and so on
src/i18n/hu.json     all visible text: sections, title and description, image alt texts,
                     FAQ (also emitted as schema.org FAQPage data), form and script messages
src/partials/        header, footer, brand mark, call-to-action panel
src/data/site.json   site name, URL, language list, app URL, contact details (address, phone, email)
src/icons/           Phosphor "bold" icon subset, inlined at build time
src/images.json      photo manifest (sizes and Unsplash source)
assets/css/site.css  all styling; colour, type and spacing tokens are at the top
assets/js/site.js    theme toggle, menus, reveal, counters, tabs, form
assets/              also holds the images, fonts and favicon; copied into dist/ as they are
robots.txt           copied into dist/ as it is
_redirects           301s from the old multi-page and multi-language URLs, copied into dist/
dist/                the finished site (generated, not committed, never edit by hand)
wrangler.jsonc       Cloudflare deployment settings
```

## Text

Edit the string in `src/i18n/hu.json`, then rebuild. Write characters as they are (á, ő, „…”), never as HTML entities, and write a non-breaking space as `\u00a0`. A few strings carry markup, such as the highlighted words in the hero headline: keep the tags. The build still supports more languages (add a code to `languages` in `src/data/site.json` and a matching file with the same keys), but the site is Hungarian only for now.

## Replace before launch

- **Contact details** in `src/data/site.json`: the address, phone number and the `.example` email address are placeholders. The quote form falls back to that email address, so requests go nowhere until you replace it. The opening hours are text in `common.hours` of `hu.json`.
- **Commercial claims:** 14:00 cut-off, stock available within 24 hours, returns checked within one working day, first order in about two weeks. Keep only what you commit to.

The service, portal and integration lists describe what the app in `app/` actually does (couriers, webshops, Billingo, MNB rates, notification reports).

## Contact form

The form validates inline. To make it send, set `data-endpoint` on the `<form>` in the `#ajanlat` section of `src/pages/index.html` to a form service URL (Formspree, Netlify Forms, your own API) and rebuild. Until then it opens the visitor's email app with the request pre-filled, so nothing is ever reported as "sent" when it was not.

## SEO

`"url"` in `src/data/site.json` is `https://fully.hu`. It is used for the canonical and Open Graph URLs. The page sets `lang="hu"` and the Hungarian Open Graph locale. `assets/img/og.jpg` is the social sharing image.

## Design notes

- **Direction:** industrial and warehouse. Concrete greys, one hi-vis yellow accent (`#E8BE3C`), hazard-stripe and floor-tape details, hard edges everywhere (no rounded corners), signage-weight Archivo type with Geist Mono for small labels.
- **Themes:** light and dark, following the visitor's system setting, with a manual toggle in the header that remembers the choice. Both are defined once with `light-dark()` tokens.
- **Motion:** the hero photo lifts like a dock door and content reveals on scroll. All of it is switched off for visitors who prefer reduced motion, and every page works without JavaScript.
- **Fonts** are self-hosted (`assets/fonts/`), so no request goes to Google. **Images** are WebP at three widths with `srcset`.
- **Checked:** no horizontal overflow at 390, 960 and 1280 px wide.

## Credits and licences

Photography is from Unsplash under the Unsplash licence. See `CREDITS.md` for the photographer of every image. Icons are Phosphor Icons (MIT). Archivo and Geist Mono are licensed under the SIL Open Font License.
