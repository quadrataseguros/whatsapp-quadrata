import { DisconnectReason } from "baileys";
import type { ProviderStatus } from "./provider.js";

export type CloseDecision =
  | { action: "reconnect"; delayMs: number }
  | { action: "stop"; status: ProviderStatus; error: string; clearSession: boolean };

/**
 * Decide o que fazer quando a conexão com o WhatsApp fecha.
 * Função pura, para poder ser testada sem rede.
 */
export function decideOnClose(input: {
  statusCode: number | undefined;
  paired: boolean;
  /** Algum QR Code chegou a ser exibido nesta tentativa? */
  qrShown?: boolean;
  attempt: number;
}): CloseDecision {
  const { statusCode, paired, qrShown = false, attempt } = input;

  switch (statusCode) {
    case DisconnectReason.loggedOut:
      return {
        action: "stop",
        status: "DISCONNECTED",
        error: "O aparelho foi desconectado pelo celular. Clique em Conectar e leia o QR Code novamente.",
        clearSession: true,
      };
    case DisconnectReason.badSession:
    case DisconnectReason.multideviceMismatch:
      return {
        action: "stop",
        status: "DISCONNECTED",
        error: "A sessão ficou inválida. Clique em Conectar e leia o QR Code novamente.",
        clearSession: true,
      };
    case DisconnectReason.connectionReplaced:
      return {
        action: "stop",
        status: "ERROR",
        error: "Esta sessão foi aberta em outro lugar. Clique em Conectar para retomar aqui.",
        clearSession: false,
      };
    case DisconnectReason.forbidden:
      return {
        action: "stop",
        status: "ERROR",
        error: "O WhatsApp recusou a conexão deste número. Verifique o número no celular.",
        clearSession: false,
      };
    case DisconnectReason.restartRequired:
      // Enviado logo depois que o celular lê o QR Code: reconectar na hora.
      return { action: "reconnect", delayMs: 0 };
  }

  if (!paired && !qrShown) {
    // Nem chegou a gerar QR Code: o servidor não conseguiu falar com o WhatsApp.
    return {
      action: "stop",
      status: "ERROR",
      error: "Não foi possível falar com os servidores do WhatsApp. Tente de novo em alguns minutos.",
      clearSession: true,
    };
  }

  if (!paired) {
    // Ainda não pareado: o QR Code expirou ou a conexão caiu antes da leitura.
    // Não gera QR Codes para sempre; o administrador pede outro quando quiser.
    return {
      action: "stop",
      status: "DISCONNECTED",
      error: "O QR Code expirou sem ser lido. Clique em Conectar para gerar outro.",
      clearSession: true,
    };
  }

  // Queda de rede ou do servidor do WhatsApp: tenta de novo, esperando cada vez mais (até 1 minuto).
  const delayMs = Math.min(1000 * 2 ** Math.max(0, attempt - 1), 60_000);
  return { action: "reconnect", delayMs };
}
