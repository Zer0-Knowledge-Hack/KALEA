/**
 * English copy for the documentation pages (home architecture overview, How it works, API reference, developer
 * guide, architecture). The source of truth: `DocsDictionary` is derived from this object, so the other locales
 * must provide exactly the same keys or `astro check` fails.
 * Text only. `backticks` mark inline code and are rendered by `rich()` in `lib/docs/rich.ts`.
 * Every statement describes code that exists on `main`; planned work is labelled as planned.
 */
export const docsEn = {
  ui: {
    skip: 'Skip to content',
    breadcrumbs: 'Breadcrumb',
    home: 'Home',
    docs: 'Documentation',
    onThisPage: 'On this page',
    docsNav: 'Documentation pages',
    sidebarToggle: 'Page menu',
    searchLabel: 'Search the documentation',
    searchPlaceholder: 'Search docs',
    searchEmpty: 'No results for “{q}”.',
    searchCount: '{n} results',
    searchHint: 'Press / to search',
    copy: 'Copy',
    copied: 'Copied',
    request: 'Request',
    response: 'Response',
    errors: 'Errors',
    parameters: 'Parameters',
    headers: 'Headers',
    pathParams: 'Path parameters',
    queryParams: 'Query parameters',
    bodyParams: 'Request body',
    statusCodes: 'Status codes',
    name: 'Name',
    type: 'Type',
    required: 'Required',
    optional: 'Optional',
    yes: 'Yes',
    description: 'Description',
    code: 'Code',
    status: 'Status',
    auth: 'Authentication',
    example: 'Example',
    illustrative: 'Illustrative values',
    realSample: 'Sample output from a local run of the API with demo data.',
    expandAll: 'Show details',
    select: 'Select a step to see what happens',
    selectState: 'Select a status to see where an order can go next',
    nextStatuses: 'Can move to',
    terminal: 'Terminal status: no further transitions.',
    responsible: 'Responsible',
    previous: 'Previous',
    next: 'Next',
    readMore: 'Read more',
    labels: {
      implemented: 'Available',
      simulated: 'Demo · simulated',
      testnet: 'Testnet',
      planned: 'Coming soon',
      none: 'Not implemented',
    },
    owners: {
      you: 'Your system',
      kalea: 'Kalea API',
      chain: 'On-chain escrow',
      partner: 'Local partner',
    },
  },
  authLabels: {
    none: 'None',
    apiKey: 'API key',
    merchant: 'Merchant token',
    actor: 'API key or merchant token',
  },
  groups: {
    public: 'Public and health',
    integrator: 'Integrator API',
    lifecycle: 'Order lifecycle',
    merchant: 'Merchant API',
  },
  rateLimits: {
    demo: '30 requests per minute per IP',
    auth: '60 requests per minute per IP',
    transactions: '60 requests per minute per integrator or merchant, shared by build and submit',
    evidence: '60 requests per minute per integrator or merchant',
  },
  params: {
    action: 'What the owner is going to sign.',
    evidence: 'SHA-256 hash of the payment receipt, in lowercase hex. Only for `mark_paid`.',
    category: 'What the file shows. It does not change how it is handled.',
    transactionId: 'The `id` of the transaction the API built.',
    signedPayload: 'What the wallet returned after signing the `payload`.',
    id: 'Order id returned when the order was created, for example `ord_…`.',
    country:
      'ISO 3166-1 alpha-2 country code from the catalog: BO, AR, BR, CO, PE, MX, CL or EC. Only BO, BR, PE and MX have demo pricing.',
    side: '`buy` is an on-ramp (the end user pays fiat and receives USDC). `sell` is an off-ramp.',
    rail: 'Local payment rail available in the country, for example `pix`, `spei`, `yape`, `qr_simple`, `bank_transfer`, `cci`.',
    amount: 'Positive number. Its unit is set by `amountIn`.',
    amountIn:
      'Which side of the conversion `amount` is fixed in: `fiat` (local currency) or `usdc`.',
    kind: '`transfer` (default) or `qr_payment`. A QR payment is only allowed on `sell` orders.',
    quoteId:
      'Id of the quote to turn into an order, for example `qte_…`. It must be yours, unexpired and not used by another order.',
    endUserRef:
      'Opaque reference to your end user (1 to 128 characters). Kalea never interprets it.',
    endUserAccount:
      'Your end user’s account on the network of the quote, in CAIP-10 form: `stellar:testnet:G…`. It receives the USDC on a buy and provides it on a sell. It cannot change once the order exists, and it needs a USDC trustline on Stellar.',
    payee:
      'Required when the quote `kind` is `qr_payment` and not allowed otherwise. Object with `qrPayload`, the third-party QR to pay (1 to 2048 characters).',
    type: 'The status to move the order to. Allowed values depend on who calls and on the order side; see the lifecycle rules.',
    account: 'Stellar public key (G…) of the merchant that wants to sign in.',
    transaction:
      'The challenge transaction returned by the challenge route, signed by the merchant account, as XDR.',
    limit: 'Maximum number of entries in the page, from 1 to 100. Default 50.',
    cursor: 'The `nextCursor` of the previous page. Opaque: do not build or change it.',
  },
  endpoints: {
    health: {
      summary: 'Health check',
      purpose: 'Confirms the process is up and reports the Stellar network it is configured for.',
    },
    demoCorridors: {
      summary: 'List demo corridors',
      purpose:
        'Public catalog of priced corridors with their rails, order kinds and the source of the reference rate. Used by the landing quote demo.',
    },
    demoQuote: {
      summary: 'Request a demo quote',
      purpose:
        'Public, unauthenticated quote with the shared demo pricing. It returns the end-user view only: no fee and no breakdown. A degraded reference rate is accepted here because the endpoint is labelled as a demo.',
    },
    corridors: {
      summary: 'List corridors',
      purpose:
        'The corridors your integration can quote and order: country, currency, rails, sides, order kinds and the reference rate source.',
    },
    quotes: {
      summary: 'Create a quote',
      purpose:
        'Prices one conversion with a fixed all-in rate. The response adds `integratorFeeUsdc`, the fee that will be debited from your prefunded balance when the order is released. If the reference rate is degraded the call fails with 503 instead of quoting a stale value. Keep the returned `id`: an order is created from it within five minutes.',
    },
    createOrder: {
      summary: 'Create an order',
      purpose:
        'Turns one of your quotes into an order with exactly its price and amounts, even if the market rate changed. It picks the best-rated merchant with enough free capacity, checks that your available prefunded balance covers the fee, and creates the order in `created` status. Each quote creates one order: repeating the same request returns the original order with 200.',
    },
    listOrders: {
      summary: 'List your orders',
      purpose:
        'Every order created by the calling integrator. There is no pagination or filtering yet.',
    },
    getOrder: {
      summary: 'Get an order',
      purpose: 'Reads one order. Orders of other integrators answer 404, never 403.',
    },
    orderHistory: {
      summary: 'Get the history of an order',
      purpose:
        'Every change of the order and every rejected request or escrow event, oldest first, with actor, reason code and, where they exist, transaction and evidence hashes. Of the evidence of a dispute, only yours is shown. Entries are never changed or deleted. The list is paginated: while `nextCursor` is not null, send it back as `cursor` to read the next page.',
    },
    cancelOrder: {
      summary: 'Cancel an order',
      purpose:
        'Shortcut for the `cancelled` transition on behalf of the integrator. It is only valid while the lifecycle allows it.',
    },
    balance: {
      summary: 'Read your balance',
      purpose:
        'Prefunded USDC balance, the part reserved by fees of open orders, what is available, and the fees paid so far.',
    },
    buildTransaction: {
      summary: 'Build an order transaction',
      purpose:
        'Returns what the owner of an action has to sign, on a network that settles on-chain. On a buy order the merchant locks and releases, and the integrator marks the payment or cancels; on a sell order it is the other way around. Either party can dispute. It has to be submitted within one minute.',
    },
    submitTransaction: {
      summary: 'Submit a signed transaction',
      purpose:
        'Takes the signed payload, checks it against what the API built, pays the network fee and submits it once. The order does not change here: it moves when the event of its escrow arrives. With `confirmed: false` the result is not known yet: read the order for two minutes. If its status has not changed by then, build and sign a new transaction. The network refuses an action that already ran, so it never happens twice.',
    },
    addEvidence: {
      summary: 'Add evidence to a dispute',
      purpose:
        'Adds a file to an order in `disputed` status, for the arbiter to read. The body is the file itself: a JPEG, a PNG or a PDF of up to 2 MB (2,000,000 bytes). Each party can add up to five, and neither can change or delete them. The API computes the SHA-256 `hash` and records it in the history. Sending the same file again returns the first record with 200. The order does not change. This is a pilot: send test files only, never a real receipt.',
    },
    listEvidence: {
      summary: 'List your evidence',
      purpose:
        'The records of the files that the caller added to the order, oldest first. The other party’s files are not listed.',
    },
    orderEvent: {
      summary: 'Advance the order lifecycle (simulation)',
      purpose:
        'Moves an order through the lifecycle, only if the order does not settle on-chain. It is a simulation of what the escrow does on-chain: no funds move and the escrow id is synthetic. Each transition is checked with `canTransition()` and with who is allowed to perform it. Repeating the transition that produced the current status returns the order unchanged.',
    },
    challenge: {
      summary: 'Start a merchant sign-in (SEP-10)',
      purpose:
        'Returns a Stellar challenge transaction signed by the server, valid for 300 seconds, for the merchant wallet to sign.',
    },
    token: {
      summary: 'Exchange the signed challenge for a token',
      purpose:
        'Verifies domain, server signature and client signature, then checks that the account belongs to a registered merchant and returns a JWT valid for 24 hours.',
    },
    merchantOrders: {
      summary: 'List the merchant’s orders',
      purpose:
        'Orders assigned to the merchant. Merchants see exact amounts plus their reward, never Kalea’s fee, the integrator id or the end-user reference.',
    },
    merchantRewards: {
      summary: 'List the merchant’s rewards',
      purpose:
        'Reward entries created when orders are released, each locked for 7 days, with the locked and unlocked totals. There is no withdrawal endpoint yet.',
    },
  },
  errors: {
    invalid_json: 'The body is not valid JSON.',
    invalid_request: 'A field is missing or has the wrong type. The message names the field.',
    unsupported_country: 'The country has no pricing yet.',
    unsupported_order_kind: '`qr_payment` was requested on a `buy` order.',
    unsupported_rail: 'The rail is not available in that country.',
    invalid_amount:
      'The amount is not a positive, finite number, or the recipient would get less than 1 USDC.',
    invalid_account: 'The account is not valid on that network, or it belongs to another one.',
    account_cannot_receive_usdc:
      'The end user’s account cannot receive this amount of USDC, for example because it has no USDC trustline. No order was created and the quote is still usable. Checked on networks where the API settles on-chain.',
    missing_api_key: 'No API key was sent.',
    invalid_api_key: 'The API key is not recognised.',
    missing_token: 'No merchant token was sent.',
    invalid_token: 'The merchant token is invalid, expired or no longer linked to a merchant.',
    missing_credentials: 'Neither an API key nor a merchant token was sent.',
    invalid_signature: 'The signed challenge is invalid, unsigned or expired.',
    insufficient_balance: 'Your available prefunded balance does not cover the fee of this order.',
    forbidden_actor:
      'The caller is not allowed to make that transition on this order, or the order is disputed and disputes cannot be resolved through the API yet.',
    unknown_merchant: 'The signed account is not a registered merchant.',
    order_not_found: 'The order does not exist or belongs to someone else.',
    quote_not_found:
      'The quote does not exist, belongs to someone else or expired more than an hour ago.',
    quote_expired: 'The quote expired. Request a new one and show the new price to your end user.',
    idempotency_key_reused:
      'The `Idempotency-Key` was already used for a different request. Send a new key.',
    quote_already_used:
      'The quote already created an order with a different `endUserRef`, `endUserAccount` or `payee`. Request a new quote.',
    not_found: 'The route does not exist.',
    settlement_unavailable:
      'This order does not settle on-chain, so it has no transactions to sign.',
    order_not_disputed: 'Only an order in `disputed` status takes evidence.',
    evidence_limit_reached: 'You already added five files to this order.',
    file_too_large: 'The file is larger than 2 MB (2,000,000 bytes).',
    unsupported_file_type:
      'The file is not a JPEG, a PNG or a PDF. Its content is checked, not its declared type.',
    settled_on_chain: 'This order changes only through its escrow. Request a transaction instead.',
    lock_in_flight:
      'The lock of this order was already sent, so the order cannot be cancelled by request.',
    lock_window_closed: 'The order is about to expire, so there is no time left to sign its lock.',
    action_refused:
      'The escrow would refuse the action now, for example because a deadline passed.',
    transaction_not_found: 'The transaction does not exist, or someone else requested it.',
    transaction_expired: 'It was not submitted within one minute. Request a new one.',
    transaction_in_progress: 'It was already sent. Read the order to see its result.',
    transaction_rejected:
      'The signed payload is not what the API built, or its signature is not valid.',
    transaction_failed: 'The network rejected it and nothing changed. Request a new one.',
    invalid_transition: 'The order cannot move from its current status to the requested one.',
    no_merchant_capacity: 'No merchant serves that country and rail with enough free capacity.',
    rate_limited: 'Too many requests. Wait for the number of seconds in the `Retry-After` header.',
    internal_error: 'Unexpected server error. The body never contains internal details.',
    reference_rate_unavailable: 'The reference rate for that country is degraded. Retry shortly.',
    network_unavailable: 'The settlement network could not be reached. Retry shortly.',
  },
  home: {
    arch: {
      eyebrow: 'Architecture',
      headline: 'Three layers, one order.',
      sub: 'Your backend talks to the API. The API prices and tracks the order. The escrow enforces the money rules.',
      layers: [
        {
          title: 'Your system',
          items: ['Backend with an API key', 'Your own user experience', 'Optional markup'],
        },
        {
          title: 'Kalea API',
          items: [
            'Quotes and order matching',
            'Order lifecycle and fees',
            'Reference rates from CoinGecko and Yadio',
          ],
        },
        {
          title: 'Settlement',
          items: [
            'Soroban escrow on Stellar testnet',
            'Anchor escrow on Solana devnet',
            'API connection: planned',
          ],
        },
      ],
      cta: 'Read the architecture',
    },
    links: {
      how: {
        title: 'How it works',
        body: 'The full lifecycle, from quote to release, and who is responsible for each step.',
      },
      api: {
        title: 'API reference',
        body: 'Every route with parameters, status codes, errors and examples you can copy.',
      },
      guide: {
        title: 'Developer guide',
        body: 'A ten-step path from your first request to a production checklist.',
      },
      architecture: {
        title: 'Architecture',
        body: 'Components, request lifecycle, settlement and external services, with their real status.',
      },
    },
  },
  how: {
    meta: {
      title: 'How Kalea works · Quote, order, escrow and release',
      description:
        'The complete lifecycle of a Kalea order: API request, quote, order, escrow, local payment, release, states and error handling.',
    },
    eyebrow: 'How it works',
    title: 'From your API call to settled USDC.',
    intro:
      'Kalea is infrastructure that your backend calls. This page follows one order from the first request to the release, says which component is responsible for each step, and marks what is simulated today.',
    flowTitle: 'The life of one order',
    steps: [
      {
        title: 'Your system',
        detail:
          'Authenticates with an API key and calls the `/v1` API over HTTPS. Your end user never talks to Kalea directly.',
        owner: 'you' as const,
        status: 'implemented' as const,
      },
      {
        title: 'Kalea API',
        detail:
          'Applies CORS, checks the credential, validates the body with Zod and answers with JSON or a uniform error.',
        owner: 'kalea' as const,
        status: 'implemented' as const,
      },
      {
        title: 'Quote',
        detail:
          'Reads the reference rate, applies the markup or discount for the side and returns one all-in price with exact amounts.',
        owner: 'kalea' as const,
        status: 'implemented' as const,
      },
      {
        title: 'Order',
        detail:
          'Takes the price of the quote, matches the best-rated merchant with free capacity and reserves your fee against your prefunded balance.',
        owner: 'kalea' as const,
        status: 'implemented' as const,
      },
      {
        title: 'Escrow lock',
        detail:
          'The party that provides USDC locks the fixed total in a per-order escrow. The API can build and submit this transaction on Stellar testnet; the hosted pilot has not enabled it yet and simulates this step.',
        owner: 'chain' as const,
        status: 'simulated' as const,
      },
      {
        title: 'Local payment',
        detail:
          'The party that provides fiat pays the other over Pix, SPEI, Yape or another rail, from its own account, and marks the order as paid. Kalea never holds that money.',
        owner: 'partner' as const,
        status: 'simulated' as const,
      },
      {
        title: 'Release',
        detail:
          'The fiat recipient confirms. The escrow pays the recipient, the merchant reward vault and the insurance fund, and your fee is debited from your balance.',
        owner: 'chain' as const,
        status: 'simulated' as const,
      },
      {
        title: 'Completed',
        detail: 'The order is `released`. The merchant reward stays locked for 7 days.',
        owner: 'kalea' as const,
        status: 'simulated' as const,
      },
    ],
    s: {
      integrate: {
        title: 'What happens when a business integrates',
        p: [
          'An integrator is identified by an API key. Keys are listed in the server configuration as `integratorId:key` pairs, hashed with SHA-256 when the API starts, and only the hashes are kept in memory.',
          'Each integrator has a prefunded USDC balance and a fee in basis points. The fee is the only revenue of Kalea: it is debited from that balance when an order is released and is never part of the amounts the end user sees.',
          'Merchants are the other side. They are independent liquidity partners that move local fiat from their own accounts. They sign in with a wallet and see their orders and rewards through a separate, narrower API.',
        ],
      },
      request: {
        title: 'How a request is processed',
        p: [
          'Every request goes through the same pipeline. A failure at any step stops the pipeline and returns the uniform error shape `{ "error": { "code", "message" } }`.',
        ],
        list: [
          'CORS: only the configured web origin may call the API from a browser. Server-to-server calls are not affected.',
          'Rate limit: only the public demo routes and the merchant sign-in routes are limited, per IP, with a fixed window.',
          'Authentication: an integrator API key, a merchant token, or none, depending on the route.',
          'Validation: the body is parsed as JSON and checked against a Zod schema. Malformed input answers 400.',
          'Logic: pricing, matching and lifecycle live in the shared domain package, not in the route handlers.',
          'Response: JSON. Unexpected errors answer a generic 500 without internal details.',
        ],
      },
      quote: {
        title: 'How quotes are generated',
        p: [
          'A quote starts from a mid-market reference rate in local currency per USDC. On a buy the all-in rate is the mid rate plus a markup; on a sell it is the mid rate minus a discount. The demo pricing uses 200 and 150 basis points.',
          'The spread funds two things inside the order: the merchant reward (150 basis points of the end-user USDC amount) and the insurance fund contribution (10 basis points). Your fee is separate and comes from your prefunded balance.',
          'Rounding never underfunds the escrow: the variable side of the conversion rounds against the end user by at most one unit, and the fee, reward and insurance round down. USDC uses 7 decimals.',
          'The reference rate comes from a port. Each currency has its own source: CoinGecko for Brazil and Mexico, and Yadio, which follows the free market, for Bolivia and Peru. Without its source configured, a country uses the demo rate. If a live rate is stale, rejected or unavailable, integrator quotes answer 503 instead of using an outdated value.',
          'A quote carries `expiresAt`, five minutes ahead. The quote is stored under its `id`, and until it expires an order can be created from it at exactly that price, even if the reference rate changes in between.',
        ],
      },
      order: {
        title: 'How an order is created',
        p: [
          'An order is created from a quote: you send the `quoteId`, your `endUserRef`, the `endUserAccount` and, for QR payments, the payee. The price and amounts are the ones in the quote. The API then selects a merchant that serves the country and rail, has enough capacity after subtracting what it has already committed to open orders, and has the best rating (ties go to the larger capacity).',
          'Before creating the order it checks that your available balance, which is your balance minus the fees reserved by open orders, covers this order’s fee. The order starts in `created` with no escrow.',
        ],
      },
      funds: {
        title: 'How funds are handled',
        p: [
          'The USDC provider locks the fixed total in the escrow before anyone sends fiat. Who that is depends on the side.',
        ],
        columns: ['', 'Buy (on-ramp)', 'Sell (off-ramp)'],
        rows: [
          ['USDC provider and depositor', 'The merchant', 'The end user'],
          ['Locked in escrow', 'End-user amount + reward + insurance', 'The end-user USDC amount'],
          ['Pays fiat', 'The end user', 'The merchant'],
          ['Receives USDC on release', 'The end user', 'The merchant (minus reward and insurance)'],
          ['Confirms and releases', 'The merchant', 'The end user'],
        ],
        after: [
          'On release the escrow splits the funds atomically: the recipient, the merchant reward vault and the insurance fund. Your fee is never taken from the escrow.',
          'Today the API reproduces that bookkeeping in memory when an order is released: it debits your fee, adds a reward entry that unlocks seven days later, and adds the insurance amount to a counter.',
        ],
      },
      rails: {
        title: 'How local payment rails interact',
        p: [
          'Local rails are used only between the end user and the merchant, from their own bank or fintech accounts. Kalea does not connect to Pix, SPEI or Yape and never receives that money.',
          'The catalog maps countries to rails: Pix in Brazil, SPEI in Mexico, Yape and CCI in Peru, QR Simple and bank transfer in Bolivia, plus Argentina, Colombia, Chile and Ecuador in the catalog without pricing yet. The party that pays fiat marks the order as paid and, on-chain, attaches a 32-byte hash of the payment receipt.',
          'A QR payment is a sell order where the merchant pays a third-party QR code instead of paying the end user. It uses the same statuses.',
        ],
      },
      settlement: {
        title: 'How settlement works',
        p: [
          'Kalea settles only USDC, through one escrow per order. Two escrow implementations exist with the same lifecycle, roles and release split: a Soroban contract deployed on Stellar testnet and an Anchor program deployed on Solana devnet.',
          'On Stellar, the API can build every transaction of an order for its owner to sign, submit it and follow the events of the escrow. The hosted pilot has not enabled this yet: there, the lifecycle you drive through `POST /v1/orders/{id}/events` is a simulation with synthetic escrow ids. The Solana program is not connected to the API.',
          'Where settlement is enabled, the escrow, not the API, is the authority for deadlines, signers and the release split.',
        ],
      },
      states: {
        title: 'How transaction states change',
        p: [
          'There is one lifecycle for every order. Select a status to see where it can go. The transitions come straight from the shared package that the API uses.',
        ],
        who: 'Who can drive each transition through the API',
        columns: ['Transition', 'Buy', 'Sell'],
        actors: { integrator: 'Integrator', merchant: 'Merchant', either: 'Either' },
        note: '`expired` stands in for the timeout trigger and `disputed` for “either party”. The simulation does not check real deadlines. Leaving `disputed` is not available through the API.',
      },
      errors: {
        title: 'How errors and exceptional conditions are handled',
        list: [
          'No merchant can take the order: 409 `no_merchant_capacity`. Try again later or with another rail.',
          'Not enough prefunded balance: 402 `insufficient_balance`.',
          'The quote expired: 409 `quote_expired`. Request a new quote and confirm the new price with your end user.',
          'Reference rate degraded: 503 `reference_rate_unavailable`. Retry shortly.',
          'Invalid transition or repeated event: a repeat of the transition that produced the current status is accepted and returns the order unchanged; any other impossible move is 409 `invalid_transition`.',
          'Wrong actor: 403 `forbidden_actor`, for example a merchant trying to mark fiat as sent on a buy order.',
          'Timeouts and refunds: the contracts refund the depositor when the payment deadline passes, and never refund automatically after fiat is marked as sent; from there the order can only be released or disputed. Each order carries its limits in seconds: `paymentTimeoutSecs` to pay after the lock (5 minutes by default) and `confirmationTimeoutSecs` to confirm the payment (15 minutes by default). Once the escrow is locked, `paymentDeadline` is the exact time the payment window ends: use it to show a countdown.',
          'Disputes: the escrow freezes until an arbiter resolves it to release or refund. Who resolves disputes and the evidence deadlines are still open product decisions, and the API cannot resolve a dispute yet.',
        ],
      },
      trust: {
        title: 'Transparency and security',
        list: [
          'Fiat never touches Kalea. USDC is held by a per-order escrow with fixed amounts.',
          'API keys are stored only as SHA-256 hashes and compared in constant time.',
          'The contracts check the signer of every transition, keep terminal statuses terminal, and cap the reward and insurance relative to the order.',
          'The code is open: contracts, API and this site are in the public repository, and the deployed addresses and test transactions are published.',
          'The contracts have not been audited, and the Stellar deployment predates the review fixes. Everything runs on test networks with demo data.',
        ],
      },
    },
  },
  api: {
    meta: {
      title: 'Kalea API reference · Endpoints, authentication and errors',
      description:
        'Reference for the Kalea REST API: authentication, conventions, every endpoint with parameters, status codes, errors and examples.',
    },
    eyebrow: 'API reference',
    title: 'The Kalea REST API.',
    intro:
      'Every route below exists in the API on `main`. Example responses are real output from the code running with demo data, so values are illustrative.',
    s: {
      overview: {
        title: 'Overview',
        p: [
          'The API lets a business quote a conversion between local currency and USDC, create an order, follow it to release and read its prefunded balance. It also exposes a public demo quote and a narrow merchant API.',
          'It is a JSON REST API built with Hono. The pricing, matching and lifecycle rules are in the shared domain package, so the same code that prices a quote also validates every status change.',
        ],
        list: [
          'Base URL: the address where you run `apps/api`. Locally it is `http://localhost:8787` (set with `PORT`). No hosted production API is published in the repository.',
          'Environment: testnet. `GET /health` returns the configured Stellar network; `public` is selectable by configuration but nothing is deployed for real funds.',
          'Versioning: routes live under `/v1`. There is no version header, and no deprecation policy is documented yet.',
          'SDK: none yet. The examples use plain HTTP and are examples, not an official client.',
        ],
      },
      authentication: {
        title: 'Authentication',
        p: [
          'Integrators send their API key in the `X-API-Key` header or as `Authorization: Bearer <key>`. Keep the key on your server: it is a secret, and a browser or mobile app must never contain it.',
          'Merchants sign in with a Stellar wallet using SEP-10. They request a challenge with `GET /v1/merchants/auth/challenge`, sign it in their wallet and exchange it at `POST /v1/merchants/auth/token` for a JWT valid for 24 hours, sent as `Authorization: Bearer <token>`.',
          '`POST /v1/orders/{id}/events` accepts either credential. The public demo routes and the health check need none.',
        ],
        keyNote:
          'Replace `<your_api_key>` with a key from your own configuration. Never paste a real key into code you share.',
      },
      conventions: {
        title: 'Request and response conventions',
        list: [
          'Bodies are JSON with `Content-Type: application/json`. Amounts are JSON numbers.',
          'USDC amounts use up to 7 decimals. Fiat amounts use the currency’s minor units: 2 decimals, and 0 for CLP.',
          'The recipient of the USDC must get at least 1 USDC, the minimum of the escrow contracts. On a sell the recipient is the merchant, after the reward and insurance, so the smallest sell is slightly above 1 USDC.',
          'Timestamps are ISO 8601 strings in UTC.',
          'Order ids look like `ord_<uuid>`. Every integrator sees only its own orders.',
          'Lists are not paginated yet.',
          'CORS allows a single configured origin and the headers `Authorization`, `Content-Type` and `X-API-Key`.',
        ],
      },
      errors: {
        title: 'Errors',
        p: [
          'Every error has the same shape and a stable machine-readable `code`. Branch on `code`, not on `message`.',
        ],
      },
      limits: {
        title: 'Rate limits',
        p: [
          'Only two groups of routes are limited, per IP and per API process, with a fixed window of one minute: the public demo routes (30 requests) and the merchant sign-in routes (60 requests). The answer is 429 with `Retry-After` in seconds.',
          'Integrator routes are not rate limited yet. The limiter keeps its state in memory, so it is not shared between processes.',
        ],
      },
      endpoints: {
        title: 'Endpoints',
        p: ['Open an endpoint to see its parameters, status codes and examples.'],
      },
      explorer: {
        title: 'Try the public demo',
        p: [
          'Send a real request to the public demo quote route. No key is needed. The default base URL is the local API; if it is not running you will see a network error. Nothing is sent anywhere else.',
        ],
        baseUrl: 'Base URL',
        body: 'Request body',
        send: 'Send request',
        sending: 'Sending…',
        failed: 'Could not reach the API. Start it with `pnpm dev:api` or change the base URL.',
        success: 'Response received.',
        apiError: 'The API answered with an error status; the response is shown below.',
        timeout: 'The API took too long to answer (8 seconds). Check that it is running.',
        offline: 'You are offline. This request needs the API.',
      },
      webhooks: {
        title: 'Webhooks',
        p: [
          'Instead of polling, your server can receive a `POST` each time one of your orders changes status (`order.status_changed`), and one reminder 90 seconds before the payment deadline (`order.payment_reminder`) while the fiat payment is not marked. To enable them, send your `https` URL to the Kalea operator, who gives you a signing secret.',
          'The API does not contact your end users. Use the reminder to tell yours to pay and confirm the payment in time.',
        ],
        list: [
          '`actionRequiredBy` says who has to act: `end_user`, `merchant` or `null`. The fiat payer is the end user on a buy and the merchant on a sell.',
          'Answer with a 2xx status within 10 seconds. Any other answer, a redirect included, counts as a failure.',
          'A failed delivery is retried after 30 seconds, 2 minutes, 10 minutes, 1 hour, 6 hours and 24 hours. A reminder is not retried after the deadline.',
          'The same webhook can arrive more than once, always with the same `webhook-id`: ignore the ones you already handled.',
          'Webhooks can arrive out of order: read `GET /v1/orders/{id}` before you act.',
          'They carry no amounts, accounts or personal data. Creating an order sends none, because you get it in the response.',
          'On the hosted pilot they are sent once a minute, so one can take about a minute to arrive.',
        ],
        verifyTitle: 'Verify the signature',
        verify: [
          'Check every request before you trust it. The signature is an HMAC-SHA256 of the id, the timestamp and the raw body, and follows Standard Webhooks (standardwebhooks.com), so its libraries work too. Use the body exactly as received, before parsing it.',
        ],
      },
      sdk: {
        title: 'SDKs and examples',
        p: [
          'There is no SDK in the repository. The code samples use `curl`, JavaScript (`fetch`) and Python (`requests`) against the HTTP API and are labelled as examples. To verify webhooks you can use any Standard Webhooks library.',
        ],
      },
    },
  },
  guide: {
    meta: {
      title: 'Developer guide · Integrate the Kalea API step by step',
      description:
        'A practical path from your first request to a production checklist: authentication, quotes, orders, responses, retries and security.',
    },
    eyebrow: 'Developer guide',
    title: 'Integrate Kalea in ten steps.',
    intro:
      'Follow the steps in order. Each one uses routes that exist today. Everything runs against a local API with demo data.',
    stepLabel: 'Step {n}',
    steps: [
      {
        id: 'introduction',
        title: 'Introduction',
        p: [
          'Kalea lets your backend offer on-ramps, off-ramps and QR payments. Your server asks for a quote, creates an order and follows it until it is released. A local liquidity partner moves the fiat; USDC settles through a per-order escrow.',
          'An integration needs a server that can keep a secret, a prefunded USDC balance with Kalea, and a way for your end user to pay or receive local money.',
        ],
      },
      {
        id: 'prerequisites',
        title: 'Prerequisites',
        list: [
          'Node.js 22.23.4 or later and pnpm 11 to run the API from the repository.',
          'An API key for your integrator, set in `INTEGRATOR_API_KEYS` of the API as `integratorId:key` (24 characters or more).',
          'A prefunded balance. In the demo data `int_wallet` has 5,000 USDC and `int_payments` 25,000 USDC.',
          'A server-side place to store the key. Never ship it in a browser or mobile app.',
        ],
        run: 'Start the API and the web app from the repository root:',
      },
      {
        id: 'authentication',
        title: 'Authentication',
        p: [
          'Send the key on every integrator request. The API hashes it and compares it in constant time. A missing key answers 401 `missing_api_key`; an unknown one answers 401 `invalid_api_key`.',
        ],
      },
      {
        id: 'first-request',
        title: 'First API request',
        p: [
          'List the corridors you can quote. The response shows countries, currencies, rails, sides and where the reference rate comes from.',
        ],
      },
      {
        id: 'quote',
        title: 'Generate a quote',
        p: [
          'Ask for a quote by country, side, rail, amount and which side of the conversion the amount is fixed in. The result is a fixed all-in price. `integratorFeeUsdc` is what you will pay when the order is released. Show your end user only the all-in price and amounts.',
          'Keep the quote `id`. The price holds for five minutes: if your user confirms before `expiresAt`, the order is created at exactly that price. After that, request a new quote.',
        ],
      },
      {
        id: 'order',
        title: 'Create and manage an order',
        p: [
          'Create the order with the `quoteId`, your own `endUserRef` and the `endUserAccount` that receives or provides the USDC. The order has exactly the amounts of the quote. Kalea matches a merchant and returns the order in `created`. Then follow it by reading `GET /v1/orders/{id}`.',
          'The statuses are `created`, `escrow_locked`, `fiat_sent`, `released`, `cancelled`, `expired` and `disputed`. In the hosted pilot you drive them with `POST /v1/orders/{id}/events`, as a simulation. Where settlement is enabled, each party signs its transaction instead and the order follows its escrow. On a buy order the merchant locks the escrow, you mark fiat as sent for your end user and the merchant releases; on a sell order you lock, the merchant marks fiat as sent and you release.',
        ],
      },
      {
        id: 'responses',
        title: 'Handle responses and errors',
        p: [
          'Success is 200, or 201 for a newly created order. Errors have the shape `{ "error": { "code", "message" } }`. Handle at least `insufficient_balance` (top up your balance), `no_merchant_capacity` (retry later), `quote_expired` (request a new quote), `account_cannot_receive_usdc` (ask the end user to add a USDC trustline), `reference_rate_unavailable` (retry shortly) and `invalid_transition` (re-read the order).',
        ],
      },
      {
        id: 'integration',
        title: 'Integration considerations',
        list: [
          'Idempotency: repeating the transition that produced an order’s current status is safe and returns the order unchanged. `POST /v1/orders` accepts an optional `Idempotency-Key` header (1–255 printable ASCII characters, no whitespace): repeating the same key and body returns the original order with 200 even after the quote expires, while reusing a key with a different body returns `409 idempotency_key_reused`.',
          'Retries: retry 429 after `Retry-After`, and 503 after a short delay with backoff. Do not retry other 4xx errors without changing the request.',
          'Webhooks: receive each status change and a payment reminder, and verify the signature. Without them, poll `GET /v1/orders/{id}`.',
          'Pagination: not implemented. `GET /v1/orders` returns all of your orders.',
          'Amounts: keep the exact values the API returns; they are fixed when the order is created.',
        ],
      },
      {
        id: 'security',
        title: 'Security',
        list: [
          'Keep the API key on your server, outside source control, and rotate it if it leaks. Use a different key for each environment.',
          'Call the API from your backend, never from your end user’s device.',
          'Use HTTPS everywhere outside local development.',
          'Treat the order and quote responses as the source of truth for amounts. Do not recompute them.',
          'Do not log keys or merchant tokens. Error messages never contain them.',
        ],
      },
      {
        id: 'production',
        title: 'Production readiness',
        p: [
          'The platform is a testnet prototype. This checklist separates what you can do today from what depends on Kalea. It is a local aid; ticking a box saves nothing.',
        ],
        checklist: [
          'The API key is stored as a secret and never sent to a browser.',
          'Every call handles the error codes listed in the API reference.',
          'A retried order request repeats the same `quoteId` instead of requesting a new quote.',
          'You poll order status and handle every terminal status: released, cancelled and expired.',
          'You show your end users only the all-in price and exact amounts.',
          'You know that the hosted pilot simulates settlement and that contracts are unaudited test deployments.',
          'Before real funds: persistent storage, real escrow connection, an external audit and licensing per country are still pending.',
        ],
      },
    ],
    code: {
      run: 'pnpm install\ncp apps/api/.env.example apps/api/.env   # then set your own test values\npnpm dev                                  # web on :3000, API on :8787',
      health: 'curl http://localhost:8787/health',
    },
  },
  arch: {
    meta: {
      title: 'Kalea architecture · Components, request lifecycle and settlement',
      description:
        'How Kalea is built: frontend, API, shared domain, escrow contracts, external services, persistence, security and infrastructure, with real status.',
    },
    eyebrow: 'Architecture',
    title: 'How Kalea is built.',
    intro:
      'Kalea is a pnpm monorepo with a static web site, a Hono API, a shared domain package and two independent escrow implementations. This page only lists components that exist or are explicitly planned, and says which is which.',
    s: {
      overview: {
        title: 'High-level architecture',
        p: [
          'Responsibility is split on purpose. Off-chain code prices, matches and keeps accounts. On-chain code only holds funds and enforces the lifecycle. The API never signs for a depositor or recipient.',
        ],
        layers: [
          {
            title: 'Presentation',
            items: [
              '`apps/web`: Astro and Preact, static output',
              'Landing, documentation, merchant dashboard',
            ],
          },
          {
            title: 'Service',
            items: [
              '`apps/api`: Hono REST API',
              'Auth, rate limit, rate sources, lifecycle simulation',
            ],
          },
          {
            title: 'Domain',
            items: [
              '`packages/shared`: pure TypeScript',
              'Catalog, pricing, merchant selection, state machine',
            ],
          },
          {
            title: 'Settlement',
            items: ['`contracts/stellar/escrow`: Soroban', '`contracts/solana/escrow`: Anchor'],
          },
        ],
      },
      components: {
        title: 'Components and their status',
        columns: ['Component', 'Responsibility', 'Status'],
        rows: [
          [
            'Web (`apps/web`)',
            'Static Astro site with Preact islands, three languages, quote demo and merchant dashboard.',
            'implemented',
          ],
          [
            'API (`apps/api`)',
            '`/v1` REST API, authentication, rate limiting, reference rates, order lifecycle.',
            'implemented',
          ],
          [
            'Domain (`packages/shared`)',
            'Catalog, `computeQuote`, `selectMerchant`, `canTransition`, demo data.',
            'implemented',
          ],
          [
            'Order lifecycle',
            'Simulation with synthetic escrow ids in the hosted pilot; with settlement enabled, orders follow the Stellar escrow.',
            'simulated',
          ],
          [
            'Soroban escrow',
            'Per-order USDC escrow, deployed on Stellar testnet (a build that predates the review fixes).',
            'testnet',
          ],
          [
            'Solana escrow',
            'Anchor port with the same lifecycle, deployed on Solana devnet.',
            'testnet',
          ],
          [
            'Reward vault and insurance fund contracts',
            'Seven-day vesting and dispute payouts. They are plain accounts today; the contracts are in review.',
            'planned',
          ],
          [
            'Settlement ports and chain adapters',
            'The API builds transactions, wallets sign, finalized chain events drive the lifecycle. Accepted decision, first pieces in review.',
            'planned',
          ],
          [
            'Fee sponsorship',
            'A fee sponsor pays network fees: as the transaction source on Stellar and as the fee payer on Solana.',
            'planned',
          ],
          ['Persistence', 'A database instead of memory.', 'planned'],
          ['SDK, integrator dashboard', 'Client libraries and a web panel.', 'planned'],
        ],
      },
      frontend: {
        title: 'Frontend',
        p: [
          'The site is generated statically by Astro with Preact islands for the interactive parts: the quote widget, the merchant dashboard and the documentation tools. English, Spanish and Brazilian Portuguese come from typed dictionaries, and the build fails if a locale lacks a key. Tailwind 4 provides the styles with the brand tokens.',
          'Browsers call the API with `fetch`. The merchant wallet code is loaded on demand so the Freighter SDK is not part of the initial bundle.',
        ],
      },
      backend: {
        title: 'API layer and domain logic',
        p: [
          'The API is a Hono application created by `createApp`, which makes tests deterministic by injecting the clock, limits and the rate source. Routes validate with Zod and delegate to the shared domain package. The only place where an order changes status is `applyEvent`, and it always asks `canTransition()` first.',
          'The reference rate is a port: a static adapter serves the demo rates, and CoinGecko and Yadio adapters serve live ones, chosen once in the composition root.',
        ],
      },
      persistence: {
        title: 'Persistence',
        p: [
          'There is no database. Integrators, merchants, orders, the fee ledger and the simulated reward vault live in memory and disappear when the process restarts. The rate limiter and the used sign-in nonces are also per process.',
          'On-chain state lives in the escrow accounts of each network.',
        ],
      },
      security: {
        title: 'Security components',
        list: [
          'API keys hashed with SHA-256 and compared in constant time.',
          'Merchant tokens signed with HS256 and valid for 24 hours; SEP-10 challenges bound to the home domain and valid for 300 seconds.',
          'Zod validation on every body, uniform errors and a generic 500.',
          'Per-IP rate limits on public routes.',
          'Secret scanning with Gitleaks in CI, pinned GitHub Actions and a weekly RustSec audit.',
          'In the contracts: role signatures, terminal statuses, capped reward and insurance, pausing that never blocks exits, two-step admin transfer and, on Soroban, time-locked upgrades.',
        ],
      },
      infrastructure: {
        title: 'Infrastructure',
        p: [
          'The repository contains no deployment configuration for the API or the site. CI runs on GitHub Actions: formatting, type checks, tests and the web build for every pull request, plus contract builds and secret scanning. A Docker development container reproduces the Solana toolchain.',
        ],
      },
      diagrams: { title: 'Diagrams' },
      requestLifecycle: {
        title: 'API request lifecycle',
        p: ['One request, from the network to the response. Select a step.'],
        steps: [
          { title: 'Request', detail: 'An HTTPS request arrives at the Hono application.' },
          { title: 'CORS', detail: 'Only the configured web origin is allowed for browser calls.' },
          {
            title: 'Rate limit',
            detail: 'Applied to the demo and merchant sign-in routes only, per IP.',
          },
          {
            title: 'Authentication',
            detail: 'Integrator key, merchant token or none, depending on the route.',
          },
          { title: 'Validation', detail: 'The JSON body is parsed and checked with a Zod schema.' },
          {
            title: 'Domain logic',
            detail: 'Quote, matching or lifecycle code from the shared package and the API.',
          },
          { title: 'Response', detail: 'JSON, or the uniform error shape with a stable code.' },
        ],
      },
      quoteLifecycle: {
        title: 'Quote lifecycle',
        p: ['From a request to an all-in price.'],
        steps: [
          {
            title: 'Request',
            detail: 'Country, side, rail, amount and which side the amount is fixed in.',
          },
          {
            title: 'Corridor check',
            detail:
              'The country must have pricing and the order kind must be allowed for the side.',
          },
          {
            title: 'Reference rate',
            detail:
              'The rate source returns the mid rate, its origin and whether it is degraded. Degraded answers 503 for integrators.',
          },
          {
            title: 'Pricing',
            detail:
              '`computeQuote` applies the markup or discount, then derives amounts and the reward, insurance and fee breakdown with the rounding rules.',
          },
          {
            title: 'Response',
            detail:
              'The end-user view with `expiresAt`. Integrators also get `integratorFeeUsdc`; the breakdown stays internal.',
          },
        ],
      },
      orderLifecycle: {
        title: 'Order lifecycle',
        p: ['The seven statuses and their allowed transitions. Select a status.'],
      },
      settlementFlow: {
        title: 'Settlement flow',
        p: [
          'The API can run these steps on Stellar testnet, but the hosted pilot has not enabled them yet and simulates the lifecycle. Kalea holds no key that can sign for a depositor or recipient: it builds transactions, users sign them, and the chain, not the API, drives the status.',
        ],
        steps: [
          {
            title: 'Build transaction',
            detail: 'The API builds the lock transaction for the depositor.',
            status: 'implemented' as const,
          },
          {
            title: 'Wallet signature',
            detail:
              'The depositor’s own wallet signs. Kalea holds no key that can sign for a depositor or recipient.',
            status: 'implemented' as const,
          },
          {
            title: 'Escrow on-chain',
            detail:
              'The Soroban contract or the Solana program locks the fixed total, enforces deadlines and signers, and splits on release. Deployed on test networks.',
            status: 'testnet' as const,
          },
          {
            title: 'Finalized event',
            detail:
              'The adapter reports finalized events, deduplicated and reconciled with on-chain state.',
            status: 'implemented' as const,
          },
          {
            title: 'Lifecycle update',
            detail:
              'The API applies the event through `canTransition()`. In the hosted pilot the same step is a simulation.',
            status: 'simulated' as const,
          },
        ],
      },
      integrations: {
        title: 'External integrations',
        columns: ['Service', 'Role', 'Status'],
        rows: [
          [
            'CoinGecko and Yadio',
            'Live reference rates for BRL, MXN, ARS, CLP and USD when a key is configured. Optional.',
            'implemented',
          ],
          [
            'Stellar testnet',
            'SEP-10 merchant sign-in, and the Soroban escrow deployment.',
            'testnet',
          ],
          ['Solana devnet', 'The Anchor escrow deployment. No API connection yet.', 'testnet'],
          ['Freighter', 'Merchant wallet for SEP-10 sign-in.', 'implemented'],
          [
            'Privy, Solana wallet sign-in',
            'Alternative merchant sign-in methods, in review in a pull request.',
            'planned',
          ],
          ['Pollar and fee sponsorship', 'Gasless transactions through a relayer.', 'planned'],
          ['KYC and identity providers', 'Behind ports, not chosen yet.', 'planned'],
        ],
      },
    },
  },
  portal: {
    meta: {
      title: 'Kalea documentation · API reference, guides and architecture',
      description:
        'Technical documentation for the Kalea ramp API: concepts, getting started, authentication, endpoints, errors, architecture, security, coverage and current limitations.',
    },
    eyebrow: 'Documentation',
    title: 'Kalea documentation',
    intro:
      'Everything an integrator needs on one page: what Kalea is, how an order works, how to call the API and what is still in development.',
    groups: {
      intro: 'Introduction',
      concepts: 'How it works',
      start: 'Getting started',
      api: 'API reference',
      arch: 'Architecture and security',
      coverage: 'Coverage and networks',
      faq: 'FAQ',
      limits: 'Current limitations',
    },
    copyLink: 'Copy link to this section',
    linkCopied: 'Link copied',
    backHome: 'Kalea home',
    introduction: {
      title: 'Introduction to Kalea',
      p: [
        'Kalea is B2B infrastructure for moving between local fiat and USDC in Latin America. Wallets, fintechs, payment apps and platforms call one REST API; independent local liquidity partners move the fiat from their own accounts; USDC settles through a per-order escrow.',
        'Kalea never holds local fiat, and it is not a consumer exchange, a wallet or a peer-to-peer marketplace. Only businesses integrate it.',
        'What you can build: on-ramps (your user pays local money and receives USDC), off-ramps (your user sends USDC and receives local money) and QR payments (a sell order that pays a third-party QR).',
      ],
      legendTitle: 'Status labels used in this documentation',
      legend: [
        {
          status: 'implemented' as const,
          text: 'Works today in the API on main.',
        },
        {
          status: 'simulated' as const,
          text: 'Works against demo data or a simulation; no funds move.',
        },
        {
          status: 'testnet' as const,
          text: 'Deployed on a test network only.',
        },
        {
          status: 'planned' as const,
          text: 'In design or in review; not usable.',
        },
        {
          status: 'none' as const,
          text: 'Does not exist; do not build on it.',
        },
      ],
    },
    coverage: {
      title: 'Coverage and networks',
      p: [
        'Demo pricing exists for four corridors. The other four countries are in the catalog and have no pricing yet. Live rates come from CoinGecko for BRL and MXN and from Yadio for BOB and PEN, when the API has them configured.',
        'Settlement networks: a Soroban escrow on Stellar testnet and an Anchor escrow on Solana devnet. USDT and EVM networks (Ethereum, Base, Polygon, Arbitrum, BNB Chain) and Tron are planned.',
      ],
      columns: ['Country', 'Currency', 'Rails', 'Status'],
      liveNote: 'Demo pricing on testnet',
    },
    faqTitle: 'Frequently asked questions',
    limits: {
      title: 'Current limitations',
      p: [
        'Kalea is a testnet prototype. Do not use it with real funds. These are the known gaps today.',
      ],
      list: [
        'In the hosted pilot the order lifecycle is a simulation with synthetic escrow ids: the API can build and submit the escrow transactions on Stellar, but the pilot has not enabled it yet.',
        'State lives in memory. Restarting the API loses orders, balances and rewards.',
        'There is no balance top-up endpoint; balances come from the demo configuration.',
        'No SDK and no pagination.',
        'Disputes cannot be resolved through the API, and who resolves them is still an open product decision.',
        'Integrator routes are not rate limited and there is no request body size limit.',
        'Contracts are unaudited. The Stellar deployment predates the review fixes.',
        'No hosted production API is published; examples assume a local API.',
        'Licensing and compliance per country have not been assessed.',
      ],
    },
  },
};

export type DocsDictionary = typeof docsEn;
