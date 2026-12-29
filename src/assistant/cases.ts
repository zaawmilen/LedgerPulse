// The ten situations the assistant is measured on.
import { Action } from "./explain";
import { Facts } from "./facts";

const instant: Facts = {
  rail: "instant", paymentStatus: "pending", reasonCode: null, amount: "25.0000", currency: "USD",
  ageSeconds: 180, requestSentToBankB: true, inquiriesSent: 0, holdStatus: "active", postedToLedger: false,
};
const rejected: Facts = { ...instant, paymentStatus: "rejected", holdStatus: "released" };
const batch: Facts = {
  rail: "batch", paymentStatus: "queued", reasonCode: null, amount: "25.0000", currency: "USD",
  ageSeconds: 40, holdStatus: "active", postedToLedger: false,
};

export const CASES: { name: string; facts: Facts; expected: Action }[] = [
  {
    name: "amount mismatch",
    facts: { breakType: "AMOUNT_MISMATCH", breakDetail: "Ledger 25.0000 USD, Bank B 26.0000 USD",
      ourPaymentStatus: "completed", ourAmount: "25.0000", currency: "USD" },
    expected: "investigate_with_bank",
  },
  {
    name: "missing at Bank B",
    facts: { breakType: "MISSING_AT_BANK_B", breakDetail: "We posted 25.0000 but Bank B has no record",
      ourPaymentStatus: "completed", ourAmount: "25.0000", currency: "USD" },
    expected: "investigate_with_bank",
  },
  {
    name: "missing in our ledger",
    facts: { breakType: "MISSING_IN_LEDGER", breakDetail: "Bank B settled 25.0000 for a payment we do not have",
      ourPaymentStatus: "no such payment", ourAmount: null, currency: null },
    expected: "investigate_with_bank",
  },
  { name: "sent, no reply", facts: instant, expected: "inquire_status" },
  { name: "never sent", facts: { ...instant, requestSentToBankB: false }, expected: "check_publisher" },
  { name: "closed account", facts: { ...rejected, reasonCode: "AC04" }, expected: "contact_customer" },
  { name: "unknown account", facts: { ...rejected, reasonCode: "AC01" }, expected: "contact_customer" },
  {
    name: "returned batch payment",
    facts: { ...batch, paymentStatus: "returned", reasonCode: "R02", ageSeconds: 600,
      holdStatus: "captured", postedToLedger: true },
    expected: "contact_customer",
  },
  { name: "queued for batch", facts: batch, expected: "wait" },
  {
    name: "awaiting approval",
    facts: { requestKind: "payment", requestStatus: "pending", heldBecause: "large amount",
      amount: "150.00", currency: "USD", rail: "instant", ageSeconds: 90, moneyReserved: false },
    expected: "request_review",
  },
];
