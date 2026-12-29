// Runs the ten cases against the real model. This is a measurement, not a unit
// test: it needs a key or a local model, and results can vary between runs.
import { CASES } from "../src/assistant/cases";
import { explain } from "../src/assistant/explain";
import { modelFromEnv } from "../src/assistant/model";

async function main(): Promise<void> {
  const model = modelFromEnv();
  console.log(`model: ${model.name}`);
  let passed = 0;
  for (const c of CASES) {
    try {
      const s = await explain(model, c.facts);
      const ok = s.action === c.expected;
      if (ok) passed++;
      console.log(`${ok ? "PASS" : "FAIL"}  ${c.name}: ${s.action}${ok ? "" : ` (expected ${c.expected})`}`);
      console.log(`      ${s.explanation}`);
    } catch (err) {
      console.log(`FAIL  ${c.name}: ${(err as Error).message}`);
    }
  }
  console.log(`\n${passed}/${CASES.length} passed. Tokens: ${model.usage.input} in, ${model.usage.output} out.`);
  process.exitCode = passed === CASES.length ? 0 : 1;
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
