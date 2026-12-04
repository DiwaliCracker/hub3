const express = require("express");
const cheerio = require("cheerio");

const app = express();
const PORT = process.env.PORT || 3000;

app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

const DEFAULT_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9"
};

function extractCookies(response) {
  const rawCookies =
    typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : response.headers.get("set-cookie")
      ? [response.headers.get("set-cookie")]
      : [];

  return rawCookies
    .flatMap((header) => header.split(/,(?=\s*[^;]+=[^;]+)/))
    .map((cookie) => cookie.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

async function fetchHtml(url, referer = "", cookie = "") {
  const headers = { ...DEFAULT_HEADERS };
  if (referer) headers.Referer = referer;
  if (cookie) headers.Cookie = cookie;

  const res = await fetch(url, { headers, redirect: "follow" });
  const updatedCookie = extractCookies(res) || cookie;
  const html = await res.text();

  return {
    ok: res.ok,
    status: res.status,
    html,
    finalUrl: res.url || url,
    cookie: updatedCookie
  };
}

function normalizePixeldrainUrl(rawUrl) {
  if (!rawUrl) return null;
  const cleaned = rawUrl
    .trim()
    .replace(/\\+/g, "")
    .replace(/&amp;/g, "&")
    .replace(/([^:]\/)\/+/g, "$1");

  const match = cleaned.match(
    /https?:\/\/(?:[a-z0-9-]+\.)*pixeldrain\.[a-z.]+\/(?:u|api\/file)\/([A-Za-z0-9_-]+)/i
  );

  if (match && match[1] && match[1].toLowerCase() !== "negn6f") {
    const hostMatch = cleaned.match(/https?:\/\/(?:[a-z0-9-]+\.)*pixeldrain\.[a-z.]+/i);
    const baseHost = hostMatch ? hostMatch[0] : "https://pixeldrain.dev";
    return `${baseHost}/u/${match[1]}`;
  }

  return null;
}

function findPixeldrainInHtml(html, baseUrl = "") {
  const $ = cheerio.load(html);
  const candidateUrls = [];
  const subpages = [];

  $("*").each((_, el) => {
    const attrs = ["href", "data-href", "data-url", "data-link", "src", "value"];
    for (const attr of attrs) {
      const val = ($(el).attr(attr) || "").trim();
      if (!val || val.startsWith("#") || val.startsWith("javascript:")) continue;

      let resolved = val;
      if (baseUrl && val.startsWith("/")) {
        try {
          resolved = new URL(val, baseUrl).toString();
        } catch (_) {}
      }

      const normalized = normalizePixeldrainUrl(resolved);
      if (normalized) {
        candidateUrls.push(normalized);
      } else if (/pixeldrain/i.test(resolved)) {
        subpages.push(resolved);
      }
    }
  });

  if (candidateUrls.length > 0) {
    return { directUrl: candidateUrls[0], subpages };
  }

  const regexMatches = html.match(
    /https?:\/\/(?:[a-z0-9-]+\.)*pixeldrain\.[a-z.]+\/(?:u|api\/file)\/[A-Za-z0-9_-]+/gi
  );

  if (regexMatches) {
    for (const rawMatch of regexMatches) {
      const normalized = normalizePixeldrainUrl(rawMatch);
      if (normalized) {
        return { directUrl: normalized, subpages };
      }
    }
  }

  return { directUrl: null, subpages };
}

async function resolvePixeldrainUrl(html, pageUrl, cookie) {
  const initial = findPixeldrainInHtml(html, pageUrl);
  if (initial.directUrl) {
    return initial.directUrl;
  }

  for (const subUrl of initial.subpages.slice(0, 3)) {
    try {
      const subPage = await fetchHtml(subUrl, pageUrl, cookie);
      if (!subPage.ok) continue;
      const found = findPixeldrainInHtml(subPage.html, subPage.finalUrl);
      if (found.directUrl) {
        return found.directUrl;
      }
      const finalNormalized = normalizePixeldrainUrl(subPage.finalUrl);
      if (finalNormalized) {
        return finalNormalized;
      }
    } catch (_) {}
  }

  return null;
}

function parseDirectServers(html) {
  const $ = cheerio.load(html);
  const servers = [];
  const seen = new Set();
  let linkCounter = 1;

  $("a[href]").each((_, el) => {
    const href = ($(el).attr("href") || "").trim();
    if (!href || href.startsWith("#") || href.startsWith("javascript:")) return;

    let item = null;

    if (href.includes("pixeldrain")) {
      const pdUrl = normalizePixeldrainUrl(href) || href;
      if (!/\/(?:u|api\/file)\/negn6f(?:$|[/?#])/i.test(pdUrl)) {
        item = { label: "PixelDrain", url: pdUrl };
      }
    } else if (
      href.includes("r2.dev") ||
      href.includes("cloudflarestorage.com") ||
      href.includes("workers.dev") ||
      href.includes("googleusercontent.com") ||
      href.includes("hubcloud.php") ||
      /\.(mkv|mp4|avi|mov|zip|m3u8)(\?|$)/i.test(href)
    ) {
      item = { label: `Link ${linkCounter++}`, url: href };
    }

    if (item && !seen.has(item.url)) {
      seen.add(item.url);
      servers.push(item);
    }
  });

  return servers;
}

app.get("/", async (req, res) => {
  let targetUrl = (req.query.url || "").trim();

  if (!targetUrl) {
    return res.status(400).json({
      success: false,
      error: "Missing ?url= query parameter"
    });
  }

  try {
    if (/^https:\/\/vifix\.site\/hubcloud\/([a-z0-9]+)$/i.test(targetUrl)) {
      const id = targetUrl.split("/").pop();
      targetUrl = `https://hubcloud.one/drive/${id}`;
    }

    const candidates = [targetUrl];
    try {
      const parsed = new URL(targetUrl);
      if (/^hubcloud\.[a-z]+$/i.test(parsed.hostname)) {
        const alt = new URL(targetUrl);
        alt.hostname = "hubcloud.one";
        candidates.push(alt.toString());
      }
    } catch (_) {}

    let firstPage = null;
    let activeUrl = targetUrl;

    for (const candidate of candidates) {
      const attempt = await fetchHtml(candidate);
      firstPage = attempt;
      if (attempt.ok) {
        activeUrl = attempt.finalUrl;
        break;
      }
    }

    if (!firstPage || !firstPage.ok) {
      return res.status(502).json({
        success: false,
        error: `Initial page HTTP ${firstPage ? firstPage.status : "unknown"}`
      });
    }

    const $first = cheerio.load(firstPage.html);
    let downloadHref =
      $first("a#download").attr("href") ||
      $first("a[href*='hubcloud.php']").attr("href");

    if (!downloadHref) {
      return res.status(404).json({
        success: false,
        error: "Download redirect link (#download) not found"
      });
    }

    if (downloadHref.startsWith("/")) {
      const origin = new URL(activeUrl).origin;
      downloadHref = `${origin}${downloadHref}`;
    }

    const secondPage = await fetchHtml(downloadHref, activeUrl, firstPage.cookie);
    if (!secondPage.ok) {
      return res.status(502).json({
        success: false,
        error: `Second page HTTP ${secondPage.status}`
      });
    }

    const servers = parseDirectServers(secondPage.html);
    const hasPixeldrain = servers.some((s) => s.label === "PixelDrain");

    if (!hasPixeldrain) {
      const recoveredPixeldrain = await resolvePixeldrainUrl(
        secondPage.html,
        secondPage.finalUrl,
        secondPage.cookie
      );
      if (recoveredPixeldrain && !servers.some((s) => s.url === recoveredPixeldrain)) {
        servers.push({ label: "PixelDrain", url: recoveredPixeldrain });
      }
    }

    if (!servers.length) {
      return res.status(404).json({
        success: false,
        error: "No direct streaming links found"
      });
    }

    return res.json({ success: true, servers });
  } catch (err) {
    return res.status(500).json({
      success: false,
      error: err.message || "Unexpected server error"
    });
  }
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
