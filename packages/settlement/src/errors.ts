/** The network rejected the transaction, so it changed nothing and can be sponsored again. */
export class TransactionFailedError extends Error {
  constructor(readonly hash: string) {
    super(`Transaction failed: ${hash}`);
    this.name = 'TransactionFailedError';
  }
}

/** The transaction may have run: check its hash before sending the same call again. */
export class TransactionUnknownError extends Error {
  constructor(
    readonly hash: string,
    cause?: unknown,
  ) {
    super(`No result for transaction ${hash}`, { cause });
    this.name = 'TransactionUnknownError';
  }
}

/** The fee sponsor does not pay for this. Trying again with the same signed payload does not help. */
export class SponsorRejectedError extends Error {
  constructor(reason: string, cause?: unknown) {
    super(`Transaction not sponsored: ${reason}`, { cause });
    this.name = 'SponsorRejectedError';
  }
}
