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

export type MessageKind = "text" | "image" | "audio" | "video" | "document" | "sticker" | "other";

export interface IncomingMessage {
  /** Id da mensagem no WhatsApp (chave para deduplicar). */
  externalId: string;
  /** Endereço da conversa para responder (JID). */
  chatJid: string;
  /** Telefone do cliente, E.164 sem "+", quando o WhatsApp informa. */
  phone?: string;
  /** Nome que o cliente usa no WhatsApp (só em mensagens recebidas). */
  pushName?: string;
  /** true = enviada pela empresa (por este sistema ou pelo celular). */
  fromMe: boolean;
  timestamp: Date;
  type: MessageKind;
  /** Texto ou legenda. */
  text?: string;
  media?: {
    mimeType: string;
    fileName?: string;
    /** Baixa o arquivo (links do WhatsApp expiram: baixar logo). */
    download: () => Promise<Buffer>;
  };
}

export type DeliveryStatus = "SENT" | "DELIVERED" | "READ" | "FAILED";

export type OutgoingContent =
  | { type: "text"; text: string }
  | { type: "image" | "video" | "audio" | "document"; data: Buffer; mimeType: string; fileName?: string; caption?: string };

export interface ProviderEvents {
  onState: (state: ProviderState) => void | Promise<void>;
  onMessage: (message: IncomingMessage) => void | Promise<void>;
  onDeliveryStatus: (externalId: string, status: DeliveryStatus) => void | Promise<void>;
}

export interface WhatsAppProvider {
  readonly state: ProviderState;
  /** Abre a conexão. Sem sessão salva, gera QR Code. */
  start(): Promise<void>;
  /** Fecha a conexão sem desvincular o aparelho (usado no desligamento do servidor). */
  stop(): Promise<void>;
  /** Desvincula o aparelho do celular e apaga a sessão. */
  logout(): Promise<void>;
  /** Envia uma mensagem; devolve o id dela no WhatsApp. */
  send(chatJid: string, content: OutgoingContent): Promise<{ externalId: string }>;
  /** Miniatura da foto de perfil do contato; null se não tiver ou for privada. */
  getProfilePicture(chatJid: string): Promise<{ data: Buffer; mimeType: string } | null>;
}

export type ProviderFactory = (connectionId: string, events: ProviderEvents) => WhatsAppProvider;
