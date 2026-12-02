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
const projectRoot = path.dirname(fileURLToPath(new URL("../package.json", import.meta.url)));
const providerPath = path.join(projectRoot, "src", "lib", "ai-provider.ts");
const providerSource = fs.readFileSync(providerPath, "utf8");
const providerJavascript = typescript.transpileModule(providerSource, {
  compilerOptions: {
    esModuleInterop: true,
    module: typescript.ModuleKind.CommonJS,
    target: typescript.ScriptTarget.ES2022,
  },
}).outputText;
const providerModule = new Module(providerPath);
providerModule.filename = providerPath;
providerModule.paths = Module._nodeModulePaths(path.dirname(providerPath));
providerModule._compile(providerJavascript, providerPath);

function loadProviderWithStubs(generateContent) {
  const stubbedModule = new Module(providerPath);
  stubbedModule.filename = providerPath;
  stubbedModule.paths = Module._nodeModulePaths(path.dirname(providerPath));
  const originalRequire = stubbedModule.require.bind(stubbedModule);
  let openAICalls = 0;

  stubbedModule.require = (request) => {
    if (request === "@google/genai") {
      return {
        GoogleGenAI: class {
          constructor() {
            this.models = { generateContent };
          }
        },
      };
    }

    if (request === "openai") {
      return class {
        constructor() {
          openAICalls += 1;
        }
      };
    }

    return originalRequire(request);
  };
  stubbedModule._compile(providerJavascript, providerPath);

  return {
    ...stubbedModule.exports,
    getOpenAICalls: () => openAICalls,
  };
}

const {
  recoverOpenerLines,
  validateGenerationSupport,
} = providerModule.exports;

const facts = [
  "Stripe helps businesses accept payments.",
  "Stripe builds flexible billing models for businesses.",
  "Stripe helps companies manage money movement.",
];

const company = {
  companyName: "Stripe",
  title: "Stripe",
  description: "Stripe provides financial infrastructure for businesses.",
  headings: [],
  content: facts.join("\n"),
  sourceUrl: "https://stripe.com",
};

function opener(text, evidence) {
  return { text, evidence };
}

function validGeneration() {
  return {
    personalizationAngle: "Stripe payments and billing",
    opener: [
      opener("Businesses can accept payments with Stripe.", facts[0]),
      opener("Businesses can use Stripe's flexible billing models.", facts[1]),
      opener("Stripe helps companies with money movement.", facts[2]),
    ],
  };
}

function invalidGeneration() {
  return {
    personalizationAngle: "Stripe business growth",
    opener: [
      opener("Stripe gained 1000 customers last year.", facts[0]),
      opener("Stripe doubled revenue in 2026.", facts[1]),
      opener("Stripe launched a new product for Acme Corp.", facts[2]),
    ],
  };
}

test("keeps all three opener lines when each is supported", async () => {
  const initial = validGeneration();
  let retryCount = 0;

  const result = await recoverOpenerLines(initial, company, async () => {
    retryCount += 1;
    return [];
  });

  assert.equal(retryCount, 0);
  assert.equal(result.opener.length, 3);
  assert.deepEqual(result, initial);
  assert.equal(validateGenerationSupport(result, company).supported, true);
});

test("preserves proper-name capitalization in fallback openers", async () => {
  const founderEvidence =
    "Jackie Prince launched Guests on Earth out of her home.";
  const paymentsEvidence = "Stripe helps businesses accept payments.";
  const billingEvidence = "Stripe offers flexible billing options for companies.";
  const researchedCompany = {
    ...company,
    companyName: "Guests on Earth",
    content: [founderEvidence, paymentsEvidence, billingEvidence].join("\n"),
  };
  const initial = {
    personalizationAngle: "A founder story and platform details",
    opener: [
      opener("Guests on Earth grew quickly.", founderEvidence),
      opener("For businesses, Stripe helps accept payments.", paymentsEvidence),
      opener(
        "For companies, Stripe offers flexible billing options.",
        billingEvidence
      ),
    ],
  };

  const result = await recoverOpenerLines(initial, researchedCompany, async () => [
    opener("Unsupported claim about Guests on Earth.", founderEvidence),
  ]);
  const fallback = result.opener[0];

  assert.equal(fallback.text, "Jackie Prince started Guests on Earth at home.");
  assert.doesNotMatch(fallback.text, /caught my eye|stood out to me/i);
  assert.equal(validateGenerationSupport(result, researchedCompany).supported, true);

  const miscapitalized = {
    ...result,
    opener: [
      opener("jackie prince launched Guests on Earth from her home.", founderEvidence),
      ...result.opener.slice(1),
    ],
  };
  const validation = validateGenerationSupport(miscapitalized, researchedCompany);

  assert.ok(
    validation.rejectedOpeners[0].issues.includes("named_entity_misformatted")
  );
});

test("does not retry Gemini or fall through to OpenAI after HTTP 503", async () => {
  const unavailable = Object.assign(new Error("Service Unavailable"), {
    status: 503,
  });
  let geminiCalls = 0;
  const provider = loadProviderWithStubs(async () => {
    geminiCalls += 1;
    throw unavailable;
  });
  const previousGeminiKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "test-key";

  try {
    await assert.rejects(
      provider.generateColdEmailOpener(company),
      (error) => error === unavailable
    );
    assert.equal(geminiCalls, 1);
    assert.equal(provider.getOpenAICalls(), 0);
  } finally {
    if (previousGeminiKey === undefined) {
      delete process.env.GEMINI_API_KEY;
    } else {
      process.env.GEMINI_API_KEY = previousGeminiKey;
    }
  }
});

test("surfaces a repair-time Gemini 503 when deterministic recovery is insufficient", async () => {
  const unavailable = Object.assign(new Error("Service Unavailable"), {
    status: 503,
  });
  const evidence = [
    "Stripe's ledger connects card payments with local inventory.",
    "The dashboard presents settlement windows alongside merchant controls.",
    "Regional routing appears beside account-level payment settings.",
  ];
  const companyWithoutFallbackTemplates = {
    ...company,
    content: evidence.join("\n"),
  };
  const initial = {
    personalizationAngle: "Stripe's product details",
    opener: [
      opener("Stripe grew 40 percent in 2026.", evidence[0]),
      opener("Stripe launched a dashboard for Acme.", evidence[1]),
      opener("Stripe has 5 million merchants.", evidence[2]),
    ],
  };
  let geminiCalls = 0;
  const provider = loadProviderWithStubs(async () => {
    geminiCalls += 1;
    if (geminiCalls === 1) {
      return { text: JSON.stringify(initial) };
    }

    throw unavailable;
  });
  const previousGeminiKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "test-key";

  try {
    await assert.rejects(
      provider.generateColdEmailOpener(companyWithoutFallbackTemplates),
      (error) => error === unavailable
    );
    assert.equal(geminiCalls, 2);
    assert.equal(provider.getOpenAICalls(), 0);
  } finally {
    if (previousGeminiKey === undefined) {
      delete process.env.GEMINI_API_KEY;
    } else {
      process.env.GEMINI_API_KEY = previousGeminiKey;
    }
  }
});

test("accepts evidence excerpts with normalized whitespace", () => {
  const whitespaceCompany = {
    ...company,
    content: [
      "Stripe  helps\tbusinesses accept payments.",
      facts[1],
      facts[2],
    ].join("\n"),
  };
  const generation = validGeneration();

  assert.equal(
    validateGenerationSupport(generation, whitespaceCompany).supported,
    true
  );
});

test("rejects and replaces a near-duplicate opener with a distinct angle", async () => {
  const initial = validGeneration();
  initial.opener[1] = opener(
    "Stripe helps businesses accept payment.",
    facts[0]
  );
  const validation = validateGenerationSupport(initial, company);

  assert.equal(validation.supported, false);
  assert.ok(
    validation.rejectedOpeners
      .find((item) => item.opener === 2)
      .issues.includes("duplicate_or_near_duplicate_opener")
  );

  const result = await recoverOpenerLines(initial, company, async () => [
    opener("Stripe helps businesses accept payments.", facts[0]),
  ]);

  assert.equal(result.opener.length, 3);
  assert.notEqual(result.opener[0].text, result.opener[1].text);
  assert.notEqual(result.opener[1].evidence, result.opener[0].evidence);
  assert.equal(validateGenerationSupport(result, company).supported, true);
});

test("rejects marketing copy repeated as a generic question", () => {
  const slogan = "Commerce that moves business forward.";
  const sloganCompany = {
    ...company,
    content: `${company.content}\n${slogan}`,
  };
  const generation = validGeneration();
  generation.opener[0] = opener(
    "Could you tell me more about commerce that moves business forward?",
    slogan
  );

  const validation = validateGenerationSupport(generation, sloganCompany);
  const rejected = validation.rejectedOpeners.find(
    (item) => item.opener === 1
  );

  assert.equal(validation.supported, false);
  assert.ok(rejected.issues.includes("website_text_copied_verbatim"));
  assert.ok(rejected.issues.includes("generic_question"));
});

test("accepts distinct Shopify paraphrases without copied website sentences", () => {
  const evidence = [
    "Spot opportunities for growth and automate tedious tasks with Sidekick. Built right into your Shopify admin.",
    "Shopify takes the complexity out of international selling, from delivering products faster and more affordably to localising your experience with Shopify Markets.",
    "Shopify Checkout with Shop Pay converts up to 50% higher than guest checkout and exposes your brand to hundreds of millions of buyers.",
  ];
  const shopify = {
    companyName: "Shopify",
    title: "Shopify",
    description: "",
    headings: [],
    content: evidence.join("\n"),
    sourceUrl: "https://www.shopify.com",
  };
  const generation = {
    personalizationAngle: "Shopify's admin, Markets, and checkout capabilities",
    opener: [
      opener(
        "Sidekick spots growth opportunities and automates tedious tasks in the Shopify admin.",
        evidence[0]
      ),
      opener(
        "Shopify Markets addresses international selling with localised experiences and faster, more affordable product delivery.",
        evidence[1]
      ),
      opener(
        "Shopify Checkout highlights Shop Pay's higher conversion than guest checkout, while also emphasizing brand exposure to buyers.",
        evidence[2]
      ),
    ],
  };

  const validation = validateGenerationSupport(generation, shopify);
  assert.equal(
    validation.supported,
    true,
    JSON.stringify(validation.rejectedOpeners)
  );
  assert.equal(generation.opener.length, 3);
});

test("accepts Stripe paraphrases grounded in billing and money-movement evidence", () => {
  const stripe = {
    ...company,
    description: "Stripe provides financial infrastructure for businesses.",
    content: [
      "Stripe provides financial infrastructure for businesses.",
      ...facts.slice(1),
    ].join("\n"),
  };
  const generation = {
    personalizationAngle: "Stripe's payments, billing, and money movement",
    opener: [
      opener(
        "Stripe's financial infrastructure for businesses stood out to me.",
        stripe.description
      ),
      opener(
        "Flexible billing models for businesses stood out to me.",
        facts[1]
      ),
      opener(
        "Stripe managing money movement caught my eye.",
        facts[2]
      ),
    ],
  };

  const validation = validateGenerationSupport(generation, stripe);
  assert.equal(
    validation.supported,
    true,
    JSON.stringify(validation.rejectedOpeners)
  );
});

test("rejects a claim term found elsewhere on the site but not in its evidence", () => {
  const paymentEvidence =
    "Stripe helps online businesses accept card payments, manage recurring billing, automate invoicing, and move money globally across currencies.";
  const billingEvidence = "Stripe supports flexible billing models.";
  const movementEvidence = "Stripe helps companies manage money movement.";
  const stripe = {
    ...company,
    content: [
      paymentEvidence,
      billingEvidence,
      movementEvidence,
      "Stripe securely protects customer accounts.",
    ].join("\n"),
  };
  const generation = {
    personalizationAngle: "Stripe's payment and billing capabilities",
    opener: [
      opener(
        "Stripe helps online businesses accept card payments, manage recurring billing, automate invoicing, and move money globally across currencies securely.",
        paymentEvidence
      ),
      opener("Stripe supports flexible billing models.", billingEvidence),
      opener("Stripe helps companies manage money movement.", movementEvidence),
    ],
  };

  const validation = validateGenerationSupport(generation, stripe);
  const rejected = validation.rejectedOpeners.find(
    (item) => item.opener === 1
  );

  assert.equal(validation.supported, false);
  assert.ok(rejected.issues.includes("claim_term_missing_from_evidence"));
});

test("rewrites generic questions into a verified non-question observation", async () => {
  const initial = validGeneration();
  initial.opener[0] = opener(
    "Could you tell me more about Stripe's payment tools?",
    facts[0]
  );
  const validation = validateGenerationSupport(initial, company);

  assert.ok(
    validation.rejectedOpeners[0].issues.includes("generic_question")
  );

  const result = await recoverOpenerLines(initial, company, async () => [
    opener("Could you tell me more about payments?", facts[0]),
  ]);
  const recovered = result.opener[0];

  assert.equal(
    recovered.text,
    "For businesses, Stripe helps accept payments."
  );
  assert.doesNotMatch(recovered.text, /\?|"|Could you tell me more/i);
  assert.equal(recovered.evidence, facts[0]);
  assert.equal(validateGenerationSupport(result, company).supported, true);
});

test("uses a specific verified observation for deterministic recovery", async () => {
  const evidence =
    "Spot opportunities for growth and automate tedious tasks with Sidekick.";
  const shopify = {
    companyName: "Shopify",
    title: "Shopify",
    description: "",
    headings: [],
    content: `${evidence}\nShopify offers flexible billing options to businesses.\nShopify takes the complexity out of international selling with Shopify Markets.`,
    sourceUrl: "https://www.shopify.com",
  };
  const initial = {
    personalizationAngle: "Shopify tools",
    opener: [
      opener("Shopify failed to automate tasks with Sidekick.", evidence),
      opener(
        "Shopify's flexible billing options.",
        "Shopify offers flexible billing options to businesses."
      ),
      opener(
        "Shopify Markets and international selling stood out to me.",
        "Shopify takes the complexity out of international selling with Shopify Markets."
      ),
    ],
  };

  const result = await recoverOpenerLines(initial, shopify, async () => [
    opener("Shopify doubled revenue last year.", evidence),
  ]);

  assert.equal(
    result.opener[0].text,
    "Sidekick spots growth opportunities and automates tedious tasks."
  );
  assert.doesNotMatch(result.opener[0].text, /Spot opportunities for growth/);
  assert.doesNotMatch(result.opener[0].text, /^I noticed/i);
  assert.ok(result.opener[0].text.split(/\s+/).length <= 18);
  assert.equal(validateGenerationSupport(result, shopify).supported, true);
});

test("rewrites Stripe customer and capability facts into specific openers", async () => {
  const evidence = [
    "URBN consolidates $5 billion in online and in-store revenue onto Stripe.",
    "Access, secure and govern your AI workloads across every major model and provider.",
    "Embed payments in your platform.",
  ];
  const stripe = {
    ...company,
    content: evidence.join("\n"),
  };
  const initial = {
    personalizationAngle: "Stripe platform capabilities",
    opener: [
      opener("URBN earned five billion in retail sales.", evidence[0]),
      opener("AI workload support spans many cloud providers.", evidence[1]),
      opener("Stripe's embedded payment capabilities.", evidence[2]),
    ],
  };

  const result = await recoverOpenerLines(
    initial,
    stripe,
    async (rejected) =>
      rejected.map(({ evidence: source }) =>
        opener("Unsupported claim about Stripe.", source)
      )
  );

  assert.deepEqual(
    result.opener.map(({ text }) => text),
    [
      "URBN puts $5 billion of online and in-store revenue on Stripe.",
      "Stripe can govern and secure AI workloads across every major provider and model.",
      "Payments can be embedded in your platform.",
    ]
  );
  assert.equal(validateGenerationSupport(result, stripe).supported, true);
});

test("keeps Shopify Markets, App Store, and commerce-API fallbacks specific", async () => {
  const evidence = [
    "Take the complexity out of international selling with Shopify Markets.",
    "The Shopify App Store has 21,000+ commerce apps for specialized features.",
    "Shopify's Universal Commerce Protocol and APIs give developers the power to build agentic commerce experiences.",
    "Payments, Fulfillment, Retail. Run it all from one central command center.",
  ];
  const shopify = {
    companyName: "Shopify",
    title: "Shopify",
    description: "",
    headings: [],
    content: evidence.join("\n"),
    sourceUrl: "https://www.shopify.com",
  };
  const initial = {
    personalizationAngle: "Shopify's commerce tools",
    opener: [
      opener("Shopify simplified international logistics.", evidence[0]),
      opener("Shopify's store offers many applications.", evidence[1]),
      opener("Shopify's APIs enable new AI businesses.", evidence[2]),
    ],
  };

  const result = await recoverOpenerLines(
    initial,
    shopify,
    async (rejected) =>
      rejected.map(({ text, evidence: source }) => opener(text, source))
  );

  assert.deepEqual(
    result.opener.map(({ text }) => text),
    [
      "For international selling, Shopify Markets takes complexity out.",
      "There are 21,000+ commerce apps in the Shopify App Store.",
      "Developers can build agentic commerce experiences with Shopify's APIs and Universal Commerce Protocol.",
    ]
  );
  assert.equal(new Set(result.opener.map(({ text }) => text)).size, 3);
  assert.equal(new Set(result.opener.map(({ evidence }) => evidence)).size, 3);
  assert.ok(
    result.opener.every(({ text }) => text.split(/\s+/).length <= 18)
  );
  assert.ok(
    result.opener.every(({ evidence: source }) => !/command center/i.test(source))
  );
  assert.equal(validateGenerationSupport(result, shopify).supported, true);
});

test("turns Shopify Capital evidence into a concrete fallback observation", async () => {
  const evidence =
    "If your business needs a boost, Shopify Capital is here to lend a hand.";
  const shopify = {
    companyName: "Shopify",
    title: "Shopify",
    description: "",
    headings: [],
    content: `${evidence}\nShopify offers flexible billing options to businesses.\nShopify takes complexity out of international selling with Shopify Markets.`,
    sourceUrl: "https://www.shopify.com",
  };
  const initial = {
    personalizationAngle: "Shopify Capital",
    opener: [
      opener("Shopify Capital offers a business boost.", evidence),
      opener(
        "Shopify's flexible billing options.",
        "Shopify offers flexible billing options to businesses."
      ),
      opener(
        "Shopify Markets and international selling stood out to me.",
        "Shopify takes complexity out of international selling with Shopify Markets."
      ),
    ],
  };

  const result = await recoverOpenerLines(
    initial,
    shopify,
    async () => [opener("Unsupported financing claim.", evidence)]
  );

  assert.equal(
    result.opener[0].text,
    "Shopify Capital helps businesses that need a boost."
  );
  assert.doesNotMatch(result.opener[0].text, /lends a hand/i);
  assert.equal(validateGenerationSupport(result, shopify).supported, true);
});

test("returns an insufficient-evidence error instead of repeating one customer story", async () => {
  const evidence =
    "Iconic toymaker Mattel sells direct to shoppers all around the world. All powered by Shopify.";
  const shopify = {
    companyName: "Shopify",
    title: "Shopify",
    description: "",
    headings: [],
    content: evidence,
    sourceUrl: "https://www.shopify.com",
  };
  const initial = {
    personalizationAngle: "Shopify customer stories",
    opener: [
      opener("Shopify powers Mattel's global sales.", evidence),
      opener("Shopify's customer stories stood out to me.", evidence),
      opener("Shopify's global reach stood out to me.", evidence),
    ],
  };

  await assert.rejects(
    recoverOpenerLines(initial, shopify, async () => [
      opener("Unsupported claim about Shopify.", evidence),
    ]),
    /enough distinct website evidence to create three verified openers/i
  );
});

test("rewrites Stripe volume and platform facts without inventing claims", async () => {
  const evidence = [
    "Businesses on Stripe generated US$1.9tn in 2025.",
    "Stripe's annual letter explores the trends defining the internet economy, including international expansion, stablecoin progress and agentic commerce.",
    "From Black Friday through Cyber Monday 2025, Stripe processed more than US$40bn for businesses while maintaining a 99.9999% uptime.",
  ];
  const stripe = {
    ...company,
    content: evidence.join("\n"),
  };
  const initial = {
    personalizationAngle: "Stripe's platform and scale",
    opener: [
      opener(
        "Stripe generated US$1.9tn in revenue in 2025.",
        evidence[0]
      ),
      opener(
        "Stripe's platform guarantees reliable business growth.",
        evidence[1]
      ),
      opener(
        "Stripe handled US$40bn in revenue during Black Friday.",
        evidence[2]
      ),
    ],
  };

  const result = await recoverOpenerLines(
    initial,
    stripe,
    async (rejected) =>
      rejected.map(({ text, evidence: source }) => opener(text, source))
  );

  assert.deepEqual(
    result.opener.map(({ text }) => text),
    [
      "US$1.9tn was generated by businesses on Stripe in 2025.",
      "For Black Friday and Cyber Monday 2025, more than US$40bn was processed by Stripe, which maintained 99.9999% uptime.",
      "Stripe's annual letter explores agentic commerce, stablecoin progress and international expansion.",
    ]
  );
  assert.equal(validateGenerationSupport(result, stripe).supported, true);
});

test("retries only the rejected line and preserves verified lines", async () => {
  const initial = validGeneration();
  initial.opener[1] = opener("Stripe doubled revenue last year.", facts[1]);
  let retryCount = 0;

  const result = await recoverOpenerLines(initial, company, async (rejected) => {
    retryCount += 1;
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].opener, 2);
    assert.ok(rejected[0].issues.includes("claim_term_missing_from_source"));
    return [
      opener(
        "Businesses can use Stripe's flexible billing models.",
        facts[1]
      ),
    ];
  });

  assert.equal(retryCount, 1);
  assert.equal(result.opener.length, 3);
  assert.equal(result.opener[0].text, initial.opener[0].text);
  assert.equal(result.opener[2].text, initial.opener[2].text);
  assert.equal(
    result.opener[1].text,
    "Businesses can use Stripe's flexible billing models."
  );
  assert.equal(validateGenerationSupport(result, company).supported, true);
});

test("replaces an unsupported statistic with a verified observation", async () => {
  const initial = validGeneration();
  initial.opener[0] = opener(
    "Stripe generated $9 billion in revenue in 2026.",
    facts[0]
  );

  const result = await recoverOpenerLines(initial, company, async () => [
    opener("Stripe grew 40 percent in 2026.", facts[0]),
  ]);

  assert.equal(result.opener.length, 3);
  assert.doesNotMatch(result.opener[0].text, /\?/);
  assert.doesNotMatch(result.opener[0].text, /9 billion|40 percent|2026/);
  assert.match(result.opener[0].text, /payments/i);
  assert.match(result.opener[0].text, /^For businesses, Stripe helps accept payments\.$/);
  assert.doesNotMatch(result.opener[0].text, /site's mention/i);
  assert.equal(result.opener[0].evidence, facts[0]);
  assert.equal(validateGenerationSupport(result, company).supported, true);
});

test("recovers all three failing lines from exact website excerpts", async () => {
  const initial = invalidGeneration();
  let retryCount = 0;

  const result = await recoverOpenerLines(initial, company, async (rejected) => {
    retryCount += 1;
    assert.equal(rejected.length, 3);
    return rejected.map(() =>
      opener("Stripe gained 1000 customers last year.", facts[0])
    );
  });

  assert.equal(retryCount, 1);
  assert.equal(result.opener.length, 3);
  assert.ok(
    result.opener.every((line) => !line.text.endsWith("?"))
  );
  assert.ok(
    result.opener.every((line) => company.content.includes(line.evidence))
  );
  assert.equal(validateGenerationSupport(result, company).supported, true);
});

test("returns a clear error if no verified fallback excerpt is available", async () => {
  const emptyCompany = { ...company, content: "Short." };

  await assert.rejects(
    recoverOpenerLines(invalidGeneration(), emptyCompany, async (rejected) =>
      rejected.map(() => opener("Still unsupported.", "Still unsupported."))
    ),
    /enough distinct website evidence to create three verified openers/i
  );
});

test("returns an insufficient-evidence error when only two distinct facts exist", async () => {
  const limitedCompany = {
    ...company,
    content: facts.slice(0, 2).join("\n"),
  };
  const initial = invalidGeneration();

  await assert.rejects(
    recoverOpenerLines(initial, limitedCompany, async (rejected) =>
      rejected.map(({ evidence: source }) =>
        opener("Unsupported statement.", source)
      )
    ),
    /enough distinct website evidence to create three verified openers/i
  );
});
