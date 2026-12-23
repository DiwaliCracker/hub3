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

function normalizeFuckingFastUrl(rawPath, origin = "https://fuckingfast.net") {
  if (!rawPath) return null;

  const cleaned = rawPath
    .trim()
    .replace(/\\+/g, "/")
    .replace(/&amp;/g, "&")
    .replace(/\/{2,}/g, "/");

  if (!cleaned) return null;

  if (/^https?:\/\//i.test(cleaned)) {
    return cleaned.replace(/([^:]\/)\/+/g, "$1");
  }

  const withLeadingSlash = cleaned.startsWith("/") ? cleaned : `/${cleaned}`;
  return `${origin}${withLeadingSlash}`;
}

function parseFuckingFastServers(html, baseUrl = "https://fuckingfast.net") {
  const $ = cheerio.load(html);
  const origin = (() => {
    try {
      return new URL(baseUrl).origin;
    } catch (_) {
      return "https://fuckingfast.net";
    }
  })();

  const rawUrls = [];
  const seen = new Set();

  const pushUrl = (candidate, prioritizeFront = false) => {
    const normalized = normalizeFuckingFastUrl(candidate, origin);
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    if (prioritizeFront) {
      rawUrls.unshift(normalized);
    } else {
      rawUrls.push(normalized);
    }
  };

  $("[hx-get]").each((_, el) => {
    const hxGet = ($(el).attr("hx-get") || "").trim();
    if (!hxGet) return;
    const isMainDownload =
      /\/download\?/i.test(hxGet) && !/alt=true/i.test(hxGet);
    pushUrl(hxGet, isMainDownload);
  });

  $("[onclick]").each((_, el) => {
    const onclick = $(el).attr("onclick") || "";
    const match = onclick.match(/copyDownloadLink\s*\(\s*['"]([^'"]+)['"]\s*\)/i);
    if (match && match[1]) {
      const isMainDownload =
        /\/download\?/i.test(match[1]) && !/alt=true/i.test(match[1]);
      pushUrl(match[1], isMainDownload);
    }
  });

  const regexMatches = html.match(
    /(?:\\?\/[A-Za-z0-9_-]+(?:\\?\/(?:download|preview)\?[^"'\\\s<>)]+))/gi
  );
  if (regexMatches) {
    for (const match of regexMatches) {
      const isMainDownload =
        /\/download\?/i.test(match) && !/alt=true/i.test(match);
      pushUrl(match, isMainDownload);
    }
  }

  return rawUrls.map((url, index) => ({
    label: `Link ${index + 1}`,
    url
  }));
}

function extractGoogleUserContentUrl(rawUrl) {
  if (!rawUrl) return null;

  const cleaned = rawUrl
    .trim()
    .replace(/\\+/g, "")
    .replace(/&amp;/g, "&");

  try {
    const parsed = new URL(cleaned);
    const wrapped = parsed.searchParams.get("link");
    if (wrapped) {
      const decoded = decodeURIComponent(wrapped);
      if (decoded.includes("googleusercontent.com")) {
        return decoded;
      }
    }
    if (parsed.hostname.includes("googleusercontent.com")) {
      return parsed.toString();
    }
  } catch (_) {}

  const directMatch = cleaned.match(
    /https?:\/\/[a-z0-9.-]*googleusercontent\.com\/[^\s"'<>\\]+/i
  );
  if (directMatch) {
    return directMatch[0];
  }

  return null;
}

function formatPixeldrainDisplayUrl(rawUrl) {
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
    return `https://cdn.pixeldrain.eu.cc/${match[1]}`;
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

      const formatted = formatPixeldrainDisplayUrl(resolved);
      if (formatted) {
        candidateUrls.push(formatted);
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
      const formatted = formatPixeldrainDisplayUrl(rawMatch);
      if (formatted) {
        return { directUrl: formatted, subpages };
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
      const finalFormatted = formatPixeldrainDisplayUrl(subPage.finalUrl);
      if (finalFormatted) {
        return finalFormatted;
      }
    } catch (_) {}
  }

  return null;
}

async function resolveRedirectGoogleUrl(redirectUrl, referer = "", cookie = "") {
  const immediate = extractGoogleUserContentUrl(redirectUrl);
  if (immediate) return immediate;

  try {
    const res = await fetch(redirectUrl, {
      headers: {
        ...DEFAULT_HEADERS,
        ...(referer ? { Referer: referer } : {}),
        ...(cookie ? { Cookie: cookie } : {})
      },
      redirect: "follow"
    });

    const fromFinalUrl = extractGoogleUserContentUrl(res.url);
    if (fromFinalUrl) return fromFinalUrl;

    const locationHeader = res.headers.get("location");
    const fromLocation = extractGoogleUserContentUrl(locationHeader);
    if (fromLocation) return fromLocation;

    const html = await res.text();
    const fromHtml = extractGoogleUserContentUrl(html);
    if (fromHtml) return fromHtml;

    const $ = cheerio.load(html);
    let foundFromDom = null;
    $("*").each((_, el) => {
      if (foundFromDom) return;
      const attrs = ["href", "data-href", "data-url", "data-link", "src", "value"];
      for (const attr of attrs) {
        const val = ($(el).attr(attr) || "").trim();
        const extracted = extractGoogleUserContentUrl(val);
        if (extracted) {
          foundFromDom = extracted;
          break;
        }
      }
    });

    return foundFromDom;
  } catch (_) {
    return null;
  }
}

async function parseDirectServers(html, pageUrl = "", cookie = "") {
  const $ = cheerio.load(html);
  const servers = [];
  const seen = new Set();
  let linkCounter = 1;

  const rawEntries = [];
  $("a[href]").each((_, el) => {
    const href = ($(el).attr("href") || "").trim();
    if (!href || href.startsWith("#") || href.startsWith("javascript:")) return;

    let resolvedHref = href;
    if (pageUrl && href.startsWith("/")) {
      try {
        resolvedHref = new URL(href, pageUrl).toString();
      } catch (_) {}
    }

    rawEntries.push(resolvedHref);
  });

  for (const href of rawEntries) {
    let item = null;

    if (href.includes("pixeldrain")) {
      const pdUrl = formatPixeldrainDisplayUrl(href);
      if (pdUrl) {
        item = { label: "PixelDrain", url: pdUrl };
      }
    } else if (href.includes("pixel.hubcloud") || href.includes("dl.php")) {
      const resolvedGoogleUrl = await resolveRedirectGoogleUrl(href, pageUrl, cookie);
      if (resolvedGoogleUrl) {
        item = { label: `Link ${linkCounter++}`, url: resolvedGoogleUrl };
      }
    } else if (href.includes("googleusercontent.com")) {
      const cleanGoogleUrl = extractGoogleUserContentUrl(href) || href;
      item = { label: `Link ${linkCounter++}`, url: cleanGoogleUrl };
    } else if (
      href.includes("r2.dev") ||
      href.includes("cloudflarestorage.com") ||
      href.includes("workers.dev") ||
      href.includes("hubcloud.php") ||
      /\.(mkv|mp4|avi|mov|zip|m3u8)(\?|$)/i.test(href)
    ) {
      item = { label: `Link ${linkCounter++}`, url: href };
    }

    if (item && !seen.has(item.url)) {
      seen.add(item.url);
      servers.push(item);
    }
  }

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
    let parsedTarget = null;
    try {
      parsedTarget = new URL(targetUrl);
    } catch (_) {}

    if (parsedTarget && /(^|\.)fuckingfast\.net$/i.test(parsedTarget.hostname)) {
      const ffUrl = parsedTarget.toString();
      let ffPage = await fetchHtml(ffUrl, `${parsedTarget.origin}/`);

      // Retry once with a minimal Accept header in case WAF differs
      if (!ffPage.ok && ffPage.status === 403) {
        const retryRes = await fetch(ffUrl, {
          headers: {
            "User-Agent": DEFAULT_HEADERS["User-Agent"],
            Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9",
            Referer: ffUrl
          },
          redirect: "follow"
        });
        ffPage = {
          ok: retryRes.ok,
          status: retryRes.status,
          html: await retryRes.text(),
          finalUrl: retryRes.url || ffUrl,
          cookie: extractCookies(retryRes)
        };
      }

      if (!ffPage.ok) {
        return res.status(ffPage.status === 403 ? 403 : 502).json({
          success: false,
          error: `FuckingFast page HTTP ${ffPage.status}`,
          blockedByHost: ffPage.status === 403
        });
      }

      const servers = parseFuckingFastServers(ffPage.html, ffPage.finalUrl);
      if (!servers.length) {
        return res.status(404).json({
          success: false,
          error: "No FuckingFast download links found"
        });
      }

      return res.json({ success: true, servers });
    }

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

    const servers = await parseDirectServers(
      secondPage.html,
      secondPage.finalUrl,
      secondPage.cookie
    );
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
