// 商品紀錄與比價：自動查價代理
// 瀏覽器直接連飛比會被 CORS 擋下，改由這個 Edge Function 代查
// 飛比搜尋頁並解析商品/價格/商店，回傳 JSON 給前端判斷最低價。
// 只接受查詢字串、只連 feebee.com.tw，不存任何資料。

const cors = {
  "Access-Control-Allow-Origin": "https://austing2021-debug.github.io",
  "Access-Control-Allow-Headers":
    "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

function decodeEntities(s: string) {
  return s
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ");
}
function stripTags(s: string) {
  return decodeEntities(s.replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

type Offer = { source: string; title: string; price: number; url: string };

// 解析 JSON-LD 結構化資料（若有每筆商品）
function parseJsonLd(html: string, offers: Offer[]) {
  const blocks = html.match(
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
  ) || [];
  for (const block of blocks) {
    const text = block.replace(/<[^>]+>/g, "");
    try {
      const data = JSON.parse(text);
      const walk = (node: unknown) => {
        if (!node || typeof node !== "object") return;
        const o = node as Record<string, unknown>;
        const name = typeof o.name === "string" ? o.name : "";
        const rawOffers = Array.isArray(o.offers) ? o.offers : [o.offers];
        for (const off of rawOffers) {
          if (!off || typeof off !== "object") continue;
          const oo = off as Record<string, unknown>;
          const price = Number(oo.price);
          if (name && price > 0) {
            offers.push({
              source: "飛比比價",
              title: name,
              price,
              url: typeof oo.url === "string" ? oo.url : "",
            });
          }
        }
        Object.values(o).forEach(walk);
      };
      walk(data);
    } catch { /* 不是合法 JSON 就跳過 */ }
  }
}

// 解析飛比轉址連結（/rd/...）：標題連結後接價格與商店
function parseRdLinks(html: string, offers: Offer[]) {
  const anchorRe =
    /<a\b[^>]*href=["']([^"']*\/rd\/[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const anchors: { href: string; title: string; end: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = anchorRe.exec(html)) !== null) {
    const title = stripTags(m[2]);
    if (title.length >= 4 && !/前往購買|找同款/.test(title)) {
      anchors.push({ href: decodeEntities(m[1]), title, end: anchorRe.lastIndex });
    }
  }
  const seen = new Set<string>();
  anchors.forEach((a, i) => {
    if (seen.has(a.href)) return;
    seen.add(a.href);
    const segEnd = i + 1 < anchors.length
      ? Math.min(anchors[i + 1].end, a.end + 6000)
      : a.end + 6000;
    const segment = html.slice(a.end, segEnd);
    const text = stripTags(segment);
    const priceMatch = text.match(/\$\s*([\d,]+)/);
    if (!priceMatch) return;
    const price = Number(priceMatch[1].replace(/,/g, ""));
    if (!(price > 0)) return;
    const altMatch = segment.match(/<img[^>]*alt=["']([^"']{2,40})["']/i);
    const shop = altMatch && !/飛比/.test(altMatch[1])
      ? altMatch[1].replace(/^在飛比找|優惠.*$/g, "").trim()
      : "";
    offers.push({
      source: shop ? "飛比・" + shop : "飛比比價",
      title: a.title,
      price,
      url: a.href.startsWith("http") ? a.href : "https://feebee.com.tw" + a.href,
    });
  });
}

// 解析飛比商品群組：itemprop name + lowPrice（飛比彙整的最低價）
function parseItemprop(html: string, offers: Offer[], pageUrl: string) {
  const re =
    /itemprop=["']name["'][^>]*>([^<]{4,120})<\/span>[\s\S]{0,600}?itemprop=["']lowPrice["'][^>]*>([\d,]+)</gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const price = Number(m[2].replace(/,/g, ""));
    if (!(price > 0)) continue;
    offers.push({
      source: "飛比比價最低價",
      title: decodeEntities(m[1]).trim(),
      price,
      url: pageUrl,
    });
  }
}

async function searchFeebee(query: string) {
  const url = "https://feebee.com.tw/s/" + encodeURIComponent(query) + "/";
  const res = await fetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
        "(KHTML, like Gecko) Chrome/126.0 Safari/537.36",
      "Accept-Language": "zh-TW,zh;q=0.9",
    },
  });
  const html = await res.text();
  const offers: Offer[] = [];
  parseJsonLd(html, offers);
  parseRdLinks(html, offers);
  parseItemprop(html, offers, url);
  const seen = new Set<string>();
  const deduped = offers.filter((o) => {
    const key = o.title + "|" + o.price;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 30);
  const titleMatch = html.match(/<title[^>]*>([^<]*)<\/title>/i);
  return {
    offers: deduped,
    debug: {
      status: res.status,
      htmlLength: html.length,
      pageTitle: titleMatch ? titleMatch[1].trim().slice(0, 80) : "",
      rdLinks: (html.match(/\/rd\//g) || []).length,
      ldJson: (html.match(/ld\+json/g) || []).length,
      dollarPrices: (html.match(/\$\s*[\d,]+/g) || []).length,
      nameMarks: (html.match(/itemprop=["']name["']/g) || []).length,
      lowPriceMarks: (html.match(/itemprop=["']lowPrice["']/g) || []).length,
      parsed: offers.length,
      sample: (() => {
        const i = html.indexOf('itemprop="name"');
        const j = html.search(/\$\s*[\d,]+/);
        const a = i < 0 ? "" : html.slice(Math.max(0, i - 500), i + 1500);
        const b = j < 0 ? "" : html.slice(Math.max(0, j - 800), j + 500);
        return (a + " ||| " + b).replace(/[A-Za-z0-9_-]{40,}/g, "TOKEN");
      })(),
    },
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  let queries: string[] = [];
  try {
    const body = await req.json();
    queries = (Array.isArray(body.queries) ? body.queries : [body.q])
      .map((q: unknown) => String(q || "").trim())
      .filter((q: string) => q.length >= 2 && q.length <= 60)
      .slice(0, 2);
  } catch { /* 用空查詢處理 */ }
  if (!queries.length) return json({ error: "no query" }, 400);
  const results = await Promise.all(queries.map(async (q) => {
    try {
      const r = await searchFeebee(q);
      return { query: q, offers: r.offers, debug: r.debug };
    } catch (e) {
      return { query: q, offers: [], error: String(e), debug: null };
    }
  }));
  const offers = results.flatMap((r) => r.offers);
  return json({
    offers,
    diag: results.map((r) => ({
      query: r.query,
      count: r.offers.length,
      error: r.error || null,
      debug: r.debug || null,
    })),
  });
});
