# LoL Death Map case study

[Live site](https://lol-deathmap.netlify.app), or try the [sample demo](https://lol-deathmap.netlify.app/?sample=1) without a Riot ID.

Node, Express on Netlify Functions, Upstash Redis, Canvas, Vitest.

## Problem

Match history sites show how often you died, but not the pattern of where. Riot's match timelines contain the position of every death, so this project plots them on the map.

## Constraints

- Riot allows 100 requests per 2 minutes on this key, shared by every user of the site.
- A new player's first 10 games cost up to 24 requests: 4 lookups plus a match and a timeline per game.
- The API runs on serverless functions, so anything kept in memory is per instance and can disappear.

## Decisions

**Two caches.** Finished matches don't change, so each processed game is cached by player and match ID. The whole page is cached for 5 minutes. Repeat searches skip Riot entirely, and later ones only fetch new games.

**Incomplete pages aren't cached.** If a game fails to load, the page says how many are missing. The next search retries only those games.

**Shared budget in Redis.** A limiter in memory lets every instance spend the full allowance. A small Lua script checks and spends the budget in one atomic step, capped at 95 of the 100 to leave a margin. When it is used up, the API returns 429 with a retry time instead of queueing until the function times out.

**Limits per visitor.** 30 API calls a minute per IP, and the Update button has a 120 s cooldown per player, so one person can't spend the shared budget.

**Smaller pages.** Loading 10 games instead of 20 cuts a cold search from 44 requests to 24.

**Stale responses.** Each search gets a number, and a response is ignored if a newer search has started.

## Result

- A cold search costs at most 24 Riot requests; a repeat within 5 minutes costs none.
- When Riot's budget runs out, users see a wait time instead of a broken page.
- 87 tests on the results app (API, paging, caching, rate limits, map math) and 25 on the home page, run in CI.

## Limits

- The per-second Riot limit is still paced per instance.
- The budget uses a fixed window, so bursts can straddle two windows.
- Map zones are approximations based on turret positions.
- It's waiting on a Riot production key, which raises the limits enough for real traffic.
