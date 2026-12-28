/** The network would refuse the action in its current state, so there is nothing to sign. */
export class ActionRefusedError extends Error {
  constructor(
    readonly action: string,
    readonly reason: string,
  ) {
    super(`${action} was refused: ${reason}`);
    this.name = 'ActionRefusedError';
  }
}

/** The network rejected the transaction, so it changed nothing. */
export class TransactionFailedError extends Error {
  constructor(
    readonly hash: string,
    /** Whether the same signed payload can be sponsored again. If not, its owner has to sign a new one. */
    readonly canSponsorAgain = true,
  ) {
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
