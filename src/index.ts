export interface Env {
  DEALS: KVNamespace;
  FEEDS?: string; // comma separated RSS/Atom URLs
}

type Deal = {
  title: string;
  url: string;
  price: number;
  currency: string;
  baseline: number;
  discountPct: number;
  score: number;
  seenAt: string;
  source: string;
};

const DEFAULT_FEEDS = [
  "https://www.dealnews.com/rss/",
  "https://slickdeals.net/newsearch.php?mode=frontpage&searcharea=deals&searchin=first&rss=1",
];

const PRICE_RE = /(?:[$€£]|USD|EUR|GBP)\s?([0-9]{1,6}(?:[.,][0-9]{2})?)|([0-9]{1,6}(?:[.,][0-9]{2})?)\s?(?:USD|EUR|GBP|dollars?)/;

function parsePrice(text: string): number | null {
  const m = PRICE_RE.exec(text);
  if (!m) return null;
  const raw = (m[1] ?? m[2] ?? "").replace(",", ".");
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function tag(block: string, name: string): string | null {
  const m = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, "i").exec(block);
  if (!m) return null;
  return m[1].replace(/<!\[CDATA\[|\]\]>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function entries(xml: string): string[] {
  const items = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? [];
  const atom = xml.match(/<entry\b[\s\S]*?<\/entry>/gi) ?? [];
  return [...items, ...atom];
}

async function readFeed(feed: string): Promise<Deal[]> {
  const res = await fetch(feed, { headers: { "user-agent": "flash-deals/0.1 (+https://github.com/lvluu/flash-deals)" } });
  if (!res.ok) return [];
  const xml = await res.text();
  const out: Deal[] = [];
  for (const block of entries(xml).slice(0, 60)) {
    const title = tag(block, "title");
    const link = tag(block, "link") ?? tag(block, "guid");
    const desc = tag(block, "description") ?? tag(block, "summary") ?? "";
    if (!title || !link) continue;
    const price = parsePrice(title) ?? parsePrice(desc);
    if (price === null) continue;
    out.push({
      title,
      url: link.startsWith("http") ? link : new URL(link, feed).toString(),
      price,
      currency: /\$|USD/.test(title + desc) ? "USD" : "USD",
      baseline: price,
      discountPct: 0,
      score: 0,
      seenAt: new Date().toISOString(),
      source: new URL(feed).hostname,
    });
  }
  return out;
}

async function score(env: Env, deals: Deal[]): Promise<Deal[]> {
  const out: Deal[] = [];
  for (const d of deals) {
    const key = `p:${d.source}:${d.title.slice(0, 80)}`;
    const prevRaw = await env.DEALS.get(key);
    const prev = prevRaw ? (JSON.parse(prevRaw) as { min: number; max: number; n: number }) : null;
    const baseline = prev ? Math.max(prev.max, d.price) : d.price;
    const discountPct = baseline > 0 ? Math.max(0, ((baseline - d.price) / baseline) * 100) : 0;
    await env.DEALS.put(
      key,
      JSON.stringify({
        min: prev ? Math.min(prev.min, d.price) : d.price,
        max: Math.max(prev ? prev.max : d.price, d.price),
        n: (prev?.n ?? 0) + 1,
      }),
      { expirationTtl: 60 * 60 * 24 * 45 },
    );
    out.push({ ...d, baseline, discountPct: Math.round(discountPct * 10) / 10, score: Math.round(discountPct * 10) / 10 });
  }
  return out.sort((a, b) => b.score - a.score || a.price - b.price);
}

async function collect(env: Env): Promise<Deal[]> {
  const feeds = (env.FEEDS ?? DEFAULT_FEEDS.join(",")).split(",").map((f) => f.trim()).filter(Boolean);
  const batches = await Promise.all(feeds.map((f) => readFeed(f).catch(() => [])));
  return score(env, batches.flat());
}

const page = (deals: Deal[]) => `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>best flash deals</title>
<style>
 :root{color-scheme:light dark;--bg:#fbfbfc;--fg:#16181d;--muted:#5b6070;--card:#fff;--line:#e3e6ec;--accent:#0b6bff}
 @media (prefers-color-scheme:dark){:root{--bg:#0f1115;--fg:#e8eaf0;--muted:#9aa1b1;--card:#171a21;--line:#262b35;--accent:#6ea8ff}}
 body{margin:0;padding:20px 16px 40px;background:var(--bg);color:var(--fg);font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
 h1{font-size:1.3rem;margin:0 0 4px}p.sub{color:var(--muted);margin:0 0 18px;font-size:.9rem}
 li{list-style:none;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px 14px;margin:0 0 10px}
 a{color:inherit;text-decoration:none}b{color:var(--accent)}
 .meta{color:var(--muted);font-size:.85rem;margin-top:4px}
 ul{padding:0;margin:0;max-width:720px}
</style>
<h1>Best flash deals</h1>
<p class="sub">Scored against each item's own price history. Updated on request.</p>
<ul>${deals
  .slice(0, 25)
  .map(
    (d) =>
      `<li><a href="${d.url}" rel="nofollow noopener"><b>${d.discountPct.toFixed(1)}% off</b> — ${d.title}</a><div class="meta">$${d.price.toFixed(2)} · baseline $${d.baseline.toFixed(2)} · ${d.source}</div></li>`,
  )
  .join("")}</ul>`;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") return new Response("ok");
    const deals = await collect(env);
    if (url.pathname === "/deals.json") {
      return Response.json({ count: deals.length, deals: deals.slice(0, 50) });
    }
    return new Response(page(deals), { headers: { "content-type": "text/html; charset=utf-8" } });
  },
};
