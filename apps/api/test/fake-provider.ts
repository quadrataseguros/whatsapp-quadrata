import type {
  OutgoingContent,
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
  sent: { chatJid: string; content: OutgoingContent }[] = [];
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
  async send(chatJid: string, content: OutgoingContent) {
    if (this.failNextSend) {
      const msg = this.failNextSend;
      this.failNextSend = null;
      throw new Error(msg);
    }
    this.sent.push({ chatJid, content });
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
