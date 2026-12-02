import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const requireFromProject = createRequire(
  new URL("../package.json", import.meta.url)
);
const Module = requireFromProject("node:module");
const typescript = requireFromProject("typescript");
const projectRoot = path.dirname(
  fileURLToPath(new URL("../package.json", import.meta.url))
);

function loadTypeScript(relativePath, overrides = {}) {
  const filePath = path.join(projectRoot, relativePath);
  const source = fs.readFileSync(filePath, "utf8");
  const javascript = typescript.transpileModule(source, {
    compilerOptions: {
      esModuleInterop: true,
      module: typescript.ModuleKind.CommonJS,
      target: typescript.ScriptTarget.ES2022,
    },
  }).outputText;
  const loadedModule = new Module(filePath);
  loadedModule.filename = filePath;
  loadedModule.paths = Module._nodeModulePaths(path.dirname(filePath));
  const originalRequire = loadedModule.require.bind(loadedModule);
  loadedModule.require = (specifier) =>
    Object.hasOwn(overrides, specifier)
      ? overrides[specifier]
      : originalRequire(specifier);
  loadedModule._compile(javascript, filePath);
  return loadedModule.exports;
}

const { validateWebsiteUrl, fetchWebsite, createPinnedLookup } = loadTypeScript(
  path.join("src", "lib", "extract.ts")
);
const rateLimitModule = loadTypeScript(
  path.join("src", "lib", "rate-limit.ts")
);
const requestBodyModule = loadTypeScript(
  path.join("src", "lib", "request-body.ts")
);

function emptyBody() {
  return (async function* () {})();
}

test("rejects localhost before attempting DNS resolution", async () => {
  let resolutionCount = 0;

  await assert.rejects(
    validateWebsiteUrl("http://localhost", async () => {
      resolutionCount += 1;
      return [];
    }),
    /Local and internal addresses/
  );
  assert.equal(resolutionCount, 0);
});

test("rejects private and loopback IP addresses", async () => {
  for (const url of [
    "http://127.0.0.1",
    "http://10.0.0.2",
    "http://192.168.1.10",
    "http://169.254.1.1",
    "http://192.0.2.1",
    "http://[::1]",
    "http://[fd00::1]",
    "http://[fe80::1]",
    "http://[2001:db8::1]",
  ]) {
    await assert.rejects(
      validateWebsiteUrl(url, async () => []),
      /private, reserved, or non-public/
    );
  }
});

test("rejects redirects to private destinations before making another request", async () => {
  let requestCount = 0;

  await assert.rejects(
    fetchWebsite("https://example.com", {
      resolveHost: async () => [{ address: "93.184.216.34", family: 4 }],
      request: async () => {
        requestCount += 1;
        return {
          statusCode: 302,
          headers: { location: "http://127.0.0.1/admin" },
          body: emptyBody(),
        };
      },
    }),
    /private, reserved, or non-public/
  );

  assert.equal(requestCount, 1);
});

test("fails safely when DNS resolution fails", async () => {
  await assert.rejects(
    validateWebsiteUrl("https://example.com", async () => {
      throw new Error("DNS lookup failed");
    }),
    /Unable to resolve this website/
  );
});

test("rejects ambiguous DNS answers containing a non-public address", async () => {
  await assert.rejects(
    validateWebsiteUrl("https://example.com", async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "10.0.0.1", family: 4 },
    ]),
    /unsafe or ambiguous/
  );
});

test("pins both DNS lookup callback forms to the validated IP", () => {
  const lookup = createPinnedLookup("93.184.216.34", 4);
  const singleResult = [];
  const allResults = [];

  lookup("example.com", {}, (...result) => singleResult.push(result));
  lookup("example.com", { all: true }, (...result) => allResults.push(result));

  assert.deepEqual(singleResult, [[null, "93.184.216.34", 4]]);
  assert.deepEqual(allResults, [
    [null, [{ address: "93.184.216.34", family: 4 }]],
  ]);
});

test("returns HTTP 429 after the per-client request limit", async () => {
  const nextServer = {
    NextResponse: {
      json: (body, init) => Response.json(body, init),
    },
  };
  const { POST } = loadTypeScript(
    path.join("src", "app", "api", "generate", "route.ts"),
    {
      "next/server": nextServer,
      "@/lib/extract": { extractCompanyWebsite: async () => ({}) },
      "@/lib/ai-provider": { generateColdEmailOpener: async () => ({}) },
      "@/lib/rate-limit": rateLimitModule,
      "@/lib/request-body": requestBodyModule,
    }
  );
  const clientIp = "203.0.113.77";
  const request = () =>
    new Request("http://localhost/api/generate", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-real-ip": clientIp,
      },
      body: JSON.stringify({ invalid: true }),
    });

  let lastResponse;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    lastResponse = await POST(request());
  }

  assert.equal(lastResponse.status, 429);
  assert.ok(Number(lastResponse.headers.get("retry-after")) > 0);
  assert.match((await lastResponse.json()).error, /Rate limit exceeded/);
});

test("returns HTTP 503 when distributed rate limiting is unavailable", async () => {
  const nextServer = {
    NextResponse: {
      json: (body, init) => Response.json(body, init),
    },
  };
  const { POST } = loadTypeScript(
    path.join("src", "app", "api", "generate", "route.ts"),
    {
      "next/server": nextServer,
      "@/lib/extract": { extractCompanyWebsite: async () => ({}) },
      "@/lib/ai-provider": { generateColdEmailOpener: async () => ({}) },
      "@/lib/rate-limit": {
        checkGenerateRateLimit: async () => {
          throw new Error("storage unavailable");
        },
      },
      "@/lib/request-body": requestBodyModule,
    }
  );
  const response = await POST(
    new Request("http://localhost/api/generate", { method: "POST" })
  );

  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /temporarily unavailable/);
});

test("returns a friendly insufficient-evidence error without success results", async () => {
  const nextServer = {
    NextResponse: {
      json: (body, init) => Response.json(body, init),
    },
  };
  const { POST } = loadTypeScript(
    path.join("src", "app", "api", "generate", "route.ts"),
    {
      "next/server": nextServer,
      "@/lib/extract": { extractCompanyWebsite: async () => ({}) },
      "@/lib/ai-provider": {
        generateColdEmailOpener: async () => {
          throw new Error(
            "We couldn't find enough distinct website evidence to create three verified openers. Try a website with more company or product details."
          );
        },
      },
      "@/lib/rate-limit": {
        checkGenerateRateLimit: async () => ({
          allowed: true,
          retryAfterSeconds: 0,
        }),
      },
      "@/lib/request-body": requestBodyModule,
    }
  );
  const response = await POST(
    new Request("http://localhost/api/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://example.com" }),
    })
  );
  const body = await response.json();

  assert.equal(response.status, 422);
  assert.equal(body.success, false);
  assert.match(body.error, /three verified openers.*Try a website with more company or product details/i);
});

test("returns retry guidance when the AI provider is temporarily unavailable", async () => {
  const nextServer = {
    NextResponse: {
      json: (body, init) => Response.json(body, init),
    },
  };
  const unavailable = Object.assign(new Error("Service Unavailable"), {
    status: 503,
  });
  const { POST } = loadTypeScript(
    path.join("src", "app", "api", "generate", "route.ts"),
    {
      "next/server": nextServer,
      "@/lib/extract": { extractCompanyWebsite: async () => ({}) },
      "@/lib/ai-provider": {
        generateColdEmailOpener: async () => {
          throw unavailable;
        },
      },
      "@/lib/rate-limit": {
        checkGenerateRateLimit: async () => ({
          allowed: true,
          retryAfterSeconds: 0,
        }),
      },
      "@/lib/request-body": requestBodyModule,
    }
  );
  const response = await POST(
    new Request("http://localhost/api/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://example.com" }),
    })
  );

  assert.equal(response.status, 503);
  assert.match(
    (await response.json()).error,
    /temporarily unavailable.*try again shortly/i
  );
});

test("rejects invalid and oversized request bodies", async () => {
  const nextServer = {
    NextResponse: {
      json: (body, init) => Response.json(body, init),
    },
  };
  const { POST } = loadTypeScript(
    path.join("src", "app", "api", "generate", "route.ts"),
    {
      "next/server": nextServer,
      "@/lib/extract": { extractCompanyWebsite: async () => ({}) },
      "@/lib/ai-provider": { generateColdEmailOpener: async () => ({}) },
      "@/lib/rate-limit": {
        checkGenerateRateLimit: async () => ({
          allowed: true,
          retryAfterSeconds: 0,
        }),
      },
      "@/lib/request-body": requestBodyModule,
    }
  );
  const invalidResponse = await POST(
    new Request("http://localhost/api/generate", {
      method: "POST",
      body: "{invalid",
    })
  );
  const oversizedResponse = await POST(
    new Request("http://localhost/api/generate", {
      method: "POST",
      body: JSON.stringify({ url: `https://example.com/${"a".repeat(9000)}` }),
    })
  );
  const invalidUrlResponse = await POST(
    new Request("http://localhost/api/generate", {
      method: "POST",
      body: JSON.stringify({ url: "not a URL" }),
    })
  );

  assert.equal(invalidResponse.status, 400);
  assert.equal(oversizedResponse.status, 413);
  assert.equal(invalidUrlResponse.status, 400);
});
