import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import type { NotificationItem } from "@wq/shared";
import { api } from "./api";

const BASE_TITLE = "Quadrata Atendimento";
const POLL_MS = 5000;

let audio: AudioContext | null = null;

/** Dois bipes curtos, gerados no navegador (sem arquivo de som). */
function beep() {
  try {
    audio ??= new AudioContext();
    const now = audio.currentTime;
    for (const [i, freq] of [880, 1175].entries()) {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, now + i * 0.18);
      gain.gain.exponentialRampToValueAtTime(0.25, now + i * 0.18 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.18 + 0.15);
      osc.connect(gain).connect(audio.destination);
      osc.start(now + i * 0.18);
      osc.stop(now + i * 0.18 + 0.16);
    }
  } catch {
    // navegador sem áudio: segue só com o aviso visual
  }
}

/**
 * Avisa quando chega mensagem em conversa minha ou sem dono:
 * som, notificação do navegador e contador no título da aba.
 */
export function useNotifications() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [sound, setSound] = useState(() => localStorage.getItem("notify.sound") !== "0");
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">(() =>
    "Notification" in window ? Notification.permission : "unsupported",
  );
  const [unseen, setUnseen] = useState(0);
  /** Chamados parados (só vem para administradores). */
  const [agedTickets, setAgedTickets] = useState(0);
  const since = useRef<string | null>(null);
  const current = useRef(pathname);
  current.current = pathname;
  const soundRef = useRef(sound);
  soundRef.current = sound;

  useEffect(() => {
    localStorage.setItem("notify.sound", sound ? "1" : "0");
  }, [sound]);

  useEffect(() => {
    let stopped = false;
    async function poll() {
      try {
        const q = since.current ? `?since=${encodeURIComponent(since.current)}` : "";
        const r = await api<{ notifications: NotificationItem[]; serverTime: string; agedTickets?: number }>(`/notifications${q}`);
        if (!stopped) setAgedTickets(r.agedTickets ?? 0);
        const first = since.current === null;
        since.current = r.serverTime;
        if (first || stopped) return;
        const fresh = r.notifications.filter(
          (n) => document.hidden || current.current !== `/conversas/${n.conversationId}`,
        );
        if (fresh.length === 0) return;
        if (soundRef.current) beep();
        if (document.hidden) setUnseen((u) => u + fresh.length);
        if ("Notification" in window && Notification.permission === "granted" && document.hidden) {
          const last = fresh[fresh.length - 1]!;
          const n = new Notification(last.contactName, {
            body: fresh.length > 1 ? `${last.preview} (+${fresh.length - 1})` : last.preview,
            tag: last.conversationId,
          });
          n.onclick = () => {
            window.focus();
            navigate(`/conversas/${last.conversationId}`);
            n.close();
          };
        }
      } catch {
        // falha de rede momentânea: tenta de novo no próximo ciclo
      }
    }
    void poll();
    const t = setInterval(() => void poll(), POLL_MS);
    return () => {
      stopped = true;
      clearInterval(t);
    };
  }, [navigate]);

  useEffect(() => {
    const reset = () => !document.hidden && setUnseen(0);
    document.addEventListener("visibilitychange", reset);
    window.addEventListener("focus", reset);
    return () => {
      document.removeEventListener("visibilitychange", reset);
      window.removeEventListener("focus", reset);
    };
  }, []);

  useEffect(() => {
    document.title = unseen > 0 ? `(${unseen}) ${BASE_TITLE}` : BASE_TITLE;
  }, [unseen]);

  async function enableBrowserNotifications() {
    if (!("Notification" in window)) return;
    setPermission(await Notification.requestPermission());
    beep(); // libera o áudio após um clique do usuário
  }

  return { sound, setSound, permission, enableBrowserNotifications, agedTickets };
}
