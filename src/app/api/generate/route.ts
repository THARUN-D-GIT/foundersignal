
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { extractCompanyWebsite } from "@/lib/extract";
import { generateColdEmailOpener } from "@/lib/ai-provider";
import { checkGenerateRateLimit } from "@/lib/rate-limit";
import { readBoundedJson, RequestBodyError } from "@/lib/request-body";

const MAX_URL_LENGTH = 2048;
const RequestSchema = z
  .object({
    url: z.string().trim().url().max(MAX_URL_LENGTH),
  })
  .strict();

export async function POST(request: NextRequest) {
  let rateLimit;

  try {
    rateLimit = await checkGenerateRateLimit(request);
  } catch {
    console.error("Generation rate limiting is unavailable.");
    return NextResponse.json(
      { success: false, error: "Generation is temporarily unavailable." },
      { status: 503 }
    );
  }

  if (!rateLimit.allowed) {
    return NextResponse.json(
      {
        success: false,
        error: `Rate limit exceeded. Please try again in ${rateLimit.retryAfterSeconds} seconds.`,
      },
      {
        status: 429,
        headers: { "Retry-After": String(rateLimit.retryAfterSeconds) },
      }
    );
  }

  try {
    const body = await readBoundedJson(request);
    const validation = RequestSchema.safeParse(body);

    if (!validation.success) {
      return NextResponse.json(
        { success: false, error: "Please provide a valid website URL." },
        { status: 400 }
      );
    }

    const company = await extractCompanyWebsite(validation.data.url);
    const result = await generateColdEmailOpener(company);

    return NextResponse.json(
      {
        success: true,
        data: {
          company,
          generation: result.generation,
          provider: result.provider,
        },
      },
      { status: 200 }
    );
  } catch (error) {
    const bodyErrorStatus =
      error instanceof RequestBodyError ? error.status : undefined;

    const upstreamStatus =
      typeof error === "object" &&
      error !== null &&
      "status" in error &&
      typeof error.status === "number"
        ? error.status
        : undefined;
    const status = bodyErrorStatus ?? upstreamStatus ?? 422;

    console.error(
      "Generation request failed.",
      JSON.stringify({
        status,
        errorType: error instanceof Error ? error.name : "UnknownError",
      })
    );

    const message =
      status === 429
        ? "AI provider rate limit reached. Please try again."
        : status === 503
          ? "The generation service is temporarily unavailable. Please try again shortly."
          : status >= 500
            ? "AI providers are temporarily unavailable. Please try again."
            : error instanceof RequestBodyError
              ? error.message
              : error instanceof Error
                ? error.message
                : "An unexpected error occurred.";

    return NextResponse.json(
      { success: false, error: message },
      { status: status >= 500 ? 503 : status }
    );
  }
}
