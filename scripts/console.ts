// A small local operator console. Run publisher, bank-b and settle beside it.
import { createServer, IncomingMessage } from "http";
import { explain } from "../src/assistant/explain";
import { gatherFacts, Subject } from "../src/assistant/facts";
import { modelFromEnv } from "../src/assistant/model";
import { audit, createOperator, decide, Outcome, proposeResolution, Rail, submitPayment } from "../src/controls/service";
import { getPool } from "../src/db/pool";
import { checkBooks } from "../src/ledger/checkBooks";
import { getBalance } from "../src/ledger/getBalance";
import { closeBatch, returnPayment, settleBatch } from "../src/rail/ach";
import { inquireStuckPayments } from "../src/rail/inquiry";
import { InstantPaymentInput } from "../src/rail/instant";
import { createAccount, createTenant, fundAccount } from "../test/helpers/fixtures";

const PORT = Number(process.env.PORT ?? 3100);
const HOSTS = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];

let tenantId = "";
let debtor = "";
let clearing = "";
let last: InstantPaymentInput | undefined;
let notice = "Ready.";
let advice: { about: string; explanation: string; action: string; evidence: string } | undefined;
let operators: { id: string; name: string; role: string }[] = [];
let actor = "";
let lastRail: Rail = "instant";

const escape = (v: unknown) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function reset(): Promise<void> {
  tenantId = await createTenant();
  debtor = await createAccount(tenantId);
  clearing = await createAccount(tenantId);
  await fundAccount(tenantId, debtor, "1000.00");
  last = undefined;
  advice = undefined;
  operators = [];
  for (const [name, role] of [["Alice", "approver"], ["Bob", "approver"], ["Carol", "operator"]] as const) {
    operators.push({ id: await createOperator(tenantId, name, role), name, role });
  }
  actor = operators[0]!.id;
}

function order(creditorAccount: string, amount = "25.00"): InstantPaymentInput {
  return {
    tenantId,
    debtorAccountId: debtor,
    clearingAccountId: clearing,
    creditorAccount,
    amount,
    currency: "USD",
    endToEndId: `UI-${Date.now()}`,
  };
}

function say(o: InstantPaymentInput, outcome: Outcome): string {
  return `${o.amount} to ${o.creditorAccount}: ${outcome}.`;
}

async function act(path: string, form: URLSearchParams): Promise<string> {
  switch (path) {
    case "/act-as": {
      const who = operators.find((o) => o.name === form.get("name"));
      if (!who) return "Unknown operator.";
      actor = who.id;
      return `Now acting as ${who.name}.`;
    }
    case "/send": {
      last = order(form.get("to") ?? "BOB-001", form.get("amount") ?? "25.00");
      lastRail = "instant";
      return say(last, await submitPayment(lastRail, last, actor));
    }
    case "/duplicate": {
      if (!last) return "Send a payment first.";
      const outcome = await submitPayment(lastRail, last, actor);
      return `${say(last, outcome)} Same request, no second charge.`;
    }
    case "/approve":
    case "/reject": {
      const decision = path === "/approve" ? "approved" : "rejected";
      return `Request ${await decide(tenantId, form.get("id") ?? "", actor, decision)}.`;
    }
    case "/propose":
      await proposeResolution(tenantId, form.get("id") ?? "", form.get("type") ?? "",
        "Confirmed with Bank B", actor);
      return "Resolution proposed. A different approver must decide.";
    case "/explain": {
      const type = form.get("type");
      const id = form.get("id") ?? "";
      const subject: Subject =
        type === "break"
          ? { type, paymentId: id, breakType: form.get("breakType") ?? "" }
          : type === "approval"
            ? { type, requestId: id }
            : { type: "payment", rail: form.get("rail") === "batch" ? "batch" : "instant", endToEndId: id };
      advice = undefined;
      try {
        const facts = await gatherFacts(tenantId, subject);
        const s = await explain(modelFromEnv(), facts);
        const about = form.get("about") ?? id;
        advice = { about, explanation: s.explanation, action: s.action,
          evidence: s.evidence.map((n) => `${n} = ${facts[n]}`).join(" · ") };
        await audit(getPool(), tenantId, actor, "asked assistant", about, `suggested ${s.action}`);
        return "The assistant made a suggestion. You decide what to do.";
      } catch (err) {
        return `No suggestion: ${(err as Error).message}`;
      }
    }
    case "/inquire": {
      const n = await inquireStuckPayments(tenantId);
      return `Asked Bank B about ${n} unanswered payment(s).`;
    }
    case "/ach/queue": {
      last = order("BOB-001");
      lastRail = "batch";
      return say(last, await submitPayment(lastRail, last, actor));
    }
    case "/ach/run": {
      const id = await closeBatch(tenantId, new Date(Date.now() + 1000));
      return id ? `Batch settled: ${await settleBatch(id)} payment(s).` : "Nothing queued.";
    }
    case "/ach/return": {
      // Only this console's own payments can be returned from it.
      const { rows } = await getPool().query(
        `SELECT payment_id FROM ach_payments WHERE tenant_id = $1 AND status = 'settled'
         ORDER BY created_at DESC LIMIT 1`,
        [tenantId]
      );
      if (!rows[0]) return "No settled batch payment to return.";
      await returnPayment(rows[0].payment_id, "R02");
      return "Latest batch payment returned (R02).";
    }
    case "/reset":
      await reset();
      return "New demo accounts created.";
    default:
      return "Unknown action.";
  }
}

async function page(): Promise<string> {
  const balance = await getBalance(debtor);
  const problems = await checkBooks(tenantId);
  const { rows } = await getPool().query(
    `SELECT 'instant' AS rail, end_to_end_id, creditor_account, amount, status,
            reason_code AS code, created_at FROM payments WHERE tenant_id = $1
     UNION ALL
     SELECT 'batch', end_to_end_id, creditor_account, amount, status,
            return_code, created_at FROM ach_payments WHERE tenant_id = $1
     ORDER BY created_at DESC LIMIT 20`,
    [tenantId]
  );
  const button = (action: string, label: string, fields: Record<string, string> = {}) =>
    `<form method="post" action="${action}">${Object.entries(fields)
      .map(([k, v]) => `<input type="hidden" name="${k}" value="${escape(v)}">`)
      .join("")}<button>${label}</button></form>`;

  const table = (head: string[], body: string[], empty: string) =>
    body.length
      ? `<table><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr>${body.join("")}</table>`
      : `<p>${empty}</p>`;
  const cells = (values: unknown[]) => values.map((v) => `<td>${escape(v)}</td>`).join("");

  // A break leaves the list once its resolution is approved.
  const breaks = await getPool().query(
    `SELECT b.payment_id, b.type, coalesce(p.end_to_end_id, 'unknown payment') AS ref, b.detail,
            a.status AS resolution
     FROM recon_breaks b
     LEFT JOIN payments p USING (payment_id)
     LEFT JOIN approval_requests a ON a.tenant_id = $1 AND a.status <> 'rejected'
       AND a.subject = 'break:' || b.payment_id || ':' || b.type
     WHERE b.status = 'open' AND (p.tenant_id = $1 OR p.payment_id IS NULL)
       AND NOT EXISTS (SELECT 1 FROM approval_requests d WHERE d.status = 'approved'
         AND d.subject = 'break:' || b.payment_id || ':' || b.type)
     ORDER BY b.break_id DESC LIMIT 10`,
    [tenantId]
  );
  const pending = await getPool().query(
    `SELECT a.request_id, a.kind, a.payload, a.reason, o.name AS maker
     FROM approval_requests a JOIN operators o ON o.operator_id = a.maker_id
     WHERE a.tenant_id = $1 AND a.status = 'pending' ORDER BY a.created_at`,
    [tenantId]
  );
  const trail = await getPool().query(
    `SELECT to_char(l.at, 'HH24:MI:SS') AS at, o.name, l.action, l.subject, l.detail
     FROM audit_log l JOIN operators o ON o.operator_id = l.actor_id
     WHERE l.tenant_id = $1 ORDER BY l.audit_id DESC LIMIT 15`,
    [tenantId]
  );
  const acting = operators.find((o) => o.id === actor);

  return `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="3">
<title>LedgerPulse console</title>
<style>body{font:15px system-ui;max-width:860px;margin:24px auto;padding:0 12px}
form{display:inline-block;margin:0 6px 6px 0}button{padding:6px 12px;cursor:pointer}
table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:6px;text-align:left}
.advice{background:#f3f6fb;border-left:4px solid #3b6fd4;padding:2px 14px;margin:12px 0}
.ok{color:#176b2c}.bad{color:#b00020}</style>
<h1>LedgerPulse operator console</h1>
<p>Posted <b>${balance.posted}</b> · Held <b>${balance.held}</b> · Available <b>${balance.available}</b> USD</p>
<p class="${problems.length ? "bad" : "ok"}">${
    problems.length ? escape(problems.join("; ")) : "Books balanced"
  }</p>
<p>Acting as <b>${escape(acting?.name)}</b> (${escape(acting?.role)}) · switch to
${operators.map((o) => button("/act-as", o.name, { name: o.name })).join("")}</p>
<p><b>${escape(notice)}</b></p>
${
  advice
    ? `<div class="advice"><h3>Assistant (suggestion only): ${escape(advice.about)}</h3>
<p>${escape(advice.explanation)}</p><p>Suggested next step: <b>${escape(advice.action)}</b></p>
<p><small>Based on: ${escape(advice.evidence)}</small></p></div>`
    : ""
}
<h3>Instant rail</h3>
${button("/send", "Pay (accepted)", { to: "BOB-001" })}${button("/send", "Pay closed account", { to: "CLOSED-002" })}${button("/send", "Pay, reply lost", { to: "SILENT-003" })}${button("/duplicate", "Resend last request")}${button("/inquire", "Inquire unanswered (10s+)")}
<h3>Limits and fraud rules</h3>
${button("/send", "Large payment (150)", { to: "BOB-001", amount: "150.00" })}${button("/send", "Over limit (900)", { to: "BOB-001", amount: "900.00" })}${button("/send", "Watch-list payee", { to: "WATCH-007" })}
<h3>Waiting for approval</h3>
${table(
  ["Request", "Why", "By", ""],
  pending.rows.map((r) => {
    const what =
      r.kind === "payment"
        ? `${r.payload.input.amount} to ${r.payload.input.creditorAccount} (${r.payload.rail})`
        : `close ${r.payload.type}`;
    return `<tr>${cells([what, r.reason, r.maker])}<td>${button("/approve", "Approve", { id: r.request_id })}${button("/reject", "Reject", { id: r.request_id })}${button("/explain", "Explain", { type: "approval", id: r.request_id, about: what })}</td></tr>`;
  }),
  "Nothing waiting."
)}
<h3>Plant a reconciliation fault</h3>
${button("/send", "Amount differs", { to: "MISMATCH-004" })}${button("/send", "Extra line at Bank B", { to: "GHOST-005" })}${button("/send", "Missing at Bank B", { to: "NOSTMT-006" })}
<h3>Batch rail</h3>
${button("/ach/queue", "Queue payment")}${button("/ach/run", "Run batch")}${button("/ach/return", "Return latest")}
<p>${button("/reset", "New demo accounts")}</p>
<h3>Reconciliation breaks</h3>
${table(
  ["Type", "Reference", "Detail", ""],
  breaks.rows.map(
    (b) =>
      `<tr><td class="bad">${escape(b.type)}</td>${cells([b.ref, b.detail])}<td>${
        b.resolution ? "awaiting approval" : button("/propose", "Propose resolution", { id: b.payment_id, type: b.type })
      }${button("/explain", "Explain", { type: "break", id: b.payment_id, breakType: b.type, about: `${b.type} ${b.ref}` })}</td></tr>`
  ),
  "No open breaks. (Needs the reconciliation service running.)"
)}
<h3>Payments</h3>
${table(
  ["Rail", "Reference", "To", "Amount", "Status", "Code", ""],
  rows.map((r) => `<tr>${cells([r.rail, r.end_to_end_id, r.creditor_account, r.amount, r.status, r.code])}<td>${
    ["completed", "settled"].includes(r.status)
      ? ""
      : button("/explain", "Explain", { type: "payment", rail: r.rail, id: r.end_to_end_id, about: r.end_to_end_id })
  }</td></tr>`),
  "None yet."
)}
<h3>Audit trail</h3>
${table(
  ["Time (database)", "Who", "Action", "Subject", "Detail"],
  trail.rows.map((r) => `<tr>${cells([r.at, r.name, r.action, r.subject, r.detail])}</tr>`),
  "Nothing yet."
)}`;
}

function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1000) req.destroy(new Error("body too large"));
    });
    req.on("end", () => resolve(new URLSearchParams(body)));
    req.on("error", reject);
  });
}

async function main(): Promise<void> {
  await reset();
  createServer(async (req, res) => {
    try {
      // No login, so accept only requests addressed to and sent from this machine.
      const origin = req.headers.origin;
      if (
        !HOSTS.includes(req.headers.host ?? "") ||
        (origin && !HOSTS.some((h) => origin === `http://${h}`))
      ) {
        res.writeHead(403).end("Forbidden");
        return;
      }
      if (req.method === "POST") {
        const form = await readForm(req);
        try {
          notice = await act(req.url ?? "", form);
        } catch (err) {
          notice = `Refused: ${(err as Error).message}`;
        }
        res.writeHead(303, { location: "/" }).end();
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(await page());
    } catch (err) {
      console.error(err);
      res.writeHead(500).end("Error: see the console log");
    }
  }).listen(PORT, "127.0.0.1", () => console.log(`console on http://localhost:${PORT}`));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
