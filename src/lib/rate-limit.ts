import { createHash } from "node:crypto";
import * as ipaddr from "ipaddr.js";

const RATE_LIMIT = 5;
const WINDOW_SECONDS = 60;
const RATE_LIMIT_KEY_PREFIX = "foundersignal:generate:";
const INCREMENT_SCRIPT = `
local count = redis.call("INCR", KEYS[1])
if count == 1 then
  redis.call("EXPIRE", KEYS[1], ARGV[1])
end
return {count, redis.call("TTL", KEYS[1])}
`;

type Bucket = {
  count: number;
  resetAt: number;
};

export type RateLimitDecision = {
  allowed: boolean;
  retryAfterSeconds: number;
};

export function createInMemoryRateLimiter(
  limit = RATE_LIMIT,
  windowMs = WINDOW_SECONDS * 1000,
  now: () => number = Date.now
) {
  const buckets = new Map<string, Bucket>();

  return (clientId: string): RateLimitDecision => {
    const timestamp = now();
    let bucket = buckets.get(clientId);

    if (!bucket || timestamp >= bucket.resetAt) {
      bucket = { count: 0, resetAt: timestamp + windowMs };
      buckets.set(clientId, bucket);
    }

    bucket.count += 1;

    if (bucket.count <= limit) {
      return { allowed: true, retryAfterSeconds: 0 };
    }

    return {
      allowed: false,
      retryAfterSeconds: Math.max(
        1,
        Math.ceil((bucket.resetAt - timestamp) / 1000)
      ),
    };
  };
}

const developmentLimiter = createInMemoryRateLimiter();

function getClientIdentity(request: Request): string {
  const forwardedIp = request.headers.get("x-real-ip")?.trim();

  if (!forwardedIp) {
    return "unknown";
  }

  try {
    return ipaddr.parse(forwardedIp).toNormalizedString();
  } catch {
    return "unknown";
  }
}

function createRateLimitKey(clientIdentity: string): string {
  const digest = createHash("sha256")
    .update(clientIdentity)
    .digest("hex");

  return `${RATE_LIMIT_KEY_PREFIX}${digest}`;
}

async function checkDistributedLimit(
  key: string
): Promise<RateLimitDecision> {
  const redisUrl = process.env.UPSTASH_REDIS_REST_URL;
  const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN;

  if (!redisUrl || !redisToken) {
    throw new Error("Production rate limiting is not configured.");
  }

  const endpoint = new URL(redisUrl);
  if (endpoint.protocol !== "https:") {
    throw new Error("Production rate-limit storage must use HTTPS.");
  }

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${redisToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify([
      "EVAL",
      INCREMENT_SCRIPT,
      "1",
      key,
      String(WINDOW_SECONDS),
    ]),
    cache: "no-store",
    signal: AbortSignal.timeout(3000),
  });

  if (!response.ok) {
    throw new Error("Distributed rate-limit storage request failed.");
  }

  const payload: unknown = await response.json();

  if (
    typeof payload !== "object" ||
    payload === null ||
    !("result" in payload) ||
    !Array.isArray(payload.result) ||
    typeof payload.result[0] !== "number" ||
    typeof payload.result[1] !== "number"
  ) {
    throw new Error("Distributed rate-limit storage returned invalid data.");
  }

  const [count, ttl] = payload.result;
  return {
    allowed: count <= RATE_LIMIT,
    retryAfterSeconds: Math.max(1, ttl),
  };
}

export async function checkGenerateRateLimit(
  request: Request
): Promise<RateLimitDecision> {
  const clientIdentity = getClientIdentity(request);

  if (process.env.NODE_ENV === "production") {
    return checkDistributedLimit(createRateLimitKey(clientIdentity));
  }

  return developmentLimiter(clientIdentity);
}
