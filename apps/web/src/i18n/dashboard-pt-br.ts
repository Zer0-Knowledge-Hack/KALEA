import type { DashboardDictionary } from './dashboard-en';

export const dashboardPtBr: DashboardDictionary = {
  meta: {
    title: 'Painel do comerciante · Kalea',
    description:
      'Painel do comerciante (provedor de liquidez) da Kalea: ordens atribuídas, assinatura de escrow e cofre de recompensas.',
  },
  homeLabel: 'Início da Kalea',
  pilotBanner: {
    badge: 'Piloto em testnet',
    message:
      'Este é um piloto em testnet. Não envie dinheiro real. As ordens usam apenas USDC de teste, e as marcadas como simuladas não têm escrow on-chain.',
  },
  signIn: {
    title: 'Login do comerciante',
    body: 'Assine um desafio SEP-10 com a Freighter usando sua conta de comerciante registrada. Nenhuma transação é enviada.',
    solanaPrompt: 'Ou assine uma mensagem com uma carteira Solana:',
    solanaButton: 'Entrar com Solana',
    connectIdle: 'Entrar',
    connectFreighterSuffix: 'com Freighter',
    connecting: 'Conectando…',
    signing: 'Assine na Freighter…',
    error: 'Tentar novamente',
    signOut: 'Sair',
  },
  header: {
    merchant: 'Comerciante',
    title: 'Painel de liquidez',
  },
  rewards: {
    lockedLabel: 'Recompensas bloqueadas',
    unlockedLabel: 'Recompensas desbloqueadas',
    vaultTitle: 'Cofre de recompensas',
    vaultBody: 'Cada ordem liberada credita uma recompensa que é desbloqueada após 7 dias.',
    empty: 'Nenhuma recompensa ainda.',
    earned: 'Ganho',
    unlocks: 'Desbloqueia',
    unlocked: 'Desbloqueado',
  },
  orders: {
    title: 'Ordens atribuídas',
    loading: 'Carregando…',
    empty: 'Nenhuma ordem atribuída ainda.',
    loadError: 'Não foi possível carregar seus dados',
    earned: 'Ganho',
    escrow: 'Escrow',
    fiat: 'Fiat',
    usdc: 'USDC',
    sideBuy: 'On-ramp',
    sideSell: 'Off-ramp',
    qrTag: 'QR',
    simulatedNote: 'Ordem simulada (sem escrow on-chain).',
    actions: {
      lock: 'Bloquear escrow',
      mark_paid: 'Marcar pagamento enviado',
      release: 'Liberar USDC',
      cancel: 'Cancelar ordem',
      dispute: 'Abrir disputa',
    },
    confirmTitle: 'Revise antes de assinar',
    confirmNote:
      'Confirme os valores exatos antes de assinar na Freighter. Não envie dinheiro real na testnet.',
    evidenceLabel: 'Referência do comprovante de pagamento (hash SHA-256)',
    evidencePlaceholder: 'ID do comprovante ou SHA-256 hex de 64 caracteres',
    evidenceRequired: 'Informe a referência do comprovante antes de assinar.',
    confirmButton: 'Assinar na Freighter',
    cancelButton: 'Voltar',
    building: 'Preparando transação…',
    signing: 'Aguardando assinatura na Freighter…',
    submitting: 'Enviando transação…',
    submitted: 'Transação enviada. A ordem será atualizada após confirmação on-chain.',
    submittedPending: 'Transação enviada e aguardando confirmação on-chain.',
    submittedUnknown:
      'A rede não confirmou esta transação e a ordem não mudou. Você pode tentar de novo: se ela chegou a ser executada, a rede recusa a segunda.',
    txHashLabel: 'Hash da tx',
    mismatch: 'A transação do servidor não corresponde a este pedido, então nada foi assinado.',
    rejected: 'A assinatura foi rejeitada ou falhou. A ordem não foi alterada.',
  },
  footer:
    'O painel de integradores (saldo, extratos de taxa e chaves de API) chegará em breve. Hoje os integradores usam a API /v1 com sua chave.',
};
