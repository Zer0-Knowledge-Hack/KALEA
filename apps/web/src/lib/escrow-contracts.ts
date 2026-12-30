/**
 * The only contracts the dashboard lets a merchant sign for. They are built into the website and never read from the
 * API, so that a wrong API answer cannot choose them. Source: `ESCROW_CONTRACT_ID` in `apps/api/wrangler.jsonc` and
 * `contracts/stellar/deployments/testnet.md`. Update them here after a redeployment.
 */
export const PILOT_CHAIN = 'stellar:testnet';
export const ESCROW_CONTRACT_ID = 'CCR73MFQ7LAKWAGYZZAD3L72XZSODDOTI7AB6YV7BMTOCMVAQO5434OH';
/** Stellar Asset Contract of Circle's testnet USDC. */
export const USDC_CONTRACT_ID = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
