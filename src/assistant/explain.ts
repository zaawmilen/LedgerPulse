// Explains an exception and suggests one next step. It has no way to act: it
// is given facts and returns text, and a person decides what to do.
import { Facts } from "./facts";
import { Model } from "./model";

export const ACTIONS = {
  wait: "Nothing is wrong yet; it will move on in the normal course.",
  inquire_status: "Bank B has our request but has not answered. Ask it for the status.",
  check_publisher: "Our request has not left our system. Check the publisher and Kafka.",
  investigate_with_bank: "Our records and Bank B's disagree. Confirm with Bank B before any correction.",
  contact_customer: "Bank B refused or returned the payment. Ask the customer to check the payee details.",
  request_review: "A second person, who did not start it, must approve or reject it.",
  escalate: "None of the above fits, or the facts are not enough.",
} as const;

export type Action = keyof typeof ACTIONS;

export interface Suggestion {
  explanation: string;
  action: Action;
  evidence: string[];
}

const SYSTEM = `You help a payments operator at a simulated bank understand one exception.
Use only the facts given. Do not guess causes the facts do not show.
You cannot act and must not say that anything has been done or fixed.
Money is only moved by the ledger after approval, never by you.

Reason codes: AC01 and R03 mean the account could not be found; AC04 and R02 mean it is closed.
A batch payment with status queued is waiting for the next batch run.
A request is normally answered within a few seconds.

Choose exactly one action:
${Object.entries(ACTIONS).map(([k, v]) => `- ${k}: ${v}`).join("\n")}

Write the explanation in at most three plain sentences. In "evidence", list the names of the facts you relied on.`;

const SCHEMA = {
  type: "object",
  properties: {
    explanation: { type: "string" },
    action: { type: "string", enum: Object.keys(ACTIONS) },
    evidence: { type: "array", items: { type: "string" } },
  },
  required: ["explanation", "action", "evidence"],
  additionalProperties: false,
};

/** The model's answer is untrusted: anything not backed by the facts is refused. */
export function validate(raw: string, facts: Facts): Suggestion {
  let s: Partial<Suggestion>;
  try {
    s = JSON.parse(raw);
  } catch {
    throw new Error("the answer was not valid JSON");
  }
  const { explanation, action, evidence } = s ?? {};
  if (typeof explanation !== "string" || !explanation.trim()) throw new Error("no explanation");
  if (typeof action !== "string" || !Object.prototype.hasOwnProperty.call(ACTIONS, action)) {
    throw new Error("unknown action");
  }
  if (!Array.isArray(evidence) || evidence.length === 0) throw new Error("no evidence");
  for (const name of evidence) {
    if (facts[name] === undefined || facts[name] === null) {
      throw new Error(`cites a fact that was not given: ${name}`);
    }
  }
  // Every amount quoted must be one we supplied.
  const amounts = (text: string) => (text.match(/\d+\.\d+/g) ?? []).map(Number);
  const known = new Set(amounts(JSON.stringify(facts)));
  const invented = amounts(explanation).find((n) => !known.has(n));
  if (invented !== undefined) throw new Error(`quotes an amount that was not given: ${invented}`);
  return { explanation, action: action as Action, evidence };
}

export async function explain(model: Model, facts: Facts): Promise<Suggestion> {
  const raw = await model.ask(SYSTEM, `Facts:\n${JSON.stringify(facts, null, 2)}`, SCHEMA);
  return validate(raw, facts);
}
