import type { FeeSponsorPort, SettlementPort, UnsignedTx } from '@kalea/settlement';
import type { AccountRef, Order } from '@kalea/shared';
import type { TimeoutActionPort } from './timeouts.js';

export interface TimeoutActionsConfig {
  settlement: Pick<SettlementPort, 'chain' | 'buildExpire' | 'buildDispute' | 'submit'>;
  sponsor: FeeSponsorPort;
  /** The account of the sponsor. `dispute` needs a caller, and after its timeout anyone can be it. */
  sponsorAccount: AccountRef;
  escrowContractId: string;
}

/**
 * The permissionless transactions of an order (ADR 0002, section 5). Nobody else signs them, so the sponsor takes
 * what was built as it is. The order changes only when their event arrives.
 */
export function createTimeoutActions({
  settlement,
  sponsor,
  sponsorAccount,
  escrowContractId,
}: TimeoutActionsConfig): TimeoutActionPort {
  const refOf = ({ escrowId }: Order) => ({ chain: settlement.chain, escrowId: escrowId! });

  async function send(built: UnsignedTx): Promise<void> {
    const signed = { chain: built.chain, signedPayload: built.payload };
    await settlement.submit(await sponsor.sponsor(signed, built));
  }

  return {
    handles: ({ chain, escrowId }) =>
      chain === settlement.chain && !!escrowId?.startsWith(`${escrowContractId}:`),
    submitExpire: async (order) => send(await settlement.buildExpire(refOf(order))),
    submitDispute: async (order) =>
      send(await settlement.buildDispute(refOf(order), sponsorAccount)),
  };
}
