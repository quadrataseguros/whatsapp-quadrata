import {
  BufferJSON,
  initAuthCreds,
  proto,
  type AuthenticationCreds,
  type AuthenticationState,
  type SignalDataTypeMap,
} from "baileys";
import type { PrismaClient } from "../../lib/prisma.js";
import type { Encryptor } from "../../lib/crypto.js";

const CREDS_KEY = "creds";

/**
 * Guarda a sessão do Baileys no Postgres (tabela whatsapp_auth), sempre
 * criptografada. Substitui o useMultiFileAuthState, que grava em disco:
 * no Render o disco é apagado a cada deploy.
 */
export class PostgresAuthStore {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly encryptor: Encryptor,
    private readonly connectionId: string,
  ) {}

  private serialize(value: unknown): string {
    return this.encryptor.encrypt(JSON.stringify(value, BufferJSON.replacer));
  }

  private deserialize<T>(stored: string): T {
    return JSON.parse(this.encryptor.decrypt(stored), BufferJSON.reviver) as T;
  }

  async read<T>(key: string): Promise<T | null> {
    const row = await this.prisma.whatsAppAuth.findUnique({
      where: { connectionId_key: { connectionId: this.connectionId, key } },
    });
    return row ? this.deserialize<T>(row.value) : null;
  }

  async write(key: string, value: unknown): Promise<void> {
    const encrypted = this.serialize(value);
    await this.prisma.whatsAppAuth.upsert({
      where: { connectionId_key: { connectionId: this.connectionId, key } },
      create: { connectionId: this.connectionId, key, value: encrypted },
      update: { value: encrypted },
    });
  }

  /** Existe sessão pareada (o celular já leu o QR Code)? */
  async hasPairedSession(): Promise<boolean> {
    const creds = await this.read<AuthenticationCreds>(CREDS_KEY);
    return !!creds?.me;
  }

  async clear(): Promise<void> {
    await this.prisma.whatsAppAuth.deleteMany({ where: { connectionId: this.connectionId } });
  }

  /** Estado no formato que o makeWASocket espera, mais a função para salvar as credenciais. */
  async load(): Promise<{ state: AuthenticationState; saveCreds: () => Promise<void> }> {
    const creds = (await this.read<AuthenticationCreds>(CREDS_KEY)) ?? initAuthCreds();

    const state: AuthenticationState = {
      creds,
      keys: {
        get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
          const rows = await this.prisma.whatsAppAuth.findMany({
            where: { connectionId: this.connectionId, key: { in: ids.map((id) => `${type}-${id}`) } },
          });
          const data: { [id: string]: SignalDataTypeMap[T] } = {};
          const prefix = `${type}-`;
          for (const row of rows) {
            const id = row.key.slice(prefix.length);
            let value = this.deserialize<unknown>(row.value);
            if (type === "app-state-sync-key" && value) {
              value = proto.Message.AppStateSyncKeyData.fromObject(value as object);
            }
            if (value !== null && value !== undefined) data[id] = value as SignalDataTypeMap[T];
          }
          return data;
        },
        set: async (data) => {
          const upserts: { key: string; value: string }[] = [];
          const deletions: string[] = [];
          for (const type of Object.keys(data) as (keyof SignalDataTypeMap)[]) {
            const entries = data[type] ?? {};
            for (const id of Object.keys(entries)) {
              const value = entries[id];
              const key = `${type}-${id}`;
              if (value) upserts.push({ key, value: this.serialize(value) });
              else deletions.push(key);
            }
          }
          await this.prisma.$transaction([
            ...upserts.map(({ key, value }) =>
              this.prisma.whatsAppAuth.upsert({
                where: { connectionId_key: { connectionId: this.connectionId, key } },
                create: { connectionId: this.connectionId, key, value },
                update: { value },
              }),
            ),
            ...(deletions.length
              ? [
                  this.prisma.whatsAppAuth.deleteMany({
                    where: { connectionId: this.connectionId, key: { in: deletions } },
                  }),
                ]
              : []),
          ]);
        },
        clear: async () => {
          await this.prisma.whatsAppAuth.deleteMany({
            where: { connectionId: this.connectionId, key: { not: CREDS_KEY } },
          });
        },
      },
    };

    return { state, saveCreds: () => this.write(CREDS_KEY, state.creds) };
  }
}
