import axios from "axios";
import fs from "fs";
import path from "path";
import { logger } from "../utils/logger";
import { provedoresDaEmpresa } from "../services/AiBotServices/AiBotProvidersService";
import { registrarUsoDaIa } from "../services/AiUsageServices/RegistrarUsoDaIa";
import { lerUso } from "./usoDaIa";

/**
 * Transcrição de áudio pelo Gemini (entrada de áudio nativa, sem Whisper).
 *
 * Por que existe: o bot só lê texto, e cliente de casa de festas manda áudio.
 * No canal por QR a transcrição exigia chave da OpenAI (`openAiKey`); no
 * Oficial não existia. Aqui vale o primeiro modelo Gemini da empresa — ou o
 * da Valora, quando a empresa não tem o seu (ver `provedoresDaEmpresa`).
 *
 * Sem chave Gemini direta, usa o mesmo Gemini pelo OpenRouter (02/12/2026: a
 * Valora só tem OpenRouter, e o dono que respondia a Val Site por áudio ouvia
 * "não consegui ouvir seu áudio").
 *
 * Devolve `null` em qualquer impedimento (sem chave, arquivo grande, erro):
 * a mensagem segue como áudio, como sempre foi.
 */
const MAX_BYTES = 20 * 1024 * 1024;
const TIMEOUT_MS = Number(process.env.AI_BOT_TRANSCRICAO_TIMEOUT_MS || 25000);
const MODELO_COM_AUDIO = process.env.AI_BOT_GEMINI_AUDIO_MODEL || "gemini-2.5-flash";
const MODELO_COM_AUDIO_OPENROUTER = process.env.AI_BOT_OPENROUTER_AUDIO_MODEL || "google/gemini-3.5-flash-lite";
/**
 * Reservas no OpenRouter (parâmetro `models`): se o principal sair do ar, ele
 * passa para o próximo sozinho. 03/12/2026: o `google/gemini-2.5-flash` foi
 * retirado (404) e toda transcrição falhava — o dono que respondia por áudio
 * ouvia "não consegui ouvir seu áudio".
 */
const RESERVAS_COM_AUDIO_OPENROUTER = ["google/gemini-3.5-flash-lite", "google/gemini-3.1-flash-lite", "google/gemini-2.5-flash-lite"];
const PEDIDO = "Transcreva este áudio em português do Brasil. Devolva somente a transcrição, sem comentários, sem aspas.";

const MIME_POR_EXTENSAO: Record<string, string> = {
  ".ogg": "audio/ogg", ".oga": "audio/ogg", ".opus": "audio/ogg", ".mp3": "audio/mpeg", ".m4a": "audio/mp4",
  ".mp4": "audio/mp4", ".aac": "audio/aac", ".wav": "audio/wav", ".webm": "audio/webm", ".flac": "audio/flac"
};

/** Formato do `input_audio` do OpenRouter a partir do mime. */
export function formatoOpenRouter(mime: string): string {
  const m = String(mime || "").toLowerCase();
  if (m.includes("mpeg") || m.includes("mp3")) return "mp3";
  if (m.includes("mp4") || m.includes("m4a")) return "m4a";
  if (m.includes("aac")) return "aac";
  if (m.includes("wav")) return "wav";
  if (m.includes("flac")) return "flac";
  if (m.includes("webm")) return "webm";
  return "ogg";
}

type Provedor = Awaited<ReturnType<typeof provedoresDaEmpresa>>[number];

export async function transcreverAudioSePossivel(
  companyId: number,
  caminho: string,
  mimeType?: string,
  /** Para a tela de consumo: conversa e canal do áudio. */
  onde: { ticketId?: number | null; canal?: string | null } = {}
): Promise<string | null> {
  let provedor: Provedor | undefined;
  let modelo = MODELO_COM_AUDIO;
  const contexto = { companyId, ticketId: onde.ticketId ?? null, origem: "transcricao", canal: onde.canal ?? null };
  try {
    const provedores = await provedoresDaEmpresa(companyId);
    provedor = provedores.find(p => p.provider === "gemini" && p.apiKey) || provedores.find(p => p.provider === "openrouter" && p.apiKey);
    if (!provedor) return null;
    if (provedor.provider === "openrouter") modelo = MODELO_COM_AUDIO_OPENROUTER;
    if (!caminho || !fs.existsSync(caminho)) return null;
    const stat = fs.statSync(caminho);
    if (stat.size === 0 || stat.size > MAX_BYTES) return null;
    const mime = mimeType?.split(";")[0] || MIME_POR_EXTENSAO[path.extname(caminho).toLowerCase()] || "audio/ogg";
    const data = fs.readFileSync(caminho).toString("base64");

    let texto = "";
    if (provedor.provider === "gemini") {
      const url = `${process.env.AI_BOT_GEMINI_BASE || "https://generativelanguage.googleapis.com/v1beta"}/models/${modelo}:generateContent`;
      const { data: resposta } = await axios.post(
        url,
        {
          contents: [{ role: "user", parts: [{ inlineData: { mimeType: mime, data } }, { text: PEDIDO }] }],
          generationConfig: { temperature: 0, maxOutputTokens: 1024 }
        },
        { headers: { "Content-Type": "application/json", "X-goog-api-key": provedor.apiKey }, timeout: TIMEOUT_MS }
      );
      void registrarUsoDaIa(contexto, { ...provedor, model: modelo }, lerUso("gemini", resposta, modelo));
      texto = (resposta?.candidates?.[0]?.content?.parts || [])
        .map((p: { text?: string }) => p?.text || "")
        .join("")
        .trim();
    } else {
      const { data: resposta } = await axios.post(
        "https://openrouter.ai/api/v1/chat/completions",
        {
          model: modelo,
          models: [modelo, ...RESERVAS_COM_AUDIO_OPENROUTER.filter(m => m !== modelo)].slice(0, 3),
          temperature: 0,
          max_tokens: 1024,
          usage: { include: true },
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: PEDIDO },
                { type: "input_audio", input_audio: { data, format: formatoOpenRouter(mime) } }
              ]
            }
          ]
        },
        { headers: { "Content-Type": "application/json", Authorization: `Bearer ${provedor.apiKey}` }, timeout: TIMEOUT_MS }
      );
      void registrarUsoDaIa(contexto, { ...provedor, model: modelo }, lerUso("openrouter", resposta, modelo));
      const conteudo = resposta?.choices?.[0]?.message?.content;
      texto = (Array.isArray(conteudo) ? conteudo.map((c: { text?: string }) => c?.text || "").join("") : String(conteudo || "")).trim();
    }
    if (!texto) return null;
    logger.info({ companyId, bytes: stat.size, chars: texto.length, via: provedor.provider }, "[aiBot] áudio transcrito");
    return texto.slice(0, 4000);
  } catch (err: any) {
    if (provedor) void registrarUsoDaIa(contexto, { ...provedor, model: modelo }, { inputTokens: 0, outputTokens: 0, costUsd: null }, err);
    logger.warn({ companyId, message: err?.message, via: provedor?.provider }, "[aiBot] transcrição de áudio falhou");
    return null;
  }
}
