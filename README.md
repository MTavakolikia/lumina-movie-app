<div align="center">

<img src="./app/icon.svg" width="88" height="88" alt="Lumina" />

<h1>Lumina</h1>

<p><strong>A quiet place to decide what to watch.</strong></p>

<p>Lumina is a movie and TV discovery app built with Next.js. It shows you what is trending, lets you cut the catalogue down by mood or era, and keeps a private watchlist in your browser. No account, no onboarding, no noise.</p>

<p>
  <a href="#run-it-locally"><img src="https://img.shields.io/badge/Quick_start-Run_it_locally-e8b954?style=for-the-badge&labelColor=0a0b0f" alt="Quick start" /></a>
  <a href="https://github.com/MTavakolikia/lumina-movie-app"><img src="https://img.shields.io/badge/Source-GitHub-181717?style=for-the-badge&logo=github&logoColor=white" alt="Source on GitHub" /></a>
  <a href="https://github.com/MTavakolikia/lumina-movie-app/issues"><img src="https://img.shields.io/badge/Report_an_issue-Open_a_ticket-2f81f7?style=for-the-badge&logo=github&logoColor=white" alt="Report an issue" /></a>
</p>

<p>
  <a href="https://nextjs.org"><img src="https://img.shields.io/badge/Next.js-16-000000?style=flat-square&logo=nextdotjs&logoColor=white" alt="Next.js 16" /></a>
  <a href="https://react.dev"><img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=0b0b0f" alt="React 19" /></a>
  <a href="https://www.typescriptlang.org"><img src="https://img.shields.io/badge/TypeScript-strict-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" /></a>
  <a href="https://tailwindcss.com"><img src="https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white" alt="Tailwind CSS 4" /></a>
  <a href="https://www.themoviedb.org"><img src="https://img.shields.io/badge/Data-TMDb-01B4E4?style=flat-square" alt="Data from TMDb" /></a>
  <a href="#license"><img src="https://img.shields.io/badge/License-MIT-e8b954?style=flat-square" alt="MIT License" /></a>
</p>

</div>

---

## The short version

Lumina is what you open when you want to watch something and do not want to scroll through five streaming apps to find it. It pulls its catalogue from [TMDb](https://www.themoviedb.org) and puts the useful parts first: a front page that gives you somewhere to start, filters that actually narrow things down, detail pages with cast, trailers and reviews, and a watchlist that remembers what caught your eye.

There is no database and no account system. Your watchlist, recent searches and theme choice stay in your browser. The only server-side state is a short-lived cache in front of TMDb.

| Detail | Value |
| --- | --- |
| **Stack** | Next.js 16, React 19, TypeScript and Tailwind CSS 4 |
| **Data** | TMDb API and image CDN |
| **Storage** | Browser `localStorage` only |
| **Accounts** | None |
| **License** | MIT |

## On this page

- [What you can do](#what-you-can-do)
- [A typical visit](#a-typical-visit)
- [How it works](#how-it-works)
- [Search, filters and URLs](#search-filters-and-urls)
- [Data freshness and failure states](#data-freshness-and-failure-states)
- [Tech stack](#tech-stack)
- [Run it locally](#run-it-locally)
- [Environment variables](#environment-variables)
- [Offline development](#offline-development)
- [Routes](#routes)
- [Project structure](#project-structure)
- [Scripts](#scripts)
- [Deploy](#deploy)
- [Troubleshooting](#troubleshooting)
- [Privacy and data](#privacy-and-data)
- [Contributing](#contributing)
- [License](#license)
- [Author](#author)

## What you can do

### Start with the front page

The home page picks up to five titles for the hero, usually from the week's trending list, then fills the rest with rails for trending, now playing, top rated, upcoming, popular series and a recommendation thread pulled from one of the featured titles. Each slide has artwork, genres, runtime and a trailer when TMDb has one.

### Browse films and series

The Films and Series pages share the same filter model: genre, year, score, original language and sort order. Films add a runtime filter. Every choice is written to the URL, so a good combination can be bookmarked or shared, and the back button behaves the way you expect.

### Search by title or by idea

A normal search looks up titles. Turn on an advanced filter and Lumina resolves your text into TMDb keyword IDs, then runs a discover query. That is how a phrase like "lonely city" can find something even when no title matches. Search also keeps your last six searches locally and offers keyboard-friendly suggestions from a small server route.

### Open a title properly

Each detail page is built like a short editorial feature: backdrop, poster, score, tagline, overview, director and writers, cast rail, trailer, gallery, reviews and a "more like this" rail. Facts such as status, budget, revenue, spoken languages and production companies sit in the margin instead of interrupting the page.

### Follow the people

Cast and crew names lead to person pages with a biography, birthday, place of birth and the work they are best known for.

### Keep a private watchlist

The bookmark button saves a title to `localStorage`. The list survives refreshes, updates across open tabs, sorts by recency or title, and clears after a confirmation. There is no account, no email and no server-side list.

### Make it yours

The app is dark by default, with a warm paper light theme. The header search expands from an icon, the mobile menu keeps navigation out of the way, and motion respects `prefers-reduced-motion`. Keyboard users get a skip link, visible focus rings, and `/` focuses search on the search page.

> **Design note.** The dark theme is charcoal `#0a0b0f` with a marquee-gold accent `#e8b954`. The light theme is a separate warm-paper palette built around `#f5f1e8`, not a simple inversion. Instrument Sans handles the interface, Instrument Serif handles headlines, and the motion is short enough that navigation still feels immediate.

## A typical visit

```mermaid
sequenceDiagram
    autonumber
    actor You
    participant Lumina
    participant TMDb
    participant Browser as Browser storage

    You->>Lumina: Open the home page
    Lumina->>TMDb: Trending, now playing, top rated, upcoming
    TMDb-->>Lumina: Titles, artwork and metadata
    Lumina-->>You: Hero and discovery rails

    You->>Lumina: Filter or search
    Lumina->>TMDb: Discover query or keyword lookup
    TMDb-->>Lumina: One page of matches
    Lumina-->>You: Results with a shareable URL

    You->>Lumina: Open a title
    Lumina->>TMDb: Details, credits, videos, images and reviews
    TMDb-->>Lumina: Full record
    Lumina-->>You: Detail page with trailer and cast

    You->>Lumina: Save it for later
    Lumina->>Browser: Write lumina:watchlist:v1
    Browser-->>Lumina: Update every open tab
    Lumina-->>You: Ready for next time
```

## How it works

Lumina uses the Next.js App Router. Most pages are server components, so TMDb requests happen on the server and the browser receives HTML. The interactive parts are client components: the theme toggle, header search, filters, modals, carousels and the watchlist.

The TMDb token never reaches the browser. It is read in `services/tmdb.ts`, which is the only module that talks to TMDb. Client components call `/api/suggest` when they need suggestions, and that route uses the same service on the server.

```mermaid
flowchart TB
    subgraph Browser["Browser"]
        UI["React 19 interface<br/>pages, rails and modals"]
        Watchlist["Watchlist<br/>localStorage"]
        Theme["Theme choice<br/>next-themes"]
    end

    subgraph Server["Next.js 16 server"]
        Pages["Server components<br/>home, browse, search, details and people"]
        Suggest["GET /api/suggest<br/>search suggestions"]
        Service["services/tmdb.ts<br/>fetch, map and cache"]
        Cache["Memory cache<br/>60 seconds, 400 entries"]
    end

    TMDb["TMDb API"]
    CDN["TMDb image CDN"]

    UI --> Pages
    UI --> Watchlist
    UI --> Theme
    UI --> Suggest
    Pages --> Service
    Suggest --> Service
    Service --> Cache
    Service --> TMDb
    UI --> CDN
```

The cache lives inside the server process. It resets on restart and is not shared between instances, which is fine for a small app. The important part is that failed requests are never cached, so a flaky network can heal itself without a deploy.

## Search, filters and URLs

The search page chooses a route based on what you give it. The diagram below is the whole rule set.

```mermaid
flowchart TD
    Start["Search request"] --> HasQuery{"Text query?"}
    HasQuery -->|No| HasFilters{"Advanced filters?"}
    HasQuery -->|Yes| QueryFilters{"Advanced filters?"}
    QueryFilters -->|No| TitleSearch["TMDb title search"]
    QueryFilters -->|Yes| KeywordLookup["Resolve text to keyword IDs"]
    KeywordLookup --> Found{"Keywords found?"}
    Found -->|Yes| KeywordDiscover["Discover with keywords and filters"]
    Found -->|No| TitleSearch
    HasFilters -->|Yes| FilterDiscover["Discover with filters only"]
    HasFilters -->|No| Trending["This week's trending titles"]
```

| What you provide | What Lumina does |
| --- | --- |
| A title | Runs a TMDb title search for films or series |
| A title plus advanced filters | Resolves the text to keyword IDs, then runs a filtered discover query |
| Advanced filters only | Runs discover directly against the selected media type |
| Nothing | Shows this week's trending titles |

Advanced filters are genre, score, original language, runtime for films, and any sort other than the default. They are handled on the server, so the results page stays a normal URL that can be refreshed, shared or bookmarked.

### URL parameters

The browse and search pages keep their state in the URL. That is deliberate.

| Parameter | Where it works | Values |
| --- | --- | --- |
| `q` | `/search` | Free text, trimmed to 80 characters |
| `type` | `/search` | `movie` by default, or `tv` |
| `genre` | Browse and search | A TMDb genre id |
| `year` | Browse and search | Four-digit year from 1870 to 2100 |
| `rating` | Browse and search | `6`, `7` or `8` as the minimum score |
| `language` | Browse and search | An ISO 639-1 language code |
| `runtime` | Films and search | `short`, `medium` or `long` |
| `sort` | Browse and search | Popularity, rating or release date, ascending or descending |
| `page` | Most lists | Page number, capped at 500 |

## Data freshness and failure states

TMDb responses are cached in memory for 60 seconds, with a ceiling of 400 entries. Failed requests are never cached, so a blocked network can recover on its own.

Pages also revalidate on a timer:

| Page | Revalidate |
| --- | --- |
| Home | 10 minutes |
| Films, Series, Trending and Popular | 5 minutes |
| Film and series details, person pages | 1 hour |
| Search | On each request |
| `/api/suggest` | 60 seconds at the CDN |

If TMDb cannot be reached, lists return an empty page with an `unavailable` flag. The interface shows a service panel or a retry state instead of a stack trace. Missing titles go through Next.js `notFound()`, route errors get a reset button, and loading routes have skeletons so slow requests do not leave a blank screen.

## Tech stack

| Layer | Choice | Why it is here |
| --- | --- | --- |
| Framework | Next.js 16 | App Router, server components, route handlers, ISR and metadata |
| Data | TMDb API | Films, series, credits, artwork and reviews |
| UI | React 19 | Server and client boundaries, transitions and hooks |
| Language | TypeScript | Shared shapes for TMDb responses, filters and components |
| Styling | Tailwind CSS 4 | Utility classes on top of a small CSS-first token system |
| Motion | Motion for React | Page entrances, reveals and reduced-motion handling |
| Carousels | Swiper | Touch, keyboard and free-scroll rails |
| Icons | react-icons | Lucide and a few supporting sets |
| Themes | next-themes | Dark and light themes through a `data-theme` attribute |
| HTTP | Axios | Server-side transport to TMDb |
| Fonts | next/font | Instrument Sans and Instrument Serif, self-hosted at build time |
| Linting | ESLint | Next.js core-web-vitals and TypeScript rules |

There is no database and no authentication layer. The watchlist lives under the key `lumina:watchlist:v1`, recent searches under `lumina:search-history:v1`, and the theme choice is handled by `next-themes`.

## Run it locally

### What you need

- Node.js 20.9 or newer
- npm
- A free [TMDb account](https://www.themoviedb.org/signup) and an API Read Access Token

### 1. Clone and install

```bash
git clone https://github.com/MTavakolikia/lumina-movie-app.git
cd lumina-movie-app
npm install
```

### 2. Add your TMDb token

Create a `.env.local` file in the project root (or copy `.env.example`):

```env
TMDB_API_TOKEN=your_tmdb_v4_read_access_token
```

Use the **API Read Access Token** from [TMDb's v4 settings](https://www.themoviedb.org/settings/api). It is the long JWT, not the shorter v3 API key. The variable is **server-only**: never add the `NEXT_PUBLIC_` prefix, and never import it in a client component.

> [!IMPORTANT]
> Keep the token out of version control. `.env*` files are ignored by the repository, but check your own setup before you push.

### 3. Start the app

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). The home page, browse pages, search, details and watchlist should all work with just the token, as long as your network can reach TMDb.

### 4. Build for production

```bash
npm run build
npm run start
```

## Environment variables

| Variable | Required | What it does |
| --- | --- | --- |
| `TMDB_API_TOKEN` | Yes | TMDb v4 Read Access Token (server-only) |
| `TMDB_API_BASE_URL` | No | Overrides the API base. Defaults to `https://api.themoviedb.org/3` |
| `NEXT_PUBLIC_TMDB_IMAGE_BASE` | No | Overrides the image CDN. Defaults to `https://image.tmdb.org/t/p` |
| `REDIS_URL` | Production | Distributed rate-limit storage (`redis://` or `rediss://`) |
| `RATE_LIMIT_SALT` | Production | Salt for hashed rate-limit keys and security-log actors |
| `APP_ORIGIN` | Production | Canonical public origin, e.g. `https://lumina.example.com` |
| `TRUSTED_PROXY_HOPS` | Production | Number of reverse proxies in front of Next.js |
| `HTTPS_PROXY` | No | Sends server-side requests through an HTTP proxy |
| `NO_PROXY` | No | Hosts that should skip the proxy |
| `MOCK_PORT` | No | Port for the local mock server. Defaults to `8321` |

See [`.env.example`](./.env.example) for the full list, including request budgets, CORS origins and TMDb concurrency limits. Production deployments should follow [`SECURITY_DEPLOYMENT.md`](./SECURITY_DEPLOYMENT.md).

If you are behind a proxy or VPN, set `HTTPS_PROXY` and restart the dev server. v2rayN commonly listens on `http://127.0.0.1:10809`; Clash Verge often uses `http://127.0.0.1:7890`.

## Offline development

TMDb is not reachable from every network. The repository ships with a small mock server that generates deterministic films, series, people, reviews and gradient artwork. It is enough to work on the UI or demo the app without a connection.

Start the mock in one terminal:

```bash
node scripts/mock-tmdb.mjs
```

Then add these lines to `.env.local` and restart `npm run dev`:

```env
TMDB_API_BASE_URL=http://127.0.0.1:8321
NEXT_PUBLIC_TMDB_IMAGE_BASE=http://127.0.0.1:8321/img
```

The mock listens on `http://127.0.0.1:8321` by default. If that port is busy, set `MOCK_PORT` and update both `TMDB_API_BASE_URL` and `NEXT_PUBLIC_TMDB_IMAGE_BASE` to the new port.

> [!TIP]
> The `NEXT_PUBLIC_` prefix on the image override is required because the browser uses that value when rendering artwork. The mock uses `sharp` for placeholder images; if your install skipped optional dependencies, run `npm install sharp`.

## Routes

| Route | What is there |
| --- | --- |
| `/` | Home, hero carousel and discovery rails |
| `/movies` | Film catalogue with URL-backed filters and pagination |
| `/movies/[id]` | Film detail page with cast, trailer, gallery and reviews |
| `/tv` | Series catalogue with URL-backed filters and pagination |
| `/tv/[id]` | Series detail page |
| `/trending` | Trending films and series, by day or week |
| `/popular` | Popular films and a rail of popular series |
| `/search` | Title search, keyword search and filtered browsing |
| `/search/[searchTerm]` | Redirects old links to `/search?q=...` |
| `/watchlist` | The browser-local watchlist |
| `/person/[id]` | Cast and crew profile with known-for credits |
| `/about` | A short introduction to the project |
| `/contact` | Contact details and a map |
| `/api/suggest` | JSON search suggestions for the interface |

```mermaid
flowchart LR
    Home["/"] --> Movies["/movies"]
    Home --> Series["/tv"]
    Home --> Trending["/trending"]
    Home --> Popular["/popular"]
    Home --> Watchlist["/watchlist"]
    Home --> About["/about"]
    Home --> Contact["/contact"]
    Movies --> Movie["/movies/:id"]
    Series --> Show["/tv/:id"]
    Movie --> Person["/person/:id"]
    Show --> Person
    Search["/search"] --> Movie
    Search --> Show
```

## Project structure

```text
lumina-movie-app/
├─ app/
│  ├─ page.tsx                   # home: hero, rails, spotlight
│  ├─ layout.tsx                 # fonts, metadata, header, footer
│  ├─ movies/                    # film browse and detail routes
│  ├─ tv/                        # series browse and detail routes
│  ├─ person/[id]/               # cast and crew profiles
│  ├─ trending/                  # day and week charts
│  ├─ popular/                   # popular films and series
│  ├─ search/                    # search, keyword and filter modes
│  ├─ watchlist/                 # the local library page
│  ├─ about/ contact/            # supporting pages
│  ├─ api/suggest/route.ts       # server-side search suggestions
│  └─ assets/styles/globals.css  # design tokens and base styles
├─ components/
│  ├─ home/                      # hero, interlude, spotlight
│  ├─ browse/                    # headers, filters, result grids
│  ├─ media/                     # cards, carousels, details, trailers
│  ├─ layout/                    # header, logo, nav search, theme toggle
│  ├─ search/                    # search controls and suggestions
│  ├─ ui/                        # buttons, modals, skeletons, pagination
│  └─ watchlist/                 # provider, button and watchlist view
├─ constants/                    # genres, languages and sort options
├─ lib/                          # query parsing, formatting, site config
├─ services/tmdb.ts              # the only module that talks to TMDb
├─ types/tmdb.ts                 # shared TMDb data shapes
├─ scripts/mock-tmdb.mjs         # offline mock API and artwork generator
└─ public/                       # icons and the fallback poster
```

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Starts the development server with hot reload |
| `npm run build` | Creates a production build |
| `npm run start` | Serves the production build |
| `npm run lint` | Runs ESLint across the project |
| `npm run typecheck` | Runs the TypeScript compiler without emitting |
| `npm test` | Runs the Vitest security test suite |
| `npm run security:check` | Typecheck + lint + tests |
| `npm run security:audit` | Audits all dependencies for known vulnerabilities |
| `npm run security:audit:prod` | Audits production dependencies only |
| `node scripts/mock-tmdb.mjs` | Starts the local TMDb mock on port `8321` |

## Deploy

Lumina is a standard Next.js app, so it runs on Vercel or any Node host that can run `next build` and `next start`.

1. Import the repository into your host.
2. Add `TMDB_API_TOKEN` as a **server-only** environment variable.
3. Configure `REDIS_URL`, `RATE_LIMIT_SALT`, `APP_ORIGIN` and `TRUSTED_PROXY_HOPS` (see [`SECURITY_DEPLOYMENT.md`](./SECURITY_DEPLOYMENT.md)).
4. Deploy.

No database is needed. Redis is required for distributed rate limiting in production; without it, public pages run with conservative per-instance limits and sensitive API/search traffic fails closed.

For the security model, threat model and residual risks, read [`SECURITY.md`](./SECURITY.md) and [`SECURITY_AUDIT.md`](./SECURITY_AUDIT.md).

## Troubleshooting

| Symptom | Likely cause | What to try |
| --- | --- | --- |
| Every list says "Signal lost" | TMDb is unreachable or the token is invalid | Check the v4 Read Access Token, try a proxy, or run the mock server |
| Pages load but posters are missing | The image CDN is blocked | Point `NEXT_PUBLIC_TMDB_IMAGE_BASE` at the mock or another compatible mirror |
| Environment changes do nothing | The dev server was not restarted | Stop `npm run dev` and start it again |
| A title returns a 404 | The id does not exist, or it belongs to the other media type | Film ids and series ids are not interchangeable |
| The watchlist is empty in another browser | That is expected | The list is local by design and does not sync across devices |
| Search for a phrase finds nothing | Title search only matches titles | Add an advanced filter so Lumina can use keyword discovery |
| The mock port is already in use | Another process is on `8321` | Set `MOCK_PORT` and update both mock URLs |

## Privacy and data

Lumina does not ask for an account and does not run analytics. Your watchlist lives under `lumina:watchlist:v1`, recent searches under `lumina:search-history:v1`, and your theme choice is handled by `next-themes`. Clearing site data removes all of it.

Film and series data, artwork, ratings and reviews come from TMDb. This product uses the TMDb API but is not endorsed or certified by TMDb.

## Contributing

If something looks wrong, open an issue with the URL, what you expected and what happened. A screenshot helps for anything visual.

For code changes, fork the repository, make a focused branch, run `npm run lint`, and open a pull request that explains the problem and the fix. Small, readable diffs are easier to review than broad rewrites, and matching the existing interface matters as much as matching the code style. There is no automated test suite yet, so manual checks are important.

## License

Lumina is released under the MIT License. See [LICENSE](LICENSE) for the full text.

## Author

Built and maintained by [Mohammad Tavakolikia](https://mohammadtavakolikia.ir).

You can also find him on [GitHub](https://github.com/MTavakolikia), [Instagram](https://instagram.com/mtwebdev.ir), [Telegram](https://t.me/mtwebdev_ir), or by email at [mtwebdev66@gmail.com](mailto:mtwebdev66@gmail.com).

## Thanks

To TMDb and its contributors for keeping such a deep catalogue open to builders, and to the Next.js, React, Tailwind and Motion communities for the tools that made this app possible.

<div align="center">

<p><strong>If Lumina helps you find something good tonight, <a href="https://github.com/MTavakolikia/lumina-movie-app">a star is always welcome</a>.</strong></p>

</div>
