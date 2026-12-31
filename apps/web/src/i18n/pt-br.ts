import type { Dictionary } from './en';

/**
 * Brazilian Portuguese, "você" throughout.
 * Terminology: "on-ramp"/"off-ramp" stay as product labels (widget tabs, API statement);
 * running text says "rampa de entrada"/"rampa de saída". Rails are "trilhos"; a fee is "taxa",
 * so an exchange rate is "câmbio" to avoid the ambiguity.
 */
export const ptBr: Dictionary = {
  meta: {
    title: 'Kalea: API de rampas USDC para empresas na LATAM',
    keywords:
      'rampas de stablecoins, on-ramp USDC, API de rampas, pagamentos LATAM, Pix, SPEI, Yape, pagamentos QR, API fiat para USDC',
    description:
      'Adicione rampas USDC e pagamentos via QR ao seu produto com uma única API: Pix, SPEI, Yape e QR Simple. Hoje em testnet.',
    ogImageAlt: 'Kalea: rampas USDC para empresas na LATAM',
  },
  nav: {
    product: 'Produto',
    howItWorks: 'Como funciona',
    coverage: 'Cobertura',
    developers: 'Desenvolvedores',
    pricing: 'Preços',
    faq: 'FAQ',
    cta: 'Lista de espera',
    menu: 'Menu',
    home: 'Página inicial da Kalea',
    language: 'Idioma',
    top: 'Voltar ao topo',
    close: 'Fechar menu',
    about: 'O que é a Kalea',
    examples: 'Exemplos',
    api: 'Referência da API',
    guide: 'Guia do desenvolvedor',
    architecture: 'Arquitetura',
    github: 'GitHub',
    docsNav: 'Navegação do site',
    docsMenu: 'Documentação',
  },
  hero: {
    status: 'Contratos de escrow implantados na devnet da Solana e na testnet da Stellar',
    lines: [
      ['Rampas', 'para', 'empresas', 'da', 'LATAM.'],
      ['Sem', 'complicação.'],
    ],
    sub: 'Uma única API para rampas de entrada, rampas de saída e pagamentos via QR em toda a América Latina.',
    primary: 'Entre na lista de espera',
    secondary: 'Explore a API',
    diagram: {
      title: 'Fluxo de integração',
      note: 'Hoje o piloto hospedado simula o ciclo de vida da ordem; os contratos de escrow estão implantados em redes de teste.',
      steps: [
        {
          label: 'Seu sistema',
          detail: 'Chama a API REST com uma API key',
          tag: 'POST /v1/quotes',
        },
        {
          label: 'API da Kalea',
          detail: 'Cota, aloca um merchant e cria a ordem',
          tag: 'POST /v1/orders',
        },
        {
          label: 'Escrow',
          detail: 'Stablecoins bloqueadas por ordem, valores fixos',
          tag: 'Soroban · Solana',
        },
        {
          label: 'Trilho local',
          detail: 'O fiat circula entre usuário e merchant',
          tag: 'Pix · SPEI · Yape',
        },
        { label: 'Liberação', detail: 'O escrow paga e sua tarifa é debitada', tag: 'released' },
      ],
    },
  },
  about: {
    eyebrow: 'O que é a Kalea',
    headline: 'Adicione rampas de USDC ao seu produto com uma única API.',
    body: 'A Kalea é infraestrutura para empresas, não um app de consumo. Você chama a API, seu usuário paga ou recebe dinheiro local e o USDC é liquidado on-chain.',
    pillars: [
      {
        title: 'Você integra',
        body: 'Wallets, SaaS e provedores de checkout incorporam on-ramps, off-ramps e pagamentos QR com uma única API.',
      },
      {
        title: 'Parceiros locais movem o fiat',
        body: 'Parceiros de liquidez independentes movem o fiat local com o seu usuário a partir de suas próprias contas bancárias ou fintech. A Kalea nunca custodia fiat local.',
      },
      {
        title: 'O USDC é liquidado on-chain',
        body: 'A Kalea liquida somente USDC por meio de um escrow por ordem na Solana e na Stellar, com cotações fixas tudo incluído.',
      },
    ],
    cta: 'Ver exemplos reais',
  },
  value: {
    eyebrow: 'Produto',
    headline: { before: 'Rampas como um', highlight: 'recurso,', after: 'não um projeto.' },
    sub: {
      before: 'Converta dinheiro em stablecoins e vice-versa com',
      key: 'uma única integração',
      after: '.',
    },
    audienceLabel: 'Feito para',
    api: { title: 'Uma API', body: 'On-ramp, off-ramp e pagamentos via QR. Payouts em breve.' },
    rails: { title: 'Trilhos locais' },
    settlement: {
      title: 'Liquidação em stablecoins',
      body: 'Cotações fixas com tudo incluído, liquidadas on-chain.',
    },
    audiences: [
      'Carteiras e exchanges',
      'Fintechs e bancos digitais',
      'PSPs e apps de pagamento',
      'Marketplaces e plataformas',
    ],
  },
  howItWorks: {
    eyebrow: 'Como funciona',
    headline: 'Primeiro, o escrow. O fiat fica local.',
    steps: [
      {
        title: 'Cotação',
        body: 'Solicite uma cotação fixa com tudo incluído por país, direção, trilho e valor. Válida por 5 minutos.',
      },
      {
        title: 'Bloqueio',
        body: 'A Kalea seleciona um parceiro de liquidez local independente e bloqueia as stablecoins em escrow.',
      },
      {
        title: 'Pagamento local',
        body: 'O fiat circula via Pix, SPEI, Yape, QR Simple ou transferência bancária, entre o seu usuário e o parceiro.',
      },
      {
        title: 'Liberação',
        body: 'Com a confirmação, o escrow libera as stablecoins. Sua taxa sai do seu saldo pré-financiado.',
      },
    ],
    safetyLabel: 'Segurança',
    safety: [
      'O fiat nunca passa pela Kalea.',
      'Cada ordem tem seu próprio escrow, com valores fixos.',
      'Disputas congelam o escrow; um fundo de seguro cobre as perdas de disputas resolvidas.',
    ],
    mergeFiat: 'Fiat · trilhos locais',
    mergeCoin: 'Stablecoin · on-chain',
    mergeOrder: 'Uma ordem',
    note: 'Hoje em redes de teste: o programa de escrow na Solana (devnet) e o contrato de escrow na Soroban (testnet) já estão implantados, e o piloto hospedado ainda simula o ciclo de vida do pedido até a liquidação on-chain ser habilitada.',
  },
  examples: {
    eyebrow: 'Exemplos reais',
    headline: 'Veja como as equipes usam.',
    sub: 'Três cenários, uma API. Os valores são ilustrativos.',
    try: 'Teste na cotação demo',
    items: [
      {
        tag: 'On-ramp',
        title: 'Wallet no Brasil',
        body: 'Uma wallet permite que os usuários adicionem USDC pagando com Pix.',
        steps: [
          'O usuário paga 1.000 BRL via Pix',
          'Cotação fixa tudo incluído, USDC bloqueado em escrow',
          'O usuário recebe 181.55 USDC',
        ],
      },
      {
        tag: 'Off-ramp',
        title: 'Fintech no México',
        body: 'Uma fintech permite que os clientes saquem seu USDC para uma conta bancária.',
        steps: [
          'O cliente envia 50 USDC',
          'Um parceiro local paga MXN via SPEI',
          'O escrow libera o USDC',
        ],
      },
      {
        tag: 'Pagamento',
        title: 'Checkout no Peru',
        body: 'Um checkout permite que os compradores paguem com Yape enquanto o lojista liquida em USDC.',
        steps: [
          'O comprador paga 100 PEN via Yape',
          'Cotação fixa tudo incluído, USDC bloqueado em escrow',
          'O lojista recebe USDC',
        ],
      },
    ],
  },
  quote: {
    eyebrow: 'Cotação ao vivo',
    headline: 'Um preço. O valor exato.',
    sub: 'Uma cotação fixa com tudo incluído, direto da API de demonstração em testnet. O que o seu usuário vê é o que ele paga.',
  },
  quoteWidget: {
    loading: 'Atualizando cotação…',
    timeout: 'A API demorou demais para responder, exibindo preços demo locais.',
    offline: 'Você está offline: exibindo preços demo locais.',
    buy: 'On-ramp',
    sell: 'Off-ramp',
    direction: 'Direção',
    country: 'País',
    rail: 'Trilho',
    pays: 'O usuário final paga',
    receives: 'O usuário final recebe',
    sends: 'O usuário final envia',
    rate: 'Câmbio final',
    fiatPaid: 'Fiat pago',
    fiatReceived: 'Fiat recebido',
    fee: 'Taxa da Kalea para o usuário final',
    none: 'Nenhuma',
    amountIn: 'Valor em {currency}',
    invalid: 'Digite um valor válido.',
    tooSmall: 'Valor muito baixo: a ordem deve entregar pelo menos 1 USDC. Digite um valor maior.',
    unavailable: 'Cotação indisponível',
    rateLimited: 'Muitas cotações em pouco tempo; exibindo preços de demonstração locais.',
    sourceLive: 'Cotação ao vivo · API de demonstração em testnet',
    sourceDemo: 'Preços de demonstração · valores ilustrativos',
    rateRefLive: 'Referência de preço médio de mercado da CoinGecko',
    rateRefYadio: 'Referência de mercado livre do Yadio',
    rateUpdated: ', atualizada às {time}',
    rateRefDemo: 'Taxa de referência de demonstração; não é um dado de mercado ao vivo',
    poweredBy: 'Com tecnologia',
  },
  coverage: {
    eyebrow: 'Cobertura',
    headline: 'Trilhos locais, uma única integração.',
    sub: 'Feita para suportar USDC e USDT em blockchains EVM e não EVM.',
    columns: ['País', 'Moeda', 'Trilhos', 'Status'],
    legend:
      'Testnet: corredor de demonstração com preços; contratos de escrow na devnet da Solana e na testnet da Stellar.',
    networksLabel: 'Stablecoins e redes',
    live: 'Testnet',
    next: 'Em breve',
    liveAsset: 'USDC na Solana e na Stellar',
    liveNote: 'Hoje, em testnet.',
    nextGroups: [
      { label: 'Stablecoins', items: 'USDT' },
      { label: 'EVM', items: 'Ethereum, Base, Polygon, Arbitrum, BNB Chain' },
      { label: 'Não EVM', items: 'Solana, Tron' },
    ],
  },
  developers: {
    eyebrow: 'Desenvolvedores',
    headline: { main: 'Uma API REST.', soft: 'Sandbox em testnet, já disponível.' },
    sub: 'Cote, crie uma ordem e acompanhe até a liberação. Sua taxa fica do seu lado da API.',
    features: [
      'Chaves de API por integrador',
      'Endpoints de corredores, cotações, ordens e saldo',
      'Webhooks assinados para cada mudança de status de uma ordem',
      'Endpoint público de cotação de demonstração, sem chave',
    ],
    featuresNext: ['Um SDK'],
    next: '— em breve',
    docs: 'Leia a documentação',
    response: 'Resposta',
    apiTitle: 'API em 1 minuto',
    tabRequest: 'Requisição',
    tabs: 'Exemplo de API',
    copy: 'Copiar',
    copied: 'Copiado',
    caption: 'Preços de demonstração em testnet · valores ilustrativos',
  },
  pricing: {
    eyebrow: 'Preços',
    headline: 'Só os integradores pagam à Kalea.',
    sub: 'Definidos por país e direção, sobre o câmbio de referência do mercado.',
    terms: [
      {
        term: 'Usuários finais',
        detail: 'Um único preço com tudo incluído. Sem linha de taxa da Kalea.',
      },
      {
        term: 'Você',
        detail:
          'Uma taxa por transação, debitada de um saldo pré-financiado, menor com mais volume.',
      },
      { term: 'Seu markup', detail: 'Opcional. Definido por você, por cima do preço.' },
    ],
    quoteValidity: 'validade da cotação',
    minutes: 'min',
    corridors: 'corredores de demonstração em testnet',
  },
  faq: {
    eyebrow: 'Perguntas frequentes',
    headline: 'Suas dúvidas, respondidas.',
    topics: 'Temas das perguntas frequentes',
    businesses: {
      title: 'Empresas',
      items: [
        {
          q: 'Para quem é a Kalea?',
          a: 'Para empresas que querem rampas de entrada, rampas de saída ou pagamentos via QR locais no seu produto: carteiras, exchanges, fintechs, apps de pagamento, marketplaces e plataformas. A Kalea não atende consumidores diretamente.',
        },
        {
          q: 'Quais redes e stablecoins vocês suportam?',
          a: 'Hoje, USDC na devnet da Solana, onde o programa de escrow está implantado, e na testnet da Stellar. A Kalea foi feita para suportar USDC e USDT em redes EVM (Ethereum, Base, Polygon, Arbitrum, BNB Chain) e Tron; essas vêm a seguir.',
        },
        {
          q: 'Quais países são atendidos?',
          a: 'Bolívia, Brasil, Peru e México têm cotações de teste baseadas em taxas de referência ao vivo. Argentina, Colômbia, Chile e Equador estão planejados.',
        },
        {
          q: 'A Kalea guarda o dinheiro dos meus usuários?',
          a: 'A Kalea nunca custodia moeda fiduciária local; ela circula por trilhos locais entre o seu usuário final e um parceiro de liquidez local independente. As stablecoins ficam em um escrow por ordem até que a ordem seja liberada, reembolsada ou resolvida.',
        },
        {
          q: 'Posso usar a Kalea com fundos reais hoje?',
          a: 'Ainda não. A Kalea roda em testnet com cotações de teste. Os requisitos de licenciamento serão avaliados país a país antes de operar com fundos reais.',
        },
      ],
    },
    developers: {
      title: 'Desenvolvedores',
      items: [
        {
          q: 'Como faço a integração?',
          a: 'Seu backend chama a API REST com uma chave de API: liste os corredores, solicite uma cotação, crie uma ordem e acompanhe até a liberação. O endpoint público de cotação de demonstração não exige chave.',
        },
        {
          q: 'Posso aceitar pagamentos via QR?',
          a: 'Sim. Um pagamento via QR é uma variante da rampa de saída: crie uma ordem de venda (sell) com kind qr_payment e o payload do QR. Seu usuário final bloqueia stablecoins e o QR de terceiros é pago em moeda local.',
        },
        {
          q: 'Vocês oferecem webhooks ou um SDK?',
          a: 'Webhooks, sim: seu servidor recebe cada mudança de status das suas ordens, assinada, e um lembrete antes do prazo de pagamento. O SDK vem em breve.',
        },
      ],
    },
  },
  cta: {
    headline: 'Saiba primeiro quando a Kalea estiver disponível.',
    sub: 'Hoje a Kalea funciona em redes de teste. Deixe seu e-mail e avisaremos quando ela funcionar na mainnet.',
    email: 'E-mail de trabalho',
    placeholder: 'voce@empresa.com',
    country: 'País',
    choose: 'Escolha um',
    other: 'Outro',
    submit: 'Entrar na lista',
    notice: 'Usamos seu e-mail e seu país apenas para avisar sobre o lançamento.',
    invalid: 'Digite um e-mail válido e escolha um país.',
    failed: 'Não foi possível salvar seu e-mail. Tente novamente em instantes.',
    success: 'Você está na lista. Avisaremos quando a Kalea estiver disponível.',
  },
  pwa: {
    offline:
      'Você está offline. As páginas públicas que você já visitou continuam funcionando; os recursos que chamam a API não estão disponíveis e nada do que aparece são dados ao vivo.',
    online: 'Conexão restabelecida.',
    install: 'Instale a Kalea neste dispositivo para acesso rápido.',
    installCta: 'Instalar',
    dismiss: 'Fechar',
    update: 'Há uma nova versão disponível.',
    reload: 'Recarregar',
  },
  footer: {
    copyright: '© 2026 Kalea · Zer0 Knowledge Hack',
    status: 'Escrow na devnet da Solana e na testnet da Stellar · mais redes em breve',
    brand: 'Marca',
    github: 'GitHub',
  },
  brand: {
    meta: {
      title: 'Guia de marca da Kalea · Logo, cor e tipografia',
      description:
        'Como usar o nome, o logo, as cores, a tipografia e os elementos gráficos da Kalea quando você é parceiro, integra a Kalea ou escreve sobre a marca. Inclui arquivos SVG para download.',
    },
    header: { label: 'Guia de marca', back: 'Voltar ao site' },
    toc: {
      label: 'Nesta página',
      story: 'A ideia',
      logo: 'Logo',
      color: 'Cor',
      typography: 'Tipografia',
      elements: 'Elementos gráficos',
      rules: 'O que fazer e o que evitar',
      contact: 'Dúvidas',
    },
    intro: {
      eyebrow: 'Guia de marca',
      headline: 'Como usar a marca Kalea.',
      sub: 'Para parceiros, integradores e quem escreve sobre a Kalea: qual logo usar, quais cores e fontes aplicar e as poucas regras que mantêm a marca reconhecível.',
      downloads:
        'Cada logo e elemento desta página leva aos seus arquivos SVG e PNG. Baixe o arquivo de que você precisa em vez de redesenhá-lo, ou leve o kit completo.',
      downloadGuide: 'Baixar guia (PDF)',
      downloadKit: 'Baixar kit de marca (ZIP)',
      kitContents:
        'Logos e elementos em SVG e PNG, tokens.json e este guia em PDF em inglês, espanhol e português.',
    },
    story: {
      eyebrow: 'A ideia',
      headline: 'A rua com uma coroa escondida.',
      items: [
        {
          term: 'Nome',
          detail: 'Kalea significa “a rua” em basco: kale, “rua”, mais o artigo -a.',
        },
        {
          term: 'Símbolo',
          detail: 'Uma rua que passa entre dois prédios: o dinheiro circulando pela cidade.',
        },
        {
          term: 'Coroa escondida',
          detail:
            'A silhueta inteira forma uma coroa de três pontas: o dinheiro do usuário, tratado com respeito.',
        },
      ],
      note: 'O basco é a única origem do nome.',
    },
    logo: {
      eyebrow: 'Logo',
      headline: 'Símbolo e assinatura.',
      sub: 'A assinatura combina o símbolo com o logotipo em curvas, então nenhuma fonte é necessária. Use só o símbolo quando o espaço for pequeno.',
      lockupAlt:
        'Assinatura da Kalea: o símbolo da rua coroada em Ocean e Apricot ao lado do logotipo Kalea em Ink',
      markAlt: 'Símbolo da Kalea: dois prédios em Ocean com uma rua Apricot entre eles',
      clearSpaceLabel: '½ altura do símbolo',
      rules: [
        {
          term: 'Área de proteção',
          detail: 'Metade da altura do símbolo em cada lado. Nada mais entra nessa área.',
        },
        { term: 'Tamanho mínimo, símbolo', detail: '16 px de altura.' },
        { term: 'Tamanho mínimo, assinatura', detail: '80 px de largura.' },
      ],
      variantsTitle: 'Versões',
      lockupFile: 'Assinatura',
      markFile: 'Símbolo',
      iconFile: 'Ícone de app',
      svg: 'SVG',
      png: 'PNG',
      variants: {
        default: {
          name: 'Principal',
          use: 'Fundos brancos e neutros claros.',
          alt: 'Assinatura principal da Kalea sobre branco',
        },
        onDark: {
          name: 'Sobre escuro',
          use: 'Ocean, Deep ou fotos escuras.',
          alt: 'Assinatura da Kalea sobre Deep, com o logotipo e os prédios em branco e a rua em Apricot',
        },
        monoInk: {
          name: 'Monocromática Ink',
          use: 'Impressão em uma cor, relevo e outros contextos de baixa fidelidade.',
          alt: 'Assinatura da Kalea em uma cor, em Ink sobre branco',
        },
        monoWhite: {
          name: 'Monocromática branca',
          use: 'Contextos em uma cor sobre fundos escuros, como um rodapé “Powered by Kalea”.',
          alt: 'Símbolo da Kalea em uma cor, em branco sobre Deep',
        },
        appIcon: {
          name: 'Ícone de app',
          use: 'Lojas de apps, telas iniciais e avatares em redes sociais (512 × 512).',
          alt: 'Ícone de app da Kalea: o símbolo em branco e Apricot sobre um quadrado arredondado em Ocean',
        },
      },
    },
    color: {
      eyebrow: 'Cor',
      headline: 'Seis cores de marca.',
      sub: 'Cerca de 60% neutros, 30% Ocean (ou Deep em páginas escuras) e 10% de destaques, com Apricot em primeiro lugar. Em geral, um toque de Apricot por tela basta.',
      contrastLabel: 'vs. branco',
      swatches: {
        ocean: {
          role: 'Principal',
          use: 'Prédios do símbolo, ações principais, links e títulos sobre fundos claros.',
          text: 'Texto sobre branco: sim.',
        },
        apricot: {
          role: 'Destaque',
          use: 'A rua do símbolo, realces e um detalhe por ícone.',
          text: 'Texto sobre branco: nunca.',
        },
        violet: {
          role: 'Destaque de apoio',
          use: 'Ilustrações, gráficos e realces secundários.',
          text: 'Texto sobre branco: passa por pouco; prefira Ocean.',
        },
        lime: {
          role: 'Destaque de apoio',
          use: 'Ilustrações e gráficos. Não é uma cor de sucesso.',
          text: 'Texto sobre branco: não.',
        },
        deep: {
          role: 'Superfície escura',
          use: 'Capas escuras, fundos de hero e superfícies no modo escuro.',
          text: 'Texto sobre branco: sim.',
        },
        ink: {
          role: 'Texto',
          use: 'Texto corrido e logo monocromático sobre fundos claros.',
          text: 'Texto sobre branco: sim.',
        },
      },
      apricotRule:
        'Apricot nunca é usado em texto sobre branco: chega a apenas 2,18:1. Use-o na rua, em realces e detalhes, ou como texto sobre Deep (6,81:1) ou Ink (8,06:1).',
      threshold:
        'O contraste é a razão WCAG 2.x. Texto corrido precisa de pelo menos 4,5:1; texto grande e formas de interface, de pelo menos 3:1.',
      tokens:
        'Neutros, tons e cores semânticas estão em tokens.json. Use os valores de lá em vez de copiá-los à mão.',
    },
    typography: {
      eyebrow: 'Tipografia',
      headline: 'Três famílias, hospedadas no próprio site.',
      sub: 'As três são famílias de código aberto da Fontsource. A Kalea as serve do próprio site, sem chamadas a CDNs de fontes.',
      families: {
        display: {
          role: 'Display',
          use: 'Títulos, números de destaque e o logotipo.',
          sample: 'A rua com uma coroa escondida.',
        },
        text: {
          role: 'Texto',
          use: 'Rótulos de interface, botões e parágrafos.',
          sample: 'Texto claro e tranquilo para rótulos, botões e parágrafos.',
        },
        mono: {
          role: 'Mono',
          use: 'Dados, taxas, código, IDs de transação e sobretítulos em maiúsculas.',
        },
      },
      weightsLabel: 'Pesos',
      tabular: 'Use números tabulares em valores e taxas para alinhar as colunas.',
    },
    elements: {
      eyebrow: 'Elementos gráficos',
      headline: 'Apoiam o logo, nunca o substituem.',
      sub: 'Esses elementos nascem da geometria do símbolo. Use-os para enquadrar e dar ritmo ao conteúdo; quem assina a página continua sendo o logo.',
      items: {
        perspective: {
          name: 'Rua em perspectiva',
          use: 'Capas, imagens Open Graph e fundos de hero.',
          alt: 'Rua em perspectiva: linhas que convergem para um ponto de fuga sobre Deep, com a rua em Apricot',
        },
        pattern: {
          name: 'Padrão de coroas',
          use: 'Uma textura discreta sobre Ocean ou Deep. Nunca atrás de texto.',
          alt: 'Módulo do padrão de coroas: símbolos da Kalea repetidos sobre Ocean',
        },
        plate: {
          name: 'Placa de rua',
          use: 'Mapas de cobertura e listas de países. Faça as placas finais em HTML para que possam ser traduzidas.',
          alt: 'Placa de rua com o texto “Bolivia kalea”',
        },
        grid: {
          name: 'Malha urbana',
          use: 'Uma textura de fundo discreta que sugere quarteirões.',
        },
        skyline: {
          name: 'Faixa de skyline',
          use: 'Silhuetas de prédios recortadas do símbolo, para divisores de seção e rodapés.',
        },
        arrows: {
          name: 'Setas de sinalização',
          use: 'Setas direcionais marcantes para etapas e chamadas para ação.',
        },
        highlight: {
          name: 'Realce de rua e faixas',
          use: 'Uma barra Apricot ou uma faixa tracejada sob uma palavra-chave. A palavra mantém a própria cor.',
          sample: 'uma palavra-chave',
        },
      },
      download: 'Baixar',
    },
    rules: {
      eyebrow: 'O que fazer e o que evitar',
      headline: 'Mantenha o símbolo reconhecível.',
      doTitle: 'Faça',
      dontTitle: 'Evite',
      do: [
        'Escolha o arquivo de logo adequado ao seu fundo.',
        'Mantenha uma área de proteção de metade da altura do símbolo em cada lado.',
        'Use as cores, as fontes e os raios de tokens.json.',
        'Em uma assinatura “Kalea × Parceiro”, coloque os dois logos na mesma altura óptica.',
        'Em um widget white-label, mostre a Kalea só no rodapé “Powered by Kalea”, na cor de texto secundário do site anfitrião.',
      ],
      dont: [
        'Mudar a cor da rua. Ela é sempre Apricot, exceto nas versões monocromáticas.',
        'Esticar, inclinar, girar ou mudar o espaçamento do símbolo e do logotipo.',
        'Adicionar efeitos: sombras, brilhos, contornos, gradientes ou chanfros.',
        'Colocar o logo sobre áreas carregadas de padrões ou fotos.',
        'Usar Apricot em texto sobre branco.',
        'Alterar a geometria da coroa ou da rua, ou redesenhar o símbolo.',
        'Deixar o logo da Kalea maior que os logos dos parceiros em painéis de co-branding.',
      ],
      examplesLabel: 'Exemplos de uso incorreto',
      examples: {
        recolor: 'Cor alterada',
        stretch: 'Esticado',
        rotate: 'Girado',
        effects: 'Com sombra',
      },
      exampleAlt: 'Uso incorreto da assinatura da Kalea: {example}',
    },
    contact: {
      eyebrow: 'Dúvidas',
      headline: 'Co-branding ou algo que não está aqui?',
      sub: 'Abra uma issue no GitHub e conte onde e como você pretende usar a marca. Em co-branding, use apenas arquivos do kit de imprensa oficial de cada parceiro e nunca redesenhe nem mude a cor do logo de um parceiro.',
      cta: 'Abrir uma issue no GitHub',
    },
  },
  countries: {
    BO: 'Bolívia',
    AR: 'Argentina',
    BR: 'Brasil',
    CO: 'Colômbia',
    PE: 'Peru',
    MX: 'México',
    CL: 'Chile',
    EC: 'Equador',
  },
  rails: {
    qr_simple: 'QR Simple',
    bank_transfer: 'Transferência bancária',
    alias_cbu: 'Alias / CBU',
    pix: 'Pix',
    yape: 'Yape',
    cci: 'CCI',
    spei: 'SPEI',
  },
  railsInline: { bank_transfer: 'transferência bancária' },
  and: 'e',
};
