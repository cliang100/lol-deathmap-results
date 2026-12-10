# lol-death-map

See where you die most on Summoner's Rift, as a 3D map, heatmap or dots.

[Live site](https://lol-deathmap.netlify.app) · The landing page and search bar live in [lol-deathmap-home](https://github.com/cliang100/lol-deathmap-home); this repo is the results page and the API.

![Results page showing sample data in the 3D view](docs/screenshot.jpg)

## What it does

Search a Riot ID + region and see a 3D map, heatmap or dots of your death locations
across your recent games, 10 at a time. Only Summoner's Rift matches are analyzed; each
death is plotted on the Rift map from match timeline data.

## Features

- Match history list with per-game filtering (click a game to redraw the map
  and stats for that game only, "All games" to restore)
- Profile header with summoner level and solo-queue rank
- Early/mid/late filter and a one-line summary of where you die most
- Sample data demo (`?sample=1`) that needs no Riot ID
- 3D, heatmap and dots views of the deaths. Opens in 3D (drag or arrow keys to turn the map; columns are tallest where deaths pile up); switching to a flat view flies the camera straight down first
- First-visit guide (turn the map, flatten it, pick one game), remembered in localStorage
- Stats sidebar: win rate ring, avg KDA, deaths per game as bars, avg time of death, most common killer with portrait, and an early/mid/late death split
- Search history stored in localStorage (last 8 searches)
- 5-minute Redis cache per Riot ID + region
- Riot API budget shared across serverless instances through Redis, with
  Bottleneck for per-instance pacing and 404/429 error handling

## Load more

Each page returns 10 matches. When more games are available, a "Load more" button fetches the next page using `start` and `count` query parameters, appending results to the current match history.

## Update button

The update button triggers a fresh data fetch with a 120-second cooldown stored in Redis. The cooldown survives page reloads and is reported by the API in the `cooldownRemaining` field. A 429 response from the API includes `retryAfter`, which starts the cooldown from the server's value. When no cooldown is running, the area under the button shows "Last updated" with the elapsed time since the data was fetched.

## Summoner not found

When a summoner can't be found (404 from Riot's API), a not-found view is shown instead of the results, prompting the user to check the name, tag, and region.

## Linkable URLs

Searches update the page URL with query parameters `riotId`, `tag`, and `region` (e.g., `?riotId=Name&tag=T1&region=na1`). Using the browser's Back/Forward buttons restores the search and re-runs it without reloading the page.

## Environment variables

Create a `.env` file in the project root (it is gitignored). `.env.example` shows the required keys:

- `RIOT_API_KEY` — Riot Games API key, required
- `UPSTASH_REDIS_REST_URL` — Upstash Redis REST URL, required
- `UPSTASH_REDIS_REST_TOKEN` — Upstash Redis REST token, required
- `PORT` — server port, optional, defaults to `3000`

## Security

- Region whitelist: only regions present in `regionToRouting` (na1, euw1, eun1, kr, jp1, br1, la1, la2, oc1, tr1, ru) are accepted; anything else returns 400.
- Riot ID validation: game name must be non-empty, at most 64 characters, and contain none of `/ \ ? # %`; tag line must be 1–10 alphanumeric/Unicode letters or digits. Invalid IDs return 404 without calling the Riot API.
- Per-IP rate limit: 30 requests per minute on `/api/deaths`, counted in Redis so it holds across serverless instances. The client IP comes from Netlify's `x-nf-client-connection-ip` header, falling back to `req.ip`.
- Helmet sets security headers on API responses. `netlify.toml` sets a Content Security Policy and other headers on static pages.
- The Riot key is sent in the `X-Riot-Token` header, never in a URL.
- No open CORS: the frontend is served from the same origin as the API.

## Setup

1. Clone the repo
2. Run `npm install`
3. Create a `.env` file in the project root with your keys:

```
RIOT_API_KEY=your_key_here
UPSTASH_REDIS_REST_URL=your_url_here
UPSTASH_REDIS_REST_TOKEN=your_token_here
```

4. Run `npm start` and open http://localhost:3000

## Scripts

- `npm start` — build the 3D bundle, then start the Express server
- `npm run dev` — same, with `node --watch` for development
- `npm run build:3d` — bundle `rift3d/` with Three.js into `public/build/` (Netlify runs this on deploy)
- `npm test` — run the vitest suite
- `npm run lint` — run oxlint

## Tech stack

- Node + Express (ESM)
- Vanilla JS + Canvas frontend; Three.js (bundled with esbuild) for the 3D view
- Upstash Redis for caching
- Bottleneck for request pacing
- vitest for tests, oxlint for linting
- Data Dragon CDN for champion/item/profile icons

## Project structure

- `expressApp.js` — Express app, serves `public/` and the `/api/deaths` route
- `server.js` — local server; `netlify/functions/api.js` wraps the same app for Netlify
- `riotApi.js` — Riot API fetching, rate limits, death/match extraction, Redis caching
- `public/app.js` — frontend: search, match list, heatmap/dots rendering
- `public/deathStats.js` — pure killer-stat computation
- `public/matchStats.js` — pure match/timing-stat computation
- `public/insight.js` — death zones and the summary sentence
- `public/sample.json` — made-up data for the demo
- `public/canvasMath.js` — game-to-canvas coordinate and color helpers, hotspot clustering
- `rift3d/riftScene.js` — the 3D view (bundled into `public/build/rift3d.js`)
- `public/ranks/` — rank emblem icons
- `*.test.js` — vitest suites alongside the files they cover

## Notes

Uses a personal Riot developer API key — subject to Riot's standard rate
limits. Not affiliated with or endorsed by Riot Games.
