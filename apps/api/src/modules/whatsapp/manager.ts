import pino, { type Logger } from "pino";
import type { PrismaClient } from "../../lib/prisma.js";
import type { Encryptor } from "../../lib/crypto.js";
import { badRequest, conflict, notFound } from "../../lib/errors.js";
import { PostgresAuthStore } from "./auth-store.js";
import { BaileysProvider } from "./baileys-provider.js";
import type {
  DeliveryStatus,
  MessageChange,
  QuotedRef,
  IncomingMessage,
  OutgoingContent,
  ProviderFactory,
  ProviderState,
  WhatsAppProvider,
} from "./provider.js";
import { RunnerLock } from "./runner-lock.js";

const LOCK_RETRY_MS = 5_000;

/**
 * Mantém uma conexão (provider) por número, salva o status no banco e
 * reabre as sessões pareadas quando o servidor sobe.
 */
export class WhatsAppManager {
  private readonly providers = new Map<string, WhatsAppProvider>();
  private readonly lock: RunnerLock;
  private readonly factory: ProviderFactory;
  private lockTimer: NodeJS.Timeout | undefined;
  private shuttingDown = false;
  /** Quem grava as mensagens recebidas (a caixa de conversas). */
  messageHandler: ((connectionId: string, msg: IncomingMessage) => Promise<unknown>) | undefined;
  /** Quem atualiza os tiques de entrega e leitura. */
  deliveryHandler: ((externalId: string, status: DeliveryStatus) => Promise<unknown>) | undefined;
  /** Quem registra mensagens apagadas, editadas e reações. */
  changeHandler: ((connectionId: string, change: MessageChange) => Promise<unknown>) | undefined;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly encryptor: Encryptor,
    private readonly logger: Logger,
    databaseUrl: string,
    factory?: ProviderFactory,
  ) {
    this.lock = new RunnerLock(databaseUrl);
    this.factory =
      factory ??
      ((connectionId, events) =>
        new BaileysProvider(
          connectionId,
          this.authStore(connectionId),
          events,
          // Baileys é verboso: só avisos e erros, sem conteúdo de mensagens.
          this.logger.child({ module: "baileys" }, { level: "warn" }),
        ));
  }

  static defaultLogger(): Logger {
    return pino({ level: "info", redact: ["*.qr", "*.creds", "*.keys"] });
  }

  authStore(connectionId: string) {
    return new PostgresAuthStore(this.prisma, this.encryptor, connectionId);
  }

  /** Este processo é o dono das conexões? */
  get active(): boolean {
    return this.lock.held;
  }

  /** Tenta virar o dono das conexões; se outro processo ainda for, tenta de novo a cada 5 s. */
  async boot(): Promise<void> {
    if (this.shuttingDown) return;
    try {
      if (await this.lock.tryAcquire()) {
        this.logger.info("conexões de WhatsApp sob responsabilidade deste processo");
        await this.resumeAll();
        return;
      }
      this.logger.info("outro processo ainda mantém as conexões de WhatsApp; aguardando");
    } catch (err) {
      this.logger.error({ err }, "falha ao obter a trava das conexões de WhatsApp");
    }
    this.lockTimer = setTimeout(() => void this.boot(), LOCK_RETRY_MS);
  }

  /** Reabre as conexões que têm sessão pareada salva. */
  private async resumeAll() {
    const connections = await this.prisma.connection.findMany({ where: { status: { not: "DISCONNECTED" } } });
    for (const c of connections) {
      if (await this.authStore(c.id).hasPairedSession()) {
        await this.startProvider(c.id);
      } else {
        await this.saveState(c.id, { status: "DISCONNECTED" });
      }
    }
  }

  private async startProvider(connectionId: string) {
    let provider = this.providers.get(connectionId);
    if (!provider) {
      provider = this.factory(connectionId, {
        onState: (state) => this.saveState(connectionId, state),
        onMessage: (msg) => this.handleMessage(connectionId, msg),
        onDeliveryStatus: async (externalId, status) => {
          if (this.deliveryHandler) await this.deliveryHandler(externalId, status);
        },
        onMessageChange: async (change) => {
          if (this.changeHandler) await this.changeHandler(connectionId, change);
        },
      });
      this.providers.set(connectionId, provider);
    }
    await provider.start();
  }

  private async saveState(connectionId: string, state: ProviderState) {
    if (this.shuttingDown) return;
    await this.prisma.connection.updateMany({
      where: { id: connectionId },
      data: {
        status: state.status,
        lastError: state.error ?? null,
        ...(state.phoneNumber ? { phoneNumber: state.phoneNumber } : {}),
        ...(state.status === "CONNECTED" ? { connectedAt: new Date() } : {}),
      },
    });
  }

  private async handleMessage(connectionId: string, msg: IncomingMessage) {
    // Nunca registrar o conteúdo nem o número do cliente em log.
    this.logger.debug({ connectionId, type: msg.type, fromMe: msg.fromMe }, "mensagem recebida");
    if (this.messageHandler) await this.messageHandler(connectionId, msg);
  }

  /** Estado em memória (inclui o QR Code, que nunca vai para o banco). */
  runtimeState(connectionId: string): ProviderState | undefined {
    return this.providers.get(connectionId)?.state;
  }

  private connected(connectionId: string) {
    const provider = this.providers.get(connectionId);
    if (!provider || provider.state.status !== "CONNECTED") {
      throw new Error("O número está desconectado. Peça ao administrador para conectar em Conexões.");
    }
    return provider;
  }

  async send(connectionId: string, chatJid: string, content: OutgoingContent, opts?: { quoted?: QuotedRef }) {
    return this.connected(connectionId).send(chatJid, content, opts);
  }

  async react(connectionId: string, chatJid: string, target: QuotedRef, emoji: string) {
    return this.connected(connectionId).react(chatJid, target, emoji);
  }

  async getProfilePicture(connectionId: string, chatJid: string) {
    const provider = this.providers.get(connectionId);
    if (!provider || provider.state.status !== "CONNECTED") return undefined; // sem conexão: tenta depois
    return provider.getProfilePicture(chatJid);
  }

  async connect(connectionId: string) {
    if (!this.active) {
      throw conflict("O servidor está terminando de iniciar. Tente de novo em alguns segundos.");
    }
    const connection = await this.prisma.connection.findUnique({ where: { id: connectionId } });
    if (!connection) throw notFound("Conexão não encontrada");
    const current = this.providers.get(connectionId)?.state.status;
    if (current === "CONNECTED") throw badRequest("Este número já está conectado");
    await this.startProvider(connectionId);
  }

  /** Desvincula o aparelho e apaga a sessão. */
  async disconnect(connectionId: string) {
    const provider = this.providers.get(connectionId);
    if (provider) {
      await provider.logout();
      this.providers.delete(connectionId);
    }
    await this.authStore(connectionId).clear();
    await this.prisma.connection.updateMany({
      where: { id: connectionId },
      data: { status: "DISCONNECTED", lastError: null },
    });
  }

  async remove(connectionId: string) {
    await this.disconnect(connectionId);
    await this.prisma.connection.deleteMany({ where: { id: connectionId } });
  }

  /** Desligamento do servidor: fecha as conexões sem desvincular os aparelhos. */
  async shutdown() {
    this.shuttingDown = true;
    clearTimeout(this.lockTimer);
    await Promise.all([...this.providers.values()].map((p) => p.stop().catch(() => undefined)));
    this.providers.clear();
    await this.lock.release();
  }
}
