import { test } from "node:test";
import assert from "node:assert/strict";
import { bankBRespond } from "../src/rail/bankB";
import { bankBStatement } from "../src/rail/statement";

const lines = (CdtrAcct: string) => {
  const request = {
    MsgId: "11111111-2222-3333-4444-555555555555",
    EndToEndId: "E2E-1",
    IntrBkSttlmAmt: { Ccy: "USD", value: "25.00" },
    CdtrAcct,
  };
  return bankBStatement(request, bankBRespond(request));
};

test("Bank B's statement carries each planted fault", () => {
  assert.equal(lines("BOB-1").length, 1);
  assert.equal(lines("MISMATCH-1")[0]!.amount, "26.0000");
  assert.equal(lines("GHOST-1").length, 2);
  assert.equal(lines("NOSTMT-1").length, 0);
  assert.equal(lines("CLOSED-1").length, 0);
});
