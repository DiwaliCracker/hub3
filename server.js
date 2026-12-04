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

function getPixeldrainProxyUrl(rawHref) {
  try {
    const cleanedHref = rawHref.replace(/([^:]\/)\/+/g, "$1");
    const parsed = new URL(cleanedHref);
    const uMatch = parsed.pathname.match(/\/u\/([A-Za-z0-9_-]+)/);
    const apiMatch = parsed.pathname.match(/\/api\/file\/([A-Za-z0-9_-]+)/);
    const queryId = parsed.searchParams.get("id");
    const fileId = (uMatch && uMatch[1]) || (apiMatch && apiMatch[1]) || queryId;

    if (fileId && fileId.toLowerCase() !== "negn6f") {
      return `https://cdn.pixeldrain.eu.cc/${fileId}`;
    }
  } catch (_) {}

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
      const proxyUrl = getPixeldrainProxyUrl(href);
      if (proxyUrl) {
        item = { label: "PixelDrain", url: proxyUrl };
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
