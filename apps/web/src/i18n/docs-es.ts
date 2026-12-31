import type { DocsDictionary } from './docs-en';

/** Documentación en español (LatAm). Mismas claves que `docs-en.ts`; el código, las rutas y los códigos de error no se traducen. */
export const docsEs: DocsDictionary = {
  ui: {
    skip: 'Saltar al contenido',
    breadcrumbs: 'Ruta de navegación',
    home: 'Inicio',
    docs: 'Documentación',
    onThisPage: 'En esta página',
    docsNav: 'Páginas de la documentación',
    sidebarToggle: 'Menú de la página',
    searchLabel: 'Buscar en la documentación',
    searchPlaceholder: 'Buscar en la documentación',
    searchEmpty: 'Sin resultados para “{q}”.',
    searchCount: '{n} resultados',
    searchHint: 'Presiona / para buscar',
    copy: 'Copiar',
    copied: 'Copiado',
    request: 'Solicitud',
    response: 'Respuesta',
    errors: 'Errores',
    parameters: 'Parámetros',
    headers: 'Encabezados',
    pathParams: 'Parámetros de ruta',
    queryParams: 'Parámetros de consulta',
    bodyParams: 'Cuerpo de la solicitud',
    statusCodes: 'Códigos de estado',
    name: 'Nombre',
    type: 'Tipo',
    required: 'Obligatorio',
    optional: 'Opcional',
    yes: 'Sí',
    description: 'Descripción',
    code: 'Código',
    status: 'Estado',
    auth: 'Autenticación',
    example: 'Ejemplo',
    illustrative: 'Valores ilustrativos',
    realSample: 'Salida de una ejecución local de la API con datos demo.',
    expandAll: 'Ver detalles',
    select: 'Selecciona un paso para ver qué ocurre',
    selectState: 'Selecciona un estado para ver a dónde puede pasar la orden',
    nextStatuses: 'Puede pasar a',
    terminal: 'Estado terminal: no admite más transiciones.',
    responsible: 'Responsable',
    previous: 'Anterior',
    next: 'Siguiente',
    readMore: 'Leer más',
    labels: {
      implemented: 'Disponible',
      simulated: 'Demo · simulado',
      testnet: 'Testnet',
      planned: 'Próximamente',
      none: 'No implementado',
    },
    owners: {
      you: 'Tu sistema',
      kalea: 'API de Kalea',
      chain: 'Escrow on-chain',
      partner: 'Socio local',
    },
  },
  authLabels: {
    none: 'Ninguna',
    apiKey: 'API key',
    merchant: 'Token de merchant',
    actor: 'API key o token de merchant',
  },
  groups: {
    public: 'Públicas y salud',
    integrator: 'API de integradores',
    lifecycle: 'Ciclo de vida de la orden',
    merchant: 'API de merchants',
  },
  rateLimits: {
    demo: '30 solicitudes por minuto por IP',
    auth: '60 solicitudes por minuto por IP',
    transactions:
      '60 solicitudes por minuto por integrador o merchant, compartidas entre construir y enviar',
    evidence: '60 solicitudes por minuto por integrador o merchant',
  },
  params: {
    action: 'Lo que va a firmar el dueño de la acción.',
    evidence:
      'Hash SHA-256 del comprobante de pago, en hexadecimal en minúsculas. Solo para `mark_paid`.',
    category: 'Qué muestra el archivo. No cambia cómo se procesa.',
    transactionId: 'El `id` de la transacción que construyó la API.',
    signedPayload: 'Lo que devolvió la wallet después de firmar el `payload`.',
    id: 'Id de la orden devuelto al crearla, por ejemplo `ord_…`.',
    country:
      'Código de país ISO 3166-1 alfa-2 del catálogo: BO, AR, BR, CO, PE, MX, CL o EC. Solo BO, BR, PE y MX tienen precios demo.',
    side: '`buy` es una rampa de entrada (el usuario final paga fiat y recibe USDC). `sell` es una rampa de salida.',
    rail: 'Riel de pago local disponible en el país, por ejemplo `pix`, `spei`, `yape`, `qr_simple`, `bank_transfer`, `cci`.',
    amount: 'Número positivo. Su unidad la define `amountIn`.',
    amountIn: 'En qué lado de la conversión queda fijo `amount`: `fiat` (moneda local) o `usdc`.',
    kind: '`transfer` (por defecto) o `qr_payment`. Un pago QR solo se permite en órdenes `sell`.',
    quoteId:
      'Id de la cotización que se convierte en orden, por ejemplo `qte_…`. Debe ser tuya, estar vigente y no haberse usado en otra orden.',
    endUserRef:
      'Referencia opaca a tu usuario final (1 a 128 caracteres). Kalea nunca la interpreta.',
    endUserAccount:
      'Cuenta de tu usuario final en la red de la cotización, en formato CAIP-10: `stellar:testnet:G…`. Recibe los USDC en una compra y los aporta en una venta. No puede cambiar una vez creada la orden y en Stellar necesita una trustline de USDC.',
    payee:
      'Obligatorio cuando el `kind` de la cotización es `qr_payment` y no se admite en otro caso. Objeto con `qrPayload`, el QR de terceros a pagar (1 a 2048 caracteres).',
    type: 'El estado al que pasa la orden. Los valores permitidos dependen de quién llama y del lado de la orden; revisa las reglas del ciclo de vida.',
    account: 'Clave pública Stellar (G…) del merchant que quiere iniciar sesión.',
    transaction:
      'La transacción de desafío devuelta por la ruta de desafío, firmada por la cuenta del merchant, en XDR.',
    limit: 'Cantidad máxima de entradas de la página, de 1 a 100. Por defecto 50.',
    cursor: 'El `nextCursor` de la página anterior. Es opaco: no lo construya ni lo modifique.',
  },
  endpoints: {
    health: {
      summary: 'Chequeo de salud',
      purpose:
        'Confirma que el proceso está activo e informa la red Stellar para la que está configurado.',
    },
    demoCorridors: {
      summary: 'Listar corredores demo',
      purpose:
        'Catálogo público de corredores con precio, con sus rieles, tipos de orden y el origen de la tasa de referencia. Lo usa la demo de cotización de la landing.',
    },
    demoQuote: {
      summary: 'Pedir una cotización demo',
      purpose:
        'Cotización pública y sin autenticación con los precios demo compartidos. Devuelve solo la vista del usuario final: sin comisión ni desglose. Acepta una tasa de referencia degradada porque el endpoint está identificado como demo.',
    },
    corridors: {
      summary: 'Listar corredores',
      purpose:
        'Los corredores que tu integración puede cotizar y ordenar: país, moneda, rieles, lados, tipos de orden y origen de la tasa de referencia.',
    },
    quotes: {
      summary: 'Crear una cotización',
      purpose:
        'Cotiza una conversión con una tasa all-in fija. La respuesta agrega `integratorFeeUsdc`, la comisión que se debitará de tu saldo prefondeado al liberar la orden. Si la tasa de referencia está degradada, la llamada falla con 503 en lugar de cotizar un valor desactualizado. Guarda el `id` devuelto: con él se crea la orden dentro de los cinco minutos.',
    },
    createOrder: {
      summary: 'Crear una orden',
      purpose:
        'Convierte una de tus cotizaciones en una orden con exactamente su precio y sus montos, aunque la tasa de mercado haya cambiado. Elige al merchant mejor calificado con capacidad libre suficiente, verifica que tu saldo disponible prefondeado cubra la comisión y crea la orden en estado `created`. Cada cotización crea una sola orden: repetir la misma solicitud devuelve la orden original con 200.',
    },
    listOrders: {
      summary: 'Listar tus órdenes',
      purpose:
        'Todas las órdenes creadas por el integrador que llama. Todavía no hay paginación ni filtros.',
    },
    getOrder: {
      summary: 'Obtener una orden',
      purpose: 'Lee una orden. Las órdenes de otros integradores responden 404, nunca 403.',
    },
    orderHistory: {
      summary: 'Obtener el historial de una orden',
      purpose:
        'Cada cambio de la orden y cada solicitud o evento de escrow rechazado, del más antiguo al más reciente, con actor, código de motivo y, cuando existen, los hashes de transacción y de evidencia. De la evidencia de una disputa, solo se muestra la tuya. Las entradas nunca se modifican ni se borran. La lista está paginada: mientras `nextCursor` no sea null, envíelo como `cursor` para leer la página siguiente.',
    },
    cancelOrder: {
      summary: 'Cancelar una orden',
      purpose:
        'Atajo para la transición `cancelled` en nombre del integrador. Solo es válida mientras el ciclo de vida lo permita.',
    },
    balance: {
      summary: 'Consultar tu saldo',
      purpose:
        'Saldo USDC prefondeado, la parte reservada por comisiones de órdenes abiertas, lo disponible y las comisiones pagadas hasta ahora.',
    },
    buildTransaction: {
      summary: 'Construir una transacción de la orden',
      purpose:
        'Devuelve lo que debe firmar el dueño de una acción, en una red que liquida on-chain. En una orden de compra el merchant bloquea y libera, y el integrador marca el pago o cancela; en una orden de venta es al revés. Cualquiera de las partes puede abrir una disputa. Debe enviarse antes de un minuto.',
    },
    submitTransaction: {
      summary: 'Enviar una transacción firmada',
      purpose:
        'Recibe el contenido firmado, lo compara con lo que construyó la API, paga la comisión de la red y lo envía una sola vez. La orden no cambia aquí: cambia cuando llega el evento de su escrow. Con `confirmed: false` el resultado todavía no se conoce: consulta la orden durante dos minutos. Si su estado no cambió para entonces, construye y firma una transacción nueva. La red rechaza una acción que ya se ejecutó, así que nunca ocurre dos veces.',
    },
    addEvidence: {
      summary: 'Agregar evidencia a una disputa',
      purpose:
        'Agrega un archivo a una orden en estado `disputed`, para que lo lea el árbitro. El cuerpo es el archivo mismo: un JPEG, un PNG o un PDF de hasta 2 MB (2.000.000 bytes). Cada parte puede agregar hasta cinco, y ninguna puede cambiarlos ni borrarlos. La API calcula el `hash` SHA-256 y lo registra en el historial. Enviar el mismo archivo otra vez devuelve el primer registro con 200. La orden no cambia. Esto es un piloto: envía solo archivos de prueba, nunca un comprobante real.',
    },
    listEvidence: {
      summary: 'Listar tu evidencia',
      purpose:
        'Los registros de los archivos que quien llama agregó a la orden, del más antiguo al más reciente. No se listan los de la otra parte.',
    },
    orderEvent: {
      summary: 'Avanzar el ciclo de vida de la orden (simulación)',
      purpose:
        'Mueve una orden por su ciclo de vida, solo si la orden no se liquida on-chain. Es una simulación de lo que hace el escrow on-chain: no se mueven fondos y el id del escrow es sintético. Cada transición se valida con `canTransition()` y según quién puede realizarla. Repetir la transición que produjo el estado actual devuelve la orden sin cambios.',
    },
    challenge: {
      summary: 'Iniciar el acceso de un merchant (SEP-10)',
      purpose:
        'Devuelve una transacción de desafío Stellar firmada por el servidor, válida por 300 segundos, para que la firme la wallet del merchant.',
    },
    token: {
      summary: 'Canjear el desafío firmado por un token',
      purpose:
        'Verifica dominio, firma del servidor y firma del cliente, comprueba que la cuenta pertenezca a un merchant registrado y devuelve un JWT válido por 24 horas.',
    },
    merchantOrders: {
      summary: 'Listar las órdenes del merchant',
      purpose:
        'Órdenes asignadas al merchant. Los merchants ven los montos exactos y su recompensa, nunca la comisión de Kalea, el id del integrador ni la referencia del usuario final.',
    },
    merchantRewards: {
      summary: 'Listar las recompensas del merchant',
      purpose:
        'Entradas de recompensa creadas al liberar órdenes, cada una bloqueada 7 días, con los totales bloqueado y desbloqueado. Todavía no hay endpoint de retiro.',
    },
  },
  errors: {
    invalid_json: 'El cuerpo no es JSON válido.',
    invalid_request: 'Falta un campo o tiene un tipo incorrecto. El mensaje nombra el campo.',
    unsupported_country: 'El país todavía no tiene precios.',
    unsupported_order_kind: 'Se pidió `qr_payment` en una orden `buy`.',
    unsupported_rail: 'El riel no está disponible en ese país.',
    invalid_amount:
      'El monto no es un número positivo y finito, o quien recibe los USDC obtendría menos de 1 USDC.',
    invalid_account: 'La cuenta no es válida en esa red o pertenece a otra.',
    account_cannot_receive_usdc:
      'La cuenta del usuario final no puede recibir ese monto de USDC, por ejemplo porque no tiene una trustline de USDC. No se creó ninguna orden y la cotización sigue disponible. Se comprueba en las redes donde la API liquida on-chain.',
    missing_api_key: 'No se envió una API key.',
    invalid_api_key: 'No se reconoce la API key.',
    missing_token: 'No se envió un token de merchant.',
    invalid_token: 'El token de merchant es inválido, venció o ya no está vinculado a un merchant.',
    missing_credentials: 'No se envió ni una API key ni un token de merchant.',
    invalid_signature: 'El desafío firmado es inválido, no está firmado o venció.',
    insufficient_balance: 'Tu saldo prefondeado disponible no cubre la comisión de esta orden.',
    forbidden_actor:
      'Quien llama no puede hacer esa transición en esta orden, o la orden está en disputa y las disputas todavía no se resuelven por la API.',
    unknown_merchant: 'La cuenta firmante no es un merchant registrado.',
    order_not_found: 'La orden no existe o pertenece a otro integrador.',
    quote_not_found:
      'La cotización no existe, pertenece a otro integrador o venció hace más de una hora.',
    quote_expired:
      'La cotización venció. Pide una nueva y muestra el nuevo precio a tu usuario final.',
    idempotency_key_reused:
      'El `Idempotency-Key` ya se usó con otra solicitud. Envía una clave nueva.',
    quote_already_used:
      'La cotización ya creó una orden con otro `endUserRef`, `endUserAccount` o `payee`. Pide una cotización nueva.',
    not_found: 'La ruta no existe.',
    settlement_unavailable:
      'Esta orden no se liquida on-chain, así que no tiene transacciones para firmar.',
    order_not_disputed: 'Solo una orden en estado `disputed` recibe evidencia.',
    evidence_limit_reached: 'Ya agregaste cinco archivos a esta orden.',
    file_too_large: 'El archivo supera los 2 MB (2.000.000 bytes).',
    unsupported_file_type:
      'El archivo no es un JPEG, un PNG ni un PDF. Se revisa su contenido, no el tipo declarado.',
    settled_on_chain: 'Esta orden solo cambia a través de su escrow. Solicita una transacción.',
    lock_in_flight:
      'El bloqueo de esta orden ya se envió, así que no se puede cancelar por solicitud.',
    lock_window_closed: 'La orden está por expirar y no queda tiempo para firmar su bloqueo.',
    action_refused: 'El escrow rechazaría la acción ahora, por ejemplo porque venció un plazo.',
    transaction_not_found: 'La transacción no existe o la solicitó otra parte.',
    transaction_expired: 'No se envió antes de un minuto. Solicita una nueva.',
    transaction_in_progress: 'Ya se envió. Consulta la orden para ver el resultado.',
    transaction_rejected:
      'El contenido firmado no es lo que construyó la API, o la firma no es válida.',
    transaction_failed: 'La red la rechazó y nada cambió. Solicita una nueva.',
    invalid_transition: 'La orden no puede pasar de su estado actual al solicitado.',
    no_merchant_capacity: 'Ningún merchant atiende ese país y riel con capacidad libre suficiente.',
    rate_limited:
      'Demasiadas solicitudes. Espera los segundos indicados en el encabezado `Retry-After`.',
    internal_error: 'Error inesperado del servidor. El cuerpo nunca incluye detalles internos.',
    network_unavailable: 'No se pudo acceder a la red de liquidación. Reintenta en breve.',
    reference_rate_unavailable:
      'La tasa de referencia de ese país está degradada. Reintenta en breve.',
  },
  home: {
    arch: {
      eyebrow: 'Arquitectura',
      headline: 'Tres capas, una orden.',
      sub: 'Tu backend habla con la API. La API cotiza y sigue la orden. El escrow hace cumplir las reglas del dinero.',
      layers: [
        {
          title: 'Tu sistema',
          items: [
            'Backend con una API key',
            'Tu propia experiencia de usuario',
            'Margen propio opcional',
          ],
        },
        {
          title: 'API de Kalea',
          items: [
            'Cotizaciones y asignación de órdenes',
            'Ciclo de vida de la orden y comisiones',
            'Tasas de referencia de CoinGecko y Yadio',
          ],
        },
        {
          title: 'Liquidación',
          items: [
            'Escrow Soroban en la testnet de Stellar',
            'Escrow Anchor en la devnet de Solana',
            'Conexión con la API: planificada',
          ],
        },
      ],
      cta: 'Leer la arquitectura',
    },
    links: {
      how: {
        title: 'Cómo funciona',
        body: 'El ciclo de vida completo, de la cotización a la liberación, y quién es responsable de cada paso.',
      },
      api: {
        title: 'Referencia de la API',
        body: 'Cada ruta con parámetros, códigos de estado, errores y ejemplos que puedes copiar.',
      },
      guide: {
        title: 'Guía para desarrolladores',
        body: 'Un camino de diez pasos desde tu primera solicitud hasta una lista de verificación de producción.',
      },
      architecture: {
        title: 'Arquitectura',
        body: 'Componentes, ciclo de una solicitud, liquidación y servicios externos, con su estado real.',
      },
    },
  },
  how: {
    meta: {
      title: 'Cómo funciona Kalea · Cotización, orden, escrow y liberación',
      description:
        'El ciclo de vida completo de una orden de Kalea: solicitud a la API, cotización, orden, escrow, pago local, liberación, estados y manejo de errores.',
    },
    eyebrow: 'Cómo funciona',
    title: 'De tu llamada a la API al USDC liquidado.',
    intro:
      'Kalea es infraestructura que llama tu backend. Esta página sigue una orden desde la primera solicitud hasta la liberación, indica qué componente responde por cada paso y marca lo que hoy es simulado.',
    flowTitle: 'La vida de una orden',
    steps: [
      {
        title: 'Tu sistema',
        detail:
          'Se autentica con una API key y llama a la API `/v1` por HTTPS. Tu usuario final nunca habla directamente con Kalea.',
        owner: 'you',
        status: 'implemented',
      },
      {
        title: 'API de Kalea',
        detail:
          'Aplica CORS, verifica la credencial, valida el cuerpo con Zod y responde con JSON o un error uniforme.',
        owner: 'kalea',
        status: 'implemented',
      },
      {
        title: 'Cotización',
        detail:
          'Lee la tasa de referencia, aplica el margen o descuento del lado y devuelve un único precio all-in con montos exactos.',
        owner: 'kalea',
        status: 'implemented',
      },
      {
        title: 'Orden',
        detail:
          'Toma el precio de la cotización, asigna al merchant mejor calificado con capacidad libre y reserva tu comisión contra tu saldo prefondeado.',
        owner: 'kalea',
        status: 'implemented',
      },
      {
        title: 'Bloqueo en escrow',
        detail:
          'Quien aporta el USDC bloquea el total fijo en un escrow por orden. La API puede armar y enviar esta transacción en la testnet de Stellar; el piloto alojado todavía no lo tiene habilitado y simula este paso.',
        owner: 'chain',
        status: 'simulated',
      },
      {
        title: 'Pago local',
        detail:
          'Quien aporta el fiat paga a la otra parte por Pix, SPEI, Yape u otro riel, desde su propia cuenta, y marca la orden como pagada. Kalea nunca tiene ese dinero.',
        owner: 'partner',
        status: 'simulated',
      },
      {
        title: 'Liberación',
        detail:
          'Quien recibe el fiat confirma. El escrow paga al destinatario, a la bóveda de recompensas del merchant y al fondo de seguro, y tu comisión se debita de tu saldo.',
        owner: 'chain',
        status: 'simulated',
      },
      {
        title: 'Completada',
        detail: 'La orden queda `released`. La recompensa del merchant sigue bloqueada 7 días.',
        owner: 'kalea',
        status: 'simulated',
      },
    ],
    s: {
      integrate: {
        title: 'Qué ocurre cuando una empresa se integra',
        p: [
          'Un integrador se identifica con una API key. Las claves se declaran en la configuración del servidor como pares `integratorId:key`, se convierten en hash SHA-256 al iniciar la API y en memoria solo quedan los hashes.',
          'Cada integrador tiene un saldo USDC prefondeado y una comisión en puntos básicos. La comisión es el único ingreso de Kalea: se debita de ese saldo cuando se libera una orden y nunca forma parte de los montos que ve el usuario final.',
          'Los merchants son la otra parte. Son socios de liquidez independientes que mueven fiat local desde sus propias cuentas. Inician sesión con una wallet y ven sus órdenes y recompensas por una API aparte y más acotada.',
        ],
      },
      request: {
        title: 'Cómo se procesa una solicitud',
        p: [
          'Toda solicitud pasa por el mismo pipeline. Una falla en cualquier paso lo detiene y devuelve la forma uniforme de error `{ "error": { "code", "message" } }`.',
        ],
        list: [
          'CORS: solo el origen web configurado puede llamar a la API desde un navegador. Las llamadas servidor a servidor no se ven afectadas.',
          'Límite de tasa: solo se limitan las rutas demo públicas y las de acceso de merchants, por IP, con ventana fija.',
          'Autenticación: una API key de integrador, un token de merchant o ninguna, según la ruta.',
          'Validación: el cuerpo se interpreta como JSON y se valida con un esquema Zod. La entrada malformada responde 400.',
          'Lógica: cotización, asignación y ciclo de vida viven en el paquete de dominio compartido, no en los handlers de las rutas.',
          'Respuesta: JSON. Los errores inesperados responden un 500 genérico sin detalles internos.',
        ],
      },
      quote: {
        title: 'Cómo se generan las cotizaciones',
        p: [
          'Una cotización parte de una tasa de referencia de mercado en moneda local por USDC. En una compra la tasa all-in es la de referencia más un margen; en una venta es la de referencia menos un descuento. Los precios demo usan 200 y 150 puntos básicos.',
          'El spread financia dos cosas dentro de la orden: la recompensa del merchant (150 puntos básicos del monto USDC del usuario final) y el aporte al fondo de seguro (10 puntos básicos). Tu comisión es aparte y sale de tu saldo prefondeado.',
          'El redondeo nunca deja el escrow corto: el lado variable de la conversión se redondea en contra del usuario final por a lo sumo una unidad, y la comisión, la recompensa y el seguro se redondean hacia abajo. USDC usa 7 decimales.',
          'La tasa de referencia viene de un puerto. Cada moneda tiene su propia fuente: CoinGecko para Brasil y México, y Yadio, que sigue el mercado libre, para Bolivia y Perú. Sin su fuente configurada, un país usa la tasa demo. Si una tasa en vivo está vencida, rechazada o no disponible, las cotizaciones de integradores responden 503 en lugar de usar un valor desactualizado.',
          'Una cotización incluye `expiresAt`, cinco minutos hacia adelante. La cotización se guarda con su `id` y, hasta que vence, permite crear una orden exactamente a ese precio, aunque la tasa de referencia cambie mientras tanto.',
        ],
      },
      order: {
        title: 'Cómo se crea una orden',
        p: [
          'Una orden se crea a partir de una cotización: envías el `quoteId`, tu `endUserRef`, la `endUserAccount` y, en pagos QR, el beneficiario. El precio y los montos son los de la cotización. Luego la API elige un merchant que atienda el país y el riel, tenga capacidad suficiente tras descontar lo ya comprometido en órdenes abiertas y la mejor calificación (los empates los gana quien tiene más capacidad).',
          'Antes de crear la orden verifica que tu saldo disponible, es decir tu saldo menos las comisiones reservadas por órdenes abiertas, cubra la comisión de esta orden. La orden nace en `created` sin escrow.',
        ],
      },
      funds: {
        title: 'Cómo se manejan los fondos',
        p: [
          'Quien aporta el USDC bloquea el total fijo en el escrow antes de que alguien envíe fiat. Quién es depende del lado.',
        ],
        columns: ['', 'Compra (rampa de entrada)', 'Venta (rampa de salida)'],
        rows: [
          ['Aporta el USDC y deposita', 'El merchant', 'El usuario final'],
          [
            'Bloqueado en el escrow',
            'Monto del usuario final + recompensa + seguro',
            'El monto USDC del usuario final',
          ],
          ['Paga el fiat', 'El usuario final', 'El merchant'],
          [
            'Recibe el USDC al liberar',
            'El usuario final',
            'El merchant (menos recompensa y seguro)',
          ],
          ['Confirma y libera', 'El merchant', 'El usuario final'],
        ],
        after: [
          'Al liberar, el escrow divide los fondos de forma atómica: el destinatario, la bóveda de recompensas del merchant y el fondo de seguro. Tu comisión nunca sale del escrow.',
          'Hoy la API reproduce esa contabilidad en memoria al liberar una orden: debita tu comisión, agrega una entrada de recompensa que se desbloquea siete días después y suma el monto del seguro a un contador.',
        ],
      },
      rails: {
        title: 'Cómo interactúan los rieles de pago locales',
        p: [
          'Los rieles locales se usan solo entre el usuario final y el merchant, desde sus propias cuentas bancarias o fintech. Kalea no se conecta a Pix, SPEI ni Yape y nunca recibe ese dinero.',
          'El catálogo asigna rieles por país: Pix en Brasil, SPEI en México, Yape y CCI en Perú, QR Simple y transferencia bancaria en Bolivia, más Argentina, Colombia, Chile y Ecuador, que están en el catálogo sin precios todavía. Quien paga el fiat marca la orden como pagada y, on-chain, adjunta un hash de 32 bytes del comprobante del pago.',
          'Un pago QR es una orden de venta en la que el merchant paga un código QR de un tercero en lugar de pagarle al usuario final. Usa los mismos estados.',
        ],
      },
      settlement: {
        title: 'Cómo funciona la liquidación',
        p: [
          'Kalea liquida solo USDC, con un escrow por orden. Existen dos implementaciones de escrow con el mismo ciclo de vida, roles y reparto al liberar: un contrato Soroban desplegado en la testnet de Stellar y un programa Anchor desplegado en la devnet de Solana.',
          'En Stellar, la API puede armar cada transacción de una orden para que la firme su dueño, enviarla y seguir los eventos del escrow. El piloto alojado todavía no lo tiene habilitado: allí, el ciclo de vida que manejas con `POST /v1/orders/{id}/events` es una simulación con ids de escrow sintéticos. El programa de Solana no está conectado a la API.',
          'Donde la liquidación está habilitada, el escrow, y no la API, es la autoridad sobre plazos, firmantes y el reparto al liberar.',
        ],
      },
      states: {
        title: 'Cómo cambian los estados de la transacción',
        p: [
          'Hay un solo ciclo de vida para toda orden. Selecciona un estado para ver a dónde puede pasar. Las transiciones salen directamente del paquete compartido que usa la API.',
        ],
        who: 'Quién puede ejecutar cada transición por la API',
        columns: ['Transición', 'Compra', 'Venta'],
        actors: { integrator: 'Integrador', merchant: 'Merchant', either: 'Cualquiera' },
        note: '`expired` representa el disparador por tiempo y `disputed` a “cualquiera de las partes”. La simulación no verifica plazos reales. Salir de `disputed` no está disponible por la API.',
      },
      errors: {
        title: 'Cómo se manejan los errores y las condiciones excepcionales',
        list: [
          'Ningún merchant puede tomar la orden: 409 `no_merchant_capacity`. Reintenta más tarde o con otro riel.',
          'Saldo prefondeado insuficiente: 402 `insufficient_balance`.',
          'La cotización venció: 409 `quote_expired`. Pide una cotización nueva y confirma el nuevo precio con tu usuario final.',
          'Tasa de referencia degradada: 503 `reference_rate_unavailable`. Reintenta en breve.',
          'Transición inválida o evento repetido: repetir la transición que produjo el estado actual se acepta y devuelve la orden sin cambios; cualquier otro movimiento imposible es 409 `invalid_transition`.',
          'Actor equivocado: 403 `forbidden_actor`, por ejemplo un merchant que intenta marcar el fiat como enviado en una orden de compra.',
          'Tiempos de espera y reembolsos: los contratos reembolsan al depositante cuando vence el plazo de pago y nunca reembolsan automáticamente después de marcar el fiat como enviado; desde ahí la orden solo puede liberarse o entrar en disputa. Cada orden incluye sus límites en segundos: `paymentTimeoutSecs` para pagar después del bloqueo (5 minutos por defecto) y `confirmationTimeoutSecs` para confirmar el pago (15 minutos por defecto). Cuando el escrow se bloquea, `paymentDeadline` es la hora exacta en que termina el plazo para pagar: úsala para mostrar una cuenta regresiva.',
          'Disputas: el escrow se congela hasta que un árbitro lo resuelva hacia liberación o reembolso. Quién resuelve las disputas y los plazos de evidencia siguen siendo decisiones de producto abiertas, y la API todavía no puede resolver una disputa.',
        ],
      },
      trust: {
        title: 'Transparencia y seguridad',
        list: [
          'El fiat nunca pasa por Kalea. El USDC lo custodia un escrow por orden con montos fijos.',
          'Las API keys se guardan solo como hashes SHA-256 y se comparan en tiempo constante.',
          'Los contratos verifican el firmante de cada transición, mantienen terminales los estados terminales y limitan la recompensa y el seguro en relación con la orden.',
          'El código es abierto: contratos, API y este sitio están en el repositorio público, y las direcciones desplegadas y las transacciones de prueba están publicadas.',
          'Los contratos no han sido auditados y el despliegue en Stellar es anterior a las correcciones de la revisión. Todo corre en redes de prueba con datos demo.',
        ],
      },
    },
  },
  api: {
    meta: {
      title: 'Referencia de la API de Kalea · Endpoints, autenticación y errores',
      description:
        'Referencia de la API REST de Kalea: autenticación, convenciones y cada endpoint con parámetros, códigos de estado, errores y ejemplos.',
    },
    eyebrow: 'Referencia de la API',
    title: 'La API REST de Kalea.',
    intro:
      'Cada ruta de abajo existe en la API de `main`. Las respuestas de ejemplo son salida real del código ejecutándose con datos demo, por lo que los valores son ilustrativos.',
    s: {
      overview: {
        title: 'Descripción general',
        p: [
          'La API permite a una empresa cotizar una conversión entre moneda local y USDC, crear una orden, seguirla hasta la liberación y consultar su saldo prefondeado. También expone una cotización demo pública y una API acotada para merchants.',
          'Es una API REST en JSON construida con Hono. Las reglas de precios, asignación y ciclo de vida están en el paquete de dominio compartido, así que el mismo código que cotiza también valida cada cambio de estado.',
        ],
        list: [
          'URL base: la dirección donde ejecutas `apps/api`. En local es `http://localhost:8787` (se define con `PORT`). El repositorio no publica una API de producción alojada.',
          'Entorno: testnet. `GET /health` devuelve la red Stellar configurada; `public` se puede elegir por configuración, pero no hay nada desplegado para fondos reales.',
          'Versionado: las rutas viven bajo `/v1`. No hay encabezado de versión ni una política de deprecación documentada todavía.',
          'SDK: ninguno todavía. Los ejemplos usan HTTP simple y son ejemplos, no un cliente oficial.',
        ],
      },
      authentication: {
        title: 'Autenticación',
        p: [
          'Los integradores envían su API key en el encabezado `X-API-Key` o como `Authorization: Bearer <key>`. Mantén la clave en tu servidor: es un secreto y un navegador o una app móvil nunca deben contenerla.',
          'Los merchants inician sesión con una wallet Stellar mediante SEP-10. Piden un desafío con `GET /v1/merchants/auth/challenge`, lo firman en su wallet y lo canjean en `POST /v1/merchants/auth/token` por un JWT válido 24 horas, que se envía como `Authorization: Bearer <token>`.',
          '`POST /v1/orders/{id}/events` acepta cualquiera de las dos credenciales. Las rutas demo públicas y el chequeo de salud no requieren ninguna.',
        ],
        keyNote:
          'Reemplaza `<your_api_key>` por una clave de tu propia configuración. Nunca pegues una clave real en código que compartas.',
      },
      conventions: {
        title: 'Convenciones de solicitudes y respuestas',
        list: [
          'Los cuerpos son JSON con `Content-Type: application/json`. Los montos son números JSON.',
          'Los montos USDC usan hasta 7 decimales. Los montos fiat usan las unidades menores de la moneda: 2 decimales, y 0 para CLP.',
          'Quien recibe los USDC debe obtener al menos 1 USDC, el mínimo de los contratos de escrow. En una venta quien recibe es el merchant, después de la recompensa y el seguro, así que la venta mínima es un poco mayor a 1 USDC.',
          'Las marcas de tiempo son cadenas ISO 8601 en UTC.',
          'Los ids de orden tienen la forma `ord_<uuid>`. Cada integrador ve solo sus propias órdenes.',
          'Las listas todavía no se paginan.',
          'CORS permite un único origen configurado y los encabezados `Authorization`, `Content-Type` y `X-API-Key`.',
        ],
      },
      errors: {
        title: 'Errores',
        p: [
          'Todos los errores tienen la misma forma y un `code` estable legible por máquinas. Ramifica según `code`, no según `message`.',
        ],
      },
      limits: {
        title: 'Límites de tasa',
        p: [
          'Solo se limitan dos grupos de rutas, por IP y por proceso de la API, con una ventana fija de un minuto: las rutas demo públicas (30 solicitudes) y las de acceso de merchants (60 solicitudes). La respuesta es 429 con `Retry-After` en segundos.',
          'Las rutas de integradores todavía no tienen límite de tasa. El limitador guarda su estado en memoria, por lo que no se comparte entre procesos.',
        ],
      },
      endpoints: {
        title: 'Endpoints',
        p: ['Abre un endpoint para ver sus parámetros, códigos de estado y ejemplos.'],
      },
      explorer: {
        title: 'Prueba la demo pública',
        p: [
          'Envía una solicitud real a la ruta pública de cotización demo. No necesita clave. La URL base por defecto es la API local; si no está en ejecución verás un error de red. No se envía nada a ningún otro lugar.',
        ],
        baseUrl: 'URL base',
        body: 'Cuerpo de la solicitud',
        send: 'Enviar solicitud',
        sending: 'Enviando…',
        failed:
          'No se pudo conectar con la API. Inicia la API con `pnpm dev:api` o cambia la URL base.',
        success: 'Respuesta recibida.',
        apiError: 'La API respondió con un estado de error; la respuesta se muestra abajo.',
        timeout:
          'La API tardó demasiado en responder (8 segundos). Comprueba que esté en ejecución.',
        offline: 'Sin conexión. Esta solicitud necesita la API.',
      },
      webhooks: {
        title: 'Webhooks',
        p: [
          'En lugar de consultar el estado, tu servidor puede recibir un `POST` cada vez que una de tus órdenes cambia de estado (`order.status_changed`), y un recordatorio 90 segundos antes del límite de pago (`order.payment_reminder`) mientras el pago en moneda local no esté marcado. Para activarlos, envía tu URL `https` al operador de Kalea, que te entrega un secreto de firma.',
          'La API no contacta a tus usuarios finales. Usa el recordatorio para avisar al tuyo que pague y confirme el pago a tiempo.',
        ],
        list: [
          '`actionRequiredBy` indica quién debe actuar: `end_user`, `merchant` o `null`. Quien paga la moneda local es el usuario final en una compra y el merchant en una venta.',
          'Responde con un estado 2xx en menos de 10 segundos. Cualquier otra respuesta, incluida una redirección, cuenta como un fallo.',
          'Una entrega fallida se reintenta después de 30 segundos, 2 minutos, 10 minutos, 1 hora, 6 horas y 24 horas. Un recordatorio no se reintenta después del límite.',
          'El mismo webhook puede llegar más de una vez, siempre con el mismo `webhook-id`: ignora los que ya procesaste.',
          'Los webhooks pueden llegar desordenados: lee `GET /v1/orders/{id}` antes de actuar.',
          'No incluyen montos, cuentas ni datos personales. Crear una orden no envía ninguno, porque la recibes en la respuesta.',
          'En el piloto alojado se envían una vez por minuto, así que uno puede tardar cerca de un minuto en llegar.',
        ],
        verifyTitle: 'Verifica la firma',
        verify: [
          'Comprueba cada solicitud antes de confiar en ella. La firma es un HMAC-SHA256 del id, la marca de tiempo y el cuerpo sin procesar, y sigue Standard Webhooks (standardwebhooks.com), así que sus bibliotecas también sirven. Usa el cuerpo exactamente como llegó, antes de interpretarlo.',
        ],
      },
      sdk: {
        title: 'SDK y ejemplos',
        p: [
          'No hay un SDK en el repositorio. Los ejemplos de código usan `curl`, JavaScript (`fetch`) y Python (`requests`) contra la API HTTP y están identificados como ejemplos. Para verificar los webhooks puedes usar cualquier biblioteca de Standard Webhooks.',
        ],
      },
    },
  },
  guide: {
    meta: {
      title: 'Guía para desarrolladores · Integra la API de Kalea paso a paso',
      description:
        'Un camino práctico desde tu primera solicitud hasta una lista de verificación de producción: autenticación, cotizaciones, órdenes, respuestas, reintentos y seguridad.',
    },
    eyebrow: 'Guía para desarrolladores',
    title: 'Integra Kalea en diez pasos.',
    intro:
      'Sigue los pasos en orden. Cada uno usa rutas que existen hoy. Todo corre contra una API local con datos demo.',
    stepLabel: 'Paso {n}',
    steps: [
      {
        id: 'introduction',
        title: 'Introducción',
        p: [
          'Kalea permite que tu backend ofrezca rampas de entrada, rampas de salida y pagos QR. Tu servidor pide una cotización, crea una orden y la sigue hasta que se libera. Un socio de liquidez local mueve el fiat; el USDC se liquida mediante un escrow por orden.',
          'Una integración necesita un servidor capaz de guardar un secreto, un saldo USDC prefondeado en Kalea y una forma de que tu usuario final pague o reciba dinero local.',
        ],
      },
      {
        id: 'prerequisites',
        title: 'Requisitos previos',
        list: [
          'Node.js 22.23.4 o superior y pnpm 11 para ejecutar la API desde el repositorio.',
          'Una API key para tu integrador, definida en `INTEGRATOR_API_KEYS` de la API como `integratorId:key` (24 caracteres o más).',
          'Un saldo prefondeado. En los datos demo `int_wallet` tiene 5,000 USDC e `int_payments` 25,000 USDC.',
          'Un lugar del lado del servidor para guardar la clave. Nunca la incluyas en un navegador ni en una app móvil.',
        ],
        run: 'Inicia la API y la web desde la raíz del repositorio:',
      },
      {
        id: 'authentication',
        title: 'Autenticación',
        p: [
          'Envía la clave en cada solicitud de integrador. La API la convierte en hash y la compara en tiempo constante. Una clave ausente responde 401 `missing_api_key`; una desconocida responde 401 `invalid_api_key`.',
        ],
      },
      {
        id: 'first-request',
        title: 'Primera solicitud a la API',
        p: [
          'Lista los corredores que puedes cotizar. La respuesta muestra países, monedas, rieles, lados y de dónde viene la tasa de referencia.',
        ],
      },
      {
        id: 'quote',
        title: 'Generar una cotización',
        p: [
          'Pide una cotización por país, lado, riel, monto y en qué lado de la conversión queda fijo el monto. El resultado es un precio all-in fijo. `integratorFeeUsdc` es lo que pagarás cuando se libere la orden. Muestra a tu usuario final solo el precio all-in y los montos.',
          'Guarda el `id` de la cotización. El precio se mantiene durante cinco minutos: si tu usuario confirma antes de `expiresAt`, la orden se crea exactamente a ese precio. Después de eso, pide una cotización nueva.',
        ],
      },
      {
        id: 'order',
        title: 'Crear y gestionar una orden',
        p: [
          'Crea la orden con el `quoteId`, tu propio `endUserRef` y la `endUserAccount` que recibe o aporta los USDC. La orden tiene exactamente los montos de la cotización. Kalea asigna un merchant y devuelve la orden en `created`. Luego síguela leyendo `GET /v1/orders/{id}`.',
          'Los estados son `created`, `escrow_locked`, `fiat_sent`, `released`, `cancelled`, `expired` y `disputed`. En el piloto alojado los manejas con `POST /v1/orders/{id}/events`, como simulación. Donde la liquidación está habilitada, cada parte firma su transacción y la orden sigue a su escrow. En una orden de compra el merchant bloquea el escrow, tú marcas el fiat como enviado por tu usuario final y el merchant libera; en una orden de venta tú bloqueas, el merchant marca el fiat como enviado y tú liberas.',
        ],
      },
      {
        id: 'responses',
        title: 'Manejar respuestas y errores',
        p: [
          'El éxito es 200, o 201 para una orden recién creada. Los errores tienen la forma `{ "error": { "code", "message" } }`. Maneja como mínimo `insufficient_balance` (recarga tu saldo), `no_merchant_capacity` (reintenta más tarde), `quote_expired` (pide una cotización nueva), `account_cannot_receive_usdc` (pide al usuario final que agregue una trustline de USDC), `reference_rate_unavailable` (reintenta en breve) e `invalid_transition` (vuelve a leer la orden).',
        ],
      },
      {
        id: 'integration',
        title: 'Consideraciones de integración',
        list: [
          'Idempotencia: repetir la transición que produjo el estado actual de una orden es seguro y devuelve la orden sin cambios. `POST /v1/orders` acepta el header opcional `Idempotency-Key` (1–255 caracteres ASCII imprimibles, sin espacios): repetir la misma clave y cuerpo devuelve la orden original con 200 aunque la cotización haya vencido, mientras que reutilizar la clave con otro cuerpo devuelve `409 idempotency_key_reused`.',
          'Reintentos: reintenta 429 tras `Retry-After` y 503 tras una breve espera con backoff. No reintentes otros errores 4xx sin cambiar la solicitud.',
          'Webhooks: recibe cada cambio de estado y un recordatorio de pago, y verifica la firma. Sin ellos, consulta `GET /v1/orders/{id}`.',
          'Paginación: no está implementada. `GET /v1/orders` devuelve todas tus órdenes.',
          'Montos: conserva los valores exactos que devuelve la API; quedan fijos al crear la orden.',
        ],
      },
      {
        id: 'security',
        title: 'Seguridad',
        list: [
          'Mantén la API key en tu servidor, fuera del control de versiones, y rótala si se filtra. Usa una clave distinta para cada entorno.',
          'Llama a la API desde tu backend, nunca desde el dispositivo de tu usuario final.',
          'Usa HTTPS en todas partes fuera del desarrollo local.',
          'Trata las respuestas de órdenes y cotizaciones como la fuente de verdad de los montos. No los recalcules.',
          'No registres claves ni tokens de merchant en logs. Los mensajes de error nunca los contienen.',
        ],
      },
      {
        id: 'production',
        title: 'Listo para producción',
        p: [
          'La plataforma es un prototipo en testnet. Esta lista separa lo que puedes hacer hoy de lo que depende de Kalea. Es una ayuda local; marcar una casilla no guarda nada.',
        ],
        checklist: [
          'La API key se guarda como secreto y nunca se envía a un navegador.',
          'Cada llamada maneja los códigos de error de la referencia de la API.',
          'Al reintentar una orden repites el mismo `quoteId` en lugar de pedir una cotización nueva.',
          'Consultas el estado de la orden y manejas cada estado terminal: released, cancelled y expired.',
          'Muestras a tus usuarios finales solo el precio all-in y los montos exactos.',
          'Sabes que el piloto alojado simula la liquidación y que los contratos son despliegues de prueba sin auditar.',
          'Antes de usar fondos reales siguen pendientes: almacenamiento persistente, conexión real al escrow, una auditoría externa y licencias por país.',
        ],
      },
    ],
    code: {
      run: 'pnpm install\ncp apps/api/.env.example apps/api/.env   # luego define tus propios valores de prueba\npnpm dev                                  # web en :3000, API en :8787',
      health: 'curl http://localhost:8787/health',
    },
  },
  arch: {
    meta: {
      title: 'Arquitectura de Kalea · Componentes, ciclo de solicitud y liquidación',
      description:
        'Cómo está construido Kalea: frontend, API, dominio compartido, contratos de escrow, servicios externos, persistencia, seguridad e infraestructura, con su estado real.',
    },
    eyebrow: 'Arquitectura',
    title: 'Cómo está construido Kalea.',
    intro:
      'Kalea es un monorepo pnpm con un sitio web estático, una API Hono, un paquete de dominio compartido y dos implementaciones de escrow independientes. Esta página solo lista componentes que existen o están explícitamente planificados, e indica cuál es cuál.',
    s: {
      overview: {
        title: 'Arquitectura de alto nivel',
        p: [
          'La responsabilidad está dividida a propósito. El código off-chain cotiza, asigna y lleva cuentas. El código on-chain solo custodia fondos y hace cumplir el ciclo de vida. La API nunca firma por un depositante ni por un destinatario.',
        ],
        layers: [
          {
            title: 'Presentación',
            items: [
              '`apps/web`: Astro y Preact, salida estática',
              'Landing, documentación, panel de merchants',
            ],
          },
          {
            title: 'Servicio',
            items: [
              '`apps/api`: API REST Hono',
              'Auth, límites de tasa, fuentes de tasa, simulación del ciclo de vida',
            ],
          },
          {
            title: 'Dominio',
            items: [
              '`packages/shared`: TypeScript puro',
              'Catálogo, precios, selección de merchant, máquina de estados',
            ],
          },
          {
            title: 'Liquidación',
            items: ['`contracts/stellar/escrow`: Soroban', '`contracts/solana/escrow`: Anchor'],
          },
        ],
      },
      components: {
        title: 'Componentes y su estado',
        columns: ['Componente', 'Responsabilidad', 'Estado'],
        rows: [
          [
            'Web (`apps/web`)',
            'Sitio Astro estático con islas Preact, tres idiomas, demo de cotización y panel de merchants.',
            'implemented',
          ],
          [
            'API (`apps/api`)',
            'API REST `/v1`, autenticación, límites de tasa, tasas de referencia, ciclo de vida de la orden.',
            'implemented',
          ],
          [
            'Dominio (`packages/shared`)',
            'Catálogo, `computeQuote`, `selectMerchant`, `canTransition`, datos demo.',
            'implemented',
          ],
          [
            'Ciclo de vida de la orden',
            'Simulación con ids de escrow sintéticos en el piloto alojado; con la liquidación habilitada, las órdenes siguen al escrow de Stellar.',
            'simulated',
          ],
          [
            'Escrow Soroban',
            'Escrow USDC por orden, desplegado en la testnet de Stellar (una versión anterior a las correcciones de la revisión).',
            'testnet',
          ],
          [
            'Escrow Solana',
            'Port Anchor con el mismo ciclo de vida, desplegado en la devnet de Solana.',
            'testnet',
          ],
          [
            'Contratos de bóveda de recompensas y fondo de seguro',
            'Vesting de siete días y pagos por disputas. Hoy son cuentas simples; los contratos están en revisión.',
            'planned',
          ],
          [
            'Puertos de liquidación y adaptadores de cadena',
            'La API arma las transacciones, las wallets firman y los eventos finalizados de la cadena mueven el ciclo de vida. Decisión aceptada, primeras piezas en revisión.',
            'planned',
          ],
          [
            'Patrocinio de comisiones',
            'Un patrocinador paga las comisiones de red: como cuenta de origen de la transacción en Stellar y como fee payer en Solana.',
            'planned',
          ],
          ['Persistencia', 'Una base de datos en lugar de memoria.', 'planned'],
          ['SDK, panel de integradores', 'Librerías cliente y un panel web.', 'planned'],
        ],
      },
      frontend: {
        title: 'Frontend',
        p: [
          'El sitio lo genera Astro de forma estática, con islas Preact para las partes interactivas: el widget de cotización, el panel de merchants y las herramientas de la documentación. Inglés, español y portugués de Brasil salen de diccionarios tipados, y el build falla si a un idioma le falta una clave. Tailwind 4 aporta los estilos con los tokens de marca.',
          'Los navegadores llaman a la API con `fetch`. El código de la wallet del merchant se carga bajo demanda para que el SDK de Freighter no forme parte del bundle inicial.',
        ],
      },
      backend: {
        title: 'Capa de API y lógica de dominio',
        p: [
          'La API es una aplicación Hono creada con `createApp`, lo que vuelve deterministas las pruebas al inyectar el reloj, los límites y la fuente de tasas. Las rutas validan con Zod y delegan en el paquete de dominio compartido. El único lugar donde una orden cambia de estado es `applyEvent`, y siempre consulta antes a `canTransition()`.',
          'La tasa de referencia es un puerto: un adaptador estático sirve las tasas demo, y los adaptadores de CoinGecko y Yadio sirven las tasas en vivo, elegidos una sola vez en la raíz de composición.',
        ],
      },
      persistence: {
        title: 'Persistencia',
        p: [
          'No hay base de datos. Integradores, merchants, órdenes, el libro de comisiones y la bóveda de recompensas simulada viven en memoria y desaparecen al reiniciar el proceso. El limitador de tasa y los nonces de acceso usados también son por proceso.',
          'El estado on-chain vive en las cuentas de escrow de cada red.',
        ],
      },
      security: {
        title: 'Componentes de seguridad',
        list: [
          'API keys con hash SHA-256 y comparación en tiempo constante.',
          'Tokens de merchant firmados con HS256 y válidos 24 horas; desafíos SEP-10 atados al dominio y válidos 300 segundos.',
          'Validación Zod en cada cuerpo, errores uniformes y un 500 genérico.',
          'Límites de tasa por IP en las rutas públicas.',
          'Escaneo de secretos con Gitleaks en CI, GitHub Actions fijadas y una auditoría semanal con RustSec.',
          'En los contratos: firmas por rol, estados terminales, recompensa y seguro con tope, pausa que nunca bloquea las salidas, transferencia de admin en dos pasos y, en Soroban, actualizaciones con bloqueo temporal.',
        ],
      },
      infrastructure: {
        title: 'Infraestructura',
        p: [
          'El repositorio no contiene configuración de despliegue para la API ni el sitio. CI corre en GitHub Actions: formato, chequeo de tipos, pruebas y el build web en cada pull request, además de builds de contratos y escaneo de secretos. Un contenedor de desarrollo Docker reproduce la toolchain de Solana.',
        ],
      },
      diagrams: { title: 'Diagramas' },
      requestLifecycle: {
        title: 'Ciclo de vida de una solicitud a la API',
        p: ['Una solicitud, de la red a la respuesta. Selecciona un paso.'],
        steps: [
          { title: 'Solicitud', detail: 'Una solicitud HTTPS llega a la aplicación Hono.' },
          {
            title: 'CORS',
            detail: 'Solo se permite el origen web configurado para llamadas desde navegador.',
          },
          {
            title: 'Límite de tasa',
            detail: 'Se aplica solo a las rutas demo y de acceso de merchants, por IP.',
          },
          {
            title: 'Autenticación',
            detail: 'API key de integrador, token de merchant o ninguna, según la ruta.',
          },
          {
            title: 'Validación',
            detail: 'El cuerpo JSON se interpreta y se valida con un esquema Zod.',
          },
          {
            title: 'Lógica de dominio',
            detail:
              'Código de cotización, asignación o ciclo de vida del paquete compartido y de la API.',
          },
          {
            title: 'Respuesta',
            detail: 'JSON, o la forma uniforme de error con un código estable.',
          },
        ],
      },
      quoteLifecycle: {
        title: 'Ciclo de vida de una cotización',
        p: ['De una solicitud a un precio all-in.'],
        steps: [
          {
            title: 'Solicitud',
            detail: 'País, lado, riel, monto y en qué lado queda fijo el monto.',
          },
          {
            title: 'Verificación del corredor',
            detail:
              'El país debe tener precios y el tipo de orden debe estar permitido para el lado.',
          },
          {
            title: 'Tasa de referencia',
            detail:
              'La fuente de tasas devuelve la tasa de referencia, su origen y si está degradada. Si lo está, los integradores reciben 503.',
          },
          {
            title: 'Precio',
            detail:
              '`computeQuote` aplica el margen o descuento y luego deriva los montos y el desglose de recompensa, seguro y comisión con las reglas de redondeo.',
          },
          {
            title: 'Respuesta',
            detail:
              'La vista del usuario final con `expiresAt`. Los integradores reciben además `integratorFeeUsdc`; el desglose permanece interno.',
          },
        ],
      },
      orderLifecycle: {
        title: 'Ciclo de vida de la orden',
        p: ['Los siete estados y sus transiciones permitidas. Selecciona un estado.'],
      },
      settlementFlow: {
        title: 'Flujo de liquidación',
        p: [
          'La API puede ejecutar estos pasos en la testnet de Stellar, pero el piloto alojado todavía no los tiene habilitados y simula el ciclo de vida. Kalea no tiene ninguna clave que pueda firmar por un depositante o un destinatario: arma las transacciones, los usuarios las firman y la cadena, no la API, mueve el estado.',
        ],
        steps: [
          {
            title: 'Armar la transacción',
            detail: 'La API arma la transacción de bloqueo para el depositante.',
            status: 'implemented',
          },
          {
            title: 'Firma de la wallet',
            detail:
              'Firma la propia wallet del depositante. Kalea no tiene ninguna clave que pueda firmar por un depositante o destinatario.',
            status: 'implemented',
          },
          {
            title: 'Escrow on-chain',
            detail:
              'El contrato Soroban o el programa Solana bloquea el total fijo, hace cumplir plazos y firmantes y reparte al liberar. Desplegado en redes de prueba.',
            status: 'testnet',
          },
          {
            title: 'Evento finalizado',
            detail:
              'El adaptador reporta eventos finalizados, sin duplicados y reconciliados con el estado on-chain.',
            status: 'implemented',
          },
          {
            title: 'Actualización del ciclo de vida',
            detail:
              'La API aplica el evento mediante `canTransition()`. En el piloto alojado ese mismo paso es una simulación.',
            status: 'simulated',
          },
        ],
      },
      integrations: {
        title: 'Integraciones externas',
        columns: ['Servicio', 'Rol', 'Estado'],
        rows: [
          [
            'CoinGecko y Yadio',
            'Tasas de referencia en vivo para BRL, MXN, ARS, CLP y USD cuando hay una clave configurada. Opcional.',
            'implemented',
          ],
          [
            'Stellar testnet',
            'Acceso de merchants con SEP-10 y el despliegue del escrow Soroban.',
            'testnet',
          ],
          [
            'Solana devnet',
            'El despliegue del escrow Anchor. Todavía sin conexión con la API.',
            'testnet',
          ],
          ['Freighter', 'Wallet del merchant para el acceso con SEP-10.', 'implemented'],
          [
            'Privy, acceso con wallet Solana',
            'Métodos alternativos de acceso para merchants, en revisión en un pull request.',
            'planned',
          ],
          [
            'Pollar y patrocinio de comisiones',
            'Transacciones sin gas mediante un relayer.',
            'planned',
          ],
          ['Proveedores de KYC e identidad', 'Detrás de puertos, todavía sin elegir.', 'planned'],
        ],
      },
    },
  },
  portal: {
    meta: {
      title: 'Documentación de Kalea · Referencia de la API, guías y arquitectura',
      description:
        'Documentación técnica de la API de rampas de Kalea: conceptos, primeros pasos, autenticación, endpoints, errores, arquitectura, seguridad, cobertura y limitaciones actuales.',
    },
    eyebrow: 'Documentación',
    title: 'Documentación de Kalea',
    intro:
      'Todo lo que necesita un integrador en una sola página: qué es Kalea, cómo funciona una orden, cómo llamar a la API y qué sigue en desarrollo.',
    groups: {
      intro: 'Introducción',
      concepts: 'Cómo funciona',
      start: 'Primeros pasos',
      api: 'Referencia de la API',
      arch: 'Arquitectura y seguridad',
      coverage: 'Cobertura y redes',
      faq: 'FAQ',
      limits: 'Limitaciones actuales',
    },
    copyLink: 'Copiar enlace a esta sección',
    linkCopied: 'Enlace copiado',
    backHome: 'Inicio de Kalea',
    introduction: {
      title: 'Introducción a Kalea',
      p: [
        'Kalea es infraestructura B2B para pasar entre fiat local y USDC en América Latina. Wallets, fintechs, apps de pago y plataformas llaman a una sola API REST; socios de liquidez locales independientes mueven el fiat desde sus propias cuentas; el USDC se liquida mediante un escrow por orden.',
        'Kalea nunca tiene fiat local y no es un exchange para consumidores, una wallet ni un marketplace P2P. Solo lo integran empresas.',
        'Qué puedes construir: rampas de entrada (tu usuario paga dinero local y recibe USDC), rampas de salida (tu usuario envía USDC y recibe dinero local) y pagos QR (una orden de venta que paga un QR de terceros).',
      ],
      legendTitle: 'Etiquetas de estado usadas en esta documentación',
      legend: [
        {
          status: 'implemented' as const,
          text: 'Funciona hoy en la API de main.',
        },
        {
          status: 'simulated' as const,
          text: 'Funciona con datos demo o una simulación; no se mueven fondos.',
        },
        {
          status: 'testnet' as const,
          text: 'Desplegado solo en una red de prueba.',
        },
        {
          status: 'planned' as const,
          text: 'En diseño o en revisión; no se puede usar.',
        },
        {
          status: 'none' as const,
          text: 'No existe; no construyas sobre ello.',
        },
      ],
    },
    coverage: {
      title: 'Cobertura y redes',
      p: [
        'Hay precios demo para cuatro corredores. Los otros cuatro países están en el catálogo y todavía no tienen precios. Las tasas en vivo vienen de CoinGecko para BRL y MXN y de Yadio para BOB y PEN, cuando la API los tiene configurados.',
        'Redes de liquidación: un escrow Soroban en la testnet de Stellar y un escrow Anchor en la devnet de Solana. USDT y las redes EVM (Ethereum, Base, Polygon, Arbitrum, BNB Chain) y Tron están planificadas.',
      ],
      columns: ['País', 'Moneda', 'Rieles', 'Estado'],
      liveNote: 'Precios demo en testnet',
    },
    faqTitle: 'Preguntas frecuentes',
    limits: {
      title: 'Limitaciones actuales',
      p: [
        'Kalea es un prototipo en testnet. No lo uses con fondos reales. Estas son las brechas conocidas hoy.',
      ],
      list: [
        'En el piloto alojado, el ciclo de vida de la orden es una simulación con ids de escrow sintéticos: la API puede armar y enviar las transacciones del escrow en Stellar, pero el piloto todavía no lo tiene habilitado.',
        'El estado vive en memoria. Reiniciar la API pierde órdenes, saldos y recompensas.',
        'No hay endpoint para recargar saldo; los saldos salen de la configuración demo.',
        'No hay SDK ni paginación.',
        'Las disputas no se pueden resolver por la API y quién las resuelve sigue siendo una decisión de producto abierta.',
        'Las rutas de integradores no tienen límite de tasa ni hay un límite de tamaño del cuerpo.',
        'Los contratos no están auditados. El despliegue en Stellar es anterior a las correcciones de la revisión.',
        'No hay una API de producción alojada; los ejemplos asumen una API local.',
        'No se evaluaron las licencias ni el cumplimiento normativo por país.',
      ],
    },
  },
};
