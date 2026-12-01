
import * as cheerio from "cheerio";
import * as ipaddr from "ipaddr.js";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { z } from "zod";

const WebsiteUrlSchema = z.string().url();

const MAX_HTML_SIZE = 2 * 1024 * 1024;
const MAX_TEXT_LENGTH = 12000;
const MAX_REDIRECTS = 3;
const REQUEST_TIMEOUT = 10000;

function isPublicIp(address: string): boolean {
  try {
    const parsed = ipaddr.parse(address);
    return parsed.range() === "unicast";
  } catch {
    return false;
  }
}

async function validateWebsiteUrl(input: string): Promise<URL> {
  const result = WebsiteUrlSchema.safeParse(input.trim());

  if (!result.success) {
    throw new Error("Please provide a valid website URL.");
  }

  const url = new URL(result.data);

  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("Only HTTP and HTTPS are supported.");
  }

  if (url.username || url.password) {
    throw new Error("URL credentials are not allowed.");
  }

  if (url.port && !["80", "443"].includes(url.port)) {
    throw new Error("Unsupported website port.");
  }

  const hostname = url.hostname
    .replace(/^\[|\]$/g, "")
    .toLowerCase();

  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    throw new Error("Local and internal addresses are not allowed.");
  }

  if (isIP(hostname)) {
    if (!isPublicIp(hostname)) {
      throw new Error("Private IP addresses are not allowed.");
    }
  } else {
    let addresses;

    try {
      addresses = await lookup(hostname, {
        all: true,
        verbatim: true,
      });
    } catch {
      throw new Error("Unable to resolve this website.");
    }

    if (
      addresses.length === 0 ||
      addresses.some((entry) => !isPublicIp(entry.address))
    ) {
      throw new Error("Website resolves to an unsafe IP address.");
    }
  }

  return url;
}

async function fetchWebsite(
  initialUrl: string
): Promise<{ html: string; finalUrl: string }> {
  let currentUrl = initialUrl;

  for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect++) {
    const safeUrl = await validateWebsiteUrl(currentUrl);

    const response = await fetch(safeUrl, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT),
      headers: {
        "User-Agent": "FounderSignal/1.0",
        Accept: "text/html,application/xhtml+xml",
      },
    });

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");

      if (!location) {
        throw new Error("Invalid website redirect.");
      }

      if (redirect === MAX_REDIRECTS) {
        throw new Error("Too many redirects.");
      }

      currentUrl = new URL(location, safeUrl).toString();
      continue;
    }

    if (!response.ok) {
      throw new Error(`Website returned HTTP ${response.status}.`);
    }

    const contentType = response.headers.get("content-type") || "";

    if (
      !contentType.includes("text/html") &&
      !contentType.includes("application/xhtml+xml")
    ) {
      throw new Error("URL does not return an HTML page.");
    }

    const declaredSize = Number(
      response.headers.get("content-length") || 0
    );

    if (declaredSize > MAX_HTML_SIZE) {
      throw new Error("Website content is too large.");
    }

    if (!response.body) {
      throw new Error("Website returned an empty response.");
    }

    const reader = response.body.getReader();
   const decoder = new TextDecoder("utf-8");
    let html = "";
    let totalSize = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();

        if (done) break;

        totalSize += value.byteLength;

        if (totalSize > MAX_HTML_SIZE) {
          await reader.cancel();
          throw new Error("Website content exceeds the size limit.");
        }

        html += decoder.decode(value, { stream: true });
      }

      html += decoder.decode();
    } finally {
      reader.releaseLock();
    }

    return {
      html,
      finalUrl: safeUrl.toString(),
    };
  }

  throw new Error("Unable to fetch website.");
}

function uniqueTexts(values: string[]): string[] {
  const seen = new Set<string>();

  return values.filter((value) => {
    const normalized = value
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();

    if (!normalized || seen.has(normalized)) {
      return false;
    }

    seen.add(normalized);
    return true;
  });
}

function parseWebsite(html: string, sourceUrl: string) {
 const $ = cheerio.load(html, {}, false);

  const title = $("title").first().text().trim();

  const siteName =
    $('meta[property="og:site_name"]')
      .attr("content")
      ?.trim() || "";

  const description =
    $('meta[name="description"]').attr("content")?.trim() ||
    $('meta[property="og:description"]').attr("content")?.trim() ||
    "";

  const fallbackCompanyName = title
    .replace(/\s*[|–—-]\s*.*$/, "")
    .trim();

  const companyName =
    siteName || fallbackCompanyName || "Unknown company";

  $("script, style, noscript, svg, iframe, nav, footer, header").remove();
  const headings = uniqueTexts(
    $("h1, h2, h3")
      .map((_, element) => $(element).text().trim())
      .get()
      .filter(Boolean)
  ).slice(0, 20);

  const paragraphs = uniqueTexts(
    $("main p, article p, p")
      .map((_, element) => $(element).text().trim())
      .get()
      .filter((text) => text.length > 40)
  ).slice(0, 40);

  const bodyText = $("body")
    .text()
    .replace(/\s+/g, " ")
    .trim();

  const combinedText = [...headings, ...paragraphs].join("\n");

  const extractedText = (
    combinedText.length > 200 ? combinedText : bodyText
  ).slice(0, MAX_TEXT_LENGTH);

  if (extractedText.length < 80) {
    throw new Error(
      "Not enough readable information found on this website."
    );
  }

  return {
    companyName,
    title,
    description,
    headings,
    content: extractedText,
    sourceUrl,
  };
}

export async function extractCompanyWebsite(input: string) {
  const initialUrl = await validateWebsiteUrl(input);

  const { html, finalUrl } = await fetchWebsite(
    initialUrl.toString()
  );

  return parseWebsite(html, finalUrl);
}
