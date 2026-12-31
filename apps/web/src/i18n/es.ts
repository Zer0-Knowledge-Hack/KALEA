import type { Dictionary } from './en';

/**
 * Neutral Latin American business Spanish, "tú" throughout.
 * Terminology: "on-ramp"/"off-ramp" stay as product labels (widget tabs, API statement);
 * running text says "rampa de entrada"/"rampa de salida". Rails are "rieles".
 */
export const es: Dictionary = {
  meta: {
    title: 'Kalea: API de rampas USDC para empresas en LATAM',
    keywords:
      'rampas de stablecoins, rampa de entrada USDC, API de rampas, pagos LATAM, Pix, SPEI, Yape, pagos QR, API fiat a USDC',
    description:
      'Suma rampas USDC y pagos QR a tu producto con una sola API: Pix, SPEI, Yape y QR Simple. Hoy en testnet.',
    ogImageAlt: 'Kalea: rampas USDC para empresas en LATAM',
  },
  nav: {
    product: 'Producto',
    howItWorks: 'Cómo funciona',
    coverage: 'Cobertura',
    developers: 'Desarrolladores',
    pricing: 'Precios',
    faq: 'FAQ',
    cta: 'Lista de espera',
    menu: 'Menú',
    home: 'Inicio de Kalea',
    language: 'Idioma',
    top: 'Volver arriba',
    close: 'Cerrar menú',
    about: 'Qué es Kalea',
    examples: 'Ejemplos',
    api: 'Referencia de la API',
    guide: 'Guía para desarrolladores',
    architecture: 'Arquitectura',
    github: 'GitHub',
    docsNav: 'Navegación del sitio',
    docsMenu: 'Documentación',
  },
  hero: {
    status: 'Contratos de escrow desplegados en la devnet de Solana y la testnet de Stellar',
    lines: [
      ['Rampas', 'para', 'empresas', 'de', 'LATAM.'],
      ['Sin', 'complicaciones.'],
    ],
    sub: 'Una sola API para rampas de entrada, rampas de salida y pagos QR en toda América Latina.',
    primary: 'Súmate a la lista de espera',
    secondary: 'Explora la API',
    diagram: {
      title: 'Flujo de integración',
      note: 'Hoy el piloto alojado simula el ciclo de vida de la orden; los contratos de escrow están desplegados en redes de prueba.',
      steps: [
        {
          label: 'Tu sistema',
          detail: 'Llama a la API REST con una API key',
          tag: 'POST /v1/quotes',
        },
        {
          label: 'API de Kalea',
          detail: 'Cotiza, asigna un merchant y crea la orden',
          tag: 'POST /v1/orders',
        },
        {
          label: 'Escrow',
          detail: 'Stablecoins bloqueadas por orden, montos fijos',
          tag: 'Soroban · Solana',
        },
        {
          label: 'Riel local',
          detail: 'El fiat se mueve entre usuario y merchant',
          tag: 'Pix · SPEI · Yape',
        },
        {
          label: 'Liberación',
          detail: 'El escrow paga y se descuenta tu comisión',
          tag: 'released',
        },
      ],
    },
  },
  about: {
    eyebrow: 'Qué es Kalea',
    headline: 'Suma rampas de USDC a tu producto con una sola API.',
    body: 'Kalea es infraestructura para empresas, no una app de consumo. Tú llamas a la API, tu usuario paga o recibe dinero local y el USDC se liquida on-chain.',
    pillars: [
      {
        title: 'Tú integras',
        body: 'Wallets, SaaS y proveedores de checkout incorporan on-ramps, off-ramps y pagos QR con una sola API.',
      },
      {
        title: 'Socios locales mueven el fiat',
        body: 'Socios de liquidez independientes mueven el fiat local con tu usuario desde sus propias cuentas bancarias o fintech. Kalea nunca custodia fiat local.',
      },
      {
        title: 'El USDC se liquida on-chain',
        body: 'Kalea liquida solo USDC mediante un escrow por orden en Solana y Stellar, con cotizaciones fijas todo incluido.',
      },
    ],
    cta: 'Ver ejemplos reales',
  },
  value: {
    eyebrow: 'Producto',
    headline: { before: 'Rampas como una', highlight: 'función,', after: 'no un proyecto.' },
    sub: {
      before: 'Convierte dinero en stablecoins y viceversa con',
      key: 'una sola integración',
      after: '.',
    },
    audienceLabel: 'Hecho para',
    api: { title: 'Una API', body: 'On-ramp, off-ramp y pagos QR. Payouts, próximamente.' },
    rails: { title: 'Rieles locales' },
    settlement: {
      title: 'Liquidación en stablecoins',
      body: 'Cotizaciones fijas con todo incluido, liquidadas on-chain.',
    },
    audiences: [
      'Billeteras y exchanges',
      'Fintechs y neobancos',
      'PSP y apps de pago',
      'Marketplaces y plataformas',
    ],
  },
  howItWorks: {
    eyebrow: 'Cómo funciona',
    headline: 'Primero, el escrow. El fiat se queda local.',
    steps: [
      {
        title: 'Cotización',
        body: 'Solicita una cotización fija con todo incluido por país, dirección, riel y monto. Vale por 5 minutos.',
      },
      {
        title: 'Bloqueo',
        body: 'Kalea asigna un socio de liquidez local independiente y bloquea las stablecoins en escrow.',
      },
      {
        title: 'Pago local',
        body: 'El fiat se mueve por Pix, SPEI, Yape, QR Simple o transferencia bancaria, entre tu usuario y el socio.',
      },
      {
        title: 'Liberación',
        body: 'Al confirmarse el pago, el escrow libera las stablecoins. Tu comisión se descuenta de tu saldo prefondeado.',
      },
    ],
    safetyLabel: 'Seguridad',
    safety: [
      'El fiat nunca pasa por Kalea.',
      'Cada orden tiene su propio escrow con montos fijos.',
      'Las disputas congelan el escrow; un fondo de seguro cubre las pérdidas de las disputas resueltas.',
    ],
    mergeFiat: 'Fiat · rieles locales',
    mergeCoin: 'Stablecoin · on-chain',
    mergeOrder: 'Una orden',
    note: 'Hoy en redes de prueba: el programa de escrow en Solana (devnet) y el contrato de escrow en Soroban (testnet) ya están desplegados, y el piloto alojado aún simula el ciclo de vida de la orden hasta que se habilite la liquidación on-chain.',
  },
  examples: {
    eyebrow: 'Ejemplos reales',
    headline: 'Mira cómo lo usan los equipos.',
    sub: 'Tres escenarios, una API. Los montos son ilustrativos.',
    try: 'Pruébalo en la cotización demo',
    items: [
      {
        tag: 'On-ramp',
        title: 'Wallet en Brasil',
        body: 'Una wallet permite a sus usuarios sumar USDC pagando con Pix.',
        steps: [
          'El usuario paga 1,000 BRL con Pix',
          'Cotización fija todo incluido, USDC bloqueado en escrow',
          'El usuario recibe 181.55 USDC',
        ],
      },
      {
        tag: 'Off-ramp',
        title: 'Fintech en México',
        body: 'Una fintech permite a sus clientes retirar su USDC a una cuenta bancaria.',
        steps: [
          'El cliente envía 50 USDC',
          'Un socio local paga MXN por SPEI',
          'El escrow libera el USDC',
        ],
      },
      {
        tag: 'Pago',
        title: 'Checkout en Perú',
        body: 'Un checkout permite a los compradores pagar con Yape mientras el comercio liquida en USDC.',
        steps: [
          'El comprador paga 100 PEN con Yape',
          'Cotización fija todo incluido, USDC bloqueado en escrow',
          'El comercio recibe USDC',
        ],
      },
    ],
  },
  quote: {
    eyebrow: 'Cotización en vivo',
    headline: 'Un precio. El monto exacto.',
    sub: 'Una cotización fija con todo incluido, desde la API demo en testnet. Lo que tu usuario ve es lo que paga.',
  },
  quoteWidget: {
    loading: 'Actualizando cotización…',
    timeout: 'La API tardó demasiado en responder, se muestran precios demo locales.',
    offline: 'Sin conexión: se muestran precios demo locales.',
    buy: 'On-ramp',
    sell: 'Off-ramp',
    direction: 'Dirección',
    country: 'País',
    rail: 'Riel',
    pays: 'El usuario final paga',
    receives: 'El usuario final recibe',
    sends: 'El usuario final envía',
    rate: 'Tipo de cambio final',
    fiatPaid: 'Fiat pagado',
    fiatReceived: 'Fiat recibido',
    fee: 'Comisión de Kalea al usuario final',
    none: 'Ninguna',
    amountIn: 'Monto en {currency}',
    invalid: 'Ingresa un monto válido.',
    tooSmall: 'Monto muy bajo: la orden debe entregar al menos 1 USDC. Ingresa un monto mayor.',
    unavailable: 'Cotización no disponible',
    rateLimited: 'Demasiadas cotizaciones en poco tiempo; mostrando precios demo locales.',
    sourceLive: 'Cotización en vivo · API demo en testnet',
    sourceDemo: 'Precios demo · valores ilustrativos',
    rateRefLive: 'Referencia de precio medio de mercado de CoinGecko',
    rateRefYadio: 'Referencia de mercado libre de Yadio',
    rateUpdated: ', actualizada a las {time}',
    rateRefDemo: 'Tasa de referencia de demostración; no es un dato de mercado en vivo',
    poweredBy: 'Con tecnología de',
  },
  coverage: {
    eyebrow: 'Cobertura',
    headline: 'Rieles locales, una sola integración.',
    sub: 'Diseñado para soportar USDC y USDT en blockchains EVM y no EVM.',
    columns: ['País', 'Moneda', 'Rieles', 'Estado'],
    legend:
      'Testnet: corredor demo con precios; contratos de escrow en la devnet de Solana y la testnet de Stellar.',
    networksLabel: 'Stablecoins y redes',
    live: 'Testnet',
    next: 'Próximo',
    liveAsset: 'USDC en Solana y Stellar',
    liveNote: 'Hoy, en testnet.',
    nextGroups: [
      { label: 'Stablecoins', items: 'USDT' },
      { label: 'EVM', items: 'Ethereum, Base, Polygon, Arbitrum, BNB Chain' },
      { label: 'No EVM', items: 'Solana, Tron' },
    ],
  },
  developers: {
    eyebrow: 'Desarrolladores',
    headline: { main: 'Una API REST.', soft: 'Sandbox en testnet, desde hoy.' },
    sub: 'Cotiza, crea una orden y síguela hasta la liberación. Tu comisión se queda de tu lado de la API.',
    features: [
      'Claves de API por integrador',
      'Endpoints de corredores, cotizaciones, órdenes y saldo',
      'Webhooks firmados para cada cambio de estado de una orden',
      'Endpoint público de cotización demo, sin clave',
    ],
    featuresNext: ['Un SDK'],
    next: '— próximamente',
    docs: 'Lee la documentación',
    response: 'Respuesta',
    apiTitle: 'API en 1 minuto',
    tabRequest: 'Solicitud',
    tabs: 'Ejemplo de API',
    copy: 'Copiar',
    copied: 'Copiado',
    caption: 'Precios demo en testnet · valores ilustrativos',
  },
  pricing: {
    eyebrow: 'Precios',
    headline: 'Solo los integradores le pagan a Kalea.',
    sub: 'Definidos por país y dirección, sobre un tipo de cambio de referencia del mercado.',
    terms: [
      {
        term: 'Usuarios finales',
        detail: 'Un solo precio con todo incluido. Sin línea de comisión de Kalea.',
      },
      {
        term: 'Tú',
        detail: 'Una comisión por transacción desde un saldo prefondeado, menor a mayor volumen.',
      },
      { term: 'Tu margen', detail: 'Opcional. Lo defines tú, por encima del precio.' },
    ],
    quoteValidity: 'vigencia de la cotización',
    minutes: 'min',
    corridors: 'corredores demo en testnet',
  },
  faq: {
    eyebrow: 'Preguntas frecuentes',
    headline: 'Tus preguntas, respondidas.',
    topics: 'Temas de preguntas frecuentes',
    businesses: {
      title: 'Empresas',
      items: [
        {
          q: '¿Para quién es Kalea?',
          a: 'Para empresas que quieren rampas de entrada, rampas de salida o pagos QR locales en su producto: billeteras, exchanges, fintechs, apps de pago, marketplaces y plataformas. Kalea no atiende directamente a consumidores.',
        },
        {
          q: '¿Qué redes y stablecoins soportan?',
          a: 'Hoy, USDC en la devnet de Solana, donde el programa de escrow está desplegado, y en la testnet de Stellar. Kalea se diseñó para soportar USDC y USDT en redes EVM (Ethereum, Base, Polygon, Arbitrum, BNB Chain) y Tron; esas son el siguiente paso.',
        },
        {
          q: '¿Qué países cubren?',
          a: 'Bolivia, Brasil, Perú y México tienen cotizaciones de prueba basadas en tasas de referencia en vivo. Argentina, Colombia, Chile y Ecuador están planificados.',
        },
        {
          q: '¿Kalea retiene el dinero de mis usuarios?',
          a: 'Kalea nunca custodia moneda fiat local; esta se mueve por rieles locales entre tu usuario final y un socio de liquidez local independiente. Las stablecoins quedan en un escrow por orden hasta que la orden se libera, se reembolsa o se resuelve.',
        },
        {
          q: '¿Puedo usar Kalea con fondos reales hoy?',
          a: 'Todavía no. Kalea funciona en testnet con cotizaciones de prueba. Los requisitos de licencias se evaluarán país por país antes de operar con fondos reales.',
        },
      ],
    },
    developers: {
      title: 'Desarrolladores',
      items: [
        {
          q: '¿Cómo me integro?',
          a: 'Tu backend llama a la API REST con una clave de API: lista los corredores, solicita una cotización, crea una orden y síguela hasta la liberación. El endpoint público de cotización demo no requiere clave.',
        },
        {
          q: '¿Puedo aceptar pagos QR?',
          a: 'Sí. Un pago QR es una variante de la rampa de salida: crea una orden de venta (sell) con kind qr_payment y el payload del QR. Tu usuario final bloquea stablecoins y el QR de terceros se paga en moneda local.',
        },
        {
          q: '¿Ofrecen webhooks o un SDK?',
          a: 'Webhooks, sí: tu servidor recibe cada cambio de estado de sus órdenes, firmado, y un recordatorio antes del límite de pago. El SDK llega próximamente.',
        },
      ],
    },
  },
  cta: {
    headline: 'Entérate primero cuando Kalea esté disponible.',
    sub: 'Hoy Kalea funciona en redes de prueba. Deja tu correo y te escribiremos cuando funcione en mainnet.',
    email: 'Correo de trabajo',
    placeholder: 'tu@empresa.com',
    country: 'País',
    choose: 'Elige uno',
    other: 'Otro',
    submit: 'Sumarme a la lista',
    notice: 'Usamos tu correo y tu país solo para avisarte del lanzamiento.',
    invalid: 'Escribe un correo válido y elige un país.',
    failed: 'No pudimos guardar tu correo. Inténtalo de nuevo en un momento.',
    success: 'Ya estás en la lista. Te escribiremos cuando Kalea esté disponible.',
  },
  pwa: {
    offline:
      'Sin conexión. Las páginas públicas que ya visitaste siguen funcionando; las funciones que llaman a la API no están disponibles y nada de lo mostrado son datos en vivo.',
    online: 'Conexión restablecida.',
    install: 'Instala Kalea en este dispositivo para acceder más rápido.',
    installCta: 'Instalar',
    dismiss: 'Cerrar',
    update: 'Hay una nueva versión disponible.',
    reload: 'Recargar',
  },
  footer: {
    copyright: '© 2026 Kalea · Zer0 Knowledge Hack',
    status: 'Escrow en la devnet de Solana y la testnet de Stellar · más redes próximamente',
    brand: 'Marca',
    github: 'GitHub',
  },
  brand: {
    meta: {
      title: 'Guía de marca de Kalea · Logo, color y tipografía',
      description:
        'Cómo usar el nombre, el logo, los colores, la tipografía y los elementos gráficos de Kalea si eres socio, integras Kalea o escribes sobre la marca. Incluye archivos SVG para descargar.',
    },
    header: { label: 'Guía de marca', back: 'Volver al sitio' },
    toc: {
      label: 'En esta página',
      story: 'La idea',
      logo: 'Logo',
      color: 'Color',
      typography: 'Tipografía',
      elements: 'Elementos gráficos',
      rules: 'Qué hacer y qué no',
      contact: 'Preguntas',
    },
    intro: {
      eyebrow: 'Guía de marca',
      headline: 'Cómo usar la marca Kalea.',
      sub: 'Para socios, integradores y cualquier persona que escriba sobre Kalea: qué logo usar, qué colores y fuentes aplicar, y las pocas reglas que mantienen la marca reconocible.',
      downloads:
        'Cada logo y elemento de esta página enlaza a sus archivos SVG y PNG. Descarga el archivo que necesitas en lugar de redibujarlo, o llévate el kit completo.',
      downloadGuide: 'Descargar guía (PDF)',
      downloadKit: 'Descargar kit de marca (ZIP)',
      kitContents:
        'Logos y elementos en SVG y PNG, tokens.json y esta guía en PDF en inglés, español y portugués.',
    },
    story: {
      eyebrow: 'La idea',
      headline: 'La calle con una corona escondida.',
      items: [
        {
          term: 'Nombre',
          detail: 'Kalea significa “la calle” en euskera: kale, “calle”, más el artículo -a.',
        },
        {
          term: 'Marca',
          detail: 'Una calle que pasa entre dos edificios: el dinero que se mueve por la ciudad.',
        },
        {
          term: 'Corona escondida',
          detail:
            'La silueta completa forma una corona de tres puntas: el dinero del usuario, tratado con respeto.',
        },
      ],
      note: 'El euskera es el único origen del nombre.',
    },
    logo: {
      eyebrow: 'Logo',
      headline: 'Símbolo y logotipo completo.',
      sub: 'El logotipo completo combina el símbolo con el wordmark en curvas, así que no necesita ninguna fuente. Usa solo el símbolo cuando el espacio sea reducido.',
      lockupAlt:
        'Logotipo completo de Kalea: el símbolo de la calle coronada en Ocean y Apricot junto al wordmark Kalea en Ink',
      markAlt: 'Símbolo de Kalea: dos edificios en Ocean con una calle Apricot entre ellos',
      clearSpaceLabel: '½ alto del símbolo',
      rules: [
        {
          term: 'Área de respeto',
          detail: 'La mitad del alto del símbolo en cada lado. Nada más entra en esta zona.',
        },
        { term: 'Tamaño mínimo, símbolo', detail: '16 px de alto.' },
        { term: 'Tamaño mínimo, logotipo', detail: '80 px de ancho.' },
      ],
      variantsTitle: 'Versiones',
      lockupFile: 'Logotipo',
      markFile: 'Símbolo',
      iconFile: 'Ícono de app',
      svg: 'SVG',
      png: 'PNG',
      variants: {
        default: {
          name: 'Principal',
          use: 'Fondos blancos y neutros claros.',
          alt: 'Logotipo principal de Kalea sobre blanco',
        },
        onDark: {
          name: 'Sobre oscuro',
          use: 'Ocean, Deep o fotos oscuras.',
          alt: 'Logotipo de Kalea sobre Deep, con el wordmark y los edificios en blanco y la calle en Apricot',
        },
        monoInk: {
          name: 'Monocromo Ink',
          use: 'Impresión a una tinta, relieve y otros contextos de baja fidelidad.',
          alt: 'Logotipo de Kalea a una tinta en Ink sobre blanco',
        },
        monoWhite: {
          name: 'Monocromo blanco',
          use: 'Contextos a una tinta sobre fondos oscuros, como un pie “Powered by Kalea”.',
          alt: 'Símbolo de Kalea a una tinta en blanco sobre Deep',
        },
        appIcon: {
          name: 'Ícono de app',
          use: 'Tiendas de apps, pantallas de inicio y avatares en redes sociales (512 × 512).',
          alt: 'Ícono de app de Kalea: el símbolo en blanco y Apricot sobre un cuadrado redondeado en Ocean',
        },
      },
    },
    color: {
      eyebrow: 'Color',
      headline: 'Seis colores de marca.',
      sub: 'Alrededor de 60 % neutros, 30 % Ocean (o Deep en páginas oscuras) y 10 % acentos, con Apricot primero. Suele bastar un toque de Apricot por vista.',
      contrastLabel: 'vs. blanco',
      swatches: {
        ocean: {
          role: 'Principal',
          use: 'Edificios del símbolo, acciones principales, enlaces y títulos sobre fondos claros.',
          text: 'Texto sobre blanco: sí.',
        },
        apricot: {
          role: 'Acento',
          use: 'La calle del símbolo, destacados y un detalle por ícono.',
          text: 'Texto sobre blanco: nunca.',
        },
        violet: {
          role: 'Acento de apoyo',
          use: 'Ilustraciones, gráficos y destacados secundarios.',
          text: 'Texto sobre blanco: apenas cumple; mejor Ocean.',
        },
        lime: {
          role: 'Acento de apoyo',
          use: 'Ilustraciones y gráficos. No es un color de éxito.',
          text: 'Texto sobre blanco: no.',
        },
        deep: {
          role: 'Superficie oscura',
          use: 'Portadas oscuras, fondos de hero y superficies en modo oscuro.',
          text: 'Texto sobre blanco: sí.',
        },
        ink: {
          role: 'Texto',
          use: 'Texto corrido y logo monocromo sobre fondos claros.',
          text: 'Texto sobre blanco: sí.',
        },
      },
      apricotRule:
        'Apricot nunca se usa para texto sobre blanco: solo llega a 2,18:1. Úsalo para la calle, los destacados y los acentos, o como texto sobre Deep (6,81:1) o Ink (8,06:1).',
      threshold:
        'El contraste es la relación WCAG 2.x. El texto corrido necesita al menos 4,5:1; el texto grande y las formas de interfaz, al menos 3:1.',
      tokens:
        'Los neutros, los tintes y los colores semánticos están en tokens.json. Toma los valores de ahí en lugar de copiarlos a mano.',
    },
    typography: {
      eyebrow: 'Tipografía',
      headline: 'Tres familias, alojadas en el sitio.',
      sub: 'Las tres son familias de código abierto de Fontsource. Kalea las sirve desde su propio sitio, sin llamadas a CDN de fuentes.',
      families: {
        display: {
          role: 'Display',
          use: 'Titulares, números destacados y el wordmark.',
          sample: 'La calle con una corona escondida.',
        },
        text: {
          role: 'Texto',
          use: 'Etiquetas de interfaz, botones y párrafos.',
          sample: 'Texto claro y sereno para etiquetas, botones y párrafos.',
        },
        mono: {
          role: 'Mono',
          use: 'Datos, tasas, código, ID de transacciones y antetítulos en mayúsculas.',
        },
      },
      weightsLabel: 'Pesos',
      tabular: 'Usa números tabulares en montos y tasas para que las columnas queden alineadas.',
    },
    elements: {
      eyebrow: 'Elementos gráficos',
      headline: 'Acompañan al logo, nunca lo reemplazan.',
      sub: 'Estos elementos nacen de la geometría del símbolo. Úsalos para enmarcar y dar ritmo al contenido; el logo sigue firmando la página.',
      items: {
        perspective: {
          name: 'Calle en perspectiva',
          use: 'Portadas, imágenes Open Graph y fondos de hero.',
          alt: 'Calle en perspectiva: líneas que convergen en un punto de fuga sobre Deep, con la calle en Apricot',
        },
        pattern: {
          name: 'Patrón de coronas',
          use: 'Una textura discreta sobre Ocean o Deep. Nunca detrás de texto.',
          alt: 'Módulo del patrón de coronas: símbolos de Kalea repetidos sobre Ocean',
        },
        plate: {
          name: 'Placa de calle',
          use: 'Mapas de cobertura y listas de países. Crea las placas finales en HTML para poder traducirlas.',
          alt: 'Placa de calle que dice “Bolivia kalea”',
        },
        grid: {
          name: 'Cuadrícula urbana',
          use: 'Una textura de fondo discreta que sugiere manzanas de la ciudad.',
        },
        skyline: {
          name: 'Franja de skyline',
          use: 'Siluetas de edificios recortadas del símbolo, para separadores de sección y pies de página.',
        },
        arrows: {
          name: 'Flechas de señalización vial',
          use: 'Flechas direccionales marcadas para pasos y llamados a la acción.',
        },
        highlight: {
          name: 'Resaltado de calle y carriles',
          use: 'Una barra Apricot o un carril punteado bajo una palabra clave. La palabra conserva su color.',
          sample: 'una palabra clave',
        },
      },
      download: 'Descargar',
    },
    rules: {
      eyebrow: 'Qué hacer y qué no',
      headline: 'Mantén el símbolo reconocible.',
      doTitle: 'Sí',
      dontTitle: 'No',
      do: [
        'Elige el archivo de logo que corresponde a tu fondo.',
        'Deja un área de respeto de la mitad del alto del símbolo en cada lado.',
        'Toma los colores, las fuentes y los radios de tokens.json.',
        'En un logotipo “Kalea × Socio”, pon ambos logos a la misma altura óptica.',
        'Dentro de un widget de marca blanca, muestra Kalea solo en el pie “Powered by Kalea”, con el color de texto secundario del sitio anfitrión.',
      ],
      dont: [
        'Cambiar el color de la calle. Siempre es Apricot, salvo en las versiones monocromas.',
        'Estirar, inclinar, rotar o cambiar el espaciado del símbolo y del wordmark.',
        'Agregar efectos: sombras, brillos, contornos, degradados o biseles.',
        'Poner el logo sobre zonas recargadas de patrones o fotos.',
        'Usar Apricot para texto sobre blanco.',
        'Alterar la geometría de la corona o de la calle, o redibujar el símbolo.',
        'Hacer el logo de Kalea más grande que los logos de los socios en muros de co-branding.',
      ],
      examplesLabel: 'Ejemplos de uso incorrecto',
      examples: {
        recolor: 'Otro color',
        stretch: 'Estirado',
        rotate: 'Rotado',
        effects: 'Con sombra',
      },
      exampleAlt: 'Uso incorrecto del logotipo de Kalea: {example}',
    },
    contact: {
      eyebrow: 'Preguntas',
      headline: '¿Co-branding, o algo que no está aquí?',
      sub: 'Abre un issue en GitHub y cuéntanos dónde y cómo piensas usar la marca. Para co-branding, usa solo archivos del kit de prensa oficial de cada socio, y nunca redibujes ni cambies el color del logo de un socio.',
      cta: 'Abrir un issue en GitHub',
    },
  },
  countries: {
    BO: 'Bolivia',
    AR: 'Argentina',
    BR: 'Brasil',
    CO: 'Colombia',
    PE: 'Perú',
    MX: 'México',
    CL: 'Chile',
    EC: 'Ecuador',
  },
  rails: {
    qr_simple: 'QR Simple',
    bank_transfer: 'Transferencia bancaria',
    alias_cbu: 'Alias / CBU',
    pix: 'Pix',
    yape: 'Yape',
    cci: 'CCI',
    spei: 'SPEI',
  },
  railsInline: { bank_transfer: 'transferencia bancaria' },
  and: 'y',
};
