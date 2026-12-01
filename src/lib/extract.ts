
import * as cheerio from "cheerio";
import * as ipaddr from "ipaddr.js";
import type { LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import { get as httpGet } from "node:http";
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import { get as httpsGet } from "node:https";
import { isIP } from "node:net";
import type { LookupFunction } from "node:net";
import { z } from "zod";

const WebsiteUrlSchema = z.string().url();

const MAX_HTML_SIZE = 2 * 1024 * 1024;
const MAX_TEXT_LENGTH = 12000;
const MAX_REDIRECTS = 3;
const REQUEST_TIMEOUT = 10000;

type ResolvedAddress = LookupAddress;

type ValidatedWebsiteUrl = {
  url: URL;
  address: string;
  family: 4 | 6;
};

type WebsiteResponse = {
  statusCode: number;
  headers: IncomingHttpHeaders;
  body: AsyncIterable<Uint8Array>;
  discard?: () => void;
};

type WebsiteDependencies = {
  resolveHost: (hostname: string) => Promise<ResolvedAddress[]>;
  request: (target: ValidatedWebsiteUrl) => Promise<WebsiteResponse>;
};

const resolveHost = (hostname: string) =>
  lookup(hostname, { all: true, verbatim: true });

function isPublicIp(address: string): boolean {
  try {
    const parsed = ipaddr.parse(address);
    return parsed.range() === "unicast";
  } catch {
    return false;
  }
}

function getHostname(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
}

export function createPinnedLookup(
  address: string,
  family: 4 | 6
): LookupFunction {
  return (_hostname, lookupOptions, callback) => {
    if (lookupOptions.all) {
      callback(null, [{ address, family }]);
    } else {
      callback(null, address, family);
    }
  };
}

export async function validateWebsiteUrl(
  input: string,
  resolve: WebsiteDependencies["resolveHost"] = resolveHost
): Promise<ValidatedWebsiteUrl> {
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

  const hostname = getHostname(url);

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
      throw new Error("Website resolves to a private, reserved, or non-public IP address.");
    }
    return {
      url,
      address: hostname,
      family: isIP(hostname) as 4 | 6,
    };
  }

  let addresses: ResolvedAddress[];

  try {
    addresses = await resolve(hostname);
  } catch {
    throw new Error("Unable to resolve this website.");
  }

  const uniqueAddresses = [
    ...new Map(addresses.map((entry) => [entry.address, entry])).values(),
  ];

  if (
    uniqueAddresses.length === 0 ||
    uniqueAddresses.some(
      (entry) =>
        !isPublicIp(entry.address) ||
        ![4, 6].includes(entry.family) ||
        isIP(entry.address) !== entry.family
    )
  ) {
    throw new Error("Website resolves to an unsafe or ambiguous IP address.");
  }

  const destination = uniqueAddresses[0];

  return {
    url,
    address: destination.address,
    family: destination.family as 4 | 6,
  };
}

function requestPinnedWebsite(
  target: ValidatedWebsiteUrl
): Promise<WebsiteResponse> {
  const { url, address, family } = target;
  const hostname = getHostname(url);
  const options = {
    hostname,
    port: url.port || undefined,
    path: `${url.pathname}${url.search}`,
    method: "GET",
    agent: false as const,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT),
    headers: {
      "User-Agent": "FounderSignal/1.0",
      Accept: "text/html,application/xhtml+xml",
    },
    lookup: createPinnedLookup(address, family),
    ...(url.protocol === "https:" && isIP(hostname) === 0
      ? { servername: hostname }
      : {}),
  };
  const request = url.protocol === "https:" ? httpsGet : httpGet;

  return new Promise((resolve, reject) => {
    const clientRequest = request(options, (response: IncomingMessage) => {
      resolve({
        statusCode: response.statusCode ?? 0,
        headers: response.headers,
        body: response,
        discard: () => response.destroy(),
      });
    });

    clientRequest.once("error", reject);
  });
}

export async function fetchWebsite(
  initialUrl: string,
  dependencies: WebsiteDependencies = {
    resolveHost,
    request: requestPinnedWebsite,
  }
): Promise<{ html: string; finalUrl: string }> {
  let currentUrl = initialUrl;

  for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect++) {
    const validated = await validateWebsiteUrl(
      currentUrl,
      dependencies.resolveHost
    );
    const response = await dependencies.request(validated);
    const safeUrl = validated.url;

    if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
      response.discard?.();
      const location = response.headers.location;

      if (typeof location !== "string" || !location.trim()) {
        throw new Error("Invalid website redirect.");
      }

      if (redirect === MAX_REDIRECTS) {
        throw new Error("Too many redirects.");
      }

      currentUrl = new URL(location, safeUrl).toString();
      continue;
    }

    if (response.statusCode < 200 || response.statusCode >= 300) {
      response.discard?.();
      throw new Error(`Website returned HTTP ${response.statusCode}.`);
    }

    const contentType = String(response.headers["content-type"] ?? "");

    if (
      !contentType.includes("text/html") &&
      !contentType.includes("application/xhtml+xml")
    ) {
      response.discard?.();
      throw new Error("URL does not return an HTML page.");
    }

    const declaredSize = Number(response.headers["content-length"] ?? 0);

    if (declaredSize > MAX_HTML_SIZE) {
      response.discard?.();
      throw new Error("Website content is too large.");
    }

    const decoder = new TextDecoder("utf-8");
    let html = "";
    let totalSize = 0;

    for await (const chunk of response.body) {
      totalSize += chunk.byteLength;

      if (totalSize > MAX_HTML_SIZE) {
        throw new Error("Website content exceeds the size limit.");
      }

      html += decoder.decode(chunk, { stream: true });
    }
    html += decoder.decode();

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
  const { html, finalUrl } = await fetchWebsite(input);

  return parseWebsite(html, finalUrl);
}
