// Demo values. A real bank sets these per customer and product.
import { toScaled } from "../domain/money";

export const RULES = {
  maxPerPayment: "500.00",
  maxPerDay: "600.00",
  approvalFrom: "100.00",
  /** This many payments to one payee within a minute are allowed. */
  maxPerMinuteToPayee: 4,
  watchPrefix: "WATCH",
};

export interface History {
  sentToday: bigint;
  sentToPayeeLastMinute: number;
}

/** Why the payment must be refused outright, or null. */
export function limitBreach(amount: string, history: History): string | null {
  const value = toScaled(amount);
  if (value > toScaled(RULES.maxPerPayment)) return `over the ${RULES.maxPerPayment} payment limit`;
  if (history.sentToday + value > toScaled(RULES.maxPerDay)) {
    return `over the ${RULES.maxPerDay} daily limit`;
  }
  return null;
}

/** Why a second person must look at it. Empty means it can go straight through. */
export function reviewReasons(amount: string, creditor: string, history: History): string[] {
  const reasons: string[] = [];
  if (toScaled(amount) >= toScaled(RULES.approvalFrom)) reasons.push("large amount");
  if (creditor.startsWith(RULES.watchPrefix)) reasons.push("payee on watch list");
  if (history.sentToPayeeLastMinute >= RULES.maxPerMinuteToPayee) {
    reasons.push("repeated payments to one payee");
  }
  return reasons;
}
