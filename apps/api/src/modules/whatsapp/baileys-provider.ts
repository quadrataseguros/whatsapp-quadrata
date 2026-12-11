import makeWASocket, {
  Browsers,
  getContentType,
  isJidBroadcast,
  isJidGroup,
  isJidStatusBroadcast,
  makeCacheableSignalKeyStore,
  normalizeMessageContent,
  fetchLatestBaileysVersion,
  downloadMediaMessage,
  isLidUser,
  isPnUser,
  jidNormalizedUser,
  WAMessageStubType,
  type AnyMessageContent,
  type WAMessage,
  type WASocket,
} from "baileys";
import type { Logger } from "pino";
import { decideOnClose } from "./close-policy.js";
import type { PostgresAuthStore } from "./auth-store.js";
import type {
  DeliveryStatus,
  IncomingMessage,
  MessageChange,
  OutgoingContent,
  ProviderEvents,
  QuotedRef,
  ProviderState,
  WhatsAppProvider,
} from "./provider.js";

const MAX_MEDIA_BYTES = 25 * 1024 * 1024;

type WaVersion = [number, number, number];
let cachedVersion: { version: WaVersion; at: number } | undefined;

/**
 * Versão do WhatsApp Web a anunciar. O WhatsApp recusa versões antigas
 * (erro 405, sem QR Code), então busca a atual e guarda por 6 horas.
 */
async function currentWaVersion(logger: Logger): Promise<WaVersion | undefined> {
  if (cachedVersion && Date.now() - cachedVersion.at < 6 * 60 * 60 * 1000) return cachedVersion.version;
  try {
    const version = await fetchWaWebRevision();
    if (version) {
      cachedVersion = { version, at: Date.now() };
      return version;
    }
  } catch (err) {
    logger.warn({ err }, "não foi possível obter a versão atual do WhatsApp Web");
  }
  const latest = await fetchLatestBaileysVersion({ signal: AbortSignal.timeout(8000) }).catch(() => undefined);
  if (latest?.isLatest) {
    cachedVersion = { version: latest.version as WaVersion, at: Date.now() };
    return cachedVersion.version;
  }
  return undefined; // usa a versão embutida na biblioteca
}

/** Lê a revisão atual publicada pelo próprio WhatsApp Web. */
async function fetchWaWebRevision(): Promise<WaVersion | undefined> {
  const res = await fetch("https://web.whatsapp.com/sw.js", {
    signal: AbortSignal.timeout(8000),
    headers: {
      "sec-fetch-site": "none",
      "user-agent":
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    },
  });
  if (!res.ok) return undefined;
  const revision = (await res.text()).match(/\\?"client_revision\\?":\s*(\d+)/)?.[1];
  return revision ? [2, 3000, Number(revision)] : undefined;
}

export class BaileysProvider implements WhatsAppProvider {
  private sock: WASocket | undefined;
  private current: ProviderState = { status: "DISCONNECTED" };
  private stopping = false;
  private attempt = 0;
  private qrShown = false;
  private reconnectTimer: NodeJS.Timeout | undefined;

  constructor(
    private readonly connectionId: string,
    private readonly store: PostgresAuthStore,
    private readonly events: ProviderEvents,
    private readonly logger: Logger,
  ) {}

  get state(): ProviderState {
    return this.current;
  }

  private setState(next: ProviderState) {
    this.current = next;
    void Promise.resolve(this.events.onState(next)).catch((err) =>
      this.logger.error({ err, connectionId: this.connectionId }, "falha ao salvar status da conexão"),
    );
  }

  async start(): Promise<void> {
    this.stopping = false;
    this.qrShown = false;
    clearTimeout(this.reconnectTimer);
    await this.closeSocket();
    this.setState({ status: "CONNECTING" });

    const { state, saveCreds } = await this.store.load();
    const version = await currentWaVersion(this.logger);
    this.logger.info({ connectionId: this.connectionId, version }, "abrindo conexão com o WhatsApp");
    const sock = makeWASocket({
      ...(version ? { version } : {}),
      auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, this.logger) },
      logger: this.logger,
      browser: Browsers.macOS("Quadrata Atendimento"),
      markOnlineOnConnect: false,
      // Sem histórico completo no MVP: só o sincronismo mínimo que o WhatsApp exige.
      syncFullHistory: false,
    });
    this.sock = sock;

    sock.ev.on("creds.update", () => {
      saveCreds().catch((err) => this.logger.error({ err, connectionId: this.connectionId }, "falha ao salvar sessão"));
    });

    sock.ev.on("connection.update", (update) => {
      if (sock !== this.sock) return; // evento de um socket antigo
      const { connection, qr, lastDisconnect } = update;

      if (qr) {
        this.qrShown = true;
        this.setState({ status: "QR_PENDING", qr });
      }

      if (connection === "open") {
        this.attempt = 0;
        const phoneNumber = sock.user?.id?.split(":")[0]?.split("@")[0];
        this.setState({ status: "CONNECTED", phoneNumber });
        this.logger.info({ connectionId: this.connectionId }, "WhatsApp conectado");
      }

      if (connection === "close") {
        if (this.stopping) return;
        const statusCode = (lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output
          ?.statusCode;
        this.attempt += 1;
        const decision = decideOnClose({
          statusCode,
          paired: !!state.creds.me,
          qrShown: this.qrShown,
          attempt: this.attempt,
        });
        this.logger.warn(
          {
            connectionId: this.connectionId,
            statusCode,
            reason: lastDisconnect?.error?.message,
            decision: decision.action,
          },
          "conexão fechada",
        );

        if (decision.action === "reconnect") {
          this.setState({ status: "CONNECTING", phoneNumber: this.current.phoneNumber });
          this.reconnectTimer = setTimeout(() => {
            this.start().catch((err) => {
              this.logger.error({ err, connectionId: this.connectionId }, "falha ao reconectar");
              this.setState({ status: "ERROR", error: "Falha ao reconectar. Clique em Conectar." });
            });
          }, decision.delayMs);
          return;
        }

        this.sock = undefined;
        const finish = decision.clearSession ? this.store.clear() : Promise.resolve();
        finish
          .catch((err) => this.logger.error({ err, connectionId: this.connectionId }, "falha ao limpar sessão"))
          .finally(() =>
            this.setState({
              status: decision.status,
              error: statusCode ? `${decision.error} (código ${statusCode})` : decision.error,
            }),
          );
      }
    });

    sock.ev.on("messages.upsert", ({ messages, type }) => {
      if (type !== "notify" && type !== "append") return;
      for (const msg of messages) {
        void this.handleUpsert(sock, msg);
      }
    });

    sock.ev.on("messages.reaction", (reactions) => {
      for (const { key, reaction } of reactions) {
        if (!key.id || !key.remoteJid || isJidGroup(key.remoteJid)) continue;
        this.emitChange({
          kind: "reaction",
          externalId: key.id,
          emoji: reaction.text || null,
          fromMe: !!reaction.key?.fromMe,
        });
      }
    });

    sock.ev.on("messages.update", (updates) => {
      for (const { key, update } of updates) {
        if (!key.id) continue;
        const change = toChange(key.id, update);
        if (change) this.emitChange(change);
        if (!key.fromMe || update.status == null) continue;
        const status = mapAckStatus(update.status);
        if (!status) continue;
        void Promise.resolve(this.events.onDeliveryStatus(key.id, status)).catch((err) =>
          this.logger.error({ err, connectionId: this.connectionId }, "falha ao atualizar status de entrega"),
        );
      }
    });
  }

  private emitChange(change: MessageChange) {
    void Promise.resolve(this.events.onMessageChange(change)).catch((err) =>
      this.logger.error({ err, connectionId: this.connectionId, kind: change.kind }, "falha ao registrar mudança na mensagem"),
    );
  }

  private async handleUpsert(sock: WASocket, msg: WAMessage) {
    try {
      const incoming = toIncoming(msg);
      if (!incoming) return;
      if (!incoming.phone && isLidUser(incoming.chatJid)) {
        // Contato com identificador anônimo: tenta descobrir o telefone.
        const pn = await sock.signalRepository.lidMapping.getPNForLID(incoming.chatJid).catch(() => null);
        const phone = pn ? phoneFromJid(pn) : undefined;
        if (phone) incoming.phone = phone;
      }
      if (incoming.media) {
        incoming.media.download = async () => {
          const buf = (await downloadMediaMessage(
            msg,
            "buffer",
            {},
            { logger: this.logger, reuploadRequest: sock.updateMediaMessage },
          )) as Buffer;
          if (buf.length > MAX_MEDIA_BYTES) throw new Error("arquivo maior que 25 MB");
          return buf;
        };
      }
      await this.events.onMessage(incoming);
    } catch (err) {
      this.logger.error({ err, connectionId: this.connectionId }, "falha ao processar mensagem recebida");
    }
  }

  private socket() {
    const sock = this.sock;
    if (!sock || this.current.status !== "CONNECTED") {
      throw new Error("O número está desconectado. Peça ao administrador para conectar em Conexões.");
    }
    return sock;
  }

  async react(chatJid: string, target: QuotedRef, emoji: string): Promise<void> {
    const sock = this.socket();
    await sock.sendMessage(chatJid, { react: { text: emoji, key: { remoteJid: chatJid, id: target.externalId, fromMe: target.fromMe } } });
  }

  async send(chatJid: string, content: OutgoingContent, opts: { quoted?: QuotedRef } = {}): Promise<{ externalId: string }> {
    const sock = this.socket();
    let payload: AnyMessageContent;
    switch (content.type) {
      case "text":
        payload = { text: content.text };
        break;
      case "image":
        payload = { image: content.data, mimetype: content.mimeType, caption: content.caption };
        break;
      case "video":
        payload = { video: content.data, mimetype: content.mimeType, caption: content.caption };
        break;
      case "audio":
        payload = { audio: content.data, mimetype: content.mimeType, ptt: !!content.ptt };
        break;
      case "document":
        payload = {
          document: content.data,
          mimetype: content.mimeType,
          fileName: content.fileName ?? "arquivo",
          caption: content.caption,
        };
        break;
    }
    const quoted: WAMessage | undefined = opts.quoted
      ? {
          key: { remoteJid: chatJid, id: opts.quoted.externalId, fromMe: opts.quoted.fromMe },
          message: { conversation: opts.quoted.text ?? "" },
        }
      : undefined;
    const sent = await sock.sendMessage(chatJid, payload, quoted ? { quoted } : undefined);
    if (!sent?.key.id) throw new Error("O WhatsApp não confirmou o envio");
    return { externalId: sent.key.id };
  }

  async getProfilePicture(chatJid: string): Promise<{ data: Buffer; mimeType: string } | null> {
    const sock = this.sock;
    if (!sock || this.current.status !== "CONNECTED") return null;
    // "preview" é a miniatura (~96 px), suficiente para o círculo da lista.
    const url = await sock.profilePictureUrl(chatJid, "preview", 10_000).catch(() => undefined);
    if (!url) return null;
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    const data = Buffer.from(await res.arrayBuffer());
    if (data.length === 0 || data.length > 2 * 1024 * 1024) return null;
    return { data, mimeType: res.headers.get("content-type")?.split(";")[0] || "image/jpeg" };
  }

  async stop(): Promise<void> {
    this.stopping = true;
    clearTimeout(this.reconnectTimer);
    await this.closeSocket();
  }

  async logout(): Promise<void> {
    this.stopping = true;
    clearTimeout(this.reconnectTimer);
    const sock = this.sock;
    this.sock = undefined;
    if (sock) {
      // Desvincula o aparelho no celular. Se já estiver offline, só fecha.
      await sock.logout().catch(() => sock.end(undefined));
    }
    await this.store.clear();
    this.setState({ status: "DISCONNECTED" });
  }

  private async closeSocket() {
    const sock = this.sock;
    this.sock = undefined;
    if (sock) {
      sock.ev.removeAllListeners("connection.update");
      sock.end(undefined);
    }
  }
}

function phoneFromJid(jid: string | null | undefined): string | undefined {
  if (!jid || !isPnUser(jid)) return undefined;
  const digits = jidNormalizedUser(jid).split("@")[0];
  return digits && /^\d{8,15}$/.test(digits) ? digits : undefined;
}

function mapAckStatus(status: number): DeliveryStatus | undefined {
  // proto.WebMessageInfo.Status: 0 erro, 1 pendente, 2 servidor, 3 entregue, 4 lida, 5 ouvida
  if (status === 0) return "FAILED";
  if (status === 2) return "SENT";
  if (status === 3) return "DELIVERED";
  if (status >= 4) return "READ";
  return undefined;
}

const TYPE_MAP: Record<string, IncomingMessage["type"]> = {
  conversation: "text",
  extendedTextMessage: "text",
  imageMessage: "image",
  audioMessage: "audio",
  videoMessage: "video",
  documentMessage: "document",
  documentWithCaptionMessage: "document",
  stickerMessage: "sticker",
};

/** Converte a mensagem do Baileys para o formato do sistema. Ignora grupos, status e mensagens de controle. */
export function toIncoming(msg: WAMessage): IncomingMessage | null {
  const chatJid = msg.key.remoteJid;
  const externalId = msg.key.id;
  if (!chatJid || !externalId) return null;
  if (isJidGroup(chatJid) || isJidBroadcast(chatJid) || isJidStatusBroadcast(chatJid)) return null;
  if (chatJid.endsWith("@newsletter")) return null;

  const content = normalizeMessageContent(msg.message);
  const kind = getContentType(content);
  if (!content || !kind || kind === "protocolMessage" || kind === "senderKeyDistributionMessage" || kind === "reactionMessage") {
    return null;
  }

  const type = TYPE_MAP[kind] ?? "other";
  let text: string | undefined;
  let media: IncomingMessage["media"];
  const inner = content.documentWithCaptionMessage?.message?.documentMessage;
  switch (kind) {
    case "conversation":
      text = content.conversation ?? undefined;
      break;
    case "extendedTextMessage":
      text = content.extendedTextMessage?.text ?? undefined;
      break;
    case "imageMessage":
      text = content.imageMessage?.caption ?? undefined;
      media = { mimeType: content.imageMessage?.mimetype ?? "image/jpeg", download: notReady };
      break;
    case "videoMessage":
      text = content.videoMessage?.caption ?? undefined;
      media = { mimeType: content.videoMessage?.mimetype ?? "video/mp4", download: notReady };
      break;
    case "audioMessage":
      media = { mimeType: content.audioMessage?.mimetype ?? "audio/ogg", download: notReady };
      break;
    case "stickerMessage":
      media = { mimeType: content.stickerMessage?.mimetype ?? "image/webp", download: notReady };
      break;
    case "documentMessage":
    case "documentWithCaptionMessage": {
      const doc = inner ?? content.documentMessage;
      text = doc?.caption ?? undefined;
      media = {
        mimeType: doc?.mimetype ?? "application/octet-stream",
        fileName: doc?.fileName ?? undefined,
        download: notReady,
      };
      break;
    }
  }

  const ctx = contextInfoOf(content);
  const ts = Number(msg.messageTimestamp ?? 0);
  const fromMe = !!msg.key.fromMe;
  return {
    externalId,
    chatJid: jidNormalizedUser(chatJid),
    phone: phoneFromJid(chatJid) ?? phoneFromJid(msg.key.remoteJidAlt),
    pushName: !fromMe && msg.pushName ? msg.pushName : undefined,
    fromMe,
    timestamp: ts > 0 ? new Date(ts * 1000) : new Date(),
    type,
    text,
    media,
    quotedExternalId: ctx?.stanzaId ?? undefined,
    forwarded: !!ctx?.isForwarded,
  };
}

type Content = NonNullable<ReturnType<typeof normalizeMessageContent>>;

function contextInfoOf(content: Content) {
  return (
    content.extendedTextMessage?.contextInfo ??
    content.imageMessage?.contextInfo ??
    content.videoMessage?.contextInfo ??
    content.audioMessage?.contextInfo ??
    content.documentMessage?.contextInfo ??
    content.documentWithCaptionMessage?.message?.documentMessage?.contextInfo ??
    content.stickerMessage?.contextInfo ??
    undefined
  );
}

/** Texto de uma mensagem (ou legenda), usado nas edições. */
function textOf(message: WAMessage["message"]): string | undefined {
  const c = normalizeMessageContent(message);
  if (!c) return undefined;
  return (
    c.conversation ??
    c.extendedTextMessage?.text ??
    c.imageMessage?.caption ??
    c.videoMessage?.caption ??
    c.documentMessage?.caption ??
    c.documentWithCaptionMessage?.message?.documentMessage?.caption ??
    undefined
  );
}

/** Converte o aviso de "apagada" ou "editada" do Baileys. */
export function toChange(externalId: string, update: Partial<WAMessage>): MessageChange | null {
  if (update.messageStubType === WAMessageStubType.REVOKE) {
    return { kind: "revoked", externalId, at: new Date() };
  }
  const edited = update.message?.editedMessage?.message;
  if (edited) {
    const text = textOf(edited);
    if (text == null) return null;
    const ts = Number(update.messageTimestamp ?? 0);
    return { kind: "edited", externalId, text, at: ts > 0 ? new Date(ts * 1000) : new Date() };
  }
  return null;
}

const notReady = async (): Promise<Buffer> => {
  throw new Error("download indisponível");
};
