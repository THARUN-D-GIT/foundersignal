"use client";

import { useState, type FormEvent } from "react";

type Opener = {
  text: string;
  evidence: string;
};

type GenerateApiSuccess = {
  success: true;
  data: {
    company: {
      companyName: string;
    };
    generation: {
      personalizationAngle: string;
      opener: [Opener, Opener, Opener];
    };
    provider: string;
  };
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isGenerateApiSuccess(
  value: unknown
): value is GenerateApiSuccess {
  if (!isRecord(value) || value.success !== true || !isRecord(value.data)) {
    return false;
  }

  const { company, generation } = value.data;

  if (
    !isRecord(company) ||
    typeof company.companyName !== "string" ||
    !isRecord(generation) ||
    typeof generation.personalizationAngle !== "string" ||
    typeof value.data.provider !== "string" ||
    !Array.isArray(generation.opener) ||
    generation.opener.length !== 3
  ) {
    return false;
  }

  return generation.opener.every(
    (opener) =>
      isRecord(opener) &&
      typeof opener.text === "string" &&
      typeof opener.evidence === "string"
  );
}

function getApiError(value: unknown): string | null {
  if (
    isRecord(value) &&
    value.success === false &&
    typeof value.error === "string"
  ) {
    return value.error;
  }

  return null;
}

export default function Home() {
  const [website, setWebsite] = useState("");
  const [formMessage, setFormMessage] = useState("");
  const [generationError, setGenerationError] = useState("");
  const [result, setResult] = useState<GenerateApiSuccess["data"] | null>(
    null
  );
  const [isLoading, setIsLoading] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();

    setFormMessage("");
    setGenerationError("");
    setResult(null);
    setCopied(null);

    const url = website.trim();

    if (!url) {
      setFormMessage("Please enter a company website.");
      return;
    }

    try {
      const parsedUrl = new URL(url);

      if (
        !["http:", "https:"].includes(parsedUrl.protocol) ||
        !parsedUrl.hostname
      ) {
        setFormMessage(
          "Enter a valid website URL starting with http:// or https://."
        );
        return;
      }
    } catch {
      setFormMessage("Enter a valid website URL, such as https://example.com.");
      return;
    }

    setIsLoading(true);

    try {
      const response = await fetch("/api/generate", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ url }),
      });

      let payload: unknown;

      try {
        payload = await response.json();
      } catch {
        throw new Error("The server returned an invalid response. Please try again.");
      }

      if (!response.ok) {
        throw new Error(
          getApiError(payload) ??
            "We couldn't generate an opener. Please check the URL and try again."
        );
      }

      if (!isGenerateApiSuccess(payload)) {
        throw new Error("The server returned unexpected results. Please try again.");
      }

      setResult(payload.data);
    } catch (error) {
      setGenerationError(
        error instanceof TypeError
          ? "Unable to reach FounderSignal. Check your connection and try again."
          : error instanceof Error
            ? error.message
            : "An unexpected error occurred. Please try again."
      );
    } finally {
      setIsLoading(false);
    }
  }

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      setFormMessage("");
    } catch {
      setFormMessage(
        "Copying failed. Check your browser clipboard permissions and try again."
      );
    }
  }

  return (
    <main className="min-h-screen bg-[#f8f9fc] text-[#172033]">
      <nav className="border-b border-gray-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-4 sm:px-6 sm:py-5">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-xl font-bold text-white">
              F
            </div>
            <span className="text-lg font-bold tracking-tight sm:text-xl">
              FounderSignal
            </span>
          </div>

          <div className="hidden items-center gap-8 text-sm text-gray-500 sm:flex">
            <span className="font-medium text-indigo-600">Generator</span>
            <a href="#how-it-works" className="transition hover:text-indigo-600">
              How it works
            </a>
            <span>About</span>
          </div>

          <span className="rounded-full border border-gray-200 px-3 py-2 text-center text-[10px] font-medium text-gray-600 sm:px-4 sm:text-xs">
            AI-powered research
          </span>
        </div>
      </nav>

      <section className="mx-auto max-w-4xl px-4 pb-14 pt-14 text-center sm:px-6 sm:pb-16 sm:pt-20">
        <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-indigo-100 bg-indigo-50 px-4 py-2 text-xs font-semibold text-indigo-700">
          <span className="h-2 w-2 rounded-full bg-indigo-500" />
          PERSONALIZED B2B OUTREACH
        </div>

        <h1 className="text-4xl font-bold leading-tight tracking-tight sm:text-6xl">
          Turn company websites into
          <span className="block text-indigo-600">
            meaningful conversations.
          </span>
        </h1>

        <p className="mx-auto mt-6 max-w-2xl text-base leading-7 text-gray-500 sm:text-lg">
          Research any software company and create a personalized,
          evidence-backed cold email opener in seconds.
        </p>

        <div className="mx-auto mt-10 max-w-2xl rounded-2xl border border-gray-200 bg-white p-5 text-left shadow-sm sm:mt-12 sm:p-8">
          <div className="mb-5">
            <h2 className="text-lg font-bold">Start with a company website</h2>
            <p className="mt-1 text-sm text-gray-500">
              Enter the website you want to research.
            </p>
          </div>

          <form onSubmit={handleSubmit} noValidate>
            <label
              htmlFor="website"
              className="mb-2 block text-sm font-semibold"
            >
              Company website URL
            </label>

            <input
              id="website"
              type="text"
              inputMode="url"
              autoComplete="url"
              value={website}
              onChange={(e) => {
                setWebsite(e.target.value);
                setFormMessage("");
                setGenerationError("");
                setResult(null);
                setCopied(null);
              }}
              placeholder="https://example.com"
              aria-describedby={
                formMessage
                  ? "form-message"
                  : generationError
                    ? "generation-error"
                    : undefined
              }
              className="w-full rounded-xl border border-gray-300 px-4 py-4 text-sm outline-none transition focus:border-indigo-500 focus:ring-4 focus:ring-indigo-100"
            />

            <button
              type="submit"
              disabled={isLoading}
              className="mt-4 w-full rounded-xl bg-indigo-600 px-5 py-4 text-sm font-semibold text-white transition hover:bg-indigo-700 active:scale-[0.99] disabled:cursor-not-allowed disabled:bg-indigo-400 disabled:active:scale-100"
            >
              {isLoading ? (
                <span className="inline-flex items-center justify-center gap-2">
                  <span
                    className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white"
                    aria-hidden="true"
                  />
                  Researching website…
                </span>
              ) : (
                "Generate email opener →"
              )}
            </button>
          </form>

          {formMessage && (
            <p
              id="form-message"
              role="alert"
              className="mt-4 rounded-lg border border-red-100 bg-red-50 p-3 text-sm text-red-700"
            >
              {formMessage}
            </p>
          )}

          {generationError && (
            <div
              id="generation-error"
              role="alert"
              className="mt-4 rounded-lg border border-red-100 bg-red-50 p-3 text-left text-sm text-red-700"
            >
              <p className="font-semibold">
                We couldn&apos;t generate your openers.
              </p>
              <p className="mt-1">{generationError}</p>
            </div>
          )}

          <div className="mt-5 flex flex-wrap justify-center gap-x-5 gap-y-2 text-xs text-gray-400">
            <span>✓ No signup required</span>
            <span>✓ Website-based research</span>
            <span>✓ Evidence-backed output</span>
          </div>
        </div>

        {result && !generationError && (
          <section
            aria-labelledby="results-heading"
            aria-live="polite"
            className="mx-auto mt-8 max-w-2xl rounded-2xl border border-gray-200 bg-white p-5 text-left shadow-sm sm:p-8"
          >
            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
              <div>
                <p className="text-xs font-bold tracking-widest text-indigo-600">
                  YOUR RESEARCH
                </p>
                <h2
                  id="results-heading"
                  className="mt-2 break-words text-2xl font-bold"
                >
                  {result.company.companyName}
                </h2>
              </div>
              <button
                type="button"
                onClick={() =>
                  copyText(
                    result.generation.opener
                      .map((opener) => opener.text)
                      .join("\n"),
                    "all"
                  )
                }
                className="shrink-0 rounded-lg border border-indigo-200 px-4 py-2 text-sm font-semibold text-indigo-700 transition hover:bg-indigo-50"
              >
                {copied === "all" ? "Copied all" : "Copy all"}
              </button>
            </div>

            <div className="mt-5 rounded-xl bg-indigo-50 p-4 sm:p-5">
              <p className="text-xs font-bold uppercase tracking-wide text-indigo-700">
                Personalization angle
              </p>
              <p className="mt-2 text-sm leading-6 text-indigo-950">
                {result.generation.personalizationAngle}
              </p>
            </div>

            <h3 className="mt-7 text-base font-bold">Opener lines</h3>
            <ol className="mt-3 space-y-3">
              {result.generation.opener.map((opener, index) => {
                const copyLabel = `line-${index}`;

                return (
                  <li
                    key={copyLabel}
                    className="rounded-xl border border-gray-200 p-4 sm:p-5"
                  >
                    <div className="flex items-start gap-3">
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-indigo-50 text-xs font-bold text-indigo-700">
                        {index + 1}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
                          <p className="text-sm font-medium leading-6 text-gray-900">
                            {opener.text}
                          </p>
                          <button
                            type="button"
                            onClick={() => copyText(opener.text, copyLabel)}
                            className="shrink-0 self-start rounded-md border border-gray-200 px-3 py-1.5 text-xs font-semibold text-gray-600 transition hover:border-indigo-200 hover:bg-indigo-50 hover:text-indigo-700"
                          >
                            {copied === copyLabel ? "Copied" : "Copy"}
                          </button>
                        </div>
                        <div className="mt-3 border-l-2 border-indigo-200 pl-3">
                          <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                            Website evidence
                          </p>
                          <p className="mt-1 text-sm leading-6 text-gray-600">
                            {opener.evidence}
                          </p>
                        </div>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>
        )}
      </section>

      <section
        id="how-it-works"
        className="border-t border-gray-200 bg-white px-4 py-14 sm:px-6 sm:py-16"
      >
        <div className="mx-auto max-w-5xl">
          <div className="text-center">
            <p className="text-xs font-bold tracking-widest text-indigo-600">
              SIMPLE PROCESS
            </p>
            <h2 className="mt-3 text-3xl font-bold">
              From website to opener
            </h2>
            <p className="mt-3 text-sm text-gray-500">
              Three steps. No manual company research.
            </p>
          </div>

          <div className="mt-12 grid gap-6 md:grid-cols-3">
            {[
              {
                number: "01",
                title: "Enter a website",
                description:
                  "Provide the company's public website address.",
              },
              {
                number: "02",
                title: "Understand the business",
                description:
                  "Extract relevant information and identify real business facts.",
              },
              {
                number: "03",
                title: "Generate an opener",
                description:
                  "Create a personalized three-line cold email opener.",
              },
            ].map((step) => (
              <div
                key={step.number}
                className="rounded-2xl border border-gray-200 p-7"
              >
                <span className="text-sm font-bold text-indigo-600">
                  {step.number}
                </span>
                <h3 className="mt-4 text-lg font-bold">{step.title}</h3>
                <p className="mt-2 text-sm leading-6 text-gray-500">
                  {step.description}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <footer className="border-t border-gray-200 bg-[#f8f9fc] px-4 py-8 sm:px-6">
        <div className="mx-auto flex max-w-6xl flex-col justify-between gap-3 text-sm text-gray-400 sm:flex-row">
          <span>© 2026 FounderSignal</span>
          <span>Built for smarter founder outreach.</span>
        </div>
      </footer>
    </main>
  );
}
