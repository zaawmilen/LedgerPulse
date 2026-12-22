export class UnbalancedTransactionError extends Error {
  constructor(debits: string, credits: string) {
    super(`Transaction is not balanced: debits=${debits} credits=${credits}`);
    this.name = "UnbalancedTransactionError";
  }
}

export class EmptyTransactionError extends Error {
  constructor() {
    super("A transaction must have at least one debit and one credit entry");
    this.name = "EmptyTransactionError";
  }
}

export class InsufficientFundsError extends Error {
  constructor(accountId: string) {
    super(`Insufficient available funds on account ${accountId}`);
    this.name = "InsufficientFundsError";
  }
}

export class AccountNotFoundError extends Error {
  constructor(accountId: string) {
    // Same message for "does not exist" and "belongs to another tenant", so
    // one tenant cannot probe for another's account ids.
    super(`Account not found for this tenant: ${accountId}`);
    this.name = "AccountNotFoundError";
  }
}

export class CurrencyMismatchError extends Error {
  constructor(accountId: string, expected: string, actual: string) {
    super(`Currency mismatch on account ${accountId}: expected ${expected}, got ${actual}`);
    this.name = "CurrencyMismatchError";
  }
}

export class IdempotencyConflictError extends Error {
  constructor(key: string) {
    super(`Idempotency key reused with a different request: ${key}`);
    this.name = "IdempotencyConflictError";
  }
}
