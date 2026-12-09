import type {
  MessageChange,
  OutgoingContent,
  QuotedRef,
  ProviderEvents,
  ProviderFactory,
  ProviderState,
  WhatsAppProvider,
} from "../src/modules/whatsapp/provider.js";

/** Provider de mentira: simula o celular sem rede. */
export class FakeProvider implements WhatsAppProvider {
  state: ProviderState = { status: "DISCONNECTED" };
  started = 0;
  stopped = 0;
  loggedOut = 0;
  sent: { chatJid: string; content: OutgoingContent; quoted?: QuotedRef }[] = [];
  reactions: { chatJid: string; target: QuotedRef; emoji: string }[] = [];
  failNextSend: string | null = null;
  picture: { data: Buffer; mimeType: string } | null = null;
  pictureCalls = 0;
  private seq = 0;

  constructor(
    readonly connectionId: string,
    readonly events: ProviderEvents,
  ) {}

  async emit(state: ProviderState) {
    this.state = state;
    await this.events.onState(state);
  }
  async start() {
    this.started++;
    await this.emit({ status: "QR_PENDING", qr: "2@codigo-de-teste" });
  }
  async stop() {
    this.stopped++;
  }
  async logout() {
    this.loggedOut++;
    await this.emit({ status: "DISCONNECTED" });
  }
  async getProfilePicture() {
    this.pictureCalls++;
    return this.picture;
  }
  async react(chatJid: string, target: QuotedRef, emoji: string) {
    this.reactions.push({ chatJid, target, emoji });
  }
  /** Simula o WhatsApp avisando que uma mensagem foi apagada, editada ou recebeu reação. */
  async change(change: MessageChange) {
    await this.events.onMessageChange(change);
  }
  async send(chatJid: string, content: OutgoingContent, opts: { quoted?: QuotedRef } = {}) {
    if (this.failNextSend) {
      const msg = this.failNextSend;
      this.failNextSend = null;
      throw new Error(msg);
    }
    this.sent.push({ chatJid, content, quoted: opts.quoted });
    return { externalId: `FAKE-${this.connectionId.slice(0, 4)}-${++this.seq}` };
  }
}

export function fakeFactory() {
  const fakes = new Map<string, FakeProvider>();
  const factory: ProviderFactory = (id, events) => {
    const p = new FakeProvider(id, events);
    fakes.set(id, p);
    return p;
  };
  return { fakes, factory };
}
