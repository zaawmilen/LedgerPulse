// Everything around the model, with the model itself faked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CASES } from "../src/assistant/cases";
import { explain, validate } from "../src/assistant/explain";
import { gatherFacts } from "../src/assistant/facts";
import { anthropicModel, Model } from "../src/assistant/model";
import { initiatePayment } from "../src/rail/instant";
import { createAccount, createTenant, fundAccount } from "./helpers/fixtures";

const facts = CASES[0]!.facts;
const answer = (over: object = {}) =>
  JSON.stringify({
    explanation: "Our 25.00 differs from Bank B's 26.00.",
    action: "investigate_with_bank",
    evidence: ["breakDetail"],
    ...over,
  });

test("a grounded answer is accepted", () => {
  assert.equal(validate(answer(), facts).action, "investigate_with_bank");
});

test("answers the facts do not support are refused", () => {
  assert.throws(() => validate("not json", facts), /JSON/);
  assert.throws(() => validate(answer({ action: "post_correction" }), facts), /unknown action/);
  assert.throws(() => validate(answer({ evidence: [] }), facts), /no evidence/);
  assert.throws(() => validate(answer({ evidence: ["customerHistory"] }), facts), /not given/);
  assert.throws(() => validate(answer({ explanation: "Bank B sent 62.00." }), facts), /amount/);
});

test("the model is given facts without identifiers", async () => {
  const tenantId = await createTenant();
  const debtor = await createAccount(tenantId);
  const clearing = await createAccount(tenantId);
  await fundAccount(tenantId, debtor, "100.00");
  const { paymentId } = await initiatePayment({
    tenantId, debtorAccountId: debtor, clearingAccountId: clearing, creditorAccount: "PAYEE-SECRET",
    amount: "25.00", currency: "USD", endToEndId: "REF-SECRET",
  });
  const subject = { type: "payment", rail: "instant", endToEndId: "REF-SECRET" } as const;
  const gathered = await gatherFacts(tenantId, subject);
  assert.equal(gathered.paymentStatus, "pending");
  assert.equal(gathered.requestSentToBankB, false);

  let sent = "";
  const fake: Model = {
    name: "fake",
    usage: { input: 0, output: 0 },
    ask: async (_system, user) => {
      sent = user;
      return answer({ explanation: "Not sent yet.", action: "check_publisher", evidence: ["requestSentToBankB"] });
    },
  };
  assert.equal((await explain(fake, gathered)).action, "check_publisher");
  for (const secret of [debtor, clearing, paymentId, tenantId, "PAYEE-SECRET", "REF-SECRET"]) {
    assert.ok(!sent.includes(secret));
  }
  // Another tenant cannot ask about this payment.
  await assert.rejects(gatherFacts(await createTenant(), subject), /Nothing found/);
});

test("the hosted provider sends the schema and rejects a cut-off answer", async (t) => {
  let body: any;
  let stop = "end_turn";
  t.mock.method(globalThis, "fetch", async (_url: string, init: { body: string }) => {
    body = JSON.parse(init.body);
    return new Response(JSON.stringify({
      stop_reason: stop,
      usage: { input_tokens: 5, output_tokens: 7 },
      content: [{ type: "thinking", thinking: "" }, { type: "text", text: answer() }],
    }));
  });
  const model = anthropicModel("test-key", "test-model");
  assert.equal((await explain(model, facts)).action, "investigate_with_bank");
  assert.equal(body.output_config.format.type, "json_schema");
  assert.deepEqual(model.usage, { input: 5, output: 7 });
  stop = "max_tokens";
  await assert.rejects(explain(model, facts), /stopped early/);
});

test("there are ten distinct cases", () => {
  assert.equal(new Set(CASES.map((c) => c.name)).size, 10);
});
