// A small local operator console. Run publisher, bank-b and settle beside it.
import { createServer, IncomingMessage } from "http";
import { getPool } from "../src/db/pool";
import { checkBooks } from "../src/ledger/checkBooks";
import { getBalance } from "../src/ledger/getBalance";
import { closeBatch, queueAchPayment, returnPayment, settleBatch } from "../src/rail/ach";
import { inquireStuckPayments } from "../src/rail/inquiry";
import { initiatePayment, InstantPaymentInput } from "../src/rail/instant";
import { createAccount, createTenant, fundAccount } from "../test/helpers/fixtures";

const PORT = Number(process.env.PORT ?? 3100);
const HOSTS = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];

let tenantId = "";
let debtor = "";
let clearing = "";
let last: InstantPaymentInput | undefined;
let notice = "Ready.";

const escape = (v: unknown) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function reset(): Promise<void> {
  tenantId = await createTenant();
  debtor = await createAccount(tenantId);
  clearing = await createAccount(tenantId);
  await fundAccount(tenantId, debtor, "1000.00");
  last = undefined;
}

function order(creditorAccount: string): InstantPaymentInput {
  return {
    tenantId,
    debtorAccountId: debtor,
    clearingAccountId: clearing,
    creditorAccount,
    amount: "25.00",
    currency: "USD",
    endToEndId: `UI-${Date.now()}`,
  };
}

async function act(path: string, form: URLSearchParams): Promise<string> {
  switch (path) {
    case "/send": {
      last = order(form.get("to") ?? "BOB-001");
      await initiatePayment(last);
      return `Sent ${last.endToEndId} to ${last.creditorAccount}.`;
    }
    case "/duplicate": {
      if (!last) return "Send a payment first.";
      const p = await initiatePayment(last);
      return `Sent ${last.endToEndId} again: same payment, ${p.status}. No second charge.`;
    }
    case "/inquire": {
      const n = await inquireStuckPayments(tenantId);
      return `Asked Bank B about ${n} unanswered payment(s).`;
    }
    case "/ach/queue":
      await queueAchPayment(order("BOB-001"));
      return "Queued for the next batch.";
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
  const button = (action: string, label: string, to?: string) =>
    `<form method="post" action="${action}">${
      to ? `<input type="hidden" name="to" value="${to}">` : ""
    }<button>${label}</button></form>`;

  const breaks = await getPool().query(
    `SELECT b.type, coalesce(p.end_to_end_id, 'unknown payment') AS ref, b.detail
     FROM recon_breaks b LEFT JOIN payments p USING (payment_id)
     WHERE b.status = 'open' AND (p.tenant_id = $1 OR p.payment_id IS NULL)
     ORDER BY b.break_id DESC LIMIT 10`,
    [tenantId]
  );

  return `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="3">
<title>LedgerPulse console</title>
<style>body{font:15px system-ui;max-width:860px;margin:24px auto;padding:0 12px}
form{display:inline-block;margin:0 6px 6px 0}button{padding:6px 12px;cursor:pointer}
table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:6px;text-align:left}
.ok{color:#176b2c}.bad{color:#b00020}</style>
<h1>LedgerPulse operator console</h1>
<p>Posted <b>${balance.posted}</b> · Held <b>${balance.held}</b> · Available <b>${balance.available}</b> USD</p>
<p class="${problems.length ? "bad" : "ok"}">${
    problems.length ? escape(problems.join("; ")) : "Books balanced"
  }</p>
<p>${escape(notice)}</p>
<h3>Instant rail</h3>
${button("/send", "Pay (accepted)", "BOB-001")}${button("/send", "Pay closed account", "CLOSED-002")}${button("/send", "Pay, reply lost", "SILENT-003")}${button("/duplicate", "Resend last request")}${button("/inquire", "Inquire unanswered (10s+)")}
<h3>Plant a reconciliation fault</h3>
${button("/send", "Amount differs", "MISMATCH-004")}${button("/send", "Extra line at Bank B", "GHOST-005")}${button("/send", "Missing at Bank B", "NOSTMT-006")}
<h3>Batch rail</h3>
${button("/ach/queue", "Queue payment")}${button("/ach/run", "Run batch")}${button("/ach/return", "Return latest")}
<p>${button("/reset", "New demo accounts")}</p>
<h3>Reconciliation breaks</h3>
${
  breaks.rows.length
    ? `<table><tr><th>Type</th><th>Reference</th><th>Detail</th></tr>${breaks.rows
        .map((b) => `<tr><td class="bad">${escape(b.type)}</td><td>${escape(b.ref)}</td><td>${escape(b.detail)}</td></tr>`)
        .join("")}</table>`
    : "<p>No open breaks. (Needs the reconciliation service running.)</p>"
}
<h3>Payments</h3>
<table><tr><th>Rail</th><th>Reference</th><th>To</th><th>Amount</th><th>Status</th><th>Code</th></tr>
${rows
  .map(
    (r) =>
      `<tr>${[r.rail, r.end_to_end_id, r.creditor_account, r.amount, r.status, r.code]
        .map((v) => `<td>${escape(v)}</td>`)
        .join("")}</tr>`
  )
  .join("")}</table>`;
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
