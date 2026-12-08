import pg from "pg";

// Número fixo que identifica o "dono" das conexões de WhatsApp no Postgres.
const LOCK_ID = 7_340_088_001;

/**
 * Garante que só um processo do sistema mantém as conexões de WhatsApp abertas.
 * Durante um deploy no Render, a versão nova sobe antes da antiga desligar; sem
 * esta trava as duas abririam a mesma sessão e o WhatsApp derrubaria ambas.
 * Usa um advisory lock do Postgres, liberado automaticamente se o processo cair.
 */
export class RunnerLock {
  private client: pg.Client | undefined;

  constructor(private readonly databaseUrl: string) {}

  get held(): boolean {
    return !!this.client;
  }

  async tryAcquire(): Promise<boolean> {
    if (this.client) return true;
    const client = new pg.Client({ connectionString: this.databaseUrl });
    await client.connect();
    const res = await client.query<{ ok: boolean }>("SELECT pg_try_advisory_lock($1) AS ok", [LOCK_ID]);
    if (res.rows[0]?.ok) {
      client.on("error", () => {
        // Conexão do lock caiu: o lock foi liberado no banco.
        this.client = undefined;
      });
      this.client = client;
      return true;
    }
    await client.end();
    return false;
  }

  async release(): Promise<void> {
    const client = this.client;
    this.client = undefined;
    if (client) {
      await client.query("SELECT pg_advisory_unlock($1)", [LOCK_ID]).catch(() => undefined);
      await client.end().catch(() => undefined);
    }
  }
}
