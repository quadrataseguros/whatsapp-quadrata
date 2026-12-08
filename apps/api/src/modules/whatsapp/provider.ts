/**
 * Contrato entre o sistema e o canal de WhatsApp. Hoje a implementação é o
 * Baileys (QR Code). Se um dia o canal mudar para a Cloud API oficial, basta
 * escrever outra implementação desta interface.
 */

export type ProviderStatus = "DISCONNECTED" | "CONNECTING" | "QR_PENDING" | "CONNECTED" | "ERROR";

export interface ProviderState {
  status: ProviderStatus;
  /** Texto do QR Code atual (só em QR_PENDING). */
  qr?: string;
  /** Número conectado, E.164 sem "+". */
  phoneNumber?: string;
  /** Motivo, em português, de estar desconectado ou com erro. */
  error?: string;
}

export interface IncomingMessage {
  /** Id da mensagem no WhatsApp (chave para deduplicar). */
  externalId: string;
  /** JID de quem conversa com a empresa (ex.: 5511999999999@s.whatsapp.net). */
  chatId: string;
  fromMe: boolean;
  timestamp: Date;
  type: "text" | "image" | "audio" | "video" | "document" | "sticker" | "other";
}

export interface ProviderEvents {
  onState: (state: ProviderState) => void | Promise<void>;
  onMessage: (message: IncomingMessage) => void | Promise<void>;
}

export interface WhatsAppProvider {
  readonly state: ProviderState;
  /** Abre a conexão. Sem sessão salva, gera QR Code. */
  start(): Promise<void>;
  /** Fecha a conexão sem desvincular o aparelho (usado no desligamento do servidor). */
  stop(): Promise<void>;
  /** Desvincula o aparelho do celular e apaga a sessão. */
  logout(): Promise<void>;
}

export type ProviderFactory = (connectionId: string, events: ProviderEvents) => WhatsAppProvider;
