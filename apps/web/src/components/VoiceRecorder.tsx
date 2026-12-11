import { Mic, Pause, Play, Send, Square, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

/** Gravação no máximo de 10 minutos, como combinado. */
const MAX_SECONDS = 10 * 60;

/** Formatos em ordem de preferência. O iPhone (Safari) só grava mp4. */
const MIME_CANDIDATES = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4", "audio/webm"];

export function canRecordAudio(): boolean {
  return typeof window !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";
}

function pickMimeType(): string | undefined {
  return MIME_CANDIDATES.find((t) => MediaRecorder.isTypeSupported?.(t));
}

function clock(seconds: number) {
  const s = Math.floor(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Botão de microfone que fica no lugar do Enviar quando o campo está vazio. */
export function MicButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title="Gravar áudio"
      aria-label="Gravar áudio"
      className="flex items-center justify-center rounded-md bg-brand-600 px-4 py-2 text-white hover:bg-brand-700 disabled:opacity-50"
    >
      <Mic className="h-5 w-5" />
    </button>
  );
}

/**
 * Barra de gravação: começa a gravar ao abrir. Parar → ouvir → enviar ou descartar.
 * onSend recebe o arquivo gravado; onClose fecha a barra (cancelado ou enviado).
 */
export function VoiceRecorder({
  onSend,
  onClose,
}: {
  onSend: (audio: Blob) => Promise<void>;
  onClose: () => void;
}) {
  const [phase, setPhase] = useState<"starting" | "recording" | "review" | "sending">("starting");
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const chunks = useRef<Blob[]>([]);
  const blob = useRef<Blob | null>(null);
  const startedAt = useRef(0);
  const player = useRef<HTMLAudioElement | null>(null);
  const discarded = useRef(false);

  function releaseMic() {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  }

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const media = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        if (cancelled) {
          media.getTracks().forEach((t) => t.stop());
          return;
        }
        stream.current = media;
        const mimeType = pickMimeType();
        const rec = new MediaRecorder(media, mimeType ? { mimeType } : undefined);
        recorder.current = rec;
        chunks.current = [];
        rec.ondataavailable = (e) => {
          if (e.data.size > 0) chunks.current.push(e.data);
        };
        rec.onstop = () => {
          releaseMic();
          if (discarded.current) return;
          const type = rec.mimeType || mimeType || chunks.current[0]?.type || "audio/webm";
          blob.current = new Blob(chunks.current, { type });
          setAudioUrl(URL.createObjectURL(blob.current));
          setPhase("review");
        };
        rec.start(250);
        startedAt.current = Date.now();
        setPhase("recording");
      } catch (err) {
        const name = (err as DOMException)?.name;
        setError(
          name === "NotAllowedError" || name === "SecurityError"
            ? "O navegador bloqueou o microfone. Libere o acesso nas permissões do site e tente de novo."
            : name === "NotFoundError"
              ? "Nenhum microfone encontrado neste aparelho."
              : "Não foi possível usar o microfone.",
        );
      }
    })();
    return () => {
      cancelled = true;
      discarded.current = true;
      if (recorder.current?.state === "recording") recorder.current.stop();
      releaseMic();
    };
  }, []);

  // Libera o arquivo temporário do player.
  useEffect(() => () => {
    if (audioUrl) URL.revokeObjectURL(audioUrl);
  }, [audioUrl]);

  // Cronômetro e limite de tempo.
  useEffect(() => {
    if (phase !== "recording") return;
    const timer = setInterval(() => {
      const s = (Date.now() - startedAt.current) / 1000;
      setElapsed(s);
      if (s >= MAX_SECONDS) stop();
    }, 200);
    return () => clearInterval(timer);
  }, [phase]);

  function stop() {
    if (recorder.current?.state === "recording") {
      setElapsed((Date.now() - startedAt.current) / 1000);
      recorder.current.stop();
    }
  }

  function discard() {
    discarded.current = true;
    player.current?.pause();
    if (recorder.current?.state === "recording") recorder.current.stop();
    releaseMic();
    onClose();
  }

  async function send() {
    if (!blob.current) return;
    player.current?.pause();
    setPhase("sending");
    setError(null);
    try {
      await onSend(blob.current);
      onClose();
    } catch (err) {
      setError((err as Error).message);
      setPhase("review");
    }
  }

  function togglePlay() {
    const el = player.current;
    if (!el) return;
    if (el.paused) void el.play();
    else el.pause();
  }

  const iconButton = "flex items-center justify-center rounded-md p-2 disabled:opacity-50";
  return (
    <div>
      {error && <div className="mb-2 text-sm text-red-600">{error}</div>}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={discard}
          disabled={phase === "sending"}
          title="Descartar áudio"
          aria-label="Descartar áudio"
          className={`${iconButton} text-slate-500 hover:bg-red-50 hover:text-red-600`}
        >
          <Trash2 className="h-5 w-5" />
        </button>

        <div className="flex min-w-0 flex-1 items-center gap-3 rounded-full bg-slate-100 px-4 py-2 text-sm">
          {phase === "starting" && !error && <span className="text-slate-500">Abrindo o microfone…</span>}
          {phase === "recording" && (
            <>
              <span className="h-3 w-3 shrink-0 animate-pulse rounded-full bg-red-500" />
              <span className="font-mono tabular-nums text-slate-700">{clock(elapsed)}</span>
              <span className="truncate text-slate-500">Gravando…</span>
            </>
          )}
          {(phase === "review" || phase === "sending") && audioUrl && (
            <>
              <button
                type="button"
                onClick={togglePlay}
                title={playing ? "Pausar" : "Ouvir"}
                aria-label={playing ? "Pausar" : "Ouvir"}
                className="shrink-0 text-brand-700"
              >
                {playing ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5" />}
              </button>
              <div className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-slate-300">
                <div
                  className="h-full bg-brand-600"
                  style={{ width: `${elapsed > 0 ? Math.min(100, (position / elapsed) * 100) : 0}%` }}
                />
              </div>
              <span className="shrink-0 font-mono tabular-nums text-slate-700">
                {clock(playing || position > 0 ? position : elapsed)}
              </span>
              <audio
                ref={player}
                src={audioUrl}
                preload="auto"
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onEnded={() => {
                  setPlaying(false);
                  setPosition(0);
                }}
                onTimeUpdate={(e) => setPosition(e.currentTarget.currentTime)}
                className="hidden"
              />
            </>
          )}
        </div>

        {phase === "recording" ? (
          <button
            type="button"
            onClick={stop}
            title="Parar gravação"
            aria-label="Parar gravação"
            className={`${iconButton} bg-red-500 px-4 text-white hover:bg-red-600`}
          >
            <Square className="h-5 w-5 fill-current" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void send()}
            disabled={phase !== "review"}
            title="Enviar áudio"
            aria-label="Enviar áudio"
            className={`${iconButton} bg-brand-600 px-4 text-white hover:bg-brand-700`}
          >
            {phase === "sending" ? <span className="text-sm">Enviando…</span> : <Send className="h-5 w-5" />}
          </button>
        )}
      </div>
    </div>
  );
}
