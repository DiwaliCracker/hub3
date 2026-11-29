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

    if (/^https:\/\/vifix\.site\/hubcloud\/([a-z0-9]+)$/i.test(targetUrl)) {
      const id = targetUrl.split("/").pop();
      targetUrl = `https://hubcloud.one/drive/${id}`;
    }

    let browser;
    try {
      browser = await puppeteer.launch(env.MYBROWSER);
      const page = await browser.newPage();

      await page.setViewport({ width: 1280, height: 800 });
      await page.setUserAgent(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
      );

      await page.goto(targetUrl, {
        waitUntil: "networkidle2",
        timeout: 30000
      });

      // Wait in case a timer or JS challenge renders the download button
      await new Promise((r) => setTimeout(r, 3000));

      // Try clicking #download or any link/button pointing to hubcloud.php / drive / download
      const clicked = await page.evaluate(() => {
        const el =
          document.querySelector("#download") ||
          document.querySelector("a[href*='hubcloud.php']") ||
          Array.from(document.querySelectorAll("a, button")).find((node) =>
            /download|generate|get link/i.test(node.textContent || "")
          );
        if (el) {
          el.click();
          return true;
        }
        return false;
      });

      if (clicked) {
        await Promise.race([
          page.waitForNavigation({ waitUntil: "networkidle2", timeout: 20000 }).catch(() => {}),
          new Promise((r) => setTimeout(r, 4000))
        ]);
      }

      const pageInfo = await page.evaluate(() => ({
        title: document.title,
        currentUrl: location.href,
        links: Array.from(document.querySelectorAll("a[href]")).map((a) => ({
          href: a.href,
          text: (a.textContent || "").trim()
        }))
      }));

      console.log("Page info:", JSON.stringify({
        title: pageInfo.title,
        currentUrl: pageInfo.currentUrl,
        totalLinks: pageInfo.links.length,
        sampleHrefs: pageInfo.links.slice(0, 15).map((x) => x.href)
      }));

      const servers = [];
      const seen = new Set();
      let linkCounter = 1;

      for (const item of pageInfo.links) {
        const href = item.href;
        if (!href || href.startsWith("javascript:") || href.startsWith("#")) continue;

        let entry = null;

        if (href.includes("pixeldrain")) {
          const directUrl = href.includes("/u/")
            ? `https://pixeldrain.com/api/file/${href.split("/u/").pop()}`
            : href;
          entry = { label: "PixelDrain", url: directUrl };
        } else if (
          href.includes("r2.dev") ||
          href.includes("cloudflarestorage.com") ||
          href.includes("workers.dev") ||
          href.includes("googleusercontent.com") ||
          href.includes("hubcloud.php") ||
          /\.(mkv|mp4|avi|mov|zip|m3u8)(\?|$)/i.test(href)
        ) {
          entry = { label: `Link ${linkCounter++}`, url: href };
        }

        if (entry && !seen.has(entry.url)) {
          seen.add(entry.url);
          servers.push(entry);
        }
      }

      if (servers.length === 0) {
        return new Response(
          JSON.stringify({
            success: false,
            error: "No direct streaming links found on page",
            debugTitle: pageInfo.title,
            debugUrl: pageInfo.currentUrl,
            sampleLinks: pageInfo.links.slice(0, 10).map((x) => x.href)
          }),
          { status: 200, headers: corsHeaders }
        );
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
