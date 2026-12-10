import type { Logger } from "pino";
import {
  BOT_MENU_WORDS,
  botConfigSchema,
  businessHoursSchema,
  DEFAULT_BUSINESS_HOURS,
  matchBotOption,
  normalizeBotText,
  TAG_COLORS,
  type BotConfig,
  type BusinessHours,
} from "@wq/shared";
import type { PrismaClient } from "../../lib/prisma.js";
import type { InboxService } from "../inbox/service.js";
import { isWithinBusinessHours } from "./hours.js";

export const BOT_ACTOR_NAME = "Robô";

/** Depois de mandar o menu, só manda sozinho de novo passado este tempo (antes disso, só com 0/menu). */
const NEW_SESSION_MS = 12 * 60 * 60 * 1000;
/** Nunca manda o menu duas vezes dentro deste intervalo (evita loop com outro robô). */
const MENU_COOLDOWN_MS = 60 * 1000;

const DEFAULT_WELCOME = `Olá! 👋 Você está falando com a *Quadrata Corretora de Seguros*.
Nosso time atende de segunda a sexta, das 8h30 às 17h30. Fora desse horário, escolha uma opção e já deixamos tudo encaminhado:

1️⃣ Cotação de Seguro Auto/Moto
2️⃣ Cotação de Plano de Saúde
3️⃣ Seguro de Vida, Residencial, Empresarial ou Consórcio
4️⃣ Guincho, assistência ou sinistro
5️⃣ 2ª via de boleto e apólices
6️⃣ Renovação de seguro
7️⃣ Falar com um corretor

✨ *Viva uma experiência incrível de atendimento!* No app Quadrata você tem suas apólices, boletos, sinistros e a assistência 24h na palma da mão, a qualquer hora:
👉 https://app.quadratadigital.com.br/app

Para ver este menu de novo, digite *0*.`;

const DEFAULT_OPTIONS: { key: string; label: string; keywords: string[]; reply: string; tagName: string | null; department: string }[] = [
  {
    key: "1",
    label: "Seguro Auto/Moto",
    keywords: ["1", "um"],
    reply:
      "Ótimo! Para cotar seu Seguro Auto/Moto, envie: nome completo, CPF, CEP onde o veículo dorme, modelo e ano do veículo e se é seguro novo ou renovação. Um corretor responde no próximo horário de atendimento.",
    tagName: "Lead - Auto",
    department: "SEGURO NOVO",
  },
  {
    key: "2",
    label: "Plano de Saúde",
    keywords: ["2", "dois"],
    reply:
      "Para cotar o Plano de Saúde, envie: cidade, idade de cada pessoa que vai entrar no plano e se é para pessoa física ou empresa (CNPJ). Um corretor responde no próximo horário de atendimento.",
    tagName: "Lead - Saúde",
    department: "PLANOS DE SAÚDE",
  },
  {
    key: "3",
    label: "Vida, Residencial, Empresarial ou Consórcio",
    keywords: ["3", "tres"],
    reply:
      "Qual seguro você procura: Vida, Residencial, Empresarial ou Consórcio? Conte um pouco do que precisa e um corretor responde no próximo horário de atendimento. Se preferir, deixe seu contato em https://app.quadratadigital.com.br/app/conhecer",
    tagName: "Lead - Vida/Resid/Empresa",
    department: "SEGURO NOVO",
  },
  {
    key: "4",
    label: "Guincho, assistência ou sinistro",
    keywords: ["4", "quatro", "guincho", "sinistro"],
    reply:
      `🚨 *Assistência 24h (guincho, chaveiro, pane):* ligue direto para a sua seguradora. O telefone da assistência está no app Quadrata, junto com a sua apólice:
👉 https://app.quadratadigital.com.br/app

Para abrir ou acompanhar um sinistro, envie aqui o número da apólice e um resumo do que aconteceu. Você também acompanha tudo pelo app.`,
    tagName: "Sinistro",
    department: "ASSISTÊNCIA/GUINCHO/SINISTRO",
  },
  {
    key: "5",
    label: "2ª via de boleto e apólices",
    keywords: ["5", "cinco", "boleto"],
    reply:
      `A 2ª via do boleto e as apólices ficam no app Quadrata:
https://app.quadratadigital.com.br/app

• *Entrar:* pessoa física usa o CPF e a data de nascimento. Empresa usa o CNPJ e o e-mail cadastrado.
• *Primeiro acesso no aparelho:* o app pede o seu código de cliente (4 números e 1 letra). Se não tiver, toque em "Perdi meu código: enviar de novo".
• *Instalar no celular:* na tela inicial aparece o convite "Adicione a Quadrata na tela inicial do seu celular".

Se precisar de ajuda, deixe sua mensagem aqui que a equipe responde no próximo horário de atendimento.`,
    tagName: null,
    department: "PAGAMENTO/FINANCEIRO",
  },
  {
    key: "6",
    label: "Renovação de seguro",
    keywords: ["6", "seis", "renovacao"],
    reply: "Para renovar, envie: nome completo, CPF e qual seguro deseja renovar. Um corretor responde no próximo horário de atendimento.",
    tagName: "Renovação",
    department: "RENOVAÇÃO DE SEGURO",
  },
  {
    key: "7",
    label: "Falar com um corretor",
    keywords: ["7", "sete", "corretor"],
    reply: "Certo! Um corretor vai retornar no próximo dia útil. Se quiser, já deixe aqui o assunto.",
    tagName: null,
    department: "OUTROS ASSUNTOS",
  },
];

export type BotOutcome = "off" | "assigned" | "open_hours" | "option" | "menu" | "silent";

/** Robô de triagem fora do expediente: menu, opção, tag e departamento. */
export class BotService {
  now: () => Date = () => new Date();

  constructor(
    private readonly prisma: PrismaClient,
    private readonly inbox: InboxService,
    private readonly logger: Logger,
  ) {}

  // ------------------------------------------------------------ configuração

  async getHours(): Promise<BusinessHours> {
    const row = await this.prisma.setting.findUnique({ where: { key: "business_hours" } });
    const parsed = row ? businessHoursSchema.safeParse(row.value) : null;
    return parsed?.success ? parsed.data : DEFAULT_BUSINESS_HOURS;
  }

  async setHours(hours: BusinessHours) {
    await this.prisma.setting.upsert({
      where: { key: "business_hours" },
      create: { key: "business_hours", value: hours },
      update: { value: hours },
    });
  }

  async getConfig(): Promise<BotConfig> {
    const row = await this.prisma.setting.findUnique({ where: { key: "bot" } });
    const parsed = row ? botConfigSchema.safeParse(row.value) : null;
    if (parsed?.success) return parsed.data;
    const departments = await this.prisma.department.findMany();
    const byName = new Map(departments.map((d) => [d.name, d.id]));
    return {
      welcome: DEFAULT_WELCOME,
      options: DEFAULT_OPTIONS.map(({ department, ...o }) => ({ ...o, departmentId: byName.get(department) ?? null })),
    };
  }

  async setConfig(config: BotConfig) {
    await this.prisma.setting.upsert({
      where: { key: "bot" },
      create: { key: "bot", value: config },
      update: { value: config },
    });
  }

  /** Volta aos textos e opções padrão. */
  async resetConfig(): Promise<BotConfig> {
    await this.prisma.setting.deleteMany({ where: { key: "bot" } });
    return this.getConfig();
  }

  async isOpen(at = this.now()): Promise<boolean> {
    const [hours, holidays] = await Promise.all([
      this.getHours(),
      this.prisma.holiday.findMany({ select: { date: true } }),
    ]);
    return isWithinBusinessHours(at, hours, new Set(holidays.map((h) => h.date.toISOString().slice(0, 10))));
  }

  // ------------------------------------------------------------ atendimento

  /**
   * Chamado a cada mensagem recebida. Nunca lança erro: falha do robô não
   * pode atrapalhar o registro da mensagem.
   */
  async handle(conversationId: string, text: string | undefined, _previousIncomingAt?: Date | null): Promise<BotOutcome> {
    try {
      const conv = await this.prisma.conversation.findUnique({
        where: { id: conversationId },
        include: { connection: { select: { botEnabled: true } } },
      });
      if (!conv || !conv.connection.botEnabled) return "off";
      if (conv.assignedToId) return "assigned";
      const now = this.now();
      if (await this.isOpen(now)) return "open_hours";

      const config = await this.getConfig();
      const option = text ? matchBotOption(config.options, text) : null;
      if (option) {
        await this.inbox.sendBot(conv.id, option.reply, { handoff: true });
        if (option.tagName) await this.applyTag(conv.contactId, option.tagName);
        if (option.departmentId && option.departmentId !== conv.departmentId) {
          await this.inbox.setDepartment(conv.id, { id: null, name: BOT_ACTOR_NAME }, option.departmentId);
        }
        return "option";
      }

      // Primeira mensagem "do atendimento": o robô ainda não mandou o menu nas últimas 12 horas.
      const firstOfSession = !conv.botMenuAt || now.getTime() - conv.botMenuAt.getTime() > NEW_SESSION_MS;
      const askedMenu = text ? BOT_MENU_WORDS.includes(normalizeBotText(text)) : false;
      if (!firstOfSession && !askedMenu) return "silent";
      if (conv.botMenuAt && now.getTime() - conv.botMenuAt.getTime() < MENU_COOLDOWN_MS) return "silent";

      await this.inbox.sendBot(conv.id, config.welcome);
      await this.prisma.conversation.update({ where: { id: conv.id }, data: { botMenuAt: now } });
      return "menu";
    } catch (err) {
      this.logger.warn({ err, conversationId }, "falha no robô de triagem");
      return "silent";
    }
  }

  private async applyTag(contactId: string, tagName: string) {
    let tag = await this.prisma.tag.findFirst({ where: { name: { equals: tagName, mode: "insensitive" } } });
    if (!tag) {
      const count = await this.prisma.tag.count();
      tag = await this.prisma.tag.create({ data: { name: tagName, color: TAG_COLORS[count % TAG_COLORS.length] } });
    }
    await this.prisma.contactTag.upsert({
      where: { contactId_tagId: { contactId, tagId: tag.id } },
      create: { contactId, tagId: tag.id },
      update: {},
    });
  }
}
