import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ffmpegStatic from "ffmpeg-static";
import { badRequest } from "../../lib/errors.js";

/** Formato que o WhatsApp exige para mensagem de voz (áudio com onda e play). */
export const VOICE_MIME_TYPE = "audio/ogg; codecs=opus";

/** Áudio gravado no navegador: Chrome/Android gravam webm/opus, iPhone grava mp4/aac. */
export function isRecordedAudio(mimeType: string): boolean {
  return /^(audio|video)\/(webm|ogg|mp4|mpeg|aac|x-m4a|wav)\b/.test(mimeType);
}

const ffmpegPath = (ffmpegStatic as unknown as string | null) ?? "ffmpeg";

/**
 * Converte a gravação do navegador para OGG/Opus mono, o formato das mensagens de voz.
 * Usa arquivos temporários porque o mp4 do iPhone nem sempre pode ser lido por pipe.
 */
export async function toVoiceNote(data: Buffer, timeoutMs = 60_000): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), "wq-voz-"));
  const input = join(dir, "entrada");
  const output = join(dir, "saida.ogg");
  try {
    await writeFile(input, data);
    await new Promise<void>((resolve, reject) => {
      const proc = spawn(
        ffmpegPath,
        ["-hide_banner", "-loglevel", "error", "-y", "-i", input, "-vn", "-ac", "1", "-ar", "48000",
          "-c:a", "libopus", "-b:a", "32k", "-application", "voip", "-f", "ogg", output],
        { stdio: ["ignore", "ignore", "pipe"] },
      );
      const timer = setTimeout(() => proc.kill("SIGKILL"), timeoutMs);
      proc.stderr.resume();
      proc.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      proc.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(badRequest("Não foi possível converter o áudio gravado"));
      });
    });
    const out = await readFile(output);
    if (out.length === 0) throw badRequest("Áudio vazio");
    return out;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
