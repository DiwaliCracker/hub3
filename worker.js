import puppeteer from "@cloudflare/puppeteer";

export default {
  async fetch(request, env) {
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Content-Type": "application/json"
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }

    let targetUrl = new URL(request.url).searchParams.get("url");
    if (!targetUrl) {
      return new Response(
        JSON.stringify({ success: false, error: "Missing ?url= parameter" }),
        { status: 400, headers: corsHeaders }
      );
    }

    // Convert vifix.site links if used
    if (/^https:\/\/vifix\.site\/hubcloud\/([a-z0-9]+)$/i.test(targetUrl)) {
      const id = targetUrl.split("/").pop();
      targetUrl = `https://hubcloud.one/drive/${id}`;
    }

    let browser;
    try {
      browser = await puppeteer.launch(env.MYBROWSER);
      const page = await browser.newPage();

      await page.setUserAgent(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
      );

      // Navigate to HubCloud drive page
      let response = await page.goto(targetUrl, {
        waitUntil: "domcontentloaded",
        timeout: 25000
      });

      // Fallback to hubcloud.one if hubcloud.mov blocks or fails
      if ((!response || response.status() === 403) && targetUrl.includes("hubcloud.")) {
        const altUrl = targetUrl.replace(/hubcloud\.[a-z]+/i, "hubcloud.one");
        response = await page.goto(altUrl, {
          waitUntil: "domcontentloaded",
          timeout: 25000
        });
      }

      // Wait briefly if a JS redirect or button render occurs
      await page.waitForSelector("#download, a[href*='hubcloud.php']", { timeout: 8000 }).catch(() => {});

      const downloadBtn = await page.$("#download") || await page.$("a[href*='hubcloud.php']");
      if (downloadBtn) {
        await Promise.all([
          page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 20000 }).catch(() => {}),
          downloadBtn.click()
        ]);
      }

      // Extract all links from the second page
      const hrefs = await page.$$eval("a[href]", (anchors) =>
        anchors.map((a) => a.href)
      );

      const servers = [];
      const seen = new Set();
      let linkCounter = 1;

      for (const href of hrefs) {
        if (!href) continue;
        let item = null;

        if (href.includes("pixeldrain")) {
          const directUrl = href.includes("/u/")
            ? `https://pixeldrain.com/api/file/${href.split("/u/").pop()}`
            : href;
          item = { label: "PixelDrain", url: directUrl };
        } else if (
          href.includes("r2.dev") ||
          href.includes("cloudflarestorage.com") ||
          href.includes("workers.dev") ||
          href.includes("googleusercontent.com") ||
          /\.(mkv|mp4|avi|mov|zip)$/i.test(href)
        ) {
          item = { label: `Link ${linkCounter++}`, url: href };
        }

        if (item && !seen.has(item.url)) {
          seen.add(item.url);
          servers.push(item);
        }
      }

      if (servers.length === 0) {
        throw new Error("No direct streaming links found on page");
      }

      return new Response(JSON.stringify({ success: true, servers }), {
        status: 200,
        headers: corsHeaders
      });
    } catch (err) {
      return new Response(
        JSON.stringify({ success: false, error: err.message }),
        { status: 500, headers: corsHeaders }
      );
    } finally {
      if (browser) await browser.close().catch(() => {});
    }
  }
};
