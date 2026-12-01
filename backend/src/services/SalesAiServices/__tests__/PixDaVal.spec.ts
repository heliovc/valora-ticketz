jest.mock("../../../utils/logger", () => ({ __esModule: true, logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn() } }));
jest.mock("axios", () => ({ __esModule: true, default: { post: jest.fn() } }));
jest.mock("../../../models/Company", () => ({ __esModule: true, default: { findByPk: jest.fn().mockResolvedValue({ id: 2, externalId: "tenant-valora" }) } }));
jest.mock("../../../models/Contact", () => ({ __esModule: true, default: class {} }));
const findTicket = jest.fn();
jest.mock("../../../models/Ticket", () => ({ __esModule: true, default: { findByPk: (...a: unknown[]) => findTicket(...a) } }));
jest.mock("../../../models/SalesAi", () => ({ __esModule: true, SalesAiConfig: { findOne: jest.fn().mockResolvedValue(null) } }));
jest.mock("../../TagServices/notificarValora", () => ({ __esModule: true, notificarValoraPorEmail: jest.fn().mockResolvedValue(true) }));
jest.mock("../../WbotServices/AvisoNoProprioWhatsapp", () => ({ __esModule: true, avisarNoProprioWhatsapp: jest.fn().mockResolvedValue(true) }));

import axios from "axios";
import { notificarValoraPorEmail } from "../../TagServices/notificarValora";
import { enviarPixDaVenda, registrarVendaPaga, LISTA_DE_VENDA_PAGA, textoDaVendaPaga } from "../PixDaVal";
import { extrairMarcadoresDeVendas, mensagemDoPix, pixPermitido, valorDoMarcadorPix } from "../salesAiRules";

describe("marcador [[PIX valor=]] (Val Site, 01/12/2026)", () => {
  it("lê o valor em vários formatos e nunca deixa o marcador ir ao lead", () => {
    const m = extrairMarcadoresDeVendas("Fechado! Vou gerar o Pix agora. [[PIX valor=599]] [[RESUMO=fechou]]");
    expect(m.pix).toBe(599);
    expect(m.texto).toBe("Fechado! Vou gerar o Pix agora.");
    expect(valorDoMarcadorPix(' valor="R$ 499,00"')).toBe(499);
    expect(valorDoMarcadorPix("=399.00")).toBe(399);
    expect(valorDoMarcadorPix(" valor=1.234,50")).toBe(1234.5);
    expect(valorDoMarcadorPix(" valor=quinhentos")).toBeNull();
  });
  it("marcador sem valor legível vira NaN (recusado), sem marcador vira null", () => {
    const m = extrairMarcadoresDeVendas("ok [[PIX]]");
    expect(Number.isNaN(m.pix)).toBe(true);
    expect(m.texto).toBe("ok");
    expect(extrairMarcadoresDeVendas("sem cobrança").pix).toBeNull();
  });
  it("faixa autorizada pelo Hélio: 198 recusa, 199 ok (teste B), 399 ok, 899 ok, 900 recusa", () => {
    expect(pixPermitido("site_profissional", 198).ok).toBe(false);
    expect(pixPermitido("site_profissional", 199)).toEqual({ ok: true, valor: 199 });
    expect(pixPermitido("site_profissional", 399)).toEqual({ ok: true, valor: 399 });
    expect(pixPermitido("site_profissional", 599)).toEqual({ ok: true, valor: 599 });
    expect(pixPermitido("site_profissional", 899)).toEqual({ ok: true, valor: 899 });
    expect(pixPermitido("site_profissional", 900).ok).toBe(false);
    expect(pixPermitido("site_profissional", Number.NaN).ok).toBe(false);
  });
  it("produto sem Pix pela Val recusa, mesmo dentro da faixa", () => {
    expect(pixPermitido("elo_eventos", 599).ok).toBe(false);
    expect(pixPermitido("vale_presente", 499).ok).toBe(false);
    expect(pixPermitido(null, 599).ok).toBe(false);
  });
  it("mensagem ao lead mostra o valor e explica o copia-e-cola", () => {
    const t = mensagemDoPix({ produto: "site_profissional", valor: 599, vencimento: "2026-12-04T03:00:00.000Z" });
    expect(t).toContain("R$ 599,00");
    expect(t).toContain("Copia e Cola");
    expect(t).toContain("04/12/2026");
  });
});

describe("enviarPixDaVenda", () => {
  const contato = { id: 9, name: "Barber +", number: "5521992934229" } as any;
  const site = { id: 5001, companyId: 2, salesSource: "site_profissional" } as any;
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.VALORA_INTERNAL_URL = "http://smartinter-api:3001/api";
    process.env.VALORA_INTERNAL_SECRET = "s3gredo-com-16-caracteres";
    (axios.post as jest.Mock).mockResolvedValue({ data: { copiaECola: "00020101PIXCOPIAECOLA", vencimento: "2026-12-04T03:00:00.000Z", reaproveitado: false } });
  });

  it("valor na faixa: pede à Valora e manda o valor e, sozinho, o copia-e-cola", async () => {
    const enviadas: string[] = [];
    expect(await enviarPixDaVenda(site, contato, 599, async c => { enviadas.push(c); })).toBe(true);
    expect(axios.post).toHaveBeenCalledWith(
      "http://smartinter-api:3001/api/internal/crm/cobrar-pix",
      expect.objectContaining({ tenantId: "tenant-valora", ticketId: 5001, valor: 599, produto: "site_profissional" }),
      expect.objectContaining({ headers: { "x-internal-secret": "s3gredo-com-16-caracteres" } })
    );
    expect(enviadas).toHaveLength(2);
    expect(enviadas[0]).toContain("R$ 599,00");
    expect(enviadas[1]).toBe("00020101PIXCOPIAECOLA");
  });
  it("198 não cobra nada, não fala com o lead e avisa o Hélio", async () => {
    const enviar = jest.fn();
    expect(await enviarPixDaVenda(site, contato, 198, enviar)).toBe(false);
    expect(axios.post).not.toHaveBeenCalled();
    expect(enviar).not.toHaveBeenCalled();
    expect(notificarValoraPorEmail).toHaveBeenCalledWith(expect.objectContaining({ gatilho: "Val Site: Pix não saiu" }));
  });
  it("produto errado (Elo Eventos) não cobra e não incomoda o Hélio", async () => {
    const enviar = jest.fn();
    expect(await enviarPixDaVenda({ ...site, salesSource: "elo_eventos" }, contato, 599, enviar)).toBe(false);
    expect(axios.post).not.toHaveBeenCalled();
    expect(notificarValoraPorEmail).not.toHaveBeenCalled();
  });
  it("Valora fora do ar: nada ao lead, aviso para cobrar à mão", async () => {
    (axios.post as jest.Mock).mockRejectedValue(Object.assign(new Error("boom"), { response: { status: 500 } }));
    const enviar = jest.fn();
    expect(await enviarPixDaVenda(site, contato, 499, enviar)).toBe(false);
    expect(enviar).not.toHaveBeenCalled();
    expect(notificarValoraPorEmail).toHaveBeenCalledWith(expect.objectContaining({ observacao: expect.stringContaining("R$ 499,00") }));
  });
});

describe("venda paga → Site Contratado + aviso", () => {
  beforeEach(() => jest.clearAllMocks());
  it("move o card para Site Contratado e avisa o Hélio no WhatsApp e por e-mail", async () => {
    findTicket.mockResolvedValue({ id: 5001, companyId: 2, salesSource: "site_profissional", contact: { name: "Barber +", number: "5521992934229" } });
    const mover = jest.fn().mockResolvedValue("movido");
    const avisar = jest.fn().mockResolvedValue(true);
    const r = await registrarVendaPaga(5001, 399, { mover, avisar, cfgDaEmpresa: async () => ({ whatsappIds: [13, 8] }) as any });
    expect(r).toEqual({ ok: true, card: "movido", avisado: true });
    expect(mover).toHaveBeenCalledWith(expect.objectContaining({ id: 5001 }));
    expect(avisar).toHaveBeenCalledWith(2, expect.stringContaining("💰 Site contratado: Barber + pagou R$ 399,00 (ticket 5001)"), [13, 8]);
    expect(notificarValoraPorEmail).toHaveBeenCalledWith(expect.objectContaining({ gatilho: "Val Site: venda paga", ticketId: 5001 }));
    expect(LISTA_DE_VENDA_PAGA).toBe("Site Contratado");
  });
  it("ticket que não existe não move nem avisa", async () => {
    findTicket.mockResolvedValue(null);
    const mover = jest.fn();
    const avisar = jest.fn();
    expect(await registrarVendaPaga(1, 599, { mover, avisar })).toEqual({ ok: false, motivo: "ticket não encontrado" });
    expect(mover).not.toHaveBeenCalled();
    expect(avisar).not.toHaveBeenCalled();
  });
  it("texto do aviso", () => {
    expect(textoDaVendaPaga({ nome: null, numero: null, valor: 599, ticketId: 7 })).toContain("Lead pagou R$ 599,00 (ticket 7)");
  });
});
