import { fromScaled, toScaled } from "../domain/money";
import { Pacs002, Pacs008 } from "./messages";

export interface StatementLine {
  paymentId: string;
  endToEndId: string;
  amount: string;
  currency: string;
}

/**
 * Bank B's own record of what it settled, with faults planted by account name:
 * MISMATCH reports 1.00 too much, GHOST adds a payment we never sent, and
 * NOSTMT leaves the payment off.
 */
export function bankBStatement(request: Pacs008, reply: Pacs002): StatementLine[] {
  if (reply.TxSts !== "ACSC" || request.CdtrAcct.startsWith("NOSTMT")) return [];

  const line: StatementLine = {
    paymentId: request.MsgId,
    endToEndId: request.EndToEndId,
    amount: request.IntrBkSttlmAmt.value,
    currency: request.IntrBkSttlmAmt.Ccy,
  };
  if (request.CdtrAcct.startsWith("MISMATCH")) {
    return [{ ...line, amount: fromScaled(toScaled(line.amount) + toScaled("1")) }];
  }
  if (request.CdtrAcct.startsWith("GHOST")) {
    // Derived from the real id, so a redelivery does not add a second ghost.
    const ghost = { ...line, paymentId: `00000000${request.MsgId.slice(8)}`, endToEndId: `GHOST-${line.endToEndId}` };
    return [line, ghost];
  }
  return [line];
}
