# flash-deals

A Cloudflare Worker that reads flash-sale feeds, scores every deal against that item's own price history, and serves the best ones as JSON (`/deals.json`) and a phone-sized page (`/`).

## How the score works

Each item keeps a rolling `{min,max,n}` in Workers KV under `p:<source>:<title>`. A deal's baseline is the highest price seen so far, so `discountPct = (baseline - price) / baseline`. Items with no history score 0 rather than a fake discount.

## Endpoints

- `GET /` — top 25 deals, plain HTML, dark/light aware
- `GET /deals.json` — top 50 deals with title, url, price, baseline, discountPct, source
- `GET /health` — `ok`

## Run it

```sh
bun install
bunx wrangler kv namespace create DEALS   # put the id in wrangler.toml
bunx wrangler dev
bunx wrangler deploy
```

Feeds come from the `FEEDS` var (comma separated RSS/Atom); the defaults are DealNews and Slickdeals front pages.

## Known limits

- Price parsing is regex-based on feed titles/descriptions, so a feed that hides the price in an image is skipped.
- Baselines are per-worker KV; deleting the namespace resets every history.
