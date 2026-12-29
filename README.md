# LedgerPulse

A payments simulator that shows how money stays correct when requests are
repeated, replies are lost, processes crash and two banks' records disagree.

It is a learning and portfolio project with a fictional bank. It is not
production software and is not affiliated with any real institution.

## What it does

| Area | What you can see |
|------|------------------|
| Ledger | Double-entry, immutable entries, holds, no overdrafts |
| Events | Transactional outbox, Kafka, idempotent consumers |
| Instant rail | Simplified ISO 20022 `pacs.008` / `pacs.002` / `pacs.028` |
| Batch rail | ACH-style cut-off, settlement and returns |
| Reconciliation | A Java / Spring Boot service that reports mismatches |
| Controls | Limits, two fraud rules, maker-checker, audit trail |
| AI assistant | Explains an exception and suggests a next step |

## Architecture

```mermaid
flowchart LR
  C[Operator console] --> K[Controls] --> R[Payment rails] --> L[(PostgreSQL ledger)]
  L --> O[Outbox publisher] --> Q[[Kafka]]
  Q <--> B[Bank B simulator]
  Q --> S[Settlement] --> L
  Q --> J[Reconciliation, Java] --> D[(Breaks)]
  C -. read-only facts .-> A[AI assistant]
```

## Three decisions worth discussing

1. **A timeout is not a failure.** If Bank B does not answer, the money stays
   held and the system asks again. Releasing it could pay twice.
2. **The books are corrected by new entries, never by edits.** The database
   refuses updates and deletes on the ledger and the audit log.
3. **The AI cannot act.** It gets a few facts read in a read-only transaction,
   without account ids, names or references. Its answer is checked: a known
   action, real evidence and no invented amounts. A person decides.

## Run it

Needs Node 20+ and Docker.

```bash
npm install
docker compose -f infra/docker/docker-compose.yml --profile recon up -d --build
export DATABASE_URL=postgres://postgres:postgres@localhost:5432/ledgerpulse_dev
npm run migrate
npm run publisher &
npm run bank-b &
npm run settle &
npm run console          # http://127.0.0.1:3100
```

Tests need a `ledgerpulse_test` database: create it, then run
`npm run migrate && npm test` with `DATABASE_URL` pointing to it.

### The assistant (optional)

Set `ANTHROPIC_API_KEY` for the hosted model, or `LLM_PROVIDER=ollama` and
`OLLAMA_MODEL` for a local one. Never commit a key.

```bash
npm run eval:assistant   # ten cases against the real model
```

The checks confirm that an answer is well-formed and grounded, not that its
reasoning is right. The evaluation measures the chosen action only.

## Where it differs from a real bank

- No login: operators are simulated.
- Controls apply at the console; demo scripts call the rails directly.
- Messages are simplified JSON, not ISO 20022 XML or Nacha files.
- Reconciliation covers the instant rail only.
- Approving a break resolution records a decision; it does not post a correction.
- One database and one broker, with no high availability.

Design notes are in [docs/adr](docs/adr). The demo walkthrough is in
[docs/demo-script.md](docs/demo-script.md).
