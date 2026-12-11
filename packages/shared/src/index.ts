import { z } from "zod";

// ---------------------------------------------------------------------------
// Arena (painel de metas): listas iguais às do repositório metas-da-Quadrata.

export const ARENA_SELLERS = [
  { id: "dyovanna", label: "Dyovanna" },
  { id: "anaclara", label: "Ana Clara" },
  { id: "alana", label: "Alana" },
  { id: "fabricio", label: "Fabricio" },
] as const;
export const ARENA_SELLER_IDS = ["dyovanna", "anaclara", "alana", "fabricio"] as const;
export type ArenaSellerId = (typeof ARENA_SELLER_IDS)[number];

export const INSURERS = [
  "PORTO",
  "AZUL",
  "ITAÚ",
  "ALLIANZ",
  "TOKIO MARINE",
  "BRADESCO",
  "YELLUM",
  "HDI",
  "SUHAI",
  "ZURICH",
  "MITSUI",
  "ALIRO",
  "OUTRA",
] as const;
export type Insurer = (typeof INSURERS)[number];

export const PRODUCT_IDS = ["auto", "resid", "vida", "empre", "outros", "financ", "consorcio"] as const;
export type ProductId = (typeof PRODUCT_IDS)[number];
export const PRODUCT_LABELS: Record<ProductId, string> = {
  auto: "Automóvel",
  resid: "Residencial",
  vida: "Vida",
  empre: "Empresarial",
  outros: "Demais seguros",
  financ: "Financiamento (Porto)",
  consorcio: "Consórcio (Porto)",
};
/** Financiamento e consórcio: só Porto e contam pelo valor do crédito, não pelo prêmio. */
export const CREDIT_PRODUCTS: readonly ProductId[] = ["financ", "consorcio"];
export const isCreditProduct = (p: string | null | undefined) => !!p && (CREDIT_PRODUCTS as readonly string[]).includes(p);

export const SALE_TYPES = ["NEW", "RENEWAL"] as const;
export type SaleType = (typeof SALE_TYPES)[number];
export const SALE_TYPE_LABELS: Record<SaleType, string> = { NEW: "Seguro novo", RENEWAL: "Renovação" };

export const ROLES = ["ADMIN", "AGENT"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  ADMIN: "Administrador",
  AGENT: "Atendente",
};

const email = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email({ message: "E-mail inválido" }));

const password = z
  .string()
  .min(8, { message: "A senha precisa ter pelo menos 8 caracteres" })
  .max(128, { message: "A senha pode ter no máximo 128 caracteres" });

const name = z
  .string()
  .trim()
  .min(2, { message: "Informe o nome" })
  .max(100, { message: "Nome muito longo" });

export const loginSchema = z.object({
  email,
  password: z.string().min(1, { message: "Informe a senha" }),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const createUserSchema = z.object({
  name,
  email,
  password,
  role: z.enum(ROLES).default("AGENT"),
});
export type CreateUserInput = z.input<typeof createUserSchema>;

export const updateUserSchema = z
  .object({
    name: name.optional(),
    email: email.optional(),
    password: password.optional(),
    role: z.enum(ROLES).optional(),
    active: z.boolean().optional(),
    /** Nome desta pessoa na Arena (painel de metas). Vazio = vendas dela não vão para a Arena. */
    arenaSeller: z.enum(ARENA_SELLER_IDS, { message: "Vendedora da Arena inválida" }).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "Nada para atualizar" });
export type UpdateUserInput = z.input<typeof updateUserSchema>;

export const changeOwnPasswordSchema = z.object({
  currentPassword: z.string().min(1, { message: "Informe a senha atual" }),
  newPassword: password,
});
export type ChangeOwnPasswordInput = z.input<typeof changeOwnPasswordSchema>;

/** Usuário como é exposto pela API (nunca inclui hash de senha). */
export interface PublicUser {
  id: string;
  name: string;
  email: string;
  role: Role;
  active: boolean;
  arenaSeller: ArenaSellerId | null;
  createdAt: string;
}

export interface ApiError {
  error: string;
  details?: Record<string, string[]>;
  code?: string;
}

// ---------------------------------------------------------------------------
// Conexões de WhatsApp

export const CONNECTION_STATUSES = ["DISCONNECTED", "CONNECTING", "QR_PENDING", "CONNECTED", "ERROR"] as const;
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

export const CONNECTION_STATUS_LABELS: Record<ConnectionStatus, string> = {
  DISCONNECTED: "Desconectado",
  CONNECTING: "Conectando…",
  QR_PENDING: "Aguardando leitura do QR Code",
  CONNECTED: "Conectado",
  ERROR: "Erro",
};

export const createConnectionSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, { message: "Informe um nome para a conexão" })
    .max(60, { message: "Nome muito longo" }),
});
export type CreateConnectionInput = z.input<typeof createConnectionSchema>;

export interface PublicConnection {
  id: string;
  name: string;
  /** E.164 sem "+", preenchido depois de conectar. */
  phoneNumber: string | null;
  status: ConnectionStatus;
  lastError: string | null;
  connectedAt: string | null;
  /** Imagem do QR Code (data URL), só quando status = QR_PENDING. */
  qr: string | null;
}

// ---------------------------------------------------------------------------
// Caixa de conversas

export const CONVERSATION_FILTERS = ["mine", "unassigned", "all", "archived"] as const;
export type ConversationFilter = (typeof CONVERSATION_FILTERS)[number];

export const CONVERSATION_FILTER_LABELS: Record<ConversationFilter, string> = {
  mine: "Minhas",
  unassigned: "Não atribuídas",
  all: "Todas",
  archived: "Arquivadas",
};

export interface PersonRef {
  id: string;
  name: string;
}

export interface ConversationListItem {
  id: string;
  status: "OPEN" | "ARCHIVED";
  contact: {
    id: string;
    displayName: string;
    phone: string | null;
    name: string | null;
    pushName: string | null;
    /** Foto de perfil do WhatsApp, quando o contato permite. */
    avatarUrl: string | null;
  };
  connection: { id: string; name: string };
  assignedTo: PersonRef | null;
  department: { id: string; name: string } | null;
  unreadCount: number;
  lastMessageAt: string;
  lastMessagePreview: string | null;
}

export type MessageType = "TEXT" | "IMAGE" | "AUDIO" | "VIDEO" | "DOCUMENT" | "STICKER" | "OTHER";
export type MessageStatus = "RECEIVED" | "PENDING" | "SENT" | "DELIVERED" | "READ" | "FAILED";

export interface ChatMessage {
  id: string;
  direction: "IN" | "OUT";
  type: MessageType;
  text: string | null;
  status: MessageStatus;
  isNote: boolean;
  /** Enviada pelo robô de triagem. */
  isBot: boolean;
  /** Histórico trazido do Digisac: só leitura. */
  imported: boolean;
  /** Quem respondeu no Digisac, quando não há atendente correspondente aqui. */
  importedAuthor: string | null;
  /** Apagada no WhatsApp (o conteúdo continua aqui, riscado). */
  deletedAt: string | null;
  editedAt: string | null;
  forwarded: boolean;
  quoted: QuotedPreview | null;
  reactions: MessageReactionItem[];
  /** Tem id no WhatsApp: dá para reagir, responder citando. */
  canReact: boolean;
  author: PersonRef | null;
  media: { id: string; mimeType: string; fileName: string | null; size: number } | null;
  error: string | null;
  createdAt: string;
}

export interface ConversationEvent {
  id: string;
  type: "ASSIGNED" | "TRANSFERRED" | "UNASSIGNED" | "ARCHIVED" | "REOPENED" | string;
  actorName: string | null;
  fromName: string | null;
  toName: string | null;
  /** Protocolo do atendimento encerrado (eventos ARCHIVED). */
  protocol?: string | null;
  createdAt: string;
}

export const sendTextSchema = z.object({
  text: z.string().trim().min(1, { message: "Escreva uma mensagem" }).max(4096, { message: "Mensagem muito longa" }),
  /** Responder citando esta mensagem. */
  quotedMessageId: z.guid().optional(),
});

export const reactSchema = z.object({ emoji: z.string().max(16) });

export const forwardSchema = z.object({
  conversationIds: z.array(z.guid()).min(1, { message: "Escolha para quem encaminhar" }).max(20, { message: "No máximo 20 conversas de uma vez" }),
});

export const REACTION_EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "🙏"] as const;

export interface MessageReactionItem {
  emoji: string;
  /** contact = cliente; company = a empresa (painel ou celular). */
  by: "contact" | "company";
  userName: string | null;
}

export interface QuotedPreview {
  id: string;
  direction: "IN" | "OUT";
  type: MessageType;
  text: string | null;
  authorName: string | null;
  deleted: boolean;
}

export interface MessageInfo {
  id: string;
  direction: "IN" | "OUT";
  sentBy: string;
  connectionName: string;
  createdAt: string;
  deliveredAt: string | null;
  readAt: string | null;
  status: MessageStatus;
  deletedAt: string | null;
  editedAt: string | null;
  forwarded: boolean;
  /** Versões anteriores (edições), da mais antiga para a mais nova. */
  versions: { text: string | null; at: string }[];
}

export const noteSchema = z.object({
  text: z.string().trim().min(1, { message: "Escreva a nota" }).max(4096, { message: "Nota muito longa" }),
});

export const assignSchema = z.object({
  userId: z.guid({ message: "Atendente inválido" }).nullable(),
});

/** Formata telefone E.164 brasileiro para exibição. */
export function formatPhone(e164: string | null | undefined): string | null {
  if (!e164) return null;
  const m = e164.match(/^55(\d{2})(\d{4,5})(\d{4})$/);
  return m ? `+55 ${m[1]} ${m[2]}-${m[3]}` : `+${e164}`;
}

// ---------------------------------------------------------------------------
// Respostas rápidas

export const quickReplySchema = z.object({
  shortcut: z
    .string()
    .trim()
    .toLowerCase()
    .transform((s) => s.replace(/^\//, ""))
    .pipe(
      z
        .string()
        .min(2, { message: "O atalho precisa ter pelo menos 2 caracteres" })
        .max(30, { message: "Atalho muito longo" })
        .regex(/^[a-z0-9_-]+$/, { message: "Use só letras sem acento, números, - ou _ (sem espaços)" }),
    ),
  text: z.string().trim().min(1, { message: "Escreva o texto da resposta" }).max(4096, { message: "Texto muito longo" }),
});
export type QuickReplyInput = z.input<typeof quickReplySchema>;

export interface QuickReply {
  id: string;
  shortcut: string;
  text: string;
  createdBy: string | null;
  updatedAt: string;
}

/** Troca {nome} e {atendente} no texto de uma resposta rápida. */
export function fillQuickReply(text: string, vars: { contactName?: string | null; agentName?: string | null }) {
  const first = (vars.contactName ?? "").trim().split(/\s+/)[0] ?? "";
  const usable = first && !/^[+\d]/.test(first) ? first : "";
  return text
    .replace(/\{nome\}/gi, usable)
    .replace(/\{atendente\}/gi, vars.agentName ?? "")
    .replace(/ +([,!.?])/g, "$1")
    .replace(/,([!.?])/g, "$1")
    .replace(/ {2,}/g, " ");
}

// ---------------------------------------------------------------------------
// Contatos, tags e funil

export interface TagRef {
  id: string;
  name: string;
  color: string;
}

export const TAG_COLORS = ["#059669", "#0284c7", "#7c3aed", "#d97706", "#dc2626", "#db2777", "#475569", "#0d9488"] as const;

export const tagSchema = z.object({
  name: z.string().trim().min(1, { message: "Informe o nome da tag" }).max(30, { message: "Nome muito longo" }),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, { message: "Cor inválida" })
    .default("#059669"),
});

export const contactUpdateSchema = z.object({
  name: z.string().trim().max(100, { message: "Nome muito longo" }).nullable().optional(),
  email: z
    .union([z.literal(""), z.email({ message: "E-mail inválido" })])
    .nullable()
    .optional()
    .transform((v) => (v ? v.trim().toLowerCase() : v === undefined ? undefined : null)),
  notes: z.string().max(5000, { message: "Observações muito longas" }).nullable().optional(),
});

export const contactTagsSchema = z.object({ tagIds: z.array(z.guid()).max(30) });

export interface ContactSummary {
  id: string;
  displayName: string;
  name: string | null;
  pushName: string | null;
  phone: string | null;
  email: string | null;
  avatarUrl: string | null;
  tags: TagRef[];
  lastMessageAt: string | null;
}

/** Dados de venda do cartão (o que vai para a Arena). */
export interface DealSale {
  insurer: Insurer | null;
  product: ProductId | null;
  saleType: SaleType | null;
  netPremiumCents: number | null;
  /** Só financiamento e consórcio. */
  creditCents: number | null;
  /** Percentual de comissão (ex.: 15.5 = 15,5%). */
  commissionPct: number | null;
}

export type ArenaSyncStatus = "PENDING" | "SENT" | "FAILED";

/** Situação do cartão na Arena: UPSERT = a venda deve estar lá; REMOVE = deve sair. */
export interface DealArenaState {
  action: "UPSERT" | "REMOVE";
  status: ArenaSyncStatus;
  error: string | null;
  updatedAt: string;
}

export interface DealCard {
  id: string;
  title: string;
  stageId: string;
  position: number;
  valueCents: number | null;
  owner: PersonRef | null;
  contact: { id: string; displayName: string; avatarUrl: string | null; phone: string | null };
  conversationId: string | null;
  sale: DealSale;
  arena: DealArenaState | null;
  updatedAt: string;
}

/**
 * O que falta para o cartão entrar em "Proposta enviada" (e na Arena).
 * Vazio = pode mover.
 */
export function missingSaleFields(sale: DealSale, hasOwner: boolean): string[] {
  const missing: string[] = [];
  if (!hasOwner) missing.push("responsável");
  if (!sale.product) missing.push("produto");
  if (!isCreditProduct(sale.product) && !sale.insurer) missing.push("seguradora");
  if (!sale.saleType) missing.push("novo ou renovação");
  if (isCreditProduct(sale.product)) {
    if (!sale.creditCents) missing.push("valor do crédito");
  } else {
    if (!sale.netPremiumCents) missing.push("prêmio líquido");
    if (!sale.commissionPct) missing.push("% de comissão");
  }
  return missing;
}

export interface ContactDetail extends ContactSummary {
  notes: string | null;
  createdAt: string;
  conversations: { id: string; connectionName: string; status: "OPEN" | "ARCHIVED"; lastMessageAt: string; assignedTo: PersonRef | null }[];
  deals: DealCard[];
}

export const STAGE_KINDS = ["LEAD", "QUOTE", "PROPOSAL", "ISSUED", "REFUSED"] as const;
export type StageKind = (typeof STAGE_KINDS)[number];
export const STAGE_KIND_LABELS: Record<StageKind, string> = {
  LEAD: "Lead",
  QUOTE: "Cotação",
  PROPOSAL: "Proposta enviada",
  ISSUED: "Apólice emitida",
  REFUSED: "Recusada",
};
/** Etapas em que a venda conta na Arena. */
export const SALE_STAGE_KINDS: readonly StageKind[] = ["PROPOSAL", "ISSUED"];
export const isSaleStage = (kind: StageKind | null | undefined) => !!kind && SALE_STAGE_KINDS.includes(kind);

export interface PipelineStage {
  id: string;
  name: string;
  position: number;
  /** Papel da etapa na venda (cada papel em uma etapa só). Null = etapa livre. */
  kind: StageKind | null;
}

export const stageSchema = z.object({
  name: z.string().trim().min(1, { message: "Informe o nome da etapa" }).max(40, { message: "Nome muito longo" }),
  kind: z.enum(STAGE_KINDS).nullable().optional(),
});

export const stageOrderSchema = z.object({ ids: z.array(z.guid()).min(1) });

const valueCents = z
  .number({ message: "Valor inválido" })
  .int()
  .min(0, { message: "Valor não pode ser negativo" })
  .max(100_000_000_00, { message: "Valor muito alto" })
  .nullable()
  .optional();

export const saleFields = {
  insurer: z.enum(INSURERS, { message: "Seguradora inválida" }).nullable().optional(),
  product: z.enum(PRODUCT_IDS, { message: "Produto inválido" }).nullable().optional(),
  saleType: z.enum(SALE_TYPES, { message: "Informe se é seguro novo ou renovação" }).nullable().optional(),
  netPremiumCents: z
    .number({ message: "Prêmio inválido" })
    .int()
    .min(1, { message: "Prêmio precisa ser maior que zero" })
    .max(20_000_000_00, { message: "Prêmio muito alto" })
    .nullable()
    .optional(),
  creditCents: z
    .number({ message: "Crédito inválido" })
    .int()
    .min(1, { message: "Crédito precisa ser maior que zero" })
    .max(20_000_000_00, { message: "Crédito muito alto" })
    .nullable()
    .optional(),
  commissionPct: z
    .number({ message: "Comissão inválida" })
    .gt(0, { message: "A comissão precisa ser maior que 0%" })
    .max(100, { message: "A comissão vai até 100%" })
    .nullable()
    .optional(),
};

export const createDealSchema = z.object({
  title: z.string().trim().min(2, { message: "Dê um título ao negócio" }).max(120, { message: "Título muito longo" }),
  contactId: z.guid({ message: "Contato inválido" }),
  stageId: z.guid().optional(),
  ownerId: z.guid().nullable().optional(),
  valueCents,
  ...saleFields,
});

export const updateDealSchema = z.object({
  title: z.string().trim().min(2, { message: "Dê um título ao negócio" }).max(120).optional(),
  ownerId: z.guid().nullable().optional(),
  valueCents,
  ...saleFields,
});

/** "15", "15,5" ou "15.5" → 15.5. Inválido = null. */
export function parsePercent(input: string): number | null {
  const t = input.replace(/[^\d.,]/g, "").replace(",", ".");
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

export function formatPercent(n: number | null | undefined): string {
  return n == null ? "" : `${n.toLocaleString("pt-BR", { maximumFractionDigits: 2 })}%`;
}

export const moveDealSchema = z.object({
  stageId: z.guid(),
  /** Índice de destino dentro da coluna (0 = topo). */
  index: z.number().int().min(0),
});

export function formatMoney(cents: number | null | undefined): string {
  if (cents == null) return "";
  return (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

/** "1.234,56" ou "1234,56" ou "1234.56" → centavos. */
export function parseMoney(input: string): number | null {
  const t = input.replace(/[^\d.,]/g, "");
  if (!t) return null;
  const normalized = t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t;
  const n = Number(normalized);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

export interface NotificationItem {
  messageId: string;
  conversationId: string;
  contactName: string;
  preview: string;
  createdAt: string;
}

/** DDDs válidos no Brasil (Anatel). */
const BR_DDDS = new Set([
  11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 24, 27, 28, 31, 32, 33, 34, 35, 37, 38, 41, 42, 43, 44, 45, 46, 47, 48, 49,
  51, 53, 54, 55, 61, 62, 63, 64, 65, 66, 67, 68, 69, 71, 73, 74, 75, 77, 79, 81, 82, 83, 84, 85, 86, 87, 88, 89, 91, 92,
  93, 94, 95, 96, 97, 98, 99,
]);

/** Motivo de um telefone ser inválido, ou null se estiver certo. Número brasileiro sem DDI ganha o 55. */
export function phoneProblem(input: string): string | null {
  const d = input.replace(/\D/g, "");
  const international = input.trim().startsWith("+");
  if (!d) return "Informe o telefone com DDD";
  if (!international && (d.length === 10 || d.length === 11)) return brProblem(d);
  if (d.length >= 12 && d.length <= 15) return d.startsWith("55") ? brProblem(d.slice(2)) : null;
  if (international && d.length >= 10 && d.length <= 15) return null;
  return "Telefone inválido. Use DDD + número, ex.: 11 91234-5678";
}

function brProblem(local: string): string | null {
  if (local.length !== 10 && local.length !== 11) return "Telefone brasileiro deve ter DDD + 8 ou 9 dígitos";
  if (!BR_DDDS.has(Number(local.slice(0, 2)))) return `DDD ${local.slice(0, 2)} não existe`;
  if (local.length === 11 && local[2] !== "9") return "Celular com 9 dígitos deve começar com 9";
  if (local.length === 10 && local[2] === "0") return "Telefone inválido. Use DDD + número, ex.: 11 91234-5678";
  return null;
}

/** Telefone digitado → E.164 sem "+" (ex.: 5511912345678), ou null se for inválido. */
export function normalizePhone(input: string): string | null {
  if (phoneProblem(input)) return null;
  const d = input.replace(/\D/g, "");
  if (!input.trim().startsWith("+") && (d.length === 10 || d.length === 11)) return `55${d}`;
  return d;
}

/**
 * Formas do mesmo número brasileiro com e sem o 9º dígito (E.164 sem "+").
 * Ex.: 5511984315118 → [5511984315118, 551184315118]. Número de fora devolve só ele mesmo.
 */
export function phoneVariants(e164: string): string[] {
  const m = e164.match(/^55(\d{2})(\d{8,9})$/);
  if (!m) return [e164];
  const [, ddd, n] = m;
  if (n!.length === 9 && n![0] === "9") return [e164, `55${ddd}${n!.slice(1)}`];
  if (n!.length === 8 && /[6-9]/.test(n![0]!)) return [e164, `55${ddd}9${n}`];
  return [e164];
}

const phoneField = z.string().transform((v, ctx) => {
  const problem = phoneProblem(v);
  if (problem) {
    ctx.addIssue({ code: "custom", message: problem });
    return z.NEVER;
  }
  return normalizePhone(v)!;
});

export const createContactSchema = z.object({
  phone: phoneField,
  name: z.string().trim().max(100, { message: "Nome muito longo" }).optional(),
  email: z
    .union([z.literal(""), z.email({ message: "E-mail inválido" })])
    .optional()
    .transform((v) => (v ? v.trim().toLowerCase() : undefined)),
});

export const startConversationSchema = z.object({ connectionId: z.guid({ message: "Escolha o número" }) });

/** Abrir a conversa de um contato (pela busca ou clicando no nome em qualquer tela). */
export const openContactSchema = z.object({ connectionId: z.guid({ message: "Escolha o número" }).optional() });

/** Botão "+": inicia conversa com um número (cria o contato se ele não existir). */
export const startByPhoneSchema = z.object({
  phone: phoneField,
  name: z.string().trim().max(100, { message: "Nome muito longo" }).optional(),
  connectionId: z.guid({ message: "Escolha o número" }).optional(),
  departmentId: z.guid({ message: "Departamento inválido" }).optional(),
  tagIds: z.array(z.guid()).max(20).optional(),
});

/** Situação do atendimento do contato na busca: aberto (com atendente), na fila (sem atendente) ou fechado. */
export type ContactSearchStatus = "open" | "queue" | "closed";

export const CONTACT_SEARCH_STATUS_LABELS: Record<ContactSearchStatus, string> = {
  open: "Aberto",
  queue: "Na fila",
  closed: "Fechado",
};

export interface ContactSearchResult {
  id: string;
  displayName: string;
  name: string | null;
  pushName: string | null;
  phone: string | null;
  avatarUrl: string | null;
  tags: TagRef[];
  /** Conversa mais recente do contato (null se nunca conversou). */
  conversationId: string | null;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  assignedTo: PersonRef | null;
  status: ContactSearchStatus | null;
}

export interface ContactSearchResponse {
  results: ContactSearchResult[];
  total: number;
  /** Número digitado (E.164 sem "+") quando ele é válido e nenhum contato o tem: oferece "Iniciar conversa". */
  newPhone: string | null;
}

/** Busca começa com 2 letras ou 3 dígitos (RQ-BUS-07). */
export function isSearchable(q: string): boolean {
  const t = q.trim();
  if (/^[\d\s()+\-.]+$/.test(t)) return t.replace(/\D/g, "").length >= 3;
  return t.length >= 2;
}

/** Minúsculas e sem acentos, para comparar textos na busca. */
export function foldText(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

export interface DealEvent {
  id: string;
  type: "DEAL_CREATED" | "STAGE_CHANGED" | "DEAL_UPDATED" | string;
  actorName: string | null;
  fromStage: string | null;
  toStage: string | null;
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Departamentos, expediente e robô de triagem

export interface Department {
  id: string;
  name: string;
  isDefault: boolean;
  active: boolean;
}

export const departmentSchema = z.object({
  name: z.string().trim().min(2, { message: "Informe o nome do departamento" }).max(60, { message: "Nome muito longo" }),
  active: z.boolean().optional(),
  isDefault: z.boolean().optional(),
});

export const conversationDepartmentSchema = z.object({ departmentId: z.guid().nullable() });

export const WEEKDAY_LABELS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"] as const;

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, { message: "Use o formato 08:30" });

export const businessHoursSchema = z.object({
  /** Um item por dia da semana (0 = domingo). Sem "open" = fechado. */
  days: z
    .array(
      z
        .object({ open: hhmm.nullable(), close: hhmm.nullable() })
        .refine((d) => (d.open === null) === (d.close === null) && (!d.open || d.open < d.close!), {
          message: "Abertura precisa ser antes do fechamento",
        }),
    )
    .length(7),
});
export type BusinessHours = z.infer<typeof businessHoursSchema>;

export const DEFAULT_BUSINESS_HOURS: BusinessHours = {
  days: [
    { open: null, close: null },
    { open: "08:30", close: "17:30" },
    { open: "08:30", close: "17:30" },
    { open: "08:30", close: "17:30" },
    { open: "08:30", close: "17:30" },
    { open: "08:30", close: "17:30" },
    { open: null, close: null },
  ],
};

export interface Holiday {
  id: string;
  /** AAAA-MM-DD */
  date: string;
  name: string;
}

export const holidaySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { message: "Data inválida" }),
  name: z.string().trim().min(2, { message: "Informe o nome do feriado" }).max(60),
});

export const botOptionSchema = z.object({
  key: z.string().trim().min(1).max(10),
  label: z.string().trim().min(1, { message: "Informe o nome da opção" }).max(80),
  keywords: z.array(z.string().trim().min(1).max(40)).max(20),
  reply: z.string().trim().min(1, { message: "Escreva a resposta do robô" }).max(2000),
  tagName: z.string().trim().max(30).nullable(),
  departmentId: z.guid().nullable(),
});

export const botConfigSchema = z.object({
  welcome: z.string().trim().min(1, { message: "Escreva a mensagem de boas-vindas" }).max(3000),
  options: z.array(botOptionSchema).max(12),
});
export type BotOption = z.infer<typeof botOptionSchema>;
export type BotConfig = z.infer<typeof botConfigSchema>;

/** Minúsculas, sem acento e com emojis de número (1️⃣) virando dígito. */
export function normalizeBotText(text: string): string {
  return text
    .replace(/([0-9])️?⃣/g, "$1")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N} ]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Qual opção do menu o cliente escolheu. Número só vale sozinho ("2");
 * palavra de 4 letras ou mais vale dentro da frase ("preciso de guincho").
 */
export function matchBotOption<T extends { keywords: string[] }>(options: T[], text: string): T | null {
  const t = normalizeBotText(text);
  if (!t) return null;
  const words = new Set(t.split(" "));
  for (const o of options) {
    for (const k of o.keywords.map(normalizeBotText)) {
      if (!k) continue;
      if (t === k) return o;
      if (k.length >= 4 && (k.includes(" ") ? ` ${t} `.includes(` ${k} `) : words.has(k))) return o;
    }
  }
  return null;
}

export const BOT_MENU_WORDS = ["0", "zero", "menu", "voltar", "inicio"];

// ---------------------------------------------------------------- estatísticas (etapa 7)

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida (use AAAA-MM-DD)");

/** Filtros das estatísticas. Datas são dias de São Paulo, com o "até" incluído. */
export const statsQuerySchema = z
  .object({
    from: isoDay,
    to: isoDay,
    userId: z.guid().optional(),
    departmentId: z.guid().optional(),
    connectionId: z.guid().optional(),
    tagId: z.guid().optional(),
  })
  .refine((q) => q.from <= q.to, { message: "A data inicial precisa ser antes da final", path: ["to"] });
export type StatsQuery = z.infer<typeof statsQuerySchema>;

export const STATS_METRICS = [
  "opened",
  "closed",
  "contacts",
  "messages",
  "firstWait",
  "firstWaitAfterBot",
  "wait",
  "handle",
] as const;
export type StatsMetric = (typeof STATS_METRICS)[number];

export const statsListQuerySchema = z.object({ metric: z.enum(STATS_METRICS) });

export const statsSettingsSchema = z.object({
  agedHours: z.number().int().min(1, "Mínimo de 1 hora").max(24 * 60, "Máximo de 60 dias"),
});
export type StatsSettings = z.infer<typeof statsSettingsSchema>;
export const DEFAULT_STATS_SETTINGS: StatsSettings = { agedHours: 24 };

/** Média e mediana em milissegundos (null quando não há nenhum caso). */
export interface DurationStat {
  mean: number | null;
  median: number | null;
  count: number;
}

export interface StatsGroupRow {
  id: string | null;
  name: string;
  opened: number;
  closed: number;
  messages: number;
  firstWait: DurationStat;
  wait: DurationStat;
  handle: DurationStat;
}

export interface StatsSummary {
  from: string;
  to: string;
  opened: number;
  closed: number;
  contacts: number;
  messages: { total: number; sent: number; received: number };
  firstWait: DurationStat;
  firstWaitAfterBot: DurationStat;
  wait: DurationStat;
  handle: DurationStat;
  daily: { date: string; opened: number; closed: number; sent: number; received: number }[];
  departments: StatsGroupRow[];
  agents: StatsGroupRow[];
}

export interface StatsTicketRow {
  id: string;
  protocol: string;
  conversationId: string;
  contactName: string;
  contactPhone: string | null;
  connectionName: string;
  departmentName: string | null;
  assigneeName: string | null;
  origin: "client" | "agent";
  openedAt: string;
  closedAt: string | null;
  firstWaitMs: number | null;
  firstWaitAfterBotMs: number | null;
  waitMeanMs: number | null;
  handleMs: number | null;
  received: number;
  sent: number;
  tags: string[];
}

export interface StatsNowAgent {
  id: string;
  name: string;
  online: boolean;
  lastSeenAt: string | null;
  openTickets: number;
  oldestOpenedAt: string | null;
}

export interface StatsNow {
  agents: StatsNowAgent[];
  queue: { departmentId: string | null; name: string; count: number }[];
  openTotal: number;
  unassignedTotal: number;
  agedTotal: number;
  agedHours: number;
}

/** Duração no formato "Xh Ym" ("Zs" abaixo de 1 minuto). */
export function formatDuration(ms: number | null | undefined): string {
  if (ms == null) return "—";
  const totalSec = Math.max(0, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const totalMin = Math.floor(totalSec / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

// ---------------------------------------------------------------- importação do Digisac

/** Endereço da conta (ex.: https://quadrataseguros.digisac.chat) e token pessoal de API. */
export const digisacConnectSchema = z.object({
  baseUrl: z.string().trim().min(1, "Informe o endereço do Digisac"),
  token: z.string().trim().min(10, "Cole o token de acesso do Digisac"),
  /** Histórico de conversas (só textos): conexão daqui que recebe as conversas e período em meses (0 = tudo). */
  messages: z
    .object({
      connectionId: z.guid("Escolha a conexão que recebe as conversas"),
      months: z.number().int().min(0).max(120),
    })
    .nullish(),
});
export type DigisacConnectInput = z.infer<typeof digisacConnectSchema>;

export interface DigisacPreview {
  contacts: { remote: number; new: number; update: number; unchanged: number; duplicates: number; invalid: number };
  tags: { remote: number; new: string[]; existing: number };
  quickReplies: { remote: number; new: { shortcut: string; title: string }[]; skipped: number };
  /** Alguns contatos novos, para conferir antes de importar. */
  samples: { name: string; phone: string; tags: string[] }[];
  invalidSamples: { name: string; number: string }[];
  /** Só quando o histórico de conversas foi pedido. */
  messages: DigisacMessagesPreview | null;
}

export interface DigisacMessagesPreview {
  /** Mensagens lidas do Digisac no período. */
  remote: number;
  /** Mensagens que serão gravadas agora. */
  new: number;
  /** Já importadas numa rodada anterior. */
  existing: number;
  /** Notas internas (entram como nota, só a equipe vê). */
  notes: number;
  /** Fotos, áudios e arquivos: entram como aviso, sem o arquivo. */
  media: number;
  /** De contatos sem telefone válido ou grupos (ficam de fora). */
  withoutContact: number;
  conversations: number;
  /** Atendentes do Digisac reconhecidos aqui pelo nome ou e-mail. */
  authorsMatched: string[];
  authorsUnmatched: string[];
  /** A leitura parou no limite de páginas: rode de novo com um período menor. */
  truncated: boolean;
  oldest: string | null;
  newest: string | null;
  samples: { contact: string; at: string; direction: "IN" | "OUT"; author: string | null; text: string }[];
}

export interface DigisacImportResult {
  contactsCreated: number;
  contactsUpdated: number;
  tagsCreated: number;
  contactTagsAdded: number;
  quickRepliesCreated: number;
  messagesCreated: number;
  conversationsCreated: number;
}

export interface DigisacJob {
  id: string;
  status: "fetching" | "ready" | "applying" | "done" | "error";
  progress: string;
  preview: DigisacPreview | null;
  result: DigisacImportResult | null;
  error: string | null;
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Integrações (Caixa Mágica / APP QUADRATA)

export const createIntegrationKeySchema = z.object({
  name: z.string().trim().min(2, { message: "Dê um nome à chave" }).max(60, { message: "Nome muito longo" }),
});

export interface IntegrationKeyItem {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  /** Envios nas últimas 24 horas. */
  sentLast24h: number;
}

/** Limites por chave: avisos pontuais, nunca disparo em massa. */
export const INTEGRATION_LIMITS = { perMinute: 10, perDay: 200, maxTextLength: 2000 } as const;

export const integrationMessageSchema = z.object({
  phone: z.string().transform((v, ctx) => {
    const p = normalizePhone(v);
    if (!p) {
      ctx.addIssue({ code: "custom", message: "Telefone inválido" });
      return z.NEVER;
    }
    return p;
  }),
  name: z.string().trim().max(100).optional(),
  text: z
    .string()
    .trim()
    .min(1, { message: "Texto vazio" })
    .max(INTEGRATION_LIMITS.maxTextLength, { message: "Texto muito longo" }),
  /** Repetir o mesmo valor não envia de novo. */
  idempotencyKey: z.string().regex(/^[A-Za-z0-9:_-]{8,100}$/, { message: "idempotencyKey inválida" }),
  /** Nome da origem mostrado na nota interna e na etiqueta (ex.: "Caixa Mágica"). */
  source: z.string().trim().min(2).max(40).default("Integração"),
  /** Número que envia (E.164 sem "+"). Sem ele, vale o único número conectado. */
  from: z.string().regex(/^\d{10,15}$/, { message: "Número de origem inválido" }).optional(),
});
export type IntegrationMessageInput = z.input<typeof integrationMessageSchema>;

// ---------------------------------------------------------------------------
// Integração com a Arena (vendas do funil)

export const arenaSettingsSchema = z.object({ enabled: z.boolean() });

export interface ArenaQueueItem {
  dealId: string;
  /** Título do cartão (null se o cartão já foi excluído). */
  dealTitle: string | null;
  action: "UPSERT" | "REMOVE";
  status: ArenaSyncStatus;
  attempts: number;
  error: string | null;
  updatedAt: string;
}

/** Quadro da Arena embutido no Dashboard. */
export type ArenaEmbed = { available: false } | { available: true; role: "master" | "equipe" | "monitor"; url: string };

export interface ArenaStatus {
  enabled: boolean;
  /** ARENA_URL e ARENA_INTEGRATION_KEY definidas no servidor. */
  configured: boolean;
  /** Endereço da Arena (sem caminho), para conferência. */
  host: string | null;
  counts: { pending: number; sent: number; failed: number };
  /** Pendentes e com erro, mais recentes primeiro. */
  items: ArenaQueueItem[];
}

// ---------------------------------------------------------------------------
// Caixa de PDF do Dashboard: proposta arrastada → Caixa Mágica → conferir e lançar a venda

export const PROPOSAL_STATUSES = ["QUEUED", "SENT", "READ", "DUPLICATE", "FAILED", "LAUNCHED", "DISCARDED"] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

export const MAX_PROPOSAL_PDF_BYTES = 16 * 1024 * 1024;

/** O que a Caixa Mágica devolve depois de ler o PDF (nunca traz CPF). */
export const proposalReadingSchema = z.object({
  estado: z.enum(["lida", "erro"]),
  resultado: z.enum(["publicada", "proposta", "revisar", "aguardando"]).nullable().default(null),
  motivos: z.array(z.string().max(300)).max(20).default([]),
  seguradora: z.string().max(80).nullable().default(null),
  ramo: z.string().max(40).nullable().default(null),
  ramoNome: z.string().max(80).nullable().default(null),
  numeroProposta: z.string().max(80).nullable().default(null),
  numeroApolice: z.string().max(80).nullable().default(null),
  premioTotal: z.number().nonnegative().nullable().default(null),
  premioLiquido: z.number().nonnegative().nullable().default(null),
  segurado: z
    .object({ nome: z.string().max(120).nullable().default(null), telefone: z.string().max(30).nullable().default(null) })
    .default({ nome: null, telefone: null }),
  whatsapp: z.string().max(120).nullable().default(null),
});
export type ProposalReading = z.infer<typeof proposalReadingSchema>;

/** Ramo da Caixa Mágica (apólice) → produto da Arena. */
export function productFromRamo(ramo: string | null | undefined): ProductId | null {
  if (!ramo) return null;
  switch (ramo) {
    case "AUTO":
      return "auto";
    case "RESIDENCIAL":
      return "resid";
    case "VIDA_INDIVIDUAL":
    case "VIDA_GRUPO":
      return "vida";
    case "EMPRESARIAL":
    case "CONDOMINIO":
      return "empre";
    case "CONSORCIO":
      return "consorcio";
    default:
      return "outros";
  }
}

/** Seguradora lida pela Caixa Mágica ("Porto", "Mitsui Sumitomo", "Yelum"...) → seguradora da Arena, ou null se não houver. */
export function insurerFromReading(name: string | null | undefined): Insurer | null {
  if (!name) return null;
  const n = foldText(name).replace(/[^a-z0-9 ]+/g, " ").trim();
  const table: [string, Insurer][] = [
    ["porto", "PORTO"],
    ["azul", "AZUL"],
    ["itau", "ITAÚ"],
    ["allianz", "ALLIANZ"],
    ["tokio", "TOKIO MARINE"],
    ["bradesco", "BRADESCO"],
    ["yelum", "YELLUM"],
    ["yellum", "YELLUM"],
    ["hdi", "HDI"],
    ["suhai", "SUHAI"],
    ["zurich", "ZURICH"],
    ["mitsui", "MITSUI"],
    ["aliro", "ALIRO"],
  ];
  return table.find(([k]) => n.includes(k))?.[1] ?? null;
}

/** Valores sugeridos para o formulário de conferência (a vendedora confere e completa o resto). */
export interface ProposalPrefill {
  product: ProductId | null;
  insurer: Insurer | null;
  netPremiumCents: number | null;
  creditCents: number | null;
  clientName: string | null;
  /** Telefone já no formato do contato (E.164 sem "+"), quando o PDF trouxe um válido. */
  phone: string | null;
}

export function prefillFromReading(r: ProposalReading | null): ProposalPrefill {
  if (!r || r.estado !== "lida") {
    return { product: null, insurer: null, netPremiumCents: null, creditCents: null, clientName: null, phone: null };
  }
  const product = productFromRamo(r.ramo);
  return {
    product,
    insurer: isCreditProduct(product) ? "PORTO" : insurerFromReading(r.seguradora),
    // Só o prêmio líquido: o total (com IOF e juros) valeria comissão a mais na Arena.
    netPremiumCents: r.premioLiquido != null && r.premioLiquido > 0 ? Math.round(r.premioLiquido * 100) : null,
    creditCents: null,
    clientName: r.segurado.nome?.trim() || null,
    phone: r.segurado.telefone ? normalizePhone(r.segurado.telefone) : null,
  };
}

export interface ProposalItem {
  id: string;
  fileName: string;
  status: ProposalStatus;
  /** Quem arrastou o PDF (vira o responsável pela venda). */
  uploadedBy: PersonRef | null;
  error: string | null;
  /** Motivos que a Caixa Mágica deu para pedir conferência (sem dados pessoais). */
  reasons: string[];
  /** O que a Caixa Mágica fez: cliente cadastrado, convite enviado, etc. */
  outcome: "publicada" | "proposta" | "revisar" | "aguardando" | null;
  whatsapp: string | null;
  prefill: ProposalPrefill;
  dealId: string | null;
  createdAt: string;
  readAt: string | null;
}

export const launchProposalSchema = z.object({
  /** Cliente escolhido na busca; sem ele, vale o telefone lido do PDF. */
  contactId: z.guid().nullable().optional(),
  /** Nome para o contato novo, quando não há contactId. */
  clientName: z.string().trim().max(100).nullable().optional(),
  phone: z.string().nullable().optional(),
  insurer: saleFields.insurer,
  product: saleFields.product,
  saleType: saleFields.saleType,
  netPremiumCents: saleFields.netPremiumCents,
  creditCents: saleFields.creditCents,
  commissionPct: saleFields.commissionPct,
});
export type LaunchProposalInput = z.input<typeof launchProposalSchema>;

export interface ProposalStatusInfo {
  /** CAIXA_MAGICA_URL e CAIXA_MAGICA_TOKEN definidas no servidor. */
  configured: boolean;
}
