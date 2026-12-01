
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { extractCompanyWebsite } from "@/lib/extract";
import { generateColdEmailOpener } from "@/lib/ai-provider";

const RequestSchema = z.object({
  url: z.string().trim().url().max(2048),
});

export async function POST(request: NextRequest) {
  try {
    let body: unknown;

    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { success: false, error: "Invalid JSON request body." },
        { status: 400 }
      );
    }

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
    console.error("Generation request failed:", error);

    const status =
      typeof error === "object" &&
      error !== null &&
      "status" in error &&
      typeof error.status === "number"
        ? error.status
        : 422;

    const message =
      status === 429
        ? "AI provider rate limit reached. Please try again."
        : status >= 500
          ? "AI providers are temporarily unavailable. Please try again."
          : error instanceof Error
            ? error.message
            : "An unexpected error occurred.";

    return NextResponse.json(
      { success: false, error: message },
      { status: status >= 500 ? 503 : status }
    );
  }
}
