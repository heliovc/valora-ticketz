jest.mock("../../../utils/logger", () => ({ __esModule: true, logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.mock("cron", () => ({ __esModule: true, CronJob: class { start() {} } }));
jest.mock("../../../models/Ticket", () => ({ __esModule: true, default: { findAll: jest.fn() } }));
jest.mock("../../../models/Message", () => ({ __esModule: true, default: { findOne: jest.fn(), findAll: jest.fn() } }));
jest.mock("../../../models/Contact", () => ({ __esModule: true, default: { findByPk: jest.fn() } }));
jest.mock("../../../models/Whatsapp", () => ({ __esModule: true, default: { findByPk: jest.fn() } }));
const cache = new Map<string, string>();
jest.mock("../../../libs/cache", () => ({ __esModule: true, cacheLayer: { get: jest.fn(async (k: string) => cache.get(k) ?? null), set: jest.fn(async (k: string, v: string) => { cache.set(k, v); }) } }));
jest.mock("../../../helpers/aiBot", () => ({ __esModule: true, generateBotReply: jest.fn() }));
jest.mock("../../AiBotServices/AiBotProvidersService", () => ({ __esModule: true, provedoresDaEmpresa: jest.fn().mockResolvedValue([{}]) }));
jest.mock("../../CloudApiServices/CloudApiSendService", () => ({ __esModule: true, dentroDaJanela: jest.fn().mockReturnValue(true), sendText: jest.fn().mockResolvedValue({ wamid: "wamid.F" }) }));
jest.mock("../../MessageServices/CreateMessageService", () => ({ __esModule: true, default: jest.fn() }));
jest.mock("../../WbotServices/SendWhatsAppMessage", () => ({ __esModule: true, default: jest.fn() }));
jest.mock("../MaterialPorEmail", () => ({ __esModule: true, seguePorEmail: jest.fn(async (id: number) => cache.has(`material-email:${id}`)) }));
jest.mock("../SalesAiService", () => ({ __esModule: true, decidir: jest.fn().mockResolvedValue({ reply: true, reason: "ok" }), escopoDeVendas: jest.fn().mockResolvedValue({ enabled: true }), promptDeVendas: jest.fn().mockResolvedValue("p") }));
jest.mock("../AudioDeVendas", () => ({ __esModule: true, audioJaNaoCabe: jest.fn().mockResolvedValue(false), enviarAudioDoFollowUp: jest.fn().mockResolvedValue(true) }));

import Ticket from "../../../models/Ticket";
import Message from "../../../models/Message";
import Contact from "../../../models/Contact";
import Whatsapp from "../../../models/Whatsapp";
import { generateBotReply } from "../../../helpers/aiBot";
import { sendText } from "../../CloudApiServices/CloudApiSendService";
import CreateMessageService from "../../MessageServices/CreateMessageService";
import SendWhatsAppMessage from "../../WbotServices/SendWhatsAppMessage";
import { dentroDaJanela } from "../../CloudApiServices/CloudApiSendService";
import { varrerFollowUps } from "../FollowUpNaJanela";

// Lead falou 14h (BRT) de 10/11 e a IA respondeu 14h01.
const ultimaDoLead = new Date(Date.UTC(2026, 10, 10, 17, 0));
const respostaDaIa = new Date(Date.UTC(2026, 10, 10, 17, 1));
const brt = (dia: number, h: number, m = 0) => new Date(Date.UTC(2026, 10, dia, h + 3, m));
const ticket = { id: 2293, companyId: 2, contactId: 7, whatsappId: 13, channel: "whatsapp_official", salesSource: "elo_eventos", salesStage: "qualificado", lastInboundAt: ultimaDoLead, aiPausedUntil: null };

describe("follow-ups da Val dentro da janela (1, 2 e 3)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    cache.clear();
    (Ticket.findAll as jest.Mock).mockResolvedValue([ticket]);
    (Message.findOne as jest.Mock).mockResolvedValue({ fromMe: true, createdAt: respostaDaIa });
    (Message.findAll as jest.Mock).mockResolvedValue([{ fromMe: false, body: "Quero conhecer" }, { fromMe: true, body: "Que bom! ..." }]);
    (Contact.findByPk as jest.Mock).mockResolvedValue({ id: 7, name: "Casa Grande", number: "5521900004506" });
    (Whatsapp.findByPk as jest.Mock).mockResolvedValue({ id: 13 });
    (generateBotReply as jest.Mock).mockResolvedValue({ kind: "reply", text: "Conseguiu ver o vídeo? Posso te mostrar como ficaria com os pacotes da Casa Grande?" });
  });

  it("Val Site: o 1 é o áudio da oferta B quando a abertura foi a de R$ 199 (sem texto da IA)", async () => {
    const { escopoDeVendas } = jest.requireMock("../SalesAiService");
    const { enviarAudioDoFollowUp } = jest.requireMock("../AudioDeVendas");
    (escopoDeVendas as jest.Mock).mockResolvedValueOnce({
      enabled: true,
      produtos: { site_profissional: { audioUrl: "https://v.com/a.mp3", audioUrlOfertaB: "https://v.com/b.mp3" } }
    });
    (Ticket.findAll as jest.Mock).mockResolvedValue([{ ...ticket, salesSource: "site_profissional" }]);
    (Message.findOne as jest.Mock)
      .mockResolvedValueOnce({ fromMe: true, createdAt: respostaDaIa })
      .mockResolvedValueOnce({ body: "Seu site profissional de R$ 899 por R$ 199,00, apenas hoje!" });
    expect(await varrerFollowUps(brt(10, 16, 5))).toBe(1);
    expect(enviarAudioDoFollowUp).toHaveBeenCalledWith(expect.objectContaining({ salesSource: "site_profissional" }), expect.anything(), { id: 13 }, "https://v.com/b.mp3", true);
    expect(generateBotReply).not.toHaveBeenCalled();
    expect(sendText).not.toHaveBeenCalled();
  });

  it("Val Site: se o áudio não saiu no 1, sai no 2 (uma vez só)", async () => {
    const { escopoDeVendas } = jest.requireMock("../SalesAiService");
    const { enviarAudioDoFollowUp, audioJaNaoCabe } = jest.requireMock("../AudioDeVendas");
    const escopo = { enabled: true, produtos: { site_profissional: { audioUrl: "https://v.com/a.mp3" } } };
    (escopoDeVendas as jest.Mock).mockResolvedValue(escopo);
    (Ticket.findAll as jest.Mock).mockResolvedValue([{ ...ticket, salesSource: "site_profissional" }]);
    (Message.findOne as jest.Mock).mockImplementation(async (q: any) =>
      q?.attributes ? { body: "Olá, Oficina! Aqui é da Valora." } : { fromMe: true, createdAt: respostaDaIa }
    );
    (enviarAudioDoFollowUp as jest.Mock).mockResolvedValueOnce(false); // 1: áudio falhou → texto
    expect(await varrerFollowUps(brt(10, 16, 5))).toBe(1);
    expect(sendText).toHaveBeenCalledTimes(1);
    (Message.findOne as jest.Mock).mockImplementation(async (q: any) =>
      q?.attributes ? { body: "Olá, Oficina! Aqui é da Valora." } : { fromMe: true, createdAt: brt(10, 16, 5) }
    );
    (enviarAudioDoFollowUp as jest.Mock).mockResolvedValueOnce(true); // 2: áudio sai
    expect(await varrerFollowUps(brt(11, 9, 5))).toBe(1);
    expect(enviarAudioDoFollowUp).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), { id: 13 }, "https://v.com/a.mp3", true);
    expect(sendText).toHaveBeenCalledTimes(1);
    (audioJaNaoCabe as jest.Mock).mockResolvedValue(true); // já recebeu: 3 volta a ser texto
    (enviarAudioDoFollowUp as jest.Mock).mockClear();
    (Message.findOne as jest.Mock).mockImplementation(async (q: any) =>
      q?.attributes ? { body: "Olá, Oficina! Aqui é da Valora." } : { fromMe: true, createdAt: brt(11, 9, 5) }
    );
    await varrerFollowUps(brt(11, 13, 5));
    expect(enviarAudioDoFollowUp).not.toHaveBeenCalled();
    (audioJaNaoCabe as jest.Mock).mockResolvedValue(false);
    (Message.findOne as jest.Mock).mockReset();
  });

  it("1 sai 2h depois da IA, escrito pela Val e gravado como mensagem da IA", async () => {
    expect(await varrerFollowUps(brt(10, 15, 50))).toBe(0);
    expect(await varrerFollowUps(brt(10, 16, 5))).toBe(1);
    expect(sendText).toHaveBeenCalledWith({ id: 13 }, "5521900004506", expect.stringContaining("Casa Grande"));
    expect(CreateMessageService).toHaveBeenCalledWith(expect.objectContaining({ messageData: expect.objectContaining({ sentBy: "ai", fromMe: true }) }));
    expect((generateBotReply as jest.Mock).mock.calls[0][0].userMessage).toContain("primeiro lembrete");
  });

  it("sequência inteira: 1 às 16h05, 2 às 9h (o vencimento das 2h05 é fora do horário comercial), 3 às 13h", async () => {
    await varrerFollowUps(brt(10, 16, 5));
    expect(await varrerFollowUps(brt(10, 16, 15))).toBe(0); // a varredura seguinte não repete
    (Message.findOne as jest.Mock).mockResolvedValue({ fromMe: true, createdAt: brt(10, 16, 5) });
    expect(await varrerFollowUps(brt(11, 2, 10))).toBe(0);
    expect(await varrerFollowUps(brt(11, 8, 0))).toBe(0);
    expect(await varrerFollowUps(brt(11, 9, 0))).toBe(1);
    expect((generateBotReply as jest.Mock).mock.calls[1][0].userMessage).toContain("segundo lembrete");
    (Message.findOne as jest.Mock).mockResolvedValue({ fromMe: true, createdAt: brt(11, 9) });
    expect(await varrerFollowUps(brt(11, 12, 50))).toBe(0);
    expect(await varrerFollowUps(brt(11, 13, 0))).toBe(1);
    expect((generateBotReply as jest.Mock).mock.calls[2][0].userMessage).toContain("último lembrete");
    (Message.findOne as jest.Mock).mockResolvedValue({ fromMe: true, createdAt: brt(11, 13) });
    expect(await varrerFollowUps(brt(11, 13, 40))).toBe(0);
    expect(sendText).toHaveBeenCalledTimes(3);
  });

  it("lead respondeu entre os follow-ups: volta ao 1 (e o 1 que vence às 18h21 espera as 9h)", async () => {
    await varrerFollowUps(brt(10, 16, 5));
    const respondeu = brt(10, 16, 20);
    (Ticket.findAll as jest.Mock).mockResolvedValue([{ ...ticket, lastInboundAt: respondeu }]);
    (Message.findOne as jest.Mock).mockResolvedValue({ fromMe: true, createdAt: brt(10, 16, 21) });
    expect(await varrerFollowUps(brt(10, 18, 25))).toBe(0);
    expect(await varrerFollowUps(brt(11, 9, 0))).toBe(1);
    expect((generateBotReply as jest.Mock).mock.calls[1][0].userMessage).toContain("primeiro lembrete");
  });

  it("silêncio que já recebeu o follow-up antigo (marca \"1\"): não manda mais", async () => {
    cache.set(`followup:${ticket.id}:${ultimaDoLead.getTime()}`, "1");
    expect(await varrerFollowUps(brt(10, 16, 5))).toBe(0);
  });

  it("lead falou por último: não é follow-up", async () => {
    (Message.findOne as jest.Mock).mockResolvedValue({ fromMe: false, createdAt: respostaDaIa });
    expect(await varrerFollowUps(brt(10, 16, 5))).toBe(0);
    expect(generateBotReply).not.toHaveBeenCalled();
  });

  it("modelo pediu passagem ou falhou: não manda nada", async () => {
    (generateBotReply as jest.Mock).mockResolvedValue({ kind: "handoff", text: "vou chamar" });
    expect(await varrerFollowUps(brt(10, 16, 5))).toBe(0);
    expect(sendText).not.toHaveBeenCalled();
  });

  it("lead pediu para seguir por e-mail (apresentação já enviada): sem lembrete pelo WhatsApp", async () => {
    cache.set(`material-email:${ticket.id}`, JSON.stringify({ email: "a@b.com" }));
    expect(await varrerFollowUps(brt(10, 16, 5))).toBe(0);
    expect(generateBotReply).not.toHaveBeenCalled();
  });

  it("lead que recusou não recebe follow-up", async () => {
    (Ticket.findAll as jest.Mock).mockResolvedValue([{ ...ticket, salesStage: "sem_interesse" }]);
    expect(await varrerFollowUps(brt(10, 16, 5))).toBe(0);
  });

  // Hélio, 12/11/2026: o follow-up pode ter sido feito à mão — a Val lê a conversa antes.
  describe("follow-up feito à mão pela equipe", () => {
    const manual = brt(10, 14, 40);
    beforeEach(() => {
      (Message.findOne as jest.Mock).mockResolvedValue({ fromMe: true, createdAt: manual });
      (Message.findAll as jest.Mock).mockResolvedValue([
        { fromMe: true, sentBy: "humano", body: "Oi! Conseguiu olhar a proposta?", createdAt: manual },
        { fromMe: true, sentBy: "ai", body: "Que bom! ...", createdAt: respostaDaIa },
        { fromMe: false, body: "Quero conhecer", createdAt: ultimaDoLead }
      ]);
    });

    it("conta como o 1: a Val não manda outro 1 duas horas depois do manual; o 2 vence 10h depois (0h40 → sai às 9h)", async () => {
      expect(await varrerFollowUps(brt(10, 16, 45))).toBe(0);
      expect(await varrerFollowUps(brt(10, 17, 50))).toBe(0);
      expect(generateBotReply).not.toHaveBeenCalled();
      expect(await varrerFollowUps(brt(11, 9, 0))).toBe(1);
      expect((generateBotReply as jest.Mock).mock.calls[0][0].userMessage).toContain("segundo lembrete");
    });

    it("a instrução diz à Val que a equipe já mandou lembrete e pede que leia a conversa", async () => {
      expect(await varrerFollowUps(brt(11, 9, 0))).toBe(1);
      const instrucao = (generateBotReply as jest.Mock).mock.calls[0][0].userMessage as string;
      expect(instrucao).toContain("segundo lembrete");
      expect(instrucao).toContain("escrito à mão por alguém da equipe");
      expect(instrucao).toContain("leia a conversa inteira");
    });

    it("três lembretes já feitos (Val + equipe): não manda mais nada", async () => {
      (Message.findAll as jest.Mock).mockResolvedValue([
        { fromMe: true, sentBy: "humano", body: "c", createdAt: brt(11, 9) },
        { fromMe: true, sentBy: "ai", body: "b", createdAt: brt(10, 20) },
        { fromMe: true, sentBy: "humano", body: "a", createdAt: manual },
        { fromMe: true, sentBy: "ai", body: "Que bom! ...", createdAt: respostaDaIa },
        { fromMe: false, body: "Quero conhecer", createdAt: ultimaDoLead }
      ]);
      (Message.findOne as jest.Mock).mockResolvedValue({ fromMe: true, createdAt: brt(11, 9) });
      expect(await varrerFollowUps(brt(11, 13, 0))).toBe(0);
      expect(generateBotReply).not.toHaveBeenCalled();
    });

    it("a Val leu e viu que não cabe lembrete ([[SEM_FOLLOW_UP]]): não manda e não pergunta de novo", async () => {
      (generateBotReply as jest.Mock).mockResolvedValue({ kind: "reply", text: "[[SEM_FOLLOW_UP]]" });
      expect(await varrerFollowUps(brt(11, 9, 0))).toBe(0);
      expect(sendText).not.toHaveBeenCalled();
      expect(await varrerFollowUps(brt(11, 13, 0))).toBe(0);
      expect(generateBotReply).toHaveBeenCalledTimes(1);
    });
  });

  describe("Val Site: robô do outro lado e lembrete da equipe (Hélio, 04/12/2026)", () => {
    const utc = (dia: number, h: number, m = 0, sg = 0) => new Date(Date.UTC(2026, 10, dia, h, m, sg));
    const site = { ...ticket, salesSource: "site_profissional" };
    const ultimaComFindOne = (ultima: Date) =>
      (Message.findOne as jest.Mock).mockImplementation(async (q: any) =>
        q?.attributes ? { body: "Olá, Clínica! Aqui é da Valora." } : { fromMe: true, createdAt: ultima }
      );
    const conversaComRobo = [
      { fromMe: true, sentBy: "ai", body: "Olá, Clínica! Aqui é da Valora.", createdAt: utc(10, 16, 59) },
      { fromMe: false, body: "Clínica Bela agradece seu contato. Como podemos ajudar?", createdAt: ultimaDoLead },
      { fromMe: true, sentBy: "ai", body: "Posso te mostrar a prévia do site?", createdAt: respostaDaIa }
    ];
    beforeEach(() => {
      // Sem áudio configurado: o follow-up sai em texto, escrito pela Val.
      (jest.requireMock("../SalesAiService").escopoDeVendas as jest.Mock).mockResolvedValue({ enabled: true });
    });

    it("só robô respondeu: a Val Site insiste e escreve para quem for ler depois (opção de atendente, se houver)", async () => {
      (Ticket.findAll as jest.Mock).mockResolvedValue([site]);
      (Message.findAll as jest.Mock).mockResolvedValue(conversaComRobo);
      ultimaComFindOne(respostaDaIa);
      expect(await varrerFollowUps(brt(10, 16, 5))).toBe(1);
      const instrucao = (generateBotReply as jest.Mock).mock.calls[0][0].userMessage as string;
      expect(instrucao).toContain("só respondeu a mensagem automática");
      expect(instrucao).toContain("opção para falar com uma pessoa");
      expect(sendText).toHaveBeenCalledTimes(1);
    });

    it("só robô respondeu em outro produto (Eventos): continua sem lembrete", async () => {
      (Message.findAll as jest.Mock).mockResolvedValue(conversaComRobo);
      expect(await varrerFollowUps(brt(10, 16, 5))).toBe(0);
      expect(generateBotReply).not.toHaveBeenCalled();
    });

    it("só robô: teto de toques na conversa toda, mesmo com o robô reabrindo a janela", async () => {
      const r2 = utc(11, 16, 0, 30);
      const f5 = utc(11, 18, 30);
      (Ticket.findAll as jest.Mock).mockResolvedValue([{ ...site, lastInboundAt: r2 }]);
      (Message.findAll as jest.Mock).mockResolvedValue([
        ...conversaComRobo,
        { fromMe: true, sentBy: "ai", body: "f1", createdAt: utc(10, 19, 5) },
        { fromMe: true, sentBy: "ai", body: "f2", createdAt: utc(11, 12, 0) },
        { fromMe: true, sentBy: "ai", body: "f3", createdAt: utc(11, 15, 0) },
        { fromMe: true, sentBy: "ai", body: "f4", createdAt: utc(11, 16, 0) },
        { fromMe: false, body: "Agradecemos seu contato. Nosso horário de atendimento é de segunda a sexta.", createdAt: r2 },
        { fromMe: true, sentBy: "ai", body: "f5", createdAt: f5 }
      ]);
      ultimaComFindOne(f5);
      expect(await varrerFollowUps(utc(11, 20, 35))).toBe(0);
      expect(generateBotReply).not.toHaveBeenCalled();
    });

    it("exemplo mandado pela equipe depois do 2: a Val ainda faz o lembrete de antes de a janela fechar (uma vez)", async () => {
      const manual = brt(11, 10, 38);
      (Ticket.findAll as jest.Mock).mockResolvedValue([site]);
      (Message.findAll as jest.Mock).mockResolvedValue([
        { fromMe: false, body: "Quero ver", createdAt: ultimaDoLead },
        { fromMe: true, sentBy: "ai", body: "Olha a prévia...", createdAt: respostaDaIa },
        { fromMe: true, sentBy: "ai", body: "f1", createdAt: brt(10, 16, 5) },
        { fromMe: true, sentBy: "ai", body: "f2", createdAt: brt(11, 9, 0) },
        { fromMe: true, sentBy: null, body: "Olha o nível do site final: https://valorasolucoes.com/exemplos/dentista/", createdAt: manual }
      ]);
      cache.set(`followup:${ticket.id}:${ultimaDoLead.getTime()}`, JSON.stringify({ n: 2, em: brt(11, 9, 0).toISOString() }));
      ultimaComFindOne(manual);
      expect(await varrerFollowUps(brt(11, 12, 0))).toBe(0); // ainda não: mira 1h antes de fechar (14h)
      expect(await varrerFollowUps(brt(11, 13, 0))).toBe(1);
      expect((generateBotReply as jest.Mock).mock.calls[0][0].userMessage).toContain("escrito à mão por alguém da equipe");
      expect(await varrerFollowUps(brt(11, 13, 30))).toBe(0); // uma vez só
      expect(sendText).toHaveBeenCalledTimes(1);
    });

    it("exemplo da equipe já como 3º lembrete, depois dos 3 da Val: ainda sai um de fechamento", async () => {
      const manual = brt(11, 11, 0);
      (Ticket.findAll as jest.Mock).mockResolvedValue([site]);
      (Message.findAll as jest.Mock).mockResolvedValue([
        { fromMe: false, body: "Quero ver", createdAt: ultimaDoLead },
        { fromMe: true, sentBy: "ai", body: "Olha a prévia...", createdAt: respostaDaIa },
        { fromMe: true, sentBy: "ai", body: "f1", createdAt: brt(10, 16, 5) },
        { fromMe: true, sentBy: "ai", body: "f2", createdAt: brt(11, 9, 0) },
        { fromMe: true, sentBy: "ai", body: "f3", createdAt: brt(11, 10, 0) },
        { fromMe: true, sentBy: null, body: "exemplo", createdAt: manual }
      ]);
      cache.set(`followup:${ticket.id}:${ultimaDoLead.getTime()}`, JSON.stringify({ n: 3, em: brt(11, 10, 0).toISOString() }));
      ultimaComFindOne(manual);
      expect(await varrerFollowUps(brt(11, 13, 0))).toBe(1);
      expect(await varrerFollowUps(brt(11, 13, 40))).toBe(0);
    });
  });

  // Pedido do Hélio em 12/11/2026: a Val ligada no card do QR (funil principal) também faz follow-up.
  describe("conexão por QR (funil principal)", () => {
    // No QR o motor não grava lastInboundAt (é da janela do Oficial): vale lastClientMessageAt.
    const doQr = { ...ticket, id: 2953, whatsappId: 8, channel: "whatsapp", lastInboundAt: null, lastClientMessageAt: ultimaDoLead };
    beforeEach(() => {
      (Ticket.findAll as jest.Mock).mockResolvedValue([doQr]);
      (Whatsapp.findByPk as jest.Mock).mockResolvedValue({ id: 8 });
    });

    it("1 sai 2h depois da IA, pelo Baileys, marcado como mensagem da IA, sem passar pela janela da Meta", async () => {
      (dentroDaJanela as jest.Mock).mockReturnValue(false);
      expect(await varrerFollowUps(brt(10, 15, 50))).toBe(0);
      expect(await varrerFollowUps(brt(10, 16, 5))).toBe(1);
      expect(SendWhatsAppMessage).toHaveBeenCalledWith(expect.objectContaining({ ticket: doQr, sentBy: "ai", body: expect.stringContaining("Casa Grande") }));
      expect(sendText).not.toHaveBeenCalled();
      expect(CreateMessageService).not.toHaveBeenCalled();
      expect((generateBotReply as jest.Mock).mock.calls[0][0].uso).toEqual(expect.objectContaining({ canal: "qr", origem: "follow_up" }));
      (dentroDaJanela as jest.Mock).mockReturnValue(true);
    });

    it("cadência longa: 1 às 16h05, 2 no dia útil seguinte, 3 três dias úteis depois, 4 uma semana depois", async () => {
      expect(await varrerFollowUps(brt(10, 16, 5))).toBe(1);
      (Message.findOne as jest.Mock).mockResolvedValue({ fromMe: true, createdAt: brt(10, 16, 5) });
      expect(await varrerFollowUps(brt(11, 9, 0))).toBe(0); // no Oficial seria o 2; no QR espera o dia útil seguinte
      expect(await varrerFollowUps(brt(11, 16, 10))).toBe(1);
      expect((generateBotReply as jest.Mock).mock.calls[1][0].userMessage).toContain("segundo lembrete");
      (Message.findOne as jest.Mock).mockResolvedValue({ fromMe: true, createdAt: brt(11, 16, 10) });
      expect(await varrerFollowUps(brt(13, 16, 10))).toBe(0);
      expect(await varrerFollowUps(brt(16, 16, 10))).toBe(1); // qua + 3 dias úteis = segunda
      expect((generateBotReply as jest.Mock).mock.calls[2][0].userMessage).toContain("terceiro lembrete");
      (Message.findOne as jest.Mock).mockResolvedValue({ fromMe: true, createdAt: brt(16, 16, 10) });
      expect(await varrerFollowUps(brt(23, 16, 0))).toBe(0);
      expect(await varrerFollowUps(brt(23, 16, 10))).toBe(1);
      const ultimo = (generateBotReply as jest.Mock).mock.calls[3][0].userMessage as string;
      expect(ultimo).toContain("último lembrete");
      expect(ultimo).toMatch(/cerca de 7 dias/);
      (Message.findOne as jest.Mock).mockResolvedValue({ fromMe: true, createdAt: brt(23, 16, 10) });
      expect(await varrerFollowUps(brt(30, 16, 10))).toBe(0);
      expect(SendWhatsAppMessage).toHaveBeenCalledTimes(4);
    });

    it("caso Claudio: lembrete à mão na quinta 9h20 conta como o 1; o 2 sai sexta 9h20", async () => {
      const leadQua = new Date(Date.UTC(2026, 10, 11, 23, 43)); // qua 11/11 20h43 BRT
      (Ticket.findAll as jest.Mock).mockResolvedValue([{ ...doQr, lastClientMessageAt: leadQua }]);
      (Message.findOne as jest.Mock).mockResolvedValue({ fromMe: true, createdAt: brt(12, 9, 20) });
      (Message.findAll as jest.Mock).mockResolvedValue([
        { fromMe: true, sentBy: "humano", body: "Bom dia, Claudio! Vamos marcar a demonstração?", createdAt: brt(12, 9, 20) },
        { fromMe: true, sentBy: "ai", body: "Sou a assistente virtual da Valora...", createdAt: new Date(leadQua.getTime() + 20000) },
        { fromMe: false, body: "Oi, Helio", createdAt: leadQua }
      ]);
      expect(await varrerFollowUps(brt(13, 9, 10))).toBe(0);
      expect(await varrerFollowUps(brt(13, 9, 20))).toBe(1);
      const instrucao = (generateBotReply as jest.Mock).mock.calls[0][0].userMessage as string;
      expect(instrucao).toContain("segundo lembrete");
      expect(instrucao).toContain("escrito à mão por alguém da equipe");
    });

    it("o envio pelo Baileys recebe a conversa com o contato carregado (getJidOf lê ticket.contact.number)", async () => {
      expect(await varrerFollowUps(brt(10, 16, 5))).toBe(1);
      const enviado = (SendWhatsAppMessage as jest.Mock).mock.calls[0][0].ticket;
      expect(enviado.contact).toEqual(expect.objectContaining({ number: "5521900004506" }));
    });

    it("QR desconectado: não marca nem envia; tenta de novo quando voltar", async () => {
      (Whatsapp.findByPk as jest.Mock).mockResolvedValue({ id: 8, status: "DISCONNECTED" });
      expect(await varrerFollowUps(brt(10, 16, 5))).toBe(0);
      expect(SendWhatsAppMessage).not.toHaveBeenCalled();
      (Whatsapp.findByPk as jest.Mock).mockResolvedValue({ id: 8, status: "CONNECTED" });
      expect(await varrerFollowUps(brt(10, 16, 15))).toBe(1);
    });

    it("conversa parada há dias sem nenhum lembrete: não começa a sequência atrasada", async () => {
      (Ticket.findAll as jest.Mock).mockResolvedValue([{ ...doQr, lastClientMessageAt: brt(5, 17, 9) }]);
      (Message.findOne as jest.Mock).mockResolvedValue({ fromMe: true, createdAt: brt(5, 17, 9) });
      expect(await varrerFollowUps(brt(13, 10, 0))).toBe(0);
      expect(generateBotReply).not.toHaveBeenCalled();
    });

    it("lead respondeu no QR: a contagem volta ao 1 pela última mensagem dele", async () => {
      await varrerFollowUps(brt(10, 16, 5));
      (Ticket.findAll as jest.Mock).mockResolvedValue([{ ...doQr, lastClientMessageAt: brt(10, 16, 20) }]);
      (Message.findOne as jest.Mock).mockResolvedValue({ fromMe: true, createdAt: brt(10, 16, 21) });
      expect(await varrerFollowUps(brt(10, 18, 25))).toBe(0);
      expect(await varrerFollowUps(brt(11, 9, 0))).toBe(1);
      expect((generateBotReply as jest.Mock).mock.calls[1][0].userMessage).toContain("primeiro lembrete");
    });

    it("a varredura busca QR por lastClientMessageAt e Oficial por lastInboundAt, sem grupos", async () => {
      await varrerFollowUps(brt(10, 16, 5));
      const where = (Ticket.findAll as jest.Mock).mock.calls[0][0].where;
      expect(where.isGroup).toBe(false);
      const ou = Object.getOwnPropertySymbols(where).map(k => where[k]).find(Array.isArray);
      expect(ou).toEqual([
        expect.objectContaining({ channel: "whatsapp_official", lastInboundAt: expect.anything() }),
        expect.objectContaining({ channel: "whatsapp", lastClientMessageAt: expect.anything() })
      ]);
    });
  });
});
