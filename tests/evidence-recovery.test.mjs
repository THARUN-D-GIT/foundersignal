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
      opener(facts[0], facts[0]),
      opener(facts[1], facts[1]),
      opener(facts[2], facts[2]),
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

test("retries only the rejected line and preserves verified lines", async () => {
  const initial = validGeneration();
  initial.opener[1] = opener("Stripe doubled revenue last year.", facts[1]);
  let retryCount = 0;

  const result = await recoverOpenerLines(initial, company, async (rejected) => {
    retryCount += 1;
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].opener, 2);
    assert.ok(rejected[0].issues.includes("claim_term_missing_from_source"));
    return [opener(facts[1], facts[1])];
  });

  assert.equal(retryCount, 1);
  assert.equal(result.opener.length, 3);
  assert.equal(result.opener[0].text, initial.opener[0].text);
  assert.equal(result.opener[2].text, initial.opener[2].text);
  assert.equal(result.opener[1].text, facts[1]);
  assert.equal(validateGenerationSupport(result, company).supported, true);
});

test("replaces an unsupported statistic with a verified question", async () => {
  const initial = validGeneration();
  initial.opener[0] = opener(
    "Stripe generated $9 billion in revenue in 2026.",
    facts[0]
  );

  const result = await recoverOpenerLines(initial, company, async () => [
    opener("Stripe grew 40 percent in 2026.", facts[0]),
  ]);

  assert.equal(result.opener.length, 3);
  assert.match(result.opener[0].text, /^Could you tell me more about:/);
  assert.doesNotMatch(result.opener[0].text, /9 billion|40 percent|2026/);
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
    result.opener.every((line) =>
      line.text.startsWith("Could you tell me more about:")
    )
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
    /Unable to create a verified opener/
  );
});
