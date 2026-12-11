import { missingSaleFields } from "@wq/shared";
import { badRequest } from "../../lib/errors.js";
import { toDealSale } from "../contacts/mappers.js";

type SaleInput = {
  insurer?: string | null;
  product?: string | null;
  saleType?: string | null;
  netPremiumCents?: number | null;
  creditCents?: number | null;
  commissionPct?: number | null;
};

/** Campos de venda enviados → colunas do banco (só os que vieram). */
export function saleData(input: SaleInput) {
  return {
    ...(input.insurer !== undefined ? { insurer: input.insurer } : {}),
    ...(input.product !== undefined ? { product: input.product } : {}),
    ...(input.saleType !== undefined ? { saleType: input.saleType } : {}),
    ...(input.netPremiumCents !== undefined ? { netPremiumCents: input.netPremiumCents } : {}),
    ...(input.creditCents !== undefined ? { creditCents: input.creditCents } : {}),
    ...(input.commissionPct !== undefined
      ? { commissionBp: input.commissionPct == null ? null : Math.round(input.commissionPct * 100) }
      : {}),
  };
}

/** Etapa de venda (Proposta enviada, Apólice emitida) só com os dados que a Arena precisa. */
export function ensureSaleComplete(
  d: {
    ownerId: string | null;
    insurer: string | null;
    product: string | null;
    saleType: string | null;
    netPremiumCents: number | null;
    creditCents: number | null;
    commissionBp: number | null;
  },
  stageName: string,
) {
  const missing = missingSaleFields(toDealSale(d), !!d.ownerId);
  if (missing.length > 0) throw badRequest(`Para ficar em "${stageName}", preencha: ${missing.join(", ")}`);
}
