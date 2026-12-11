import {
  formatPhone,
  type DealArenaState,
  type DealCard,
  type DealSale,
  type Insurer,
  type ProductId,
  type SaleType,
  type TagRef,
} from "@wq/shared";

type ContactLike = { name: string | null; pushName: string | null; phone: string | null };

export function displayName(c: ContactLike): string {
  return c.name || c.pushName || formatPhone(c.phone) || "Contato sem número";
}

export const avatarUrl = (avatarMediaId: string | null) => (avatarMediaId ? `/api/media/${avatarMediaId}` : null);

export const toTag = (t: { id: string; name: string; color: string }): TagRef => ({ id: t.id, name: t.name, color: t.color });

export const dealInclude = {
  owner: { select: { id: true, name: true } },
  contact: {
    select: {
      id: true,
      name: true,
      pushName: true,
      phone: true,
      avatarMediaId: true,
      conversations: { select: { id: true }, orderBy: { lastMessageAt: "desc" as const }, take: 1 },
    },
  },
} as const;

type DealRow = {
  id: string;
  title: string;
  stageId: string;
  position: number;
  valueCents: number | null;
  insurer: string | null;
  product: string | null;
  saleType: string | null;
  netPremiumCents: number | null;
  creditCents: number | null;
  commissionBp: number | null;
  updatedAt: Date;
  owner: { id: string; name: string } | null;
  contact: ContactLike & { id: string; avatarMediaId: string | null; conversations: { id: string }[] };
};

export function toDealSale(d: Pick<DealRow, "insurer" | "product" | "saleType" | "netPremiumCents" | "creditCents" | "commissionBp">): DealSale {
  return {
    insurer: d.insurer as Insurer | null,
    product: d.product as ProductId | null,
    saleType: d.saleType as SaleType | null,
    netPremiumCents: d.netPremiumCents,
    creditCents: d.creditCents,
    commissionPct: d.commissionBp != null ? d.commissionBp / 100 : null,
  };
}

export function toDealCard(d: DealRow, arena: DealArenaState | null = null): DealCard {
  return {
    id: d.id,
    title: d.title,
    stageId: d.stageId,
    position: d.position,
    valueCents: d.valueCents,
    owner: d.owner,
    contact: {
      id: d.contact.id,
      displayName: displayName(d.contact),
      avatarUrl: avatarUrl(d.contact.avatarMediaId),
      phone: d.contact.phone,
    },
    conversationId: d.contact.conversations[0]?.id ?? null,
    sale: toDealSale(d),
    arena,
    updatedAt: d.updatedAt.toISOString(),
  };
}
