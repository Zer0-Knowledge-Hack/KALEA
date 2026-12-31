import type { DocsDictionary } from './docs-en';

/** Documentação em português do Brasil. Mesmas chaves de `docs-en.ts`; código, rotas e códigos de erro não são traduzidos. */
export const docsPtBr: DocsDictionary = {
  ui: {
    skip: 'Ir para o conteúdo',
    breadcrumbs: 'Caminho de navegação',
    home: 'Início',
    docs: 'Documentação',
    onThisPage: 'Nesta página',
    docsNav: 'Páginas da documentação',
    sidebarToggle: 'Menu da página',
    searchLabel: 'Pesquisar na documentação',
    searchPlaceholder: 'Pesquisar na documentação',
    searchEmpty: 'Nenhum resultado para “{q}”.',
    searchCount: '{n} resultados',
    searchHint: 'Pressione / para pesquisar',
    copy: 'Copiar',
    copied: 'Copiado',
    request: 'Requisição',
    response: 'Resposta',
    errors: 'Erros',
    parameters: 'Parâmetros',
    headers: 'Cabeçalhos',
    pathParams: 'Parâmetros de rota',
    queryParams: 'Parâmetros de consulta',
    bodyParams: 'Corpo da requisição',
    statusCodes: 'Códigos de status',
    name: 'Nome',
    type: 'Tipo',
    required: 'Obrigatório',
    optional: 'Opcional',
    yes: 'Sim',
    description: 'Descrição',
    code: 'Código',
    status: 'Status',
    auth: 'Autenticação',
    example: 'Exemplo',
    illustrative: 'Valores ilustrativos',
    realSample: 'Saída de uma execução local da API com dados demo.',
    expandAll: 'Ver detalhes',
    select: 'Selecione uma etapa para ver o que acontece',
    selectState: 'Selecione um status para ver para onde a ordem pode ir',
    nextStatuses: 'Pode passar para',
    terminal: 'Status terminal: não admite novas transições.',
    responsible: 'Responsável',
    previous: 'Anterior',
    next: 'Próximo',
    readMore: 'Ler mais',
    labels: {
      implemented: 'Disponível',
      simulated: 'Demo · simulado',
      testnet: 'Testnet',
      planned: 'Em breve',
      none: 'Não implementado',
    },
    owners: {
      you: 'Seu sistema',
      kalea: 'API da Kalea',
      chain: 'Escrow on-chain',
      partner: 'Parceiro local',
    },
  },
  authLabels: {
    none: 'Nenhuma',
    apiKey: 'API key',
    merchant: 'Token de merchant',
    actor: 'API key ou token de merchant',
  },
  groups: {
    public: 'Públicas e saúde',
    integrator: 'API de integradores',
    lifecycle: 'Ciclo de vida da ordem',
    merchant: 'API de merchants',
  },
  rateLimits: {
    demo: '30 requisições por minuto por IP',
    auth: '60 requisições por minuto por IP',
    transactions:
      '60 requisições por minuto por integrador ou merchant, compartilhadas entre construir e enviar',
    evidence: '60 requisições por minuto por integrador ou merchant',
  },
  params: {
    action: 'O que o dono da ação vai assinar.',
    evidence:
      'Hash SHA-256 do comprovante de pagamento, em hexadecimal minúsculo. Só para `mark_paid`.',
    category: 'O que o arquivo mostra. Não muda como ele é tratado.',
    transactionId: 'O `id` da transação que a API construiu.',
    signedPayload: 'O que a carteira devolveu depois de assinar o `payload`.',
    id: 'Id da ordem devolvido na criação, por exemplo `ord_…`.',
    country:
      'Código de país ISO 3166-1 alfa-2 do catálogo: BO, AR, BR, CO, PE, MX, CL ou EC. Só BO, BR, PE e MX têm preços demo.',
    side: '`buy` é uma rampa de entrada (o usuário final paga fiat e recebe USDC). `sell` é uma rampa de saída.',
    rail: 'Trilho de pagamento local disponível no país, por exemplo `pix`, `spei`, `yape`, `qr_simple`, `bank_transfer`, `cci`.',
    amount: 'Número positivo. Sua unidade é definida por `amountIn`.',
    amountIn: 'Em qual lado da conversão `amount` fica fixo: `fiat` (moeda local) ou `usdc`.',
    kind: '`transfer` (padrão) ou `qr_payment`. Um pagamento QR só é permitido em ordens `sell`.',
    quoteId:
      'Id da cotação que vira ordem, por exemplo `qte_…`. Ela deve ser sua, estar válida e não ter sido usada em outra ordem.',
    endUserRef:
      'Referência opaca ao seu usuário final (1 a 128 caracteres). A Kalea nunca a interpreta.',
    endUserAccount:
      'Conta do seu usuário final na rede da cotação, no formato CAIP-10: `stellar:testnet:G…`. Recebe os USDC em uma compra e os fornece em uma venda. Não pode mudar depois que a ordem existe e, na Stellar, precisa de uma trustline de USDC.',
    payee:
      'Obrigatório quando o `kind` da cotação é `qr_payment` e não permitido nos demais casos. Objeto com `qrPayload`, o QR de terceiros a pagar (1 a 2048 caracteres).',
    type: 'O status para o qual a ordem passa. Os valores permitidos dependem de quem chama e do lado da ordem; veja as regras do ciclo de vida.',
    account: 'Chave pública Stellar (G…) do merchant que quer fazer login.',
    transaction:
      'A transação de desafio devolvida pela rota de desafio, assinada pela conta do merchant, em XDR.',
    limit: 'Número máximo de entradas da página, de 1 a 100. Padrão 50.',
    cursor: 'O `nextCursor` da página anterior. É opaco: não o construa nem o altere.',
  },
  endpoints: {
    health: {
      summary: 'Verificação de saúde',
      purpose:
        'Confirma que o processo está ativo e informa a rede Stellar para a qual está configurado.',
    },
    demoCorridors: {
      summary: 'Listar corredores demo',
      purpose:
        'Catálogo público de corredores com preço, seus trilhos, tipos de ordem e a origem da taxa de referência. Usado pela demo de cotação da landing.',
    },
    demoQuote: {
      summary: 'Pedir uma cotação demo',
      purpose:
        'Cotação pública e sem autenticação com os preços demo compartilhados. Devolve apenas a visão do usuário final: sem tarifa e sem detalhamento. Aceita uma taxa de referência degradada porque o endpoint é identificado como demo.',
    },
    corridors: {
      summary: 'Listar corredores',
      purpose:
        'Os corredores que sua integração pode cotar e ordenar: país, moeda, trilhos, lados, tipos de ordem e origem da taxa de referência.',
    },
    quotes: {
      summary: 'Criar uma cotação',
      purpose:
        'Cota uma conversão com uma taxa all-in fixa. A resposta inclui `integratorFeeUsdc`, a tarifa que será debitada do seu saldo pré-financiado quando a ordem for liberada. Se a taxa de referência estiver degradada, a chamada falha com 503 em vez de cotar um valor desatualizado. Guarde o `id` devolvido: com ele a ordem é criada em até cinco minutos.',
    },
    createOrder: {
      summary: 'Criar uma ordem',
      purpose:
        'Transforma uma das suas cotações em uma ordem com exatamente o mesmo preço e os mesmos valores, mesmo que a taxa de mercado tenha mudado. Escolhe o merchant mais bem avaliado com capacidade livre suficiente, verifica se seu saldo pré-financiado disponível cobre a tarifa e cria a ordem em `created`. Cada cotação cria uma única ordem: repetir a mesma requisição devolve a ordem original com 200.',
    },
    listOrders: {
      summary: 'Listar suas ordens',
      purpose:
        'Todas as ordens criadas pelo integrador que chama. Ainda não há paginação nem filtros.',
    },
    getOrder: {
      summary: 'Obter uma ordem',
      purpose: 'Lê uma ordem. Ordens de outros integradores respondem 404, nunca 403.',
    },
    orderHistory: {
      summary: 'Obter o histórico de uma ordem',
      purpose:
        'Cada mudança da ordem e cada solicitação ou evento de escrow rejeitado, do mais antigo ao mais recente, com ator, código de motivo e, quando existem, os hashes da transação e da evidência. Da evidência de uma disputa, só a sua é mostrada. As entradas nunca são alteradas nem apagadas. A lista é paginada: enquanto `nextCursor` não for null, envie-o como `cursor` para ler a próxima página.',
    },
    cancelOrder: {
      summary: 'Cancelar uma ordem',
      purpose:
        'Atalho para a transição `cancelled` em nome do integrador. Só é válida enquanto o ciclo de vida permitir.',
    },
    balance: {
      summary: 'Consultar seu saldo',
      purpose:
        'Saldo USDC pré-financiado, a parte reservada por tarifas de ordens abertas, o que está disponível e as tarifas pagas até agora.',
    },
    buildTransaction: {
      summary: 'Construir uma transação da ordem',
      purpose:
        'Devolve o que o dono de uma ação precisa assinar, em uma rede que liquida on-chain. Em uma ordem de compra o merchant bloqueia e libera, e o integrador marca o pagamento ou cancela; em uma ordem de venda é o contrário. Qualquer uma das partes pode abrir uma disputa. Deve ser enviada em até um minuto.',
    },
    submitTransaction: {
      summary: 'Enviar uma transação assinada',
      purpose:
        'Recebe o conteúdo assinado, compara com o que a API construiu, paga a taxa da rede e o envia uma única vez. A ordem não muda aqui: ela muda quando chega o evento do seu escrow. Com `confirmed: false` o resultado ainda não é conhecido: consulte a ordem durante dois minutos. Se o status não tiver mudado até lá, construa e assine uma nova transação. A rede recusa uma ação que já foi executada, então ela nunca acontece duas vezes.',
    },
    addEvidence: {
      summary: 'Adicionar evidência a uma disputa',
      purpose:
        'Adiciona um arquivo a uma ordem em status `disputed`, para o árbitro ler. O corpo é o próprio arquivo: um JPEG, um PNG ou um PDF de até 2 MB (2.000.000 bytes). Cada parte pode adicionar até cinco, e nenhuma pode alterá-los nem excluí-los. A API calcula o `hash` SHA-256 e o registra no histórico. Enviar o mesmo arquivo de novo devolve o primeiro registro com 200. A ordem não muda. Isto é um piloto: envie apenas arquivos de teste, nunca um comprovante real.',
    },
    listEvidence: {
      summary: 'Listar sua evidência',
      purpose:
        'Os registros dos arquivos que quem chama adicionou à ordem, do mais antigo ao mais recente. Os da outra parte não são listados.',
    },
    orderEvent: {
      summary: 'Avançar o ciclo de vida da ordem (simulação)',
      purpose:
        'Move uma ordem pelo ciclo de vida, só se a ordem não é liquidada on-chain. É uma simulação do que o escrow faz on-chain: nenhum fundo se move e o id do escrow é sintético. Cada transição é verificada com `canTransition()` e conforme quem pode executá-la. Repetir a transição que produziu o status atual devolve a ordem sem alteração.',
    },
    challenge: {
      summary: 'Iniciar o login de um merchant (SEP-10)',
      purpose:
        'Devolve uma transação de desafio Stellar assinada pelo servidor, válida por 300 segundos, para a carteira do merchant assinar.',
    },
    token: {
      summary: 'Trocar o desafio assinado por um token',
      purpose:
        'Verifica domínio, assinatura do servidor e assinatura do cliente, confere se a conta pertence a um merchant cadastrado e devolve um JWT válido por 24 horas.',
    },
    merchantOrders: {
      summary: 'Listar as ordens do merchant',
      purpose:
        'Ordens atribuídas ao merchant. Merchants veem os valores exatos e sua recompensa, nunca a tarifa da Kalea, o id do integrador nem a referência do usuário final.',
    },
    merchantRewards: {
      summary: 'Listar as recompensas do merchant',
      purpose:
        'Entradas de recompensa criadas quando as ordens são liberadas, cada uma bloqueada por 7 dias, com os totais bloqueado e desbloqueado. Ainda não há endpoint de saque.',
    },
  },
  errors: {
    invalid_json: 'O corpo não é um JSON válido.',
    invalid_request: 'Falta um campo ou ele tem o tipo errado. A mensagem informa o campo.',
    unsupported_country: 'O país ainda não tem preços.',
    unsupported_order_kind: '`qr_payment` foi pedido em uma ordem `buy`.',
    unsupported_rail: 'O trilho não está disponível nesse país.',
    invalid_amount:
      'O valor não é um número positivo e finito, ou quem recebe os USDC ficaria com menos de 1 USDC.',
    invalid_account: 'A conta não é válida nessa rede ou pertence a outra.',
    account_cannot_receive_usdc:
      'A conta do usuário final não pode receber esse valor em USDC, por exemplo porque não tem uma trustline de USDC. Nenhuma ordem foi criada e a cotação continua disponível. Verificado nas redes em que a API liquida on-chain.',
    missing_api_key: 'Nenhuma API key foi enviada.',
    invalid_api_key: 'A API key não é reconhecida.',
    missing_token: 'Nenhum token de merchant foi enviado.',
    invalid_token:
      'O token de merchant é inválido, expirou ou não está mais vinculado a um merchant.',
    missing_credentials: 'Nem uma API key nem um token de merchant foram enviados.',
    invalid_signature: 'O desafio assinado é inválido, não está assinado ou expirou.',
    insufficient_balance: 'Seu saldo pré-financiado disponível não cobre a tarifa desta ordem.',
    forbidden_actor:
      'Quem chama não pode fazer essa transição nesta ordem, ou a ordem está em disputa e disputas ainda não são resolvidas pela API.',
    unknown_merchant: 'A conta que assinou não é um merchant cadastrado.',
    order_not_found: 'A ordem não existe ou pertence a outro integrador.',
    quote_not_found:
      'A cotação não existe, pertence a outro integrador ou expirou há mais de uma hora.',
    quote_expired: 'A cotação expirou. Peça uma nova e mostre o novo preço ao seu usuário final.',
    idempotency_key_reused:
      'O `Idempotency-Key` já foi usado em outra solicitação. Envie uma nova chave.',
    quote_already_used:
      'A cotação já criou uma ordem com outro `endUserRef`, `endUserAccount` ou `payee`. Peça uma nova cotação.',
    not_found: 'A rota não existe.',
    settlement_unavailable:
      'Esta ordem não é liquidada on-chain, então não tem transações para assinar.',
    order_not_disputed: 'Somente uma ordem em status `disputed` recebe evidência.',
    evidence_limit_reached: 'Você já adicionou cinco arquivos a esta ordem.',
    file_too_large: 'O arquivo passa de 2 MB (2.000.000 bytes).',
    unsupported_file_type:
      'O arquivo não é um JPEG, um PNG nem um PDF. O conteúdo é verificado, não o tipo declarado.',
    settled_on_chain: 'Esta ordem só muda por meio do seu escrow. Solicite uma transação.',
    lock_in_flight:
      'O bloqueio desta ordem já foi enviado, então ela não pode ser cancelada por solicitação.',
    lock_window_closed: 'A ordem está prestes a expirar e não há tempo para assinar o bloqueio.',
    action_refused: 'O escrow recusaria a ação agora, por exemplo porque um prazo venceu.',
    transaction_not_found: 'A transação não existe ou foi solicitada por outra parte.',
    transaction_expired: 'Não foi enviada em até um minuto. Solicite uma nova.',
    transaction_in_progress: 'Já foi enviada. Consulte a ordem para ver o resultado.',
    transaction_rejected:
      'O conteúdo assinado não é o que a API construiu, ou a assinatura não é válida.',
    transaction_failed: 'A rede a rejeitou e nada mudou. Solicite uma nova.',
    invalid_transition: 'A ordem não pode passar do status atual para o solicitado.',
    no_merchant_capacity:
      'Nenhum merchant atende esse país e trilho com capacidade livre suficiente.',
    rate_limited: 'Requisições demais. Aguarde os segundos indicados no cabeçalho `Retry-After`.',
    internal_error: 'Erro inesperado do servidor. O corpo nunca traz detalhes internos.',
    network_unavailable: 'Não foi possível acessar a rede de liquidação. Tente em instantes.',
    reference_rate_unavailable:
      'A taxa de referência desse país está degradada. Tente de novo em instantes.',
  },
  home: {
    arch: {
      eyebrow: 'Arquitetura',
      headline: 'Três camadas, uma ordem.',
      sub: 'Seu backend fala com a API. A API cota e acompanha a ordem. O escrow faz valer as regras do dinheiro.',
      layers: [
        {
          title: 'Seu sistema',
          items: [
            'Backend com uma API key',
            'Sua própria experiência de usuário',
            'Margem própria opcional',
          ],
        },
        {
          title: 'API da Kalea',
          items: [
            'Cotações e alocação de ordens',
            'Ciclo de vida da ordem e tarifas',
            'Taxas de referência da CoinGecko e do Yadio',
          ],
        },
        {
          title: 'Liquidação',
          items: [
            'Escrow Soroban na testnet da Stellar',
            'Escrow Anchor na devnet da Solana',
            'Conexão com a API: planejada',
          ],
        },
      ],
      cta: 'Ler a arquitetura',
    },
    links: {
      how: {
        title: 'Como funciona',
        body: 'O ciclo de vida completo, da cotação à liberação, e quem responde por cada etapa.',
      },
      api: {
        title: 'Referência da API',
        body: 'Cada rota com parâmetros, códigos de status, erros e exemplos que você pode copiar.',
      },
      guide: {
        title: 'Guia do desenvolvedor',
        body: 'Um caminho de dez passos da sua primeira requisição a um checklist de produção.',
      },
      architecture: {
        title: 'Arquitetura',
        body: 'Componentes, ciclo de uma requisição, liquidação e serviços externos, com o status real de cada um.',
      },
    },
  },
  how: {
    meta: {
      title: 'Como a Kalea funciona · Cotação, ordem, escrow e liberação',
      description:
        'O ciclo de vida completo de uma ordem da Kalea: requisição à API, cotação, ordem, escrow, pagamento local, liberação, status e tratamento de erros.',
    },
    eyebrow: 'Como funciona',
    title: 'Da sua chamada à API ao USDC liquidado.',
    intro:
      'A Kalea é infraestrutura que o seu backend chama. Esta página acompanha uma ordem da primeira requisição até a liberação, diz qual componente responde por cada etapa e marca o que hoje é simulado.',
    flowTitle: 'A vida de uma ordem',
    steps: [
      {
        title: 'Seu sistema',
        detail:
          'Autentica com uma API key e chama a API `/v1` por HTTPS. Seu usuário final nunca fala diretamente com a Kalea.',
        owner: 'you',
        status: 'implemented',
      },
      {
        title: 'API da Kalea',
        detail:
          'Aplica CORS, verifica a credencial, valida o corpo com Zod e responde com JSON ou um erro uniforme.',
        owner: 'kalea',
        status: 'implemented',
      },
      {
        title: 'Cotação',
        detail:
          'Lê a taxa de referência, aplica a margem ou o desconto do lado e devolve um único preço all-in com valores exatos.',
        owner: 'kalea',
        status: 'implemented',
      },
      {
        title: 'Ordem',
        detail:
          'Usa o preço da cotação, aloca o merchant mais bem avaliado com capacidade livre e reserva sua tarifa contra seu saldo pré-financiado.',
        owner: 'kalea',
        status: 'implemented',
      },
      {
        title: 'Bloqueio no escrow',
        detail:
          'Quem fornece o USDC bloqueia o total fixo em um escrow por ordem. A API pode montar e enviar esta transação na testnet da Stellar; o piloto hospedado ainda não habilitou isso e simula esta etapa.',
        owner: 'chain',
        status: 'simulated',
      },
      {
        title: 'Pagamento local',
        detail:
          'Quem fornece o fiat paga à outra parte por Pix, SPEI, Yape ou outro trilho, da sua própria conta, e marca a ordem como paga. A Kalea nunca tem esse dinheiro.',
        owner: 'partner',
        status: 'simulated',
      },
      {
        title: 'Liberação',
        detail:
          'Quem recebe o fiat confirma. O escrow paga o destinatário, o cofre de recompensas do merchant e o fundo de seguro, e sua tarifa é debitada do seu saldo.',
        owner: 'chain',
        status: 'simulated',
      },
      {
        title: 'Concluída',
        detail: 'A ordem fica `released`. A recompensa do merchant continua bloqueada por 7 dias.',
        owner: 'kalea',
        status: 'simulated',
      },
    ],
    s: {
      integrate: {
        title: 'O que acontece quando uma empresa se integra',
        p: [
          'Um integrador é identificado por uma API key. As chaves são declaradas na configuração do servidor como pares `integratorId:key`, viram hash SHA-256 quando a API inicia e só os hashes ficam na memória.',
          'Cada integrador tem um saldo USDC pré-financiado e uma tarifa em pontos-base. A tarifa é a única receita da Kalea: é debitada desse saldo quando uma ordem é liberada e nunca faz parte dos valores que o usuário final vê.',
          'Os merchants são o outro lado. São parceiros de liquidez independentes que movimentam fiat local de suas próprias contas. Fazem login com uma carteira e veem suas ordens e recompensas por uma API separada e mais restrita.',
        ],
      },
      request: {
        title: 'Como uma requisição é processada',
        p: [
          'Toda requisição passa pelo mesmo pipeline. Uma falha em qualquer etapa o interrompe e devolve o formato uniforme de erro `{ "error": { "code", "message" } }`.',
        ],
        list: [
          'CORS: só a origem web configurada pode chamar a API de um navegador. Chamadas servidor a servidor não são afetadas.',
          'Limite de taxa: só as rotas demo públicas e as de login de merchants são limitadas, por IP, com janela fixa.',
          'Autenticação: uma API key de integrador, um token de merchant ou nenhuma, conforme a rota.',
          'Validação: o corpo é lido como JSON e conferido contra um schema Zod. Entrada malformada responde 400.',
          'Lógica: preços, alocação e ciclo de vida ficam no pacote de domínio compartilhado, não nos handlers das rotas.',
          'Resposta: JSON. Erros inesperados respondem um 500 genérico sem detalhes internos.',
        ],
      },
      quote: {
        title: 'Como as cotações são geradas',
        p: [
          'Uma cotação parte de uma taxa de referência de mercado em moeda local por USDC. Na compra, a taxa all-in é a de referência mais uma margem; na venda, é a de referência menos um desconto. Os preços demo usam 200 e 150 pontos-base.',
          'O spread financia duas coisas dentro da ordem: a recompensa do merchant (150 pontos-base do valor em USDC do usuário final) e a contribuição ao fundo de seguro (10 pontos-base). Sua tarifa é separada e sai do seu saldo pré-financiado.',
          'O arredondamento nunca deixa o escrow a menos: o lado variável da conversão é arredondado contra o usuário final em no máximo uma unidade, e a tarifa, a recompensa e o seguro são arredondados para baixo. O USDC usa 7 casas decimais.',
          'A taxa de referência vem de uma porta. Cada moeda tem sua própria fonte: CoinGecko para Brasil e México, e Yadio, que acompanha o mercado livre, para Bolívia e Peru. Sem sua fonte configurada, um país usa a taxa demo. Se uma taxa ao vivo estiver vencida, rejeitada ou indisponível, cotações de integradores respondem 503 em vez de usar um valor desatualizado.',
          'Uma cotação traz `expiresAt`, cinco minutos à frente. A cotação é armazenada com seu `id` e, até expirar, permite criar uma ordem exatamente a esse preço, mesmo que a taxa de referência mude nesse meio tempo.',
        ],
      },
      order: {
        title: 'Como uma ordem é criada',
        p: [
          'Uma ordem é criada a partir de uma cotação: você envia o `quoteId`, o seu `endUserRef`, a `endUserAccount` e, em pagamentos QR, o beneficiário. O preço e os valores são os da cotação. Em seguida a API escolhe um merchant que atenda o país e o trilho, tenha capacidade suficiente depois de descontar o que já comprometeu em ordens abertas e a melhor avaliação (empates vão para quem tem mais capacidade).',
          'Antes de criar a ordem, verifica se seu saldo disponível, isto é, seu saldo menos as tarifas reservadas por ordens abertas, cobre a tarifa desta ordem. A ordem nasce em `created`, sem escrow.',
        ],
      },
      funds: {
        title: 'Como os fundos são tratados',
        p: [
          'Quem fornece o USDC bloqueia o total fixo no escrow antes de qualquer envio de fiat. Quem é depende do lado.',
        ],
        columns: ['', 'Compra (rampa de entrada)', 'Venda (rampa de saída)'],
        rows: [
          ['Fornece o USDC e deposita', 'O merchant', 'O usuário final'],
          [
            'Bloqueado no escrow',
            'Valor do usuário final + recompensa + seguro',
            'O valor em USDC do usuário final',
          ],
          ['Paga o fiat', 'O usuário final', 'O merchant'],
          [
            'Recebe o USDC na liberação',
            'O usuário final',
            'O merchant (menos recompensa e seguro)',
          ],
          ['Confirma e libera', 'O merchant', 'O usuário final'],
        ],
        after: [
          'Na liberação, o escrow divide os fundos de forma atômica: o destinatário, o cofre de recompensas do merchant e o fundo de seguro. Sua tarifa nunca sai do escrow.',
          'Hoje a API reproduz essa contabilidade em memória quando uma ordem é liberada: debita sua tarifa, adiciona uma entrada de recompensa que é desbloqueada sete dias depois e soma o valor do seguro a um contador.',
        ],
      },
      rails: {
        title: 'Como os trilhos de pagamento locais interagem',
        p: [
          'Os trilhos locais são usados apenas entre o usuário final e o merchant, a partir das próprias contas bancárias ou de fintech. A Kalea não se conecta ao Pix, ao SPEI nem ao Yape e nunca recebe esse dinheiro.',
          'O catálogo associa trilhos a países: Pix no Brasil, SPEI no México, Yape e CCI no Peru, QR Simple e transferência bancária na Bolívia, além de Argentina, Colômbia, Chile e Equador, que estão no catálogo ainda sem preços. Quem paga o fiat marca a ordem como paga e, on-chain, anexa um hash de 32 bytes do comprovante do pagamento.',
          'Um pagamento QR é uma ordem de venda em que o merchant paga um código QR de terceiros em vez de pagar o usuário final. Usa os mesmos status.',
        ],
      },
      settlement: {
        title: 'Como a liquidação funciona',
        p: [
          'A Kalea liquida apenas USDC, com um escrow por ordem. Existem duas implementações de escrow com o mesmo ciclo de vida, papéis e divisão na liberação: um contrato Soroban implantado na testnet da Stellar e um programa Anchor implantado na devnet da Solana.',
          'Na Stellar, a API pode montar cada transação de uma ordem para o dono assinar, enviá-la e acompanhar os eventos do escrow. O piloto hospedado ainda não habilitou isso: nele, o ciclo de vida que você conduz com `POST /v1/orders/{id}/events` é uma simulação com ids de escrow sintéticos. O programa da Solana não está conectado à API.',
          'Onde a liquidação está habilitada, o escrow, e não a API, é a autoridade sobre prazos, assinantes e a divisão na liberação.',
        ],
      },
      states: {
        title: 'Como os status da transação mudam',
        p: [
          'Há um único ciclo de vida para toda ordem. Selecione um status para ver para onde ele pode ir. As transições vêm direto do pacote compartilhado que a API usa.',
        ],
        who: 'Quem pode conduzir cada transição pela API',
        columns: ['Transição', 'Compra', 'Venda'],
        actors: { integrator: 'Integrador', merchant: 'Merchant', either: 'Qualquer um' },
        note: '`expired` representa o gatilho de tempo e `disputed` “qualquer uma das partes”. A simulação não verifica prazos reais. Sair de `disputed` não está disponível pela API.',
      },
      errors: {
        title: 'Como erros e condições excepcionais são tratados',
        list: [
          'Nenhum merchant pode assumir a ordem: 409 `no_merchant_capacity`. Tente mais tarde ou com outro trilho.',
          'Saldo pré-financiado insuficiente: 402 `insufficient_balance`.',
          'A cotação expirou: 409 `quote_expired`. Peça uma nova cotação e confirme o novo preço com seu usuário final.',
          'Taxa de referência degradada: 503 `reference_rate_unavailable`. Tente de novo em instantes.',
          'Transição inválida ou evento repetido: repetir a transição que produziu o status atual é aceito e devolve a ordem sem alteração; qualquer outro movimento impossível é 409 `invalid_transition`.',
          'Ator errado: 403 `forbidden_actor`, por exemplo um merchant tentando marcar o fiat como enviado em uma ordem de compra.',
          'Tempos limite e reembolsos: os contratos reembolsam o depositante quando o prazo de pagamento vence e nunca reembolsam automaticamente depois que o fiat é marcado como enviado; a partir daí a ordem só pode ser liberada ou entrar em disputa. Cada ordem traz seus limites em segundos: `paymentTimeoutSecs` para pagar depois do bloqueio (5 minutos por padrão) e `confirmationTimeoutSecs` para confirmar o pagamento (15 minutos por padrão). Quando o escrow é bloqueado, `paymentDeadline` é a hora exata em que termina o prazo para pagar: use-a para mostrar uma contagem regressiva.',
          'Disputas: o escrow é congelado até um árbitro resolvê-lo para liberação ou reembolso. Quem resolve as disputas e os prazos de evidência ainda são decisões de produto em aberto, e a API ainda não resolve uma disputa.',
        ],
      },
      trust: {
        title: 'Transparência e segurança',
        list: [
          'O fiat nunca passa pela Kalea. O USDC fica em um escrow por ordem com valores fixos.',
          'As API keys são guardadas apenas como hashes SHA-256 e comparadas em tempo constante.',
          'Os contratos verificam o assinante de cada transição, mantêm terminais os status terminais e limitam a recompensa e o seguro em relação à ordem.',
          'O código é aberto: contratos, API e este site estão no repositório público, e os endereços implantados e as transações de teste estão publicados.',
          'Os contratos não foram auditados e a implantação na Stellar é anterior às correções da revisão. Tudo roda em redes de teste com dados demo.',
        ],
      },
    },
  },
  api: {
    meta: {
      title: 'Referência da API da Kalea · Endpoints, autenticação e erros',
      description:
        'Referência da API REST da Kalea: autenticação, convenções e cada endpoint com parâmetros, códigos de status, erros e exemplos.',
    },
    eyebrow: 'Referência da API',
    title: 'A API REST da Kalea.',
    intro:
      'Cada rota abaixo existe na API da `main`. As respostas de exemplo são saída real do código rodando com dados demo, então os valores são ilustrativos.',
    s: {
      overview: {
        title: 'Visão geral',
        p: [
          'A API permite que uma empresa cote uma conversão entre moeda local e USDC, crie uma ordem, acompanhe-a até a liberação e consulte seu saldo pré-financiado. Também expõe uma cotação demo pública e uma API restrita para merchants.',
          'É uma API REST em JSON construída com Hono. As regras de preços, alocação e ciclo de vida estão no pacote de domínio compartilhado, então o mesmo código que cota também valida cada mudança de status.',
        ],
        list: [
          'URL base: o endereço onde você executa `apps/api`. Localmente é `http://localhost:8787` (definido por `PORT`). O repositório não publica uma API de produção hospedada.',
          'Ambiente: testnet. `GET /health` devolve a rede Stellar configurada; `public` pode ser escolhida por configuração, mas nada está implantado para fundos reais.',
          'Versionamento: as rotas ficam sob `/v1`. Não há cabeçalho de versão nem política de descontinuação documentada ainda.',
          'SDK: nenhum ainda. Os exemplos usam HTTP simples e são exemplos, não um cliente oficial.',
        ],
      },
      authentication: {
        title: 'Autenticação',
        p: [
          'Os integradores enviam a API key no cabeçalho `X-API-Key` ou como `Authorization: Bearer <key>`. Mantenha a chave no seu servidor: ela é um segredo, e um navegador ou app móvel nunca deve contê-la.',
          'Os merchants fazem login com uma carteira Stellar usando SEP-10. Pedem um desafio com `GET /v1/merchants/auth/challenge`, assinam na carteira e o trocam em `POST /v1/merchants/auth/token` por um JWT válido por 24 horas, enviado como `Authorization: Bearer <token>`.',
          '`POST /v1/orders/{id}/events` aceita qualquer uma das credenciais. As rotas demo públicas e a verificação de saúde não exigem nenhuma.',
        ],
        keyNote:
          'Substitua `<your_api_key>` por uma chave da sua própria configuração. Nunca cole uma chave real em código que você compartilhe.',
      },
      conventions: {
        title: 'Convenções de requisição e resposta',
        list: [
          'Os corpos são JSON com `Content-Type: application/json`. Os valores são números JSON.',
          'Valores em USDC usam até 7 casas decimais. Valores em fiat usam as unidades menores da moeda: 2 casas decimais, e 0 para CLP.',
          'Quem recebe os USDC deve ficar com pelo menos 1 USDC, o mínimo dos contratos de escrow. Em uma venda quem recebe é o merchant, depois da recompensa e do seguro, então a venda mínima é um pouco maior que 1 USDC.',
          'Os carimbos de data e hora são strings ISO 8601 em UTC.',
          'Os ids de ordem têm a forma `ord_<uuid>`. Cada integrador vê apenas as próprias ordens.',
          'As listas ainda não são paginadas.',
          'O CORS permite uma única origem configurada e os cabeçalhos `Authorization`, `Content-Type` e `X-API-Key`.',
        ],
      },
      errors: {
        title: 'Erros',
        p: [
          'Todo erro tem o mesmo formato e um `code` estável legível por máquina. Ramifique por `code`, não por `message`.',
        ],
      },
      limits: {
        title: 'Limites de taxa',
        p: [
          'Só dois grupos de rotas são limitados, por IP e por processo da API, com janela fixa de um minuto: as rotas demo públicas (30 requisições) e as de login de merchants (60 requisições). A resposta é 429 com `Retry-After` em segundos.',
          'As rotas de integradores ainda não têm limite de taxa. O limitador guarda seu estado em memória, então ele não é compartilhado entre processos.',
        ],
      },
      endpoints: {
        title: 'Endpoints',
        p: ['Abra um endpoint para ver seus parâmetros, códigos de status e exemplos.'],
      },
      explorer: {
        title: 'Experimente a demo pública',
        p: [
          'Envie uma requisição real para a rota pública de cotação demo. Não precisa de chave. A URL base padrão é a API local; se ela não estiver rodando, você verá um erro de rede. Nada é enviado a nenhum outro lugar.',
        ],
        baseUrl: 'URL base',
        body: 'Corpo da requisição',
        send: 'Enviar requisição',
        sending: 'Enviando…',
        failed: 'Não foi possível acessar a API. Inicie-a com `pnpm dev:api` ou altere a URL base.',
        success: 'Resposta recebida.',
        apiError: 'A API respondeu com um status de erro; a resposta aparece abaixo.',
        timeout: 'A API demorou demais para responder (8 segundos). Verifique se está em execução.',
        offline: 'Você está offline. Esta requisição precisa da API.',
      },
      webhooks: {
        title: 'Webhooks',
        p: [
          'Em vez de consultar o status, seu servidor pode receber um `POST` cada vez que uma das suas ordens muda de status (`order.status_changed`), e um lembrete 90 segundos antes do prazo de pagamento (`order.payment_reminder`) enquanto o pagamento em moeda local não estiver marcado. Para ativá-los, envie sua URL `https` ao operador da Kalea, que fornece um segredo de assinatura.',
          'A API não entra em contato com seus usuários finais. Use o lembrete para avisar o seu que pague e confirme o pagamento a tempo.',
        ],
        list: [
          '`actionRequiredBy` indica quem precisa agir: `end_user`, `merchant` ou `null`. Quem paga a moeda local é o usuário final em uma compra e o merchant em uma venda.',
          'Responda com um status 2xx em até 10 segundos. Qualquer outra resposta, incluindo um redirecionamento, conta como falha.',
          'Uma entrega com falha é repetida após 30 segundos, 2 minutos, 10 minutos, 1 hora, 6 horas e 24 horas. Um lembrete não é repetido após o prazo.',
          'O mesmo webhook pode chegar mais de uma vez, sempre com o mesmo `webhook-id`: ignore os que você já processou.',
          'Os webhooks podem chegar fora de ordem: leia `GET /v1/orders/{id}` antes de agir.',
          'Eles não trazem valores, contas nem dados pessoais. Criar uma ordem não envia nenhum, porque você a recebe na resposta.',
          'No piloto hospedado eles são enviados uma vez por minuto, então um pode levar cerca de um minuto para chegar.',
        ],
        verifyTitle: 'Verifique a assinatura',
        verify: [
          'Confira cada requisição antes de confiar nela. A assinatura é um HMAC-SHA256 do id, do timestamp e do corpo bruto, e segue o Standard Webhooks (standardwebhooks.com), então as bibliotecas dele também funcionam. Use o corpo exatamente como chegou, antes de interpretá-lo.',
        ],
      },
      sdk: {
        title: 'SDKs e exemplos',
        p: [
          'Não há SDK no repositório. Os exemplos de código usam `curl`, JavaScript (`fetch`) e Python (`requests`) contra a API HTTP e estão identificados como exemplos. Para verificar os webhooks você pode usar qualquer biblioteca do Standard Webhooks.',
        ],
      },
    },
  },
  guide: {
    meta: {
      title: 'Guia do desenvolvedor · Integre a API da Kalea passo a passo',
      description:
        'Um caminho prático da sua primeira requisição a um checklist de produção: autenticação, cotações, ordens, respostas, novas tentativas e segurança.',
    },
    eyebrow: 'Guia do desenvolvedor',
    title: 'Integre a Kalea em dez passos.',
    intro:
      'Siga os passos em ordem. Cada um usa rotas que existem hoje. Tudo roda contra uma API local com dados demo.',
    stepLabel: 'Passo {n}',
    steps: [
      {
        id: 'introduction',
        title: 'Introdução',
        p: [
          'A Kalea permite que o seu backend ofereça rampas de entrada, rampas de saída e pagamentos QR. Seu servidor pede uma cotação, cria uma ordem e a acompanha até a liberação. Um parceiro de liquidez local movimenta o fiat; o USDC é liquidado por um escrow por ordem.',
          'Uma integração precisa de um servidor capaz de guardar um segredo, de um saldo USDC pré-financiado na Kalea e de um meio para o usuário final pagar ou receber dinheiro local.',
        ],
      },
      {
        id: 'prerequisites',
        title: 'Pré-requisitos',
        list: [
          'Node.js 22.23.4 ou superior e pnpm 11 para rodar a API a partir do repositório.',
          'Uma API key para o seu integrador, definida em `INTEGRATOR_API_KEYS` da API como `integratorId:key` (24 caracteres ou mais).',
          'Um saldo pré-financiado. Nos dados demo, `int_wallet` tem 5,000 USDC e `int_payments` 25,000 USDC.',
          'Um lugar no servidor para guardar a chave. Nunca a inclua em um navegador ou app móvel.',
        ],
        run: 'Inicie a API e o app web a partir da raiz do repositório:',
      },
      {
        id: 'authentication',
        title: 'Autenticação',
        p: [
          'Envie a chave em toda requisição de integrador. A API a converte em hash e a compara em tempo constante. Uma chave ausente responde 401 `missing_api_key`; uma desconhecida responde 401 `invalid_api_key`.',
        ],
      },
      {
        id: 'first-request',
        title: 'Primeira requisição à API',
        p: [
          'Liste os corredores que você pode cotar. A resposta mostra países, moedas, trilhos, lados e de onde vem a taxa de referência.',
        ],
      },
      {
        id: 'quote',
        title: 'Gerar uma cotação',
        p: [
          'Peça uma cotação por país, lado, trilho, valor e em qual lado da conversão o valor fica fixo. O resultado é um preço all-in fixo. `integratorFeeUsdc` é o que você pagará quando a ordem for liberada. Mostre ao usuário final apenas o preço all-in e os valores.',
          'Guarde o `id` da cotação. O preço vale por cinco minutos: se o seu usuário confirmar antes de `expiresAt`, a ordem é criada exatamente a esse preço. Depois disso, peça uma nova cotação.',
        ],
      },
      {
        id: 'order',
        title: 'Criar e gerenciar uma ordem',
        p: [
          'Crie a ordem com o `quoteId`, o seu próprio `endUserRef` e a `endUserAccount` que recebe ou fornece os USDC. A ordem tem exatamente os valores da cotação. A Kalea aloca um merchant e devolve a ordem em `created`. Depois acompanhe lendo `GET /v1/orders/{id}`.',
          'Os status são `created`, `escrow_locked`, `fiat_sent`, `released`, `cancelled`, `expired` e `disputed`. No piloto hospedado você os conduz com `POST /v1/orders/{id}/events`, como simulação. Onde a liquidação está habilitada, cada parte assina sua transação e a ordem segue o seu escrow. Em uma ordem de compra o merchant bloqueia o escrow, você marca o fiat como enviado pelo seu usuário final e o merchant libera; em uma ordem de venda você bloqueia, o merchant marca o fiat como enviado e você libera.',
        ],
      },
      {
        id: 'responses',
        title: 'Tratar respostas e erros',
        p: [
          'Sucesso é 200, ou 201 para uma ordem recém-criada. Os erros têm o formato `{ "error": { "code", "message" } }`. Trate pelo menos `insufficient_balance` (recarregue seu saldo), `no_merchant_capacity` (tente mais tarde), `quote_expired` (peça uma nova cotação), `account_cannot_receive_usdc` (peça ao usuário final que adicione uma trustline de USDC), `reference_rate_unavailable` (tente em instantes) e `invalid_transition` (releia a ordem).',
        ],
      },
      {
        id: 'integration',
        title: 'Considerações de integração',
        list: [
          'Idempotência: repetir a transição que produziu o status atual de uma ordem é seguro e devolve a ordem sem alteração. `POST /v1/orders` aceita o header opcional `Idempotency-Key` (1–255 caracteres ASCII imprimíveis, sem espaços): repetir a mesma chave e corpo devolve a ordem original com 200 mesmo após a cotação expirar, enquanto reutilizar a chave com outro corpo devolve `409 idempotency_key_reused`.',
          'Novas tentativas: repita 429 após `Retry-After` e 503 após uma breve espera com backoff. Não repita outros erros 4xx sem alterar a requisição.',
          'Webhooks: receba cada mudança de status e um lembrete de pagamento, e verifique a assinatura. Sem eles, consulte `GET /v1/orders/{id}`.',
          'Paginação: não implementada. `GET /v1/orders` devolve todas as suas ordens.',
          'Valores: guarde os valores exatos devolvidos pela API; eles ficam fixos quando a ordem é criada.',
        ],
      },
      {
        id: 'security',
        title: 'Segurança',
        list: [
          'Mantenha a API key no seu servidor, fora do controle de versão, e a troque se vazar. Use uma chave diferente para cada ambiente.',
          'Chame a API a partir do seu backend, nunca do dispositivo do usuário final.',
          'Use HTTPS em todo lugar fora do desenvolvimento local.',
          'Trate as respostas de ordens e cotações como a fonte da verdade dos valores. Não os recalcule.',
          'Não registre chaves nem tokens de merchant em logs. As mensagens de erro nunca os contêm.',
        ],
      },
      {
        id: 'production',
        title: 'Pronto para produção',
        p: [
          'A plataforma é um protótipo em testnet. Este checklist separa o que você pode fazer hoje do que depende da Kalea. É um apoio local; marcar uma caixa não salva nada.',
        ],
        checklist: [
          'A API key é guardada como segredo e nunca enviada a um navegador.',
          'Cada chamada trata os códigos de erro da referência da API.',
          'Ao repetir uma requisição de ordem, você envia o mesmo `quoteId` em vez de pedir uma nova cotação.',
          'Você consulta o status da ordem e trata cada status terminal: released, cancelled e expired.',
          'Você mostra aos usuários finais apenas o preço all-in e os valores exatos.',
          'Você sabe que o piloto hospedado simula a liquidação e que os contratos são implantações de teste sem auditoria.',
          'Antes de usar fundos reais, continuam pendentes: armazenamento persistente, conexão real com o escrow, uma auditoria externa e licenças por país.',
        ],
      },
    ],
    code: {
      run: 'pnpm install\ncp apps/api/.env.example apps/api/.env   # depois defina seus próprios valores de teste\npnpm dev                                  # web em :3000, API em :8787',
      health: 'curl http://localhost:8787/health',
    },
  },
  arch: {
    meta: {
      title: 'Arquitetura da Kalea · Componentes, ciclo de requisição e liquidação',
      description:
        'Como a Kalea é construída: frontend, API, domínio compartilhado, contratos de escrow, serviços externos, persistência, segurança e infraestrutura, com o status real.',
    },
    eyebrow: 'Arquitetura',
    title: 'Como a Kalea é construída.',
    intro:
      'A Kalea é um monorepo pnpm com um site web estático, uma API Hono, um pacote de domínio compartilhado e duas implementações de escrow independentes. Esta página lista apenas componentes que existem ou estão explicitamente planejados, e diz qual é qual.',
    s: {
      overview: {
        title: 'Arquitetura de alto nível',
        p: [
          'A responsabilidade é dividida de propósito. O código off-chain cota, aloca e mantém contas. O código on-chain apenas guarda fundos e faz valer o ciclo de vida. A API nunca assina por um depositante nem por um destinatário.',
        ],
        layers: [
          {
            title: 'Apresentação',
            items: [
              '`apps/web`: Astro e Preact, saída estática',
              'Landing, documentação, painel de merchants',
            ],
          },
          {
            title: 'Serviço',
            items: [
              '`apps/api`: API REST Hono',
              'Auth, limites de taxa, fontes de taxa, simulação do ciclo de vida',
            ],
          },
          {
            title: 'Domínio',
            items: [
              '`packages/shared`: TypeScript puro',
              'Catálogo, preços, seleção de merchant, máquina de estados',
            ],
          },
          {
            title: 'Liquidação',
            items: ['`contracts/stellar/escrow`: Soroban', '`contracts/solana/escrow`: Anchor'],
          },
        ],
      },
      components: {
        title: 'Componentes e seu status',
        columns: ['Componente', 'Responsabilidade', 'Status'],
        rows: [
          [
            'Web (`apps/web`)',
            'Site Astro estático com ilhas Preact, três idiomas, demo de cotação e painel de merchants.',
            'implemented',
          ],
          [
            'API (`apps/api`)',
            'API REST `/v1`, autenticação, limites de taxa, taxas de referência, ciclo de vida da ordem.',
            'implemented',
          ],
          [
            'Domínio (`packages/shared`)',
            'Catálogo, `computeQuote`, `selectMerchant`, `canTransition`, dados demo.',
            'implemented',
          ],
          [
            'Ciclo de vida da ordem',
            'Simulação com ids de escrow sintéticos no piloto hospedado; com a liquidação habilitada, as ordens seguem o escrow da Stellar.',
            'simulated',
          ],
          [
            'Escrow Soroban',
            'Escrow USDC por ordem, implantado na testnet da Stellar (uma versão anterior às correções da revisão).',
            'testnet',
          ],
          [
            'Escrow Solana',
            'Port Anchor com o mesmo ciclo de vida, implantado na devnet da Solana.',
            'testnet',
          ],
          [
            'Contratos do cofre de recompensas e do fundo de seguro',
            'Vesting de sete dias e pagamentos de disputas. Hoje são contas simples; os contratos estão em revisão.',
            'planned',
          ],
          [
            'Portas de liquidação e adaptadores de chain',
            'A API monta as transações, as carteiras assinam e os eventos finalizados da chain conduzem o ciclo de vida. Decisão aceita, primeiras peças em revisão.',
            'planned',
          ],
          [
            'Patrocínio de taxas',
            'Um patrocinador paga as taxas de rede: como conta de origem da transação na Stellar e como fee payer na Solana.',
            'planned',
          ],
          ['Persistência', 'Um banco de dados no lugar da memória.', 'planned'],
          ['SDK, painel de integradores', 'Bibliotecas cliente e um painel web.', 'planned'],
        ],
      },
      frontend: {
        title: 'Frontend',
        p: [
          'O site é gerado de forma estática pelo Astro, com ilhas Preact nas partes interativas: o widget de cotação, o painel de merchants e as ferramentas da documentação. Inglês, espanhol e português do Brasil vêm de dicionários tipados, e o build falha se um idioma não tiver uma chave. O Tailwind 4 fornece os estilos com os tokens da marca.',
          'Os navegadores chamam a API com `fetch`. O código da carteira do merchant é carregado sob demanda para que o SDK da Freighter não faça parte do bundle inicial.',
        ],
      },
      backend: {
        title: 'Camada de API e lógica de domínio',
        p: [
          'A API é uma aplicação Hono criada por `createApp`, o que torna os testes determinísticos ao injetar o relógio, os limites e a fonte de taxas. As rotas validam com Zod e delegam ao pacote de domínio compartilhado. O único lugar em que uma ordem muda de status é `applyEvent`, que sempre consulta `canTransition()` antes.',
          'A taxa de referência é uma porta: um adaptador estático serve as taxas demo, e os adaptadores da CoinGecko e do Yadio servem as taxas ao vivo, escolhidos uma única vez na raiz de composição.',
        ],
      },
      persistence: {
        title: 'Persistência',
        p: [
          'Não há banco de dados. Integradores, merchants, ordens, o livro de tarifas e o cofre de recompensas simulado vivem em memória e desaparecem quando o processo reinicia. O limitador de taxa e os nonces de login usados também são por processo.',
          'O estado on-chain vive nas contas de escrow de cada rede.',
        ],
      },
      security: {
        title: 'Componentes de segurança',
        list: [
          'API keys com hash SHA-256 e comparação em tempo constante.',
          'Tokens de merchant assinados com HS256 e válidos por 24 horas; desafios SEP-10 vinculados ao domínio e válidos por 300 segundos.',
          'Validação Zod em cada corpo, erros uniformes e um 500 genérico.',
          'Limites de taxa por IP nas rotas públicas.',
          'Varredura de segredos com Gitleaks no CI, GitHub Actions fixadas e uma auditoria semanal com RustSec.',
          'Nos contratos: assinaturas por papel, status terminais, recompensa e seguro com teto, pausa que nunca bloqueia as saídas, transferência de admin em duas etapas e, no Soroban, atualizações com bloqueio de tempo.',
        ],
      },
      infrastructure: {
        title: 'Infraestrutura',
        p: [
          'O repositório não contém configuração de implantação para a API nem para o site. O CI roda no GitHub Actions: formatação, checagem de tipos, testes e o build web em cada pull request, além de builds de contratos e varredura de segredos. Um contêiner de desenvolvimento Docker reproduz a toolchain da Solana.',
        ],
      },
      diagrams: { title: 'Diagramas' },
      requestLifecycle: {
        title: 'Ciclo de vida de uma requisição à API',
        p: ['Uma requisição, da rede à resposta. Selecione uma etapa.'],
        steps: [
          { title: 'Requisição', detail: 'Uma requisição HTTPS chega à aplicação Hono.' },
          {
            title: 'CORS',
            detail: 'Só a origem web configurada é permitida para chamadas de navegador.',
          },
          {
            title: 'Limite de taxa',
            detail: 'Aplicado apenas às rotas demo e de login de merchants, por IP.',
          },
          {
            title: 'Autenticação',
            detail: 'API key de integrador, token de merchant ou nenhuma, conforme a rota.',
          },
          { title: 'Validação', detail: 'O corpo JSON é lido e conferido com um schema Zod.' },
          {
            title: 'Lógica de domínio',
            detail:
              'Código de cotação, alocação ou ciclo de vida do pacote compartilhado e da API.',
          },
          {
            title: 'Resposta',
            detail: 'JSON, ou o formato uniforme de erro com um código estável.',
          },
        ],
      },
      quoteLifecycle: {
        title: 'Ciclo de vida de uma cotação',
        p: ['De uma requisição a um preço all-in.'],
        steps: [
          {
            title: 'Requisição',
            detail: 'País, lado, trilho, valor e em qual lado o valor fica fixo.',
          },
          {
            title: 'Verificação do corredor',
            detail:
              'O país precisa ter preços e o tipo de ordem precisa ser permitido para o lado.',
          },
          {
            title: 'Taxa de referência',
            detail:
              'A fonte de taxas devolve a taxa de referência, sua origem e se está degradada. Se estiver, os integradores recebem 503.',
          },
          {
            title: 'Preço',
            detail:
              '`computeQuote` aplica a margem ou o desconto e depois deriva os valores e o detalhamento de recompensa, seguro e tarifa com as regras de arredondamento.',
          },
          {
            title: 'Resposta',
            detail:
              'A visão do usuário final com `expiresAt`. Os integradores recebem também `integratorFeeUsdc`; o detalhamento permanece interno.',
          },
        ],
      },
      orderLifecycle: {
        title: 'Ciclo de vida da ordem',
        p: ['Os sete status e suas transições permitidas. Selecione um status.'],
      },
      settlementFlow: {
        title: 'Fluxo de liquidação',
        p: [
          'A API pode executar estas etapas na testnet da Stellar, mas o piloto hospedado ainda não as habilitou e simula o ciclo de vida. A Kalea não tem nenhuma chave que possa assinar por um depositante ou um destinatário: ela monta as transações, os usuários as assinam e a chain, e não a API, conduz o status.',
        ],
        steps: [
          {
            title: 'Montar a transação',
            detail: 'A API monta a transação de bloqueio para o depositante.',
            status: 'implemented',
          },
          {
            title: 'Assinatura da carteira',
            detail:
              'A própria carteira do depositante assina. A Kalea não tem nenhuma chave que possa assinar por um depositante ou destinatário.',
            status: 'implemented',
          },
          {
            title: 'Escrow on-chain',
            detail:
              'O contrato Soroban ou o programa Solana bloqueia o total fixo, faz valer prazos e assinantes e divide na liberação. Implantado em redes de teste.',
            status: 'testnet',
          },
          {
            title: 'Evento finalizado',
            detail:
              'O adaptador reporta eventos finalizados, sem duplicidade e reconciliados com o estado on-chain.',
            status: 'implemented',
          },
          {
            title: 'Atualização do ciclo de vida',
            detail:
              'A API aplica o evento por `canTransition()`. No piloto hospedado essa mesma etapa é uma simulação.',
            status: 'simulated',
          },
        ],
      },
      integrations: {
        title: 'Integrações externas',
        columns: ['Serviço', 'Papel', 'Status'],
        rows: [
          [
            'CoinGecko e Yadio',
            'Taxas de referência ao vivo para BRL, MXN, ARS, CLP e USD quando há uma chave configurada. Opcional.',
            'implemented',
          ],
          [
            'Stellar testnet',
            'Login de merchants com SEP-10 e a implantação do escrow Soroban.',
            'testnet',
          ],
          [
            'Solana devnet',
            'A implantação do escrow Anchor. Ainda sem conexão com a API.',
            'testnet',
          ],
          ['Freighter', 'Carteira do merchant para o login com SEP-10.', 'implemented'],
          [
            'Privy, login com carteira Solana',
            'Métodos alternativos de login para merchants, em revisão em um pull request.',
            'planned',
          ],
          ['Pollar e patrocínio de taxas', 'Transações sem gas por meio de um relayer.', 'planned'],
          ['Provedores de KYC e identidade', 'Atrás de portas, ainda não escolhidos.', 'planned'],
        ],
      },
    },
  },
  portal: {
    meta: {
      title: 'Documentação da Kalea · Referência da API, guias e arquitetura',
      description:
        'Documentação técnica da API de rampas da Kalea: conceitos, primeiros passos, autenticação, endpoints, erros, arquitetura, segurança, cobertura e limitações atuais.',
    },
    eyebrow: 'Documentação',
    title: 'Documentação da Kalea',
    intro:
      'Tudo o que um integrador precisa em uma só página: o que é a Kalea, como uma ordem funciona, como chamar a API e o que ainda está em desenvolvimento.',
    groups: {
      intro: 'Introdução',
      concepts: 'Como funciona',
      start: 'Primeiros passos',
      api: 'Referência da API',
      arch: 'Arquitetura e segurança',
      coverage: 'Cobertura e redes',
      faq: 'FAQ',
      limits: 'Limitações atuais',
    },
    copyLink: 'Copiar link desta seção',
    linkCopied: 'Link copiado',
    backHome: 'Início da Kalea',
    introduction: {
      title: 'Introdução à Kalea',
      p: [
        'A Kalea é infraestrutura B2B para passar entre fiat local e USDC na América Latina. Carteiras, fintechs, apps de pagamento e plataformas chamam uma única API REST; parceiros de liquidez locais independentes movimentam o fiat de suas próprias contas; o USDC é liquidado por um escrow por ordem.',
        'A Kalea nunca tem fiat local e não é uma exchange para consumidores, uma carteira nem um marketplace P2P. Só empresas a integram.',
        'O que você pode construir: rampas de entrada (seu usuário paga dinheiro local e recebe USDC), rampas de saída (seu usuário envia USDC e recebe dinheiro local) e pagamentos QR (uma ordem de venda que paga um QR de terceiros).',
      ],
      legendTitle: 'Rótulos de status usados nesta documentação',
      legend: [
        {
          status: 'implemented' as const,
          text: 'Funciona hoje na API da main.',
        },
        {
          status: 'simulated' as const,
          text: 'Funciona com dados demo ou uma simulação; nenhum fundo se move.',
        },
        {
          status: 'testnet' as const,
          text: 'Implantado apenas em uma rede de teste.',
        },
        {
          status: 'planned' as const,
          text: 'Em desenho ou em revisão; não dá para usar.',
        },
        {
          status: 'none' as const,
          text: 'Não existe; não construa em cima disso.',
        },
      ],
    },
    coverage: {
      title: 'Cobertura e redes',
      p: [
        'Há preços demo para quatro corredores. Os outros quatro países estão no catálogo e ainda não têm preços. As taxas ao vivo vêm da CoinGecko para BRL e MXN e do Yadio para BOB e PEN, quando a API os tem configurados.',
        'Redes de liquidação: um escrow Soroban na testnet da Stellar e um escrow Anchor na devnet da Solana. USDT, as redes EVM (Ethereum, Base, Polygon, Arbitrum, BNB Chain) e Tron estão planejados.',
      ],
      columns: ['País', 'Moeda', 'Trilhos', 'Status'],
      liveNote: 'Preços demo em testnet',
    },
    faqTitle: 'Perguntas frequentes',
    limits: {
      title: 'Limitações atuais',
      p: [
        'A Kalea é um protótipo em testnet. Não use com fundos reais. Estas são as lacunas conhecidas hoje.',
      ],
      list: [
        'No piloto hospedado, o ciclo de vida da ordem é uma simulação com ids de escrow sintéticos: a API pode montar e enviar as transações do escrow na Stellar, mas o piloto ainda não habilitou isso.',
        'O estado fica em memória. Reiniciar a API perde ordens, saldos e recompensas.',
        'Não há endpoint para recarregar saldo; os saldos vêm da configuração demo.',
        'Não há SDK nem paginação.',
        'Disputas não podem ser resolvidas pela API e quem as resolve ainda é uma decisão de produto em aberto.',
        'As rotas de integradores não têm limite de taxa nem há limite de tamanho do corpo.',
        'Os contratos não foram auditados. A implantação na Stellar é anterior às correções da revisão.',
        'Não há uma API de produção hospedada; os exemplos assumem uma API local.',
        'Licenças e conformidade por país não foram avaliadas.',
      ],
    },
  },
};
