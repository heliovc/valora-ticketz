import fs from "fs";
import os from "os";
import path from "path";

jest.mock("axios", () => ({ post: jest.fn() }));
jest.mock("../../services/AiBotServices/AiBotProvidersService", () => ({ provedoresDaEmpresa: jest.fn() }));
jest.mock("../../services/AiUsageServices/RegistrarUsoDaIa", () => ({ registrarUsoDaIa: jest.fn() }));
jest.mock("../../utils/logger", () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

import axios from "axios";
import { provedoresDaEmpresa } from "../../services/AiBotServices/AiBotProvidersService";
import { formatoOpenRouter, transcreverAudioSePossivel } from "../transcricaoGemini";

const post = axios.post as jest.Mock;
const provedores = provedoresDaEmpresa as jest.Mock;

function audioTemporario(ext = ".ogg"): string {
  const f = path.join(os.tmpdir(), `teste-audio-${Date.now()}${ext}`);
  fs.writeFileSync(f, "OggS-falso");
  return f;
}

describe("transcreverAudioSePossivel", () => {
  beforeEach(() => jest.clearAllMocks());

  it("sem Gemini, transcreve pelo OpenRouter com input_audio", async () => {
    provedores.mockResolvedValue([{ provider: "openrouter", model: "x", apiKey: "sk-or", dona: "valora", final: "x" }]);
    post.mockResolvedValue({ data: { choices: [{ message: { content: "quero o site da minha oficina" } }] } });
    const texto = await transcreverAudioSePossivel(2, audioTemporario(), "audio/ogg; codecs=opus", { ticketId: 1 });
    expect(texto).toBe("quero o site da minha oficina");
    const [url, corpo, opcoes] = post.mock.calls[0];
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(corpo.model).toBe("google/gemini-3.5-flash-lite");
    // modelo retirado do OpenRouter não derruba a transcrição: há reservas
    expect(corpo.models[0]).toBe("google/gemini-3.5-flash-lite");
    expect(corpo.models.length).toBeGreaterThan(1);
    expect(corpo.messages[0].content[1]).toEqual({ type: "input_audio", input_audio: { data: expect.any(String), format: "ogg" } });
    expect(opcoes.headers.Authorization).toBe("Bearer sk-or");
  });

  it("com Gemini direto, continua usando o Gemini", async () => {
    provedores.mockResolvedValue([
      { provider: "openrouter", model: "x", apiKey: "sk-or", dona: "valora", final: "x" },
      { provider: "gemini", model: "y", apiKey: "g-key", dona: "valora", final: "y" }
    ]);
    post.mockResolvedValue({ data: { candidates: [{ content: { parts: [{ text: "oi" }] } }] } });
    expect(await transcreverAudioSePossivel(2, audioTemporario(), "audio/ogg")).toBe("oi");
    expect(post.mock.calls[0][0]).toContain("generativelanguage.googleapis.com");
  });

  it("sem provedor de áudio, devolve null sem chamar nada", async () => {
    provedores.mockResolvedValue([{ provider: "anthropic", model: "z", apiKey: "a", dona: "valora", final: "z" }]);
    expect(await transcreverAudioSePossivel(2, audioTemporario(), "audio/ogg")).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });

  it("erro no provedor vira null (a mensagem segue como áudio)", async () => {
    provedores.mockResolvedValue([{ provider: "openrouter", model: "x", apiKey: "sk-or", dona: "valora", final: "x" }]);
    post.mockRejectedValue(new Error("402"));
    expect(await transcreverAudioSePossivel(2, audioTemporario(), "audio/ogg")).toBeNull();
  });

  it("formato do OpenRouter pelo mime", () => {
    expect(formatoOpenRouter("audio/mpeg")).toBe("mp3");
    expect(formatoOpenRouter("audio/mp4")).toBe("m4a");
    expect(formatoOpenRouter("audio/ogg; codecs=opus")).toBe("ogg");
    expect(formatoOpenRouter("")).toBe("ogg");
  });
});
