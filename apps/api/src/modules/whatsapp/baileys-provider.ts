import makeWASocket, {
  Browsers,
  getContentType,
  isJidBroadcast,
  isJidGroup,
  isJidStatusBroadcast,
  makeCacheableSignalKeyStore,
  normalizeMessageContent,
  fetchLatestBaileysVersion,
  type WAMessage,
  type WASocket,
} from "baileys";
import type { Logger } from "pino";
import { decideOnClose } from "./close-policy.js";
import type { PostgresAuthStore } from "./auth-store.js";
import type { IncomingMessage, ProviderEvents, ProviderState, WhatsAppProvider } from "./provider.js";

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
      if (type !== "notify") return;
      for (const msg of messages) {
        const incoming = toIncoming(msg);
        if (!incoming) continue;
        void Promise.resolve(this.events.onMessage(incoming)).catch((err) =>
          this.logger.error({ err, connectionId: this.connectionId }, "falha ao processar mensagem recebida"),
        );
      }
    });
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

/** Converte a mensagem do Baileys para o formato do sistema. Ignora grupos, status e mensagens de controle. */
export function toIncoming(msg: WAMessage): IncomingMessage | null {
  const chatId = msg.key.remoteJid;
  const externalId = msg.key.id;
  if (!chatId || !externalId) return null;
  if (isJidGroup(chatId) || isJidBroadcast(chatId) || isJidStatusBroadcast(chatId)) return null;

  const content = normalizeMessageContent(msg.message);
  const kind = getContentType(content);
  if (!kind || kind === "protocolMessage" || kind === "senderKeyDistributionMessage" || kind === "reactionMessage") {
    return null;
  }

  const typeMap: Record<string, IncomingMessage["type"]> = {
    conversation: "text",
    extendedTextMessage: "text",
    imageMessage: "image",
    audioMessage: "audio",
    videoMessage: "video",
    documentMessage: "document",
    documentWithCaptionMessage: "document",
    stickerMessage: "sticker",
  };

  const ts = Number(msg.messageTimestamp ?? 0);
  return {
    externalId,
    chatId,
    fromMe: !!msg.key.fromMe,
    timestamp: ts > 0 ? new Date(ts * 1000) : new Date(),
    type: typeMap[kind] ?? "other",
  };
}
