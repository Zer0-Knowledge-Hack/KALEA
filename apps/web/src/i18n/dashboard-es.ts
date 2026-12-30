import type { DashboardDictionary } from './dashboard-en';

export const dashboardEs: DashboardDictionary = {
  meta: {
    title: 'Panel de comerciante · Kalea',
    description:
      'Panel de comerciante (proveedor de liquidez) de Kalea: órdenes asignadas, firma de escrow y bóveda de recompensas.',
  },
  homeLabel: 'Inicio de Kalea',
  pilotBanner: {
    badge: 'Piloto en testnet',
    message:
      'Este es un piloto en testnet. No envíes dinero real. Las órdenes usan solo USDC de prueba, y las marcadas como simuladas no tienen escrow en cadena.',
  },
  signIn: {
    title: 'Inicio de sesión de comerciante',
    body: 'Firma un desafío SEP-10 con Freighter usando tu cuenta de comerciante registrada. No se envía ninguna transacción.',
    solanaPrompt: 'O firma un mensaje con una billetera de Solana:',
    solanaButton: 'Iniciar sesión con Solana',
    connectIdle: 'Iniciar sesión',
    connectFreighterSuffix: 'con Freighter',
    connecting: 'Conectando…',
    signing: 'Firma en Freighter…',
    error: 'Reintentar',
    signOut: 'Cerrar sesión',
  },
  header: {
    merchant: 'Comerciante',
    title: 'Panel de liquidez',
  },
  rewards: {
    lockedLabel: 'Recompensas bloqueadas',
    unlockedLabel: 'Recompensas desbloqueadas',
    vaultTitle: 'Bóveda de recompensas',
    vaultBody: 'Cada orden liberada acredita una recompensa que se desbloquea tras 7 días.',
    empty: 'Aún no hay recompensas.',
    earned: 'Ganado',
    unlocks: 'Se desbloquea',
    unlocked: 'Desbloqueado',
  },
  orders: {
    title: 'Órdenes asignadas',
    loading: 'Cargando…',
    empty: 'Aún no hay órdenes asignadas.',
    loadError: 'No se pudieron cargar tus datos',
    earned: 'Ganado',
    escrow: 'Escrow',
    fiat: 'Fiat',
    usdc: 'USDC',
    sideBuy: 'On-ramp',
    sideSell: 'Off-ramp',
    qrTag: 'QR',
    simulatedNote: 'Orden simulada (sin escrow en cadena).',
    actions: {
      lock: 'Bloquear escrow',
      mark_paid: 'Marcar pago enviado',
      release: 'Liberar USDC',
      cancel: 'Cancelar orden',
      dispute: 'Abrir disputa',
    },
    confirmTitle: 'Revisa antes de firmar',
    confirmNote:
      'Confirma los montos exactos antes de firmar en Freighter. No envíes dinero real en testnet.',
    evidenceLabel: 'Referencia del comprobante de pago (hash SHA-256)',
    evidencePlaceholder: 'ID del comprobante o SHA-256 hex de 64 caracteres',
    evidenceRequired: 'Ingresa una referencia del comprobante antes de firmar.',
    confirmButton: 'Firmar en Freighter',
    cancelButton: 'Volver',
    building: 'Preparando transacción…',
    signing: 'Esperando firma en Freighter…',
    submitting: 'Enviando transacción…',
    submitted: 'Transacción enviada. La orden se actualizará al confirmarse en cadena.',
    submittedPending: 'Transacción enviada y pendiente de confirmación en cadena.',
    submittedUnknown:
      'La red no confirmó esta transacción y la orden no cambió. Puedes intentarlo de nuevo: si llegó a ejecutarse, la red rechaza la segunda.',
    txHashLabel: 'Hash de tx',
    mismatch: 'La transacción del servidor no coincide con esta orden, así que no se firmó nada.',
    rejected: 'La firma fue rechazada o falló. La orden no cambió.',
  },
  footer:
    'El panel de integradores (saldo, estados de comisión y claves de API) llegará pronto. Hoy los integradores usan la API /v1 con su clave.',
};
