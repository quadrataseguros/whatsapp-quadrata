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
  /** Id da mensagem que o cliente citou (respondeu). */
  quotedExternalId?: string;
  /** Mensagem encaminhada de outra conversa. */
  forwarded?: boolean;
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
  | {
      type: "image" | "video" | "audio" | "document";
      data: Buffer;
      mimeType: string;
      fileName?: string;
      caption?: string;
      /** Só para áudio: true = mensagem de voz gravada (OGG/Opus), como o microfone do WhatsApp. */
      ptt?: boolean;
    };

/** Mudanças numa mensagem que já existe: apagada, editada ou reação. */
export type MessageChange =
  | { kind: "revoked"; externalId: string; at: Date }
  | { kind: "edited"; externalId: string; text: string; at: Date }
  /** emoji null = reação removida. fromMe = reação feita pela empresa (pelo celular). */
  | { kind: "reaction"; externalId: string; emoji: string | null; fromMe: boolean };

/** Mensagem citada numa resposta. */
export interface QuotedRef {
  externalId: string;
  /** true = a mensagem citada foi enviada pela empresa. */
  fromMe: boolean;
  text?: string;
}

export interface ProviderEvents {
  onState: (state: ProviderState) => void | Promise<void>;
  onMessage: (message: IncomingMessage) => void | Promise<void>;
  onDeliveryStatus: (externalId: string, status: DeliveryStatus) => void | Promise<void>;
  onMessageChange: (change: MessageChange) => void | Promise<void>;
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
  send(chatJid: string, content: OutgoingContent, opts?: { quoted?: QuotedRef }): Promise<{ externalId: string }>;
  /** Reage a uma mensagem; emoji vazio remove a reação. */
  react(chatJid: string, target: QuotedRef, emoji: string): Promise<void>;
  /** Miniatura da foto de perfil do contato; null se não tiver ou for privada. */
  getProfilePicture(chatJid: string): Promise<{ data: Buffer; mimeType: string } | null>;
}

export type ProviderFactory = (connectionId: string, events: ProviderEvents) => WhatsAppProvider;
